// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

package credit

import (
	"context"
	"errors"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/latere-ai/replichai/internal/access"
)

// The principals used across the contract.
var (
	admin  = access.Principal{Sub: "s-admin", Email: "Admin@Latere.ai"}
	lead   = access.Principal{Sub: "s-lead", Email: "lead@latere.ai"}
	mate   = access.Principal{Sub: "s-mate", Email: "mate@latere.ai"}
	outlaw = access.Principal{Sub: "s-out", Email: "stranger@latere.ai"}
)

// fakeAuth returns tiers from a map, so the contract can drive an admin-only
// write without an access store.
type fakeAuth map[string]access.Tier

func (f fakeAuth) Resolve(_ context.Context, p access.Principal) (access.Tier, bool, error) {
	t, ok := f[p.Sub]
	return t, ok, nil
}

// fakeMembers returns roles from a map keyed "project/sub".
type fakeMembers map[string]access.Role

func (f fakeMembers) Role(_ context.Context, p access.Principal, project string) (access.Role, bool, error) {
	r, ok := f[project+"/"+p.Sub]
	return r, ok, nil
}

func testAuthority() (Authority, Members) {
	auth := fakeAuth{
		admin.Sub: access.TierAdmin,
		lead.Sub:  access.TierUser,
		mate.Sub:  access.TierUser,
	}
	members := fakeMembers{
		"p1/" + lead.Sub:         access.RoleLead,
		"proj-spend/" + lead.Sub: access.RoleLead,
		"p1/" + mate.Sub:         access.RoleCollaborator,
	}
	return auth, members
}

