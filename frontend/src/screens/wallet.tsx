// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// Money on screen: the wallet pill in the top bar, the top-up dialog, the
// wallet screen with its statement, and the card that moves credits between a
// person's wallet and a project's pot.

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  allocateCredits,
  type Credits,
  errCode,
  getWallet,
  type LedgerEntry,
  type Me,
  type ProjectCredits,
  reclaimCredits,
  startCheckout,
  type Wallet,
} from '../api'
import { type I18n } from '../i18n'
import { dateOnly } from '../locale'
import { checkoutErrLabel, creditMoveErrLabel } from '../errors'
import { creditedMicro, formatUSD, MICRO, parseUSD } from '../money'
import { Ico } from '../icons'
import { GlassModal, GlassSegmented } from 'latere-ui/react'
import { Group, NumberField, Seams, SettingRow, Sheet, Tip } from '../ui'
import { ledgerLabel } from '../ledger'

// WalletPill shows what this person has to spend, next to the button that
// starts spending it.
//
// A new account and one that has spent down read differently. Most people first
// see this pill at zero, and it has to say they have none yet and how to get
// some, rather than implying they lost something.
export function WalletPill({ i18n, credits, onTopUp }: { i18n: I18n; credits?: Credits; onTopUp?: () => void }) {
  const { t } = i18n
  if (!credits) return null
  const empty = credits.wallet <= 0
  // Not enough left to open one more session is a warning; nothing at all is an
  // error; the rest is just a number.
  const state = empty ? ' out' : credits.wallet < credits.start_reserve ? ' low' : ''
  const inner = (
    <>
      <Ico name={empty ? 'alert' : 'wallet'} size={12} />
      {empty ? t('walletEmpty') : formatUSD(i18n.lang, credits.wallet)}
    </>
  )
  return (
    <Tip text={onTopUp ? t('topUp') : empty ? t('walletEmptyTitle') : t('walletTitle', { reserve: formatUSD(i18n.lang, credits.start_reserve) })}>
      {onTopUp ? (
        // The balance is the way to buy more: click it to top up. A button rather
        // than a span, with the pill's own look kept; only the font, which a
        // button does not inherit, needs restoring.
        <button type="button" className={'quota-pill' + state} style={{ font: 'inherit', cursor: 'pointer' }} onClick={onTopUp} aria-label={t('topUp')}>
          {inner}
        </button>
      ) : (
        <span className={'quota-pill' + state}>{inner}</span>
      )}
    </Tip>
  )
}

// pctText renders basis points as a percentage a person reads: 500 → "5",
// 290 → "2.9". No trailing ".0", because a whole percent needs no decimal.
function pctText(bps: number): string {
  return String(Math.round((bps / 100) * 10) / 10)
}

// The preset top-up amounts, in whole dollars. A person picks one or types
// their own.
const TOPUP_PRESETS = [10, 25, 50, 100]