// runStoreContract asserts the invariants every credit Store must hold, so the
// in-memory and Postgres implementations cannot diverge. The store is empty.
func runStoreContract(t *testing.T, s Store) {
	t.Helper()
	ctx := context.Background()

	// An empty holder has nothing, and that is a balance rather than an error:
	// a wallet exists the moment someone asks about it.
	if n, err := s.Balance(ctx, Wallet(lead.Email)); err != nil || n != 0 {
		t.Fatalf("empty wallet = %d, %v; want 0", n, err)
	}

	// Only an admin creates credits.
	if err := s.Topup(ctx, lead, lead.Email, 10*Dollar, ""); !errors.Is(err, ErrNotAdmin) {
		t.Fatalf("non-admin top-up: want ErrNotAdmin, got %v", err)
	}
	if err := s.Topup(ctx, admin, "  ", 10*Dollar, ""); !errors.Is(err, ErrNoEmail) {
		t.Fatalf("blank email: want ErrNoEmail, got %v", err)
	}
	for _, bad := range []int64{0, -1} {
		if err := s.Topup(ctx, admin, lead.Email, bad, ""); !errors.Is(err, ErrNotPositive) {
			t.Fatalf("top-up of %d: want ErrNotPositive, got %v", bad, err)
		}
	}
	if err := s.Topup(ctx, admin, lead.Email, 10*Dollar, ""); err != nil {
		t.Fatalf("Topup: %v", err)
	}
	// The wallet is keyed by normalized email, so a grant seeded one way is
	// found by a login typed another.
	if n, _ := s.Balance(ctx, Wallet("LEAD@latere.ai ")); n != 10*Dollar {
		t.Fatalf("wallet after top-up = %d, want %d", n, 10*Dollar)
	}

	// A grant sent twice under one key credits once, so a request the console
	// retries after a lost response does not pay twice. A key that is not
	// printable ASCII is refused before anything is credited.
	for range 2 {
		if err := s.Topup(ctx, admin, "keyed@example.org", 3*Dollar, "grant-7f3a"); err != nil {
			t.Fatalf("keyed Topup: %v", err)
		}
	}
	if n, _ := s.Balance(ctx, Wallet("keyed@example.org")); n != 3*Dollar {
		t.Fatalf("wallet after a keyed grant sent twice = %d, want %d", n, 3*Dollar)
	}
	if err := s.Topup(ctx, admin, "keyed@example.org", 4*Dollar, "grant-7f3a"); !errors.Is(err, ErrKeyReused) {
		t.Fatalf("key reused for another amount: want ErrKeyReused, got %v", err)
	}
	if err := s.Topup(ctx, admin, "keyed@example.org", 3*Dollar, "bad key"); !errors.Is(err, ErrBadKey) {
		t.Fatalf("key with a space: want ErrBadKey, got %v", err)
	}
	if err := s.Topup(ctx, admin, "keyed@example.org", 3*Dollar, strings.Repeat("k", MaxGrantKey+1)); !errors.Is(err, ErrBadKey) {
		t.Fatalf("overlong key: want ErrBadKey, got %v", err)
	}

	// Any member may fund a project; a stranger may not.
	if err := s.Allocate(ctx, outlaw, "p1", "Project One", 1*Dollar); !errors.Is(err, ErrNotMember) {
		t.Fatalf("stranger allocating: want ErrNotMember, got %v", err)
	}
	// A member may not spend money they do not have.
	if err := s.Allocate(ctx, mate, "p1", "Project One", 1*Dollar); !errors.Is(err, ErrInsufficient) {
		t.Fatalf("allocating an empty wallet: want ErrInsufficient, got %v", err)
	}
	if err := s.Allocate(ctx, lead, "p1", "Project One", 4*Dollar); err != nil {
		t.Fatalf("Allocate: %v", err)
	}
	// Both sides moved, and neither invented money.
	if n, _ := s.Balance(ctx, Wallet(lead.Email)); n != 6*Dollar {
		t.Fatalf("wallet after allocating = %d, want %d", n, 6*Dollar)
	}
	if n, _ := s.Balance(ctx, Pot("p1")); n != 4*Dollar {
		t.Fatalf("pot after allocating = %d, want %d", n, 4*Dollar)
	}

	// A collaborator may fund the pot but may not take from it: the pot is
	// fungible and does not record who funded it, so reclaiming is a lead's
	// authority over the project's money rather than a refund of the caller's
	// own.
	if err := s.Topup(ctx, admin, mate.Email, 2*Dollar, ""); err != nil {
		t.Fatalf("Topup mate: %v", err)
	}
	if err := s.Allocate(ctx, mate, "p1", "Project One", 2*Dollar); err != nil {
		t.Fatalf("collaborator Allocate: %v", err)
	}
	if err := s.Reclaim(ctx, mate, "p1", "Project One", 1*Dollar); !errors.Is(err, ErrNotLead) {
		t.Fatalf("collaborator reclaiming: want ErrNotLead, got %v", err)
	}
	// A lead may reclaim what somebody else funded, as the model decides.
	if err := s.Reclaim(ctx, lead, "p1", "Project One", 6*Dollar); err != nil {
		t.Fatalf("Reclaim: %v", err)
	}
	if n, _ := s.Balance(ctx, Pot("p1")); n != 0 {
		t.Fatalf("pot after reclaiming = %d, want 0", n)
	}
	if n, _ := s.Balance(ctx, Wallet(lead.Email)); n != 12*Dollar {
		t.Fatalf("lead wallet = %d, want %d — a lead reclaimed a collaborator's funding", n, 12*Dollar)
	}
	// Overdrawing a pot is refused, not allowed to go negative: only a session
	// that has already run may take a pot below zero.
	if err := s.Reclaim(ctx, lead, "p1", "Project One", 1*Micro); !errors.Is(err, ErrInsufficient) {
		t.Fatalf("reclaiming an empty pot: want ErrInsufficient, got %v", err)
	}

	// The statement explains the balance: every move is a row naming its actor.
	entries, err := s.Entries(ctx, Pot("p1"), 0)
	if err != nil {
		t.Fatalf("Entries: %v", err)
	}
	if len(entries) != 3 {
		t.Fatalf("pot entries = %d, want 3 (two allocations and a reclaim)", len(entries))
	}
	var sum int64
	for _, e := range entries {
		sum += e.Amount
		if e.ID == "" || e.Actor == "" || e.CreatedAt.IsZero() {
			t.Fatalf("entry %+v is missing its identity, actor or time", e)
		}
		// Every move against p1's pot was an allocate or a reclaim, and both
		// snapshot the project onto both sides. A store that drops the snapshot
		// fails here rather than in a UI that has no name to show (024b).
		if e.ProjectID != "p1" || e.ProjectName != "Project One" {
			t.Fatalf("entry %+v lost its project snapshot; want id=p1 name=%q", e, "Project One")
		}
	}
	if sum != 0 {
		t.Fatalf("statement sums to %d but the balance is 0 — the ledger disagrees with itself", sum)
	}

	// BalancesFor sums a batch of holders in one pass, and must agree with the
	// per-holder Balance it replaces on the admin table. lead holds $12, mate $0.
	batch, err := s.BalancesFor(ctx, []Holder{Wallet(lead.Email), Wallet(mate.Email), Pot("p1")})
	if err != nil {
		t.Fatalf("BalancesFor: %v", err)
	}
	if batch[Wallet(lead.Email)] != 12*Dollar {
		t.Fatalf("BalancesFor lead = %d, want %d", batch[Wallet(lead.Email)], 12*Dollar)
	}
	if batch[Pot("p1")] != 0 {
		t.Fatalf("BalancesFor pot p1 = %d, want 0", batch[Pot("p1")])
	}
	// An empty batch is not an error, and an unknown holder reads back as zero.
	if empty, err := s.BalancesFor(ctx, nil); err != nil || len(empty) != 0 {
		t.Fatalf("BalancesFor(nil) = %v, %v; want empty, nil", empty, err)
	}

	// A reversed purchase drives a wallet below zero, which is the debt a refund
	// after spend leaves (022c). NegativeWallets must return exactly that
	// wallet, name its email rather than the holder key, and omit solvent
	// wallets. A negative pot would be an overdraft, not a debt, so pots must
	// never appear here.
	if err := s.RefundPaid(ctx, "debtor@latere.ai", 5*Dollar, "re-contract", "stripe:refund:re-contract"); err != nil {
		t.Fatalf("RefundPaid: %v", err)
	}
	red, err := s.NegativeWallets(ctx)
	if err != nil {
		t.Fatalf("NegativeWallets: %v", err)
	}
	if len(red) != 1 {
		t.Fatalf("NegativeWallets = %+v, want exactly the one debtor", red)
	}
	if red[0].Email != "debtor@latere.ai" || red[0].Balance != -5*Dollar {
		t.Fatalf("NegativeWallets[0] = %+v, want debtor@latere.ai at -%d", red[0], 5*Dollar)
	}

	// A model call that is not a session still costs the project money (039).
	// It is a charge with no job, made exactly-once by its own reference.
	spendPot := Pot("proj-spend")
	if err := s.Topup(ctx, admin, lead.Email, 5*Dollar, ""); err != nil {
		t.Fatalf("Topup: %v", err)
	}
	if err := s.Allocate(ctx, lead, "proj-spend", "Spending", 5*Dollar); err != nil {
		t.Fatalf("Allocate: %v", err)
	}
	before, _ := s.Balance(ctx, spendPot)
	if err := s.Spend(ctx, spendPot, 1500, "draft:proj-spend:1", "system"); err != nil {
		t.Fatalf("Spend: %v", err)
	}
	if err := s.Spend(ctx, spendPot, 1500, "draft:proj-spend:1", "system"); err != nil {
		t.Fatalf("Spend twice on one reference: %v", err)
	}
	after, _ := s.Balance(ctx, spendPot)
	if before-after != 1500 {
		t.Errorf("balance moved by %d, want one charge of 1500 for two identical requests", before-after)
	}
	// It appears in the statement as its own kind, so a reader can tell what the
	// project's money went on.
	entries, entriesErr := s.Entries(ctx, spendPot, 50)
	if entriesErr != nil {
		t.Fatalf("Entries: %v", entriesErr)
	}
	var drafts int
	for _, e := range entries {
		if e.Kind == KindDraft {
			drafts++
			if e.Amount != -1500 || e.JobID != "" {
				t.Errorf("draft entry = %+v, want a negative charge with no session", e)
			}
		}
	}
	if drafts != 1 {
		t.Errorf("statement holds %d draft entries, want 1", drafts)
	}
	// A reference is required, and a call that rounded to nothing adds no entry.
	if err := s.Spend(ctx, spendPot, 100, "", "system"); !errors.Is(err, ErrNoRef) {
		t.Errorf("Spend with no reference = %v, want ErrNoRef", err)
	}
	if err := s.Spend(ctx, spendPot, 0, "draft:proj-spend:zero", "system"); err != nil {
		t.Errorf("Spend of nothing = %v, want it to be a no-op", err)
	}
	if got, _ := s.Balance(ctx, spendPot); got != after {
		t.Errorf("a zero spend moved the balance")
	}
}