// TopUpModal buys credits. It shows what you pay, the fee, and the credits you
// get before sending you to the processor. The webhook, not the return from
// that page, credits the wallet; this only opens the payment, and the wallet
// screen re-reads the balance when the person comes back.
export function TopUpModal({ i18n, onClose }: { i18n: I18n; onClose: () => void }) {
  const { t } = i18n
  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [choice, setChoice] = useState<number | 'other'>(25 * MICRO)
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  // The quote is the wallet's fee schedule. Pay waits for it, because the fee
  // and the minimum are what the person agrees to when they pay.
  const loadWallet = useCallback(() => {
    setErr('')
    getWallet()
      .then(setWallet)
      .catch(() => setErr(t('topUpQuoteFailed')))
  }, [t])
  useEffect(() => {
    loadWallet()
  }, [loadWallet])

  // Coming back from the payment page with the browser's Back button restores
  // this page as it was left, with the button still saying it is redirecting.
  // A restored page is made ready to pay again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setBusy(false)
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  const min = wallet?.min_topup_micro ?? 0
  const raw = choice === 'other' ? parseUSD(custom) : choice
  // The amount charged, snapped to whole cents. The fee and the credit are both
  // computed from it, so the three add up on screen.
  const gross = raw !== null ? Math.floor(raw / 10_000) * 10_000 : 0
  const belowMin = choice === 'other' && raw !== null && raw > 0 && gross < min
  const valid = wallet !== null && gross > 0 && gross >= min
  const credited = valid && wallet ? creditedMicro(gross, wallet.spread_bps, wallet.spread_fixed_micro) : null

  const go = async () => {
    if (!valid || busy) return
    setBusy(true)
    setErr('')
    try {
      const { url } = await startCheckout(gross)
      window.location.href = url
    } catch (e) {
      setErr(checkoutErrLabel(t, e))
      setBusy(false)
    }
  }

  return (
    <GlassModal
      open
      title={t('topUpTitle')}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            {t('cancel')}
          </button>
          <button className="btn" disabled={!valid || busy} onClick={go}>
            <Ico name="lock" size={13} /> {busy ? t('topUpRedirecting') : valid ? t('topUpPayCta', { total: formatUSD(i18n.lang, gross) }) : t('topUpContinue')}
          </button>
        </>
      }
    >
      <p className="muted small" style={{ margin: '0 0 12px', lineHeight: 1.6 }}>
        {t('topUpChoose')}
      </p>
      <div className="topup-presets">
        {TOPUP_PRESETS.map((d) => {
          const p = d * MICRO
          return (
            <button key={d} type="button" className={'topup-preset' + (choice === p ? ' on' : '')} aria-pressed={choice === p} onClick={() => setChoice(p)}>
              {formatUSD(i18n.lang, p)}
            </button>
          )
        })}
        <button type="button" className={'topup-preset' + (choice === 'other' ? ' on' : '')} aria-pressed={choice === 'other'} onClick={() => setChoice('other')}>
          {t('topUpOther')}
        </button>
      </div>
      {choice === 'other' && (
        <div className="field-row" style={{ marginTop: 10 }}>
          <NumberField i18n={i18n} value={custom} onChange={setCustom} min={0} ariaLabel={t('topUpAmount')} autoFocus />
          <span className="muted small">{t('topUpMinHint', { min: formatUSD(i18n.lang, min) })}</span>
        </div>
      )}
      {credited !== null && wallet && (
        <div className="usage-rows" style={{ marginTop: 14 }} data-test="topup-quote">
          <div className="usage-line">
            {t('topUpPay')}
            <span className="v tabular">{formatUSD(i18n.lang, gross)}</span>
          </div>
          <div className="usage-line" data-tip={t('topUpFeeWhy')}>
            {t('topUpFee', { pct: pctText(wallet.spread_bps), fixed: formatUSD(i18n.lang, wallet.spread_fixed_micro) })}
            <span className="v tabular">−{formatUSD(i18n.lang, gross - credited)}</span>
          </div>
          <div className="usage-line" style={{ fontWeight: 600 }}>
            {t('topUpGet')}
            <span className="v tabular">{formatUSD(i18n.lang, credited)}</span>
          </div>
        </div>
      )}
      {belowMin && (
        <span className="err small" style={{ marginTop: 8, display: 'inline-block' }}>
          {t('topUpMin', { min: formatUSD(i18n.lang, min) })}
        </span>
      )}
      {err && (
        <span className="err small">
          <Ico name="alert" size={13} /> {err}
          {wallet === null && (
            <>
              {' '}
              <button type="button" className="btn ghost sm" onClick={loadWallet}>
                {t('retry')}
              </button>
            </>
          )}
        </span>
      )}
      <p className="muted small" style={{ margin: '14px 0 0', lineHeight: 1.6 }}>
        {t('topUpSecure')}
      </p>
    </GlassModal>
  )
}

// How often and how many times the balance is re-read after a return: 30 reads, 2 seconds apart.
const CHECKOUT_POLL_MS = 2000
const CHECKOUT_POLLS = 30