func TestMemStoreSatisfiesTheContract(t *testing.T) {
	auth, members := testAuthority()
	runStoreContract(t, NewMemStore(auth, members))
}

func TestPGStoreSatisfiesTheContract(t *testing.T) {
	pool := testPool(t)
	defer pool.Close()
	auth, members := testAuthority()
	runStoreContract(t, NewPGStore(pool, auth, members))
}

// TestPGStoreAndMemStoreAgreeOnHolds checks that a hold is a commitment, not a
// spend: it does not move the balance, it moves what may still be committed,
// and it stops a burst of submits from each being admitted against the same
// money. Both stores must agree, because the enqueue gate reads Available and
// the settlement reads Balance.
func TestPGStoreAndMemStoreAgreeOnHolds(t *testing.T) {
	for _, tc := range []struct {
		name string
		make func(t *testing.T) (Store, func())
	}{
		{"mem", func(t *testing.T) (Store, func()) {
			auth, members := testAuthority()
			return NewMemStore(auth, members), func() {}
		}},
		{"postgres", func(t *testing.T) (Store, func()) {
			pool := testPool(t)
			auth, members := testAuthority()
			return NewPGStore(pool, auth, members), pool.Close
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, done := tc.make(t)
			defer done()
			ctx := context.Background()

			if err := s.Topup(ctx, admin, lead.Email, 10*Dollar, ""); err != nil {
				t.Fatalf("Topup: %v", err)
			}
			if err := s.Allocate(ctx, lead, "p1", "Project One", 10*Dollar); err != nil {
				t.Fatalf("Allocate: %v", err)
			}
			writeHold(t, s, Pot("p1"), "job-1", 3*Dollar)

			// The pot still holds ten: nothing has been spent.
			if n, _ := s.Balance(ctx, Pot("p1")); n != 10*Dollar {
				t.Errorf("balance under a hold = %d, want %d — a hold is not a spend", n, 10*Dollar)
			}
			// Only seven may be committed to anything else.
			if n, _ := s.Available(ctx, Pot("p1")); n != 7*Dollar {
				t.Errorf("available under a hold = %d, want %d", n, 7*Dollar)
			}
			// The held money cannot be reclaimed from the session.
			if err := s.Reclaim(ctx, lead, "p1", "Project One", 8*Dollar); !errors.Is(err, ErrInsufficient) {
				t.Errorf("reclaiming into a hold: want ErrInsufficient, got %v", err)
			}

			// Settling releases the hold and charges the real cost. The two
			// balances agree again, which makes a hold temporary.
			writeSettlement(t, s, Pot("p1"), "job-1", 3*Dollar, 2*Dollar)
			bal, _ := s.Balance(ctx, Pot("p1"))
			avail, _ := s.Available(ctx, Pot("p1"))
			if bal != 8*Dollar || avail != 8*Dollar {
				t.Errorf("after settling: balance %d, available %d; want %d and %d", bal, avail, 8*Dollar, 8*Dollar)
			}
		})
	}
}

// TestPGStoreAndMemStorePostPaidEntriesIdempotently checks that a purchased
// top-up and a refund post against a wallet with no principal, because the
// webhook that calls them has none, and that they are idempotent on their
// external reference, because Stripe retries a delivery and a balance that is
// a sum would otherwise double. Both stores must agree: the enqueue gate and
// the account freeze both read a wallet a payment moved.
func TestPGStoreAndMemStorePostPaidEntriesIdempotently(t *testing.T) {
	for _, tc := range []struct {
		name string
		make func(t *testing.T) (Store, func())
	}{
		{"mem", func(t *testing.T) (Store, func()) {
			auth, members := testAuthority()
			return NewMemStore(auth, members), func() {}
		}},
		{"postgres", func(t *testing.T) (Store, func()) {
			pool := testPool(t)
			auth, members := testAuthority()
			return NewPGStore(pool, auth, members), pool.Close
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, done := tc.make(t)
			defer done()
			ctx := context.Background()
			w := Wallet(lead.Email)

			// Invalid input is refused the same way by both stores.
			if err := s.TopupPaid(ctx, "  ", 5*Dollar, "pi_1", "stripe:pi_1"); !errors.Is(err, ErrNoEmail) {
				t.Fatalf("blank email: want ErrNoEmail, got %v", err)
			}
			for _, bad := range []int64{0, -1} {
				if err := s.TopupPaid(ctx, lead.Email, bad, "pi_x", "a"); !errors.Is(err, ErrNotPositive) {
					t.Fatalf("TopupPaid of %d: want ErrNotPositive, got %v", bad, err)
				}
				if err := s.RefundPaid(ctx, lead.Email, bad, "re_x", "a"); !errors.Is(err, ErrNotPositive) {
					t.Fatalf("RefundPaid of %d: want ErrNotPositive, got %v", bad, err)
				}
			}
			if err := s.TopupPaid(ctx, lead.Email, 5*Dollar, "  ", "a"); !errors.Is(err, ErrNoRef) {
				t.Fatalf("blank ref: want ErrNoRef, got %v", err)
			}

			// A purchase credits the wallet, with the payment recorded as the actor.
			if err := s.TopupPaid(ctx, lead.Email, 18*Dollar, "pi_1", "stripe:pi_1"); err != nil {
				t.Fatalf("TopupPaid: %v", err)
			}
			if n, _ := s.Balance(ctx, w); n != 18*Dollar {
				t.Fatalf("after purchase = %d, want %d", n, 18*Dollar)
			}

			// A retried webhook delivers the same reference; the balance moves once.
			if err := s.TopupPaid(ctx, lead.Email, 18*Dollar, "pi_1", "stripe:pi_1"); err != nil {
				t.Fatalf("duplicate TopupPaid: %v", err)
			}
			if n, _ := s.Balance(ctx, w); n != 18*Dollar {
				t.Fatalf("duplicate doubled the balance = %d, want %d", n, 18*Dollar)
			}

			// The entry is findable by its reference, and carries what it credited.
			e, ok, err := s.EntryByExternalRef(ctx, "pi_1")
			if err != nil || !ok {
				t.Fatalf("EntryByExternalRef(pi_1) = %+v, %v, %v; want found", e, ok, err)
			}
			if e.Amount != 18*Dollar || e.Kind != KindTopup || e.Actor != "stripe:pi_1" {
				t.Fatalf("found entry %+v; want +18$ topup by stripe:pi_1", e)
			}
			if _, found, _ := s.EntryByExternalRef(ctx, "nope"); found {
				t.Fatalf("EntryByExternalRef(nope) reported found")
			}

			// A refund reverses it with a negative adjust on its own reference, and
			// refunding twice is a no-op, so a retried dispute cannot refund twice.
			if err := s.RefundPaid(ctx, lead.Email, 18*Dollar, "re_1", "stripe:refund:re_1"); err != nil {
				t.Fatalf("RefundPaid: %v", err)
			}
			if err := s.RefundPaid(ctx, lead.Email, 18*Dollar, "re_1", "stripe:refund:re_1"); err != nil {
				t.Fatalf("duplicate RefundPaid: %v", err)
			}
			if n, _ := s.Balance(ctx, w); n != 0 {
				t.Fatalf("after one refund = %d, want 0 (idempotent)", n)
			}

			// A second, independent purchase and an over-refund each deduplicate on
			// their own reference, so a wallet can be driven negative. That is the
			// debt this leaf records and 022d freezes on.
			if err := s.TopupPaid(ctx, lead.Email, 5*Dollar, "pi_2", "stripe:pi_2"); err != nil {
				t.Fatalf("second TopupPaid: %v", err)
			}
			if err := s.RefundPaid(ctx, lead.Email, 7*Dollar, "re_2", "stripe:refund:re_2"); err != nil {
				t.Fatalf("second RefundPaid: %v", err)
			}
			if n, _ := s.Balance(ctx, w); n != -2*Dollar {
				t.Fatalf("wallet after over-refund = %d, want %d (negative allowed)", n, -2*Dollar)
			}

			// The solvency read is the sum over every holder. Here only this wallet
			// holds anything, and it holds what its balance says: a refund taking
			// it negative correctly counts against outstanding liability.
			if n, _ := s.TotalOutstanding(ctx); n != -2*Dollar {
				t.Fatalf("TotalOutstanding = %d, want %d (the one wallet's balance)", n, -2*Dollar)
			}
		})
	}
}