// WalletScreen is the person's own money: the statement, a way to buy more, and
// the landing the processor returns to. On a return marked ?checkout=success the
// balance may lag the webhook, so it re-reads /me for up to a minute and the
// bought credits appear on their own.
export function WalletScreen({ i18n, me, refreshMe, onTopUp }: { i18n: I18n; me: Me; refreshMe: () => void; onTopUp: () => void }) {
  const { t } = i18n
  const returned = new URLSearchParams(window.location.search).get('checkout') === 'success'
  // After a return the balance is re-read until it rises, for up to a minute: the
  // payment processor confirms in its own time. If the minute passes with no
  // change, the page says so rather than going quiet.
  const [wait, setWait] = useState<'waiting' | 'gaveUp' | 'done'>(returned ? 'waiting' : 'done')
  const balanceNow = me.credits?.wallet ?? 0
  const latest = useRef(balanceNow)
  const started = useRef(balanceNow)
  useEffect(() => {
    latest.current = balanceNow
    if (wait === 'waiting' && balanceNow > started.current) setWait('done')
  }, [balanceNow, wait])

  useEffect(() => {
    if (!returned) return
    let n = 0
    const id = setInterval(() => {
      if (latest.current > started.current) {
        clearInterval(id)
        return
      }
      refreshMe()
      if (++n >= CHECKOUT_POLLS) {
        clearInterval(id)
        setWait((w) => (w === 'waiting' ? 'gaveUp' : w))
      }
    }, CHECKOUT_POLL_MS)
    return () => clearInterval(id)
  }, [returned, refreshMe])

  const credits = me.credits
  const balance = credits ? credits.wallet : 0
  return (
    <div className="screen measured">
      <div className="screen-head">
        <h1 className="screen-title">
          <Seams i18n={i18n} k="walletHeading" />
        </h1>
        <p className="screen-desc">{t('walletDesc')}</p>
      </div>
      <div className="stack">
        <div className="card card-pad">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
            <div>
              <div className="eyebrow eyebrow-ico">
                <Ico name="wallet" size={12} /> {t('creditsBalance')}
              </div>
              <div className="tabular" style={{ fontSize: 34, fontWeight: 600, lineHeight: 1.15, marginTop: 6 }}>{formatUSD(i18n.lang, balance)}</div>
            </div>
            <button className="btn lg" onClick={onTopUp}>
              <Ico name="wallet" size={15} w={2} /> {t('topUp')}
            </button>
          </div>
          {wait === 'waiting' && (
            <p className="muted small" style={{ margin: '12px 0 0' }}>
              {t('topUpProcessing')}
            </p>
          )}
          {wait === 'gaveUp' && (
            <p className="muted small" style={{ margin: '12px 0 0' }} data-test="topup-late">
              {t('topUpStillProcessing')}
            </p>
          )}
        </div>
        {credits && <WalletActivity i18n={i18n} balance={balance} />}
      </div>
    </div>
  )
}

// WalletActivity is the wallet's history, shown rather than hidden behind a
// toggle: the place a person reads their own balance is where they read where
// it came from. It stays light however long the history grows, because the
// server returns only its most recent entries.
function WalletActivity({ i18n, balance }: { i18n: I18n; balance: number }) {
  const { t } = i18n
  const [entries, setEntries] = useState<LedgerEntry[] | null>(null)
  // Re-read when the balance changes: a list still showing the pre-move entries
  // would contradict the total it is supposed to explain.
  useEffect(() => {
    let live = true
    getWallet()
      .then((w) => live && setEntries(w.entries))
      .catch(() => live && setEntries([]))
    return () => {
      live = false
    }
  }, [balance])

  return (
    <div className="card card-pad stack">
      <span className="eyebrow eyebrow-ico">
        <Ico name="clock" size={12} /> {t('walletActivity')}
      </span>
      {entries === null ? (
        <div className="muted small">{t('loading')}</div>
      ) : entries.length === 0 ? (
        <div className="muted small">{t('statementEmpty')}</div>
      ) : (
        <>
          {/* No scroll region inside the page's own scroll: the server caps
              what it returns, so the list has an end and the page can hold it. */}
          <div className="usage-rows statement">
            {entries.map((e) => {
              const label = ledgerLabel(t, e)
              return (
                <div className="usage-line ledger" key={e.id}>
                  <span className="muted small">
                    {label.kind === 'plain' ? (
                      label.text
                    ) : (
                      <>
                        {label.prefix}{' '}
                        {label.href ? (
                          <a className="link" href={label.href}>
                            {label.name}
                          </a>
                        ) : (
                          <span style={{ color: 'var(--fg-2)' }}>{label.name}</span>
                        )}
                      </>
                    )}
                  </span>
                  <span className="muted small ledger-when">{dateOnly(i18n.lang, e.created_at)}</span>
                  <span className="v">
                    <span className={e.amount < 0 ? 'err' : ''}>{formatUSD(i18n.lang, e.amount)}</span>
                  </span>
                </div>
              )
            })}
          </div>
          {entries.length >= 200 && (
            <p className="muted small" style={{ margin: 0 }}>
              {t('walletActivityCapped')}
            </p>
          )}
        </>
      )}
    </div>
  )
}