func TestWalletEmailInvertsWallet(t *testing.T) {
	if got, ok := WalletEmail(Wallet("Person@Latere.ai ")); !ok || got != "person@latere.ai" {
		t.Fatalf("WalletEmail(Wallet(...)) = %q, %v; want the normalized email", got, ok)
	}
	if _, ok := WalletEmail(Pot("p1")); ok {
		t.Fatalf("WalletEmail(Pot) reported a wallet; a pot is not one")
	}
}

// writeHold and writeSettlement drive the real operations, whichever form the
// store exposes them in. They replace a helper that wrote entries directly,
// bypassing the public API, from before the enqueue gate and settlement
// existed.
func writeHold(t *testing.T, s Store, h Holder, job string, amount int64) {
	t.Helper()
	ctx := context.Background()
	switch st := s.(type) {
	case *MemStore:
		if err := st.Hold(ctx, h, job, amount); err != nil {
			t.Fatalf("Hold: %v", err)
		}
	case *PGStore:
		inTx(t, st, func(tx pgx.Tx) error { return st.HoldTx(ctx, tx, h, job, amount) })
	default:
		t.Fatalf("unknown store %T", s)
	}
}

// writeSettlement settles a session, which releases whatever it still holds and
// charges what it cost. held is ignored: the store determines what is
// outstanding, which is the guarantee under test.
func writeSettlement(t *testing.T, s Store, h Holder, job string, _, cost int64) {
	t.Helper()
	settle(t, s, h, job, cost)
}

// adjust posts a correction, which is the only write with no uniqueness
// constraint, so reconciliation stays possible after a session has settled.
func adjust(t *testing.T, s Store, h Holder, amount int64) {
	t.Helper()
	ctx := context.Background()
	// A negative correction is a refund-shaped adjustment; the wrapper exposes
	// it as RefundPaid, keyed on its own reference.
	email, ok := WalletEmail(h)
	if ok {
		if err := s.RefundPaid(ctx, email, amount, "adj-"+string(h), ActorSystem); err != nil {
			t.Fatalf("RefundPaid: %v", err)
		}
		return
	}
	// A pot correction is a spend with no session behind it.
	if err := s.Spend(ctx, h, amount, "adj-"+string(h), ActorSystem); err != nil {
		t.Fatalf("Spend: %v", err)
	}
}

// inTx runs fn inside a committed transaction against the Postgres store.
func inTx(t *testing.T, st *PGStore, fn func(pgx.Tx) error) {
	t.Helper()
	ctx := context.Background()
	tx, err := st.pool().Begin(ctx)
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(tx); err != nil {
		t.Fatalf("in tx: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("commit: %v", err)
	}
}

// creditTestDB is this package's own database. `go test ./...` runs the
// packages in parallel against one server, and a test that drops and recreates
// its schema cannot share one.
const creditTestDB = "replichai_credit_test"

// testPool returns a clean credit test database with the ledger schema applied.
func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	base := os.Getenv("TEST_DATABASE_URL")
	if base == "" {
		t.Skip("set TEST_DATABASE_URL to run the Postgres credit tests")
	}
	ctx := context.Background()
	adminPool, err := pgxpool.New(ctx, base)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	_, _ = adminPool.Exec(ctx, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()`, creditTestDB)
	if _, err := adminPool.Exec(ctx, `DROP DATABASE IF EXISTS `+creditTestDB); err != nil {
		adminPool.Close()
		t.Fatalf("drop db: %v", err)
	}
	if _, err := adminPool.Exec(ctx, `CREATE DATABASE `+creditTestDB); err != nil {
		adminPool.Close()
		t.Fatalf("create db: %v", err)
	}
	adminPool.Close()

	pool, err := pgxpool.New(ctx, swapDBName(t, base, creditTestDB))
	if err != nil {
		t.Fatalf("connect to %s: %v", creditTestDB, err)
	}
	if err := Migrate(ctx, pool); err != nil {
		pool.Close()
		t.Fatalf("credit migrate: %v", err)
	}
	return pool
}

// swapDBName rewrites a Postgres URL's database path to name.
func swapDBName(t *testing.T, raw, name string) string {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("parse TEST_DATABASE_URL: %v", err)
	}
	u.Path = "/" + name
	return u.String()
}

// TestPGStoreReversalLockIsATransactions checks the two things the lock of a
// wallet's reversals has to be behind a pooler that gives each transaction
// another server connection: held by an open transaction, so no other
// statement can land on the connection that holds it, and exclusive until the
// unlock, after which nothing holds it.
func TestPGStoreReversalLockIsATransactions(t *testing.T) {
	pool := testPool(t)
	defer pool.Close()
	ctx := context.Background()
	lock := advisoryLock(pool)

	held := func() []string {
		t.Helper()
		rows, err := pool.Query(ctx, `SELECT a.state FROM pg_locks l JOIN pg_stat_activity a USING (pid)
			WHERE l.locktype = 'advisory' AND l.granted AND a.datname = current_database()`)
		if err != nil {
			t.Fatalf("read the advisory locks: %v", err)
		}
		states, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatalf("read the advisory locks: %v", err)
		}
		return states
	}

	unlock, err := lock(ctx, "wallet")
	if err != nil {
		t.Fatalf("lock: %v", err)
	}
	if got := held(); !slices.Equal(got, []string{"idle in transaction"}) {
		t.Errorf("the lock's connections are %q, want one that is idle in a transaction", got)
	}
	var free bool
	if err := pool.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(hashtextextended('reversal:wallet', 0))`).Scan(&free); err != nil {
		t.Fatalf("try the lock: %v", err)
	}
	if free {
		t.Error("a second lock on the same wallet was granted while the first is held")
	}
	unlock()
	if got := held(); len(got) != 0 {
		t.Errorf("after the unlock the lock's connections are %q, want none", got)
	}
	unlock, err = lock(ctx, "wallet")
	if err != nil {
		t.Fatalf("lock again: %v", err)
	}
	unlock()
}