// ProjectCreditsRow is what the project can spend, as one setting. The row
// opens the sheet that moves credits in from the wallet, or back out of the
// project by somebody who may.
export function ProjectCreditsRow({
  i18n,
  projectID,
  credits,
  open,
  onOpen,
  onMoved,
  onTopUp,
}: {
  i18n: I18n
  projectID: string
  credits: ProjectCredits
  open: boolean
  onOpen: (open: boolean) => void
  onMoved: () => void
  onTopUp: () => void
}) {
  const { t } = i18n
  const [back, setBack] = useState(false)
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  // Whether the last refusal was a short wallet on an allocate, which is the
  // one an in-place top-up fixes. A reclaim held by a running session is not.
  const [offerTopUp, setOfferTopUp] = useState(false)

  const parsed = parseUSD(amount)
  const valid = parsed !== null && parsed > 0
  const short = credits.available < credits.start_reserve
  // What running sessions are holding: the gap between the pot's balance and
  // what is free to commit.
  const held = credits.balance - credits.available
  const money = (n: number) => formatUSD(i18n.lang, n)

  const close = () => {
    onOpen(false)
    setAmount('')
    setErr('')
    setOfferTopUp(false)
    setBack(false)
  }

  const move = async () => {
    if (!valid || busy) return
    setBusy(true)
    setErr('')
    setOfferTopUp(false)
    try {
      await (back ? reclaimCredits(projectID, parsed) : allocateCredits(projectID, parsed))
      close()
      onMoved()
    } catch (e) {
      setErr(creditMoveErrLabel(t, e, back))
      setOfferTopUp(!back && errCode(e) === 'no_credits')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Group>
        <SettingRow
          test="credits-row"
          label={t('projectCredits')}
          hint={short ? undefined : t('creditsEnough', { reserve: money(credits.start_reserve) })}
          value={
            <>
              <span>{money(credits.balance)}</span>
              {held > 0 && <span className="muted">{t('creditsFree', { amount: money(credits.available) })}</span>}
            </>
          }
          onClick={() => onOpen(true)}
        />
      </Group>
      {open && (
        <Sheet
          i18n={i18n}
          title={t('projectCredits')}
          submit={back ? t('creditsReclaim') : t('creditsAllocate')}
          onSubmit={move}
          onClose={close}
          ready={valid}
          busy={busy}
          test="credits-confirm"
          error={err}
        >
          <div className="usage-rows">
            <div className="usage-line">
              {t('creditsBalance')}
              <span className="v tabular">{money(credits.balance)}</span>
            </div>
            {/* The available row appears only when a running session holds some
                of the balance; otherwise it would repeat the balance. data-tip
                rather than a <Tip> wrapper, which would collapse the block row
                to its content. */}
            {held > 0 && (
              <div className="usage-line" data-tip={t('creditsAvailableTitle')}>
                {t('creditsAvailable')}
                <span className="v tabular">{money(credits.available)}</span>
              </div>
            )}
          </div>
          {credits.may_reclaim && (
            <GlassSegmented
              value={back ? 'back' : 'in'}
              ariaLabel={t('creditsDirection')}
              options={[
                { value: 'in', label: t('creditsAllocate') },
                { value: 'back', label: t('creditsReclaim') },
              ]}
              onChange={(v) => {
                setBack(v === 'back')
                setErr('')
                setOfferTopUp(false)
              }}
            />
          )}
          <div className="field">
            {t('creditsAmount')}
            <NumberField i18n={i18n} value={amount} onChange={setAmount} min={0} ariaLabel={t('creditsAmount')} width={160} />
          </div>
          {offerTopUp && (
            <button
              type="button"
              className="btn ghost sm"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => {
                close()
                onTopUp()
              }}
            >
              <Ico name="wallet" size={13} /> {t('topUpWallet')}
            </button>
          )}
        </Sheet>
      )}
    </>
  )
}