// TestPGStoreAndMemStoreSettleExactlyOnce checks that settlement is
// exactly-once. This is where that guarantee is tested.
//
// The job store's phase machine already serializes terminal transitions, so a
// double settle cannot be reached through it today, which means a test driving
// cancels concurrently passes whether or not the ledger guards anything. The
// guarantee has to be asserted here, by settling the same session twice
// directly: a partial unique index on the charge makes the second call a no-op
// rather than a second charge and a second release.
func TestPGStoreAndMemStoreSettleExactlyOnce(t *testing.T) {
	for _, tc := range []struct {
		name string
		make func(t *testing.T) (Store, func())
	}{
		{"mem", func(t *testing.T) (Store, func()) {
			auth, members := testAuthority()
			return NewMemStore(auth, members), func() {}
		}},
		{"postgres", func(t *testing.T) (Store, func()) {
			pool := testPool(t)
			auth, members := testAuthority()
			return NewPGStore(pool, auth, members), pool.Close
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, done := tc.make(t)
			defer done()
			ctx := context.Background()

			if err := s.Topup(ctx, admin, lead.Email, 10*Dollar, ""); err != nil {
				t.Fatalf("Topup: %v", err)
			}
			if err := s.Allocate(ctx, lead, "p1", "Project One", 10*Dollar); err != nil {
				t.Fatalf("Allocate: %v", err)
			}
			writeHold(t, s, Pot("p1"), "job-1", 3*Dollar)

			if ok := settle(t, s, Pot("p1"), "job-1", 2*Dollar); !ok {
				t.Fatal("the first settlement reported it had already settled")
			}
			after, _ := s.Balance(ctx, Pot("p1"))
			if after != 8*Dollar {
				t.Fatalf("balance after settling = %d, want %d", after, 8*Dollar)
			}

			// The second settlement is a no-op, and reports so rather than
			// returning an error: a retried terminal write is normal, not a fault.
			if ok := settle(t, s, Pot("p1"), "job-1", 2*Dollar); ok {
				t.Error("the second settlement reported that it settled")
			}
			if n, _ := s.Balance(ctx, Pot("p1")); n != after {
				t.Errorf("balance = %d after settling twice, want %d — the session was charged again", n, after)
			}
			if n, _ := s.Available(ctx, Pot("p1")); n != after {
				t.Errorf("available = %d, want %d — the hold was released twice", n, after)
			}

			// A correction afterwards is still possible: reconciliation posts the
			// difference as an adjustment, which carries no uniqueness constraint
			// so that this remains possible.
			adjust(t, s, Pot("p1"), 1*Dollar)
			if n, _ := s.Balance(ctx, Pot("p1")); n != 7*Dollar {
				t.Errorf("balance after an adjustment = %d, want %d", n, 7*Dollar)
			}
		})
	}
}

// settle calls the store's settlement, whichever form it takes.
func settle(t *testing.T, s Store, h Holder, job string, cost int64) bool {
	t.Helper()
	ctx := context.Background()
	switch st := s.(type) {
	case *MemStore:
		ok, err := st.Settle(ctx, h, job, cost)
		if err != nil {
			t.Fatalf("Settle: %v", err)
		}
		return ok
	case *PGStore:
		var ok bool
		inTx(t, st, func(tx pgx.Tx) error {
			var err error
			ok, err = st.SettleTx(ctx, tx, h, job, cost)
			return err
		})
		return ok
	default:
		t.Fatalf("unknown store %T", s)
		return false
	}
}
