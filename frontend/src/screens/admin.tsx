// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// The platform console: the accounts, each with its tier and balance, and the
// deployment's policy, one setting to a row. A row opens a sheet for that
// setting; its save writes the whole policy with that one part changed.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  getPlatformSettings,
  getSolvency,
  grantAccess,
  type GrantView,
  listGrants,
  type PlatformSettings,
  type PriceList,
  type ModelRates,
  type RateCard,
  refreezeAccount,
  revokeAccess,
  setPlatformSettings,
  topUp,
  unfreezeAccount,
} from '../api'
import { countOf, type I18n } from '../i18n'
import { adminErrLabel } from '../errors'
import { formatUSD, parseUSD, toDollars } from '../money'
import { Ico } from '../icons'
import { followsList, listName, listedKeys } from '../price-list'
import { absoluteTime, relativeTime } from '../when'
import { GlassCheckbox, GlassSelect } from 'latere-ui/react'
import { grantKeys } from '../grant-key'
import { Group, LoadFailed, NumberField, Pill, RowMenu, Seams, SettingRow, Sheet, Tip } from '../ui'
import { CardHead, Empty, Initials, TierPill } from './shared'

// AdminScreen is the console: who may sign in, at what tier, with how much
// headroom, and the platform-wide default they draw from.
export function AdminScreen({ i18n, onCreditsChanged }: { i18n: I18n; onCreditsChanged: () => void }) {
  const { t } = i18n
  const [people, setPeople] = useState<GrantView[] | null>(null)
  const [settings, setSettings] = useState<PlatformSettings | null>(null)
  const [peopleFailed, setPeopleFailed] = useState(false)
  const [settingsFailed, setSettingsFailed] = useState(false)
  const [solvency, setSolvency] = useState<number | null>(null)
  const [err, setErr] = useState('')

  // Which actions are in flight, by key. An action refuses a second click while
  // its own key is here, so a double click sends one request.
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const inflight = useRef(new Set<string>())
  const keys = useMemo(() => grantKeys(), [])

  const loadPeople = useCallback(() => {
    setPeopleFailed(false)
    listGrants()
      .then((g) => setPeople(g ?? []))
      .catch(() => setPeopleFailed(true))
    getSolvency()
      .then((s) => setSolvency(s.outstanding_micro))
      // The figure is left out rather than shown wrong.
      .catch((e) => {
        console.warn('solvency', e)
        setSolvency(null)
      })
  }, [])
  const loadSettings = useCallback(() => {
    setSettingsFailed(false)
    getPlatformSettings()
      .then(setSettings)
      .catch(() => setSettingsFailed(true))
  }, [])
  // The settings are read once, on arrival. An action on a person reloads the
  // people and leaves the settings alone.
  useEffect(() => {
    loadPeople()
    loadSettings()
  }, [loadPeople, loadSettings])

  // Answers with why it was refused, or '' when it went through. A sheet shows
  // that itself; an action from a row shows it at the top of the page.
  const run = async (key: string, fn: () => Promise<unknown>, after: () => void = loadPeople): Promise<string> => {
    if (inflight.current.has(key)) return ''
    inflight.current.add(key)
    setBusy(new Set(inflight.current))
    setErr('')
    try {
      await fn()
      after()
      return ''
    } catch (e) {
      return adminErrLabel(t, e)
    } finally {
      inflight.current.delete(key)
      setBusy(new Set(inflight.current))
    }
  }
  const act = (key: string, fn: () => Promise<unknown>) => void run(key, fn).then(setErr)

  return (
    <div className="screen measured">
      <div className="screen-head">
        <h1 className="screen-title">
          <Seams i18n={i18n} k="navAdmin" />
        </h1>
        <p className="screen-desc">{t('adminIntro')}</p>
      </div>
      {err && (
        <p className="err small" role="alert">
          {err}
        </p>
      )}
      <div className="stack">
        {peopleFailed ? (
          <LoadFailed i18n={i18n} text={t('peopleLoadFailed')} onRetry={loadPeople} />
        ) : (
          <PeopleCard
            i18n={i18n}
            people={people}
            solvency={solvency}
            busy={busy}
            onGrant={(email, tier) => run('grant', () => grantAccess(email, tier))}
            onRevoke={(email) => act('revoke:' + email, () => revokeAccess(email))}
            onTopup={(email, amount) =>
              run('topup:' + email, async () => {
                // One key per grant: a retry of this request reuses it, and the
                // server credits once.
                await topUp(email, amount, keys.keyFor(email, amount))
                keys.settled(email, amount)
                onCreditsChanged()
              })
            }
            onUnfreeze={(email) => act('unfreeze:' + email, () => unfreezeAccount(email))}
            onRefreeze={(email) => act('refreeze:' + email, () => refreezeAccount(email))}
          />
        )}
        {settingsFailed ? (
          <LoadFailed i18n={i18n} text={t('policyLoadFailed')} onRetry={loadSettings} />
        ) : (
          <PlatformPolicy
            i18n={i18n}
            settings={settings}
            busy={busy.has('policy')}
            onSave={(next) => run('policy', async () => setSettings(await setPlatformSettings(next)), () => {})}
          />
        )}
      </div>
    </div>
  )
}

// environmentLabel names an environment for a person: what it holds, not the
// catalog's word for it. One this console does not know yet is shown by its
// name.
function environmentLabel(t: I18n['t'], name: string): string {
  switch (name) {
    case 'base':
      return t('environmentBase')
    case 'science':
      return t('environmentScience')
    case 'gui':
      return t('environmentGui')
    default:
      return name
  }
}

type PolicyPatch = Pick<PlatformSettings, 'start_reserve' | 'overdraft_cap' | 'rates' | 'draft' | 'latere_environments'>
type PolicyPart = 'reserve' | 'floor' | 'draft' | 'environments' | 'prices'

// What is in force, in the shape a save sends. Each sheet changes its own part
// of this. The environments are left out unless they are that part, so a
// console that predates a known environment never narrows the list in force.
const inForce = (s: PlatformSettings): PolicyPatch => ({
  start_reserve: s.start_reserve,
  overdraft_cap: s.overdraft_cap,
  rates: s.rates ?? { models: [] },
  draft: { provider: s.draft?.provider ?? '', base_url: s.draft?.base_url ?? '', model: s.draft?.model ?? '' },
})

// PlatformPolicy shows what this deployment charges and what it will risk. The
// two amounts fail closed in opposite directions: a reserve that vanished would
// start sessions on empty projects; a floor that grew would stop bounding a
// runaway.
function PlatformPolicy({
  i18n,
  settings,
  busy,
  onSave,
}: {
  i18n: I18n
  settings: PlatformSettings | null
  busy: boolean
  onSave: (next: PolicyPatch) => Promise<string>
}) {
  const { t, lang } = i18n
  const [open, setOpen] = useState<PolicyPart | null>(null)
  if (!settings) return <div className="empty">{t('loading')}</div>

  const known = settings.known_latere_environments ?? []
  const environments = settings.latere_environments ?? ['base']
  const draft = settings.draft
  const sheet = { i18n, settings, busy, onSave, onClose: () => setOpen(null) }
  return (
    <>
      <Group title={t('platformPolicy')} note={settings.updated_by ? t('policyUpdatedBy', { who: settings.updated_by }) : undefined}>
        <SettingRow test="policy-reserve" label={t('policyReserve')} value={formatUSD(lang, settings.start_reserve)} onClick={() => setOpen('reserve')} />
        <SettingRow test="policy-floor" label={t('policyFloor')} value={formatUSD(lang, settings.overdraft_cap)} onClick={() => setOpen('floor')} />
        <SettingRow test="policy-draft" label={t('draftProvider')} value={draft?.provider ? draft.model : t('draftOff')} onClick={() => setOpen('draft')} />
        {known.length > 0 && (
          <SettingRow
            test="policy-environments"
            label={t('latereEnvironments')}
            // The row names them; the sheet says what each one holds.
            value={[...new Set(['base', ...environments])].map((n) => environmentLabel(t, n).split(':')[0]).join(', ')}
            onClick={() => setOpen('environments')}
          />
        )}
        <SettingRow test="policy-prices" label={t('priceList')} value={countOf(t, 'modelCount', settings.rates?.models?.length ?? 0)} onClick={() => setOpen('prices')} />
      </Group>
      {(open === 'reserve' || open === 'floor') && <AmountSheet {...sheet} part={open} />}
      {open === 'draft' && <DraftSheet {...sheet} />}
      {open === 'environments' && <EnvironmentsSheet {...sheet} />}
      {open === 'prices' && <PricesSheet {...sheet} />}
    </>
  )
}

type PartSheet = {
  i18n: I18n
  settings: PlatformSettings
  busy: boolean
  onSave: (next: PolicyPatch) => Promise<string>
  onClose: () => void
}

// PolicySheet is one part's sheet. A refused save stays in it, with what was
// typed.
function PolicySheet({
  i18n,
  busy,
  onSave,
  onClose,
  title,
  next,
  width,
  children,
}: Omit<PartSheet, 'settings'> & { title: string; next: PolicyPatch | null; width?: string; children: React.ReactNode }) {
  const { t } = i18n
  const [error, setError] = useState('')
  return (
    <Sheet
      i18n={i18n}
      title={title}
      submit={busy ? t('saving') : t('save')}
      onClose={onClose}
      onSubmit={() => {
        if (!next) return
        setError('')
        void onSave(next).then((why) => (why ? setError(why) : onClose()))
      }}
      ready={!!next}
      busy={busy}
      error={error}
      width={width}
      test="save-policy"
    >
      {children}
    </Sheet>
  )
}

function AmountSheet({ part, settings, ...props }: PartSheet & { part: 'reserve' | 'floor' }) {
  const { t } = props.i18n
  const key = part === 'reserve' ? 'start_reserve' : 'overdraft_cap'
  const label = part === 'reserve' ? t('startReserve') : t('overdraftCap')
  const id = part === 'reserve' ? 'start-reserve' : 'overdraft-cap'
  const [value, setValue] = useState(toDollars(settings[key]))
  const n = parseUSD(value)
  const next = n !== null && n >= 0 && n !== settings[key] ? { ...inForce(settings), [key]: n } : null
  return (
    <PolicySheet {...props} title={label} next={next}>
      <NumberField i18n={props.i18n} id={id} value={value} onChange={setValue} min={0} ariaLabel={label} />
      <p className="muted small">{part === 'reserve' ? t('startReserveHint') : t('overdraftHint')}</p>
    </PolicySheet>
  )
}

// DraftSheet picks which model writes a project's description: a protocol, an
// endpoint and a model id. There is no key field, because a settings row is
// read by every admin and lands in every backup; the key belongs to the
// deployment.
function DraftSheet({ settings, ...props }: PartSheet) {
  const { t } = props.i18n
  const [provider, setProvider] = useState(settings.draft?.provider ?? '')
  const [baseURL, setBaseURL] = useState(settings.draft?.base_url ?? '')
  const [model, setModel] = useState(settings.draft?.model ?? '')
  const current = inForce(settings)
  const draft = { provider: provider.trim(), base_url: baseURL.trim(), model: model.trim() }
  const next = JSON.stringify(draft) !== JSON.stringify(current.draft) ? { ...current, draft } : null
  return (
    <PolicySheet {...props} title={t('draftProvider')} next={next}>
      <GlassSelect
        value={provider}
        options={[
          { value: '', label: t('draftProviderNone') },
          { value: 'anthropic', label: 'Anthropic' },
          { value: 'openai', label: t('draftProviderOpenAI') },
        ]}
        onChange={setProvider}
        ariaLabel={t('draftProvider')}
      />
      <p className="muted small">{t('draftModelHint')}</p>
      {provider !== '' && (
        <label className="sheet-field">
          <span>{t('draftModel')}</span>
          <input className="text" value={model} placeholder={t('draftModelPlaceholder')} onChange={(e) => setModel(e.target.value)} data-test="draft-model" />
          {provider === 'anthropic' && <span className="muted small">{t('draftUsesAgentKey')}</span>}
        </label>
      )}
      {/* Only another vendor needs an address and a key. Anthropic is the one
          this deployment already runs its sessions on. */}
      {provider !== '' && provider !== 'anthropic' && (
        <label className="sheet-field">
          <span>{t('draftBaseURL')}</span>
          <input className="text" value={baseURL} placeholder={t('draftBaseURLPlaceholder')} onChange={(e) => setBaseURL(e.target.value)} data-test="draft-base-url" />
          <span className="muted small">{t('draftNeedsOwnKey')}</span>
        </label>
      )}
    </PolicySheet>
  )
}

// Which of the Latere platform's images a session may name. base cannot be
// turned off: a session that names none runs on it.
function EnvironmentsSheet({ settings, ...props }: PartSheet) {
  const { t } = props.i18n
  const was = settings.latere_environments ?? ['base']
  const [environments, setEnvironments] = useState<string[]>(was)
  const changed = [...environments].sort().join(',') !== [...was].sort().join(',')
  const toggle = (name: string, on: boolean) => setEnvironments((current) => (on ? [...current.filter((n) => n !== name), name] : current.filter((n) => n !== name)))
  return (
    <PolicySheet {...props} title={t('latereEnvironments')} next={changed ? { ...inForce(settings), latere_environments: environments } : null}>
      <div className="policy-checks" data-test="latere-environments">
        {(settings.known_latere_environments ?? []).map((name) => (
          <GlassCheckbox
            key={name}
            value={name === 'base' || environments.includes(name)}
            disabled={name === 'base'}
            onChange={(on) => toggle(name, on)}
            label={environmentLabel(t, name)}
          />
        ))}
      </div>
      <p className="muted small">{t('latereEnvironmentsHint')}</p>
    </PolicySheet>
  )
}

function PricesSheet({ settings, ...props }: PartSheet) {
  const { t } = props.i18n
  const serverCard = settings.rates ?? { models: [] }
  const [rates, setRates] = useState<RateDraft[]>(() => serverCard.models.map((m) => draftOf(m)))
  // Only a card the admin edited is checked and rebuilt, so a row this form
  // would refuse, such as one priced at zero, is no problem until they touch
  // the card.
  const edited = JSON.stringify(rates.map(shownOf)) !== JSON.stringify(serverCard.models.map((m) => shownOf(draftOf(m, -1))))
  const card = edited ? cardOf(rates, t) : { card: serverCard, problem: '' }
  const next = edited && card.card && !card.problem && JSON.stringify(card.card) !== JSON.stringify(serverCard) ? { ...inForce(settings), rates: card.card } : null
  return (
    <PolicySheet {...props} title={t('priceList')} next={next} width="880px">
      <RateCardEditor i18n={props.i18n} rows={rates} onChange={setRates} problem={card.problem} priceList={settings.price_list} />
    </PolicySheet>
  )
}

// The prices a row carries, in the order the card's columns show them. Every one
// is micro-USD per million tokens on the wire and dollars per million in the
// field, the unit vendors quote, so an admin copying a price list types the
// number they read.
const PRICES = ['input', 'output', 'cache_read', 'cache_write_5m', 'cache_write_1h'] as const
type PriceField = (typeof PRICES)[number]

// RateDraft is one row of the price list as the admin is editing it: the model
// id and the prices as typed, beside the row the server sent. A save starts
// from that row, so it changes only what was edited and carries every field
// this form does not show, a provider-qualified ref or a meter's price, through
// untouched.
type RateDraft = { key: number; base: Partial<ModelRates> & Record<string, unknown>; model: string } & Record<PriceField, string>

let draftKey = 0
const draftOf = (m: ModelRates, key = draftKey++): RateDraft => ({
  key,
  base: m,
  model: m.model,
  input: toDollars(m.input),
  output: toDollars(m.output),
  cache_read: toDollars(m.cache_read),
  cache_write_5m: toDollars(m.cache_write_5m),
  cache_write_1h: toDollars(m.cache_write_1h),
})
// shownOf is what a row shows the admin, the part an edit can change.
const shownOf = (r: RateDraft) => [r.model, ...PRICES.map((f) => r[f])]
// A new row is blank, prices included: the console never picks a price for the
// admin, and a row that cannot be saved until it is filled in says so.
const blankDraft = (): RateDraft => ({ key: draftKey++, base: {}, model: '', input: '', output: '', cache_read: '', cache_write_5m: '', cache_write_1h: '' })

// cardOf turns the rows back into the card a save sends, or names the first
// thing that keeps it from being one. The rules are the server's own
// (credit.Card.Validate), checked here so the admin learns which row is wrong
// before they press Save rather than from a refusal after it, plus one the
// server tolerates: a row priced at zero for everything is ignored when a
// session is priced, so it would read as a price and charge as the dearest.
function cardOf(rows: RateDraft[], t: I18n['t']): { card: RateCard | null; problem: string } {
  if (rows.length === 0) return { card: null, problem: t('rateEmpty') }
  const seen = new Set<string>()
  const models: ModelRates[] = []
  for (const r of rows) {
    const model = r.model.trim()
    if (!model) return { card: null, problem: t('rateNoModel') }
    if (seen.has(model)) return { card: null, problem: t('rateTwice', { model }) }
    seen.add(model)
    const prices = PRICES.map((f) => parseUSD(r[f]))
    if (prices.some((p) => p === null || p < 0)) return { card: null, problem: t('ratePrice', { model }) }
    if (prices.every((p) => p === 0) && !r.base.free && !r.base.cache_write && !(Array.isArray(r.base.extra) && r.base.extra.length)) {
      return { card: null, problem: t('rateAllZero', { model }) }
    }
    const next: Record<string, unknown> = { ...r.base, model }
    // A rename carries the row's ref with it, keeping its provider: the ref is
    // what pricing matches, and one left behind would price the row under its
    // old name.
    const ref = r.base.model_ref
    if (ref && typeof ref === 'object') next.model_ref = { ...ref, id: model }
    PRICES.forEach((f, i) => {
      next[f] = prices[i]
    })
    models.push(next as ModelRates)
  }
  return { card: { models }, problem: '' }
}

// RateCardEditor is the price list as a table edited in place: a row per
// model, its five prices, and controls to remove a row or add one. A model id
// with no row is charged the card's dearest rates.
//
// When the server follows a price list, it rewrites the rows the list prices
// every hour, so those rows are shown first as read-only text and the admin's
// own rows follow as fields. The grouping is display only; Save sends the rows
// in the order the server holds them.
function RateCardEditor({
  i18n,
  rows,
  onChange,
  problem,
  priceList,
}: {
  i18n: I18n
  rows: RateDraft[]
  onChange: (next: RateDraft[]) => void
  problem: string
  priceList?: PriceList
}) {
  const { t, lang } = i18n
  const added = useRef<number | null>(null)
  const grid = useRef<HTMLDivElement | null>(null)
  // The new row's model id takes the cursor, since naming the model is the
  // first thing a new row needs.
  useEffect(() => {
    if (added.current === null) return
    grid.current?.querySelector<HTMLInputElement>(`[data-key="${added.current}"] input[data-field="model"]`)?.focus()
    added.current = null
  }, [rows])
  const set = (key: number, field: 'model' | PriceField, value: string) => onChange(rows.map((r) => (r.key === key ? { ...r, [field]: value } : r)))
  const label: Record<PriceField, string> = {
    input: t('rateInput'),
    output: t('rateOutput'),
    cache_read: t('rateCacheRead'),
    cache_write_5m: t('rateCacheWrite5m'),
    cache_write_1h: t('rateCacheWrite1h'),
  }
  const listed = listedKeys(priceList)
  const theirs = rows.filter((r) => followsList(r.base, listed))
  const own = theirs.length > 0 ? rows.filter((r) => !followsList(r.base, listed)) : rows
  const list = listName(priceList?.url)
  return (
    <div className="stack" style={{ gap: 8 }}>
      <span className="muted small">{t('rateCardHint')}</span>
      {priceList && !priceList.applied_at && (
        <span className="muted small" data-test="rate-list-pending">
          {t('rateListPending', { list })}
        </span>
      )}
      <div className="rate-card" ref={grid}>
        <div className="rate-row rate-head" aria-hidden="true">
          <span>{t('rateModel')}</span>
          {PRICES.map((f) => (
            <span key={f}>{label[f]}</span>
          ))}
          <span />
        </div>
        {theirs.length > 0 && (
          <>
            <div className="rate-group" data-test="rate-group-list">
              <span className="rate-group-name">{t('rateFromList', { list })}</span>
              <span className="rate-group-note" data-tip={absoluteTime(lang, priceList?.applied_at)} data-test="rate-list-applied">
                {t('rateFromListNote', { list, when: relativeTime(t, lang, priceList?.applied_at) })}
              </span>
            </div>
            {theirs.map((r) => (
              <div className="rate-row rate-listed" key={r.key} data-key={r.key} data-test="rate-row" data-source="list">
                <span className="rate-cell rate-model">
                  <span className="rate-label">{t('rateModel')}</span>
                  <span className="rate-value mono">{r.model}</span>
                </span>
                {PRICES.map((f) => (
                  <span className="rate-cell" key={f}>
                    <span className="rate-label">{label[f]}</span>
                    <span className="rate-value tabular">{r[f]}</span>
                  </span>
                ))}
                <span />
              </div>
            ))}
            {own.length > 0 && (
              <div className="rate-group" data-test="rate-group-own">
                <span className="rate-group-name">{t('rateOwn')}</span>
                <span className="rate-group-note">{t('rateOwnNote', { list })}</span>
              </div>
            )}
          </>
        )}
        {own.map((r) => (
          <div className="rate-row" key={r.key} data-key={r.key} data-test="rate-row" data-source="admin">
            <label className="rate-cell rate-model">
              <span className="rate-label">{t('rateModel')}</span>
              <input
                className="text mono"
                data-field="model"
                value={r.model}
                placeholder={t('rateModelPlaceholder')}
                spellCheck={false}
                onChange={(e) => set(r.key, 'model', e.target.value)}
              />
            </label>
            {PRICES.map((f) => (
              <label className="rate-cell" key={f}>
                <span className="rate-label">{label[f]}</span>
                <input
                  className="text tabular"
                  data-field={f}
                  inputMode="decimal"
                  value={r[f]}
                  placeholder="0.00"
                  aria-label={`${r.model || t('rateModel')}: ${label[f]}`}
                  onChange={(e) => set(r.key, f, e.target.value)}
                />
              </label>
            ))}
            <button
              type="button"
              className="icon-btn danger rate-remove"
              data-test="rate-remove"
              disabled={rows.length === 1}
              aria-label={t('rateRemove', { model: r.model || t('rateModel') })}
              data-tip={t('rateRemove', { model: r.model || t('rateModel') })}
              onClick={() => onChange(rows.filter((x) => x.key !== r.key))}
            >
              <Ico name="trash" size={14} />
            </button>
          </div>
        ))}
      </div>
      <div className="rate-foot">
        <button
          type="button"
          className="btn ghost sm"
          data-test="rate-add"
          onClick={() => {
            const row = blankDraft()
            added.current = row.key
            onChange([...rows, row])
          }}
        >
          <Ico name="plus" size={13} /> {t('rateAdd')}
        </button>
        {problem && (
          <span className="err small" role="status" data-test="rate-error">
            {problem}
          </span>
        )}
      </div>
    </div>
  )
}

// PeopleCard is the user list: who has signed in, at what tier, with what
// headroom. Everything here is seeded by email. Nobody needs to have signed in
// first, and a grant binds to them when they do.
function PeopleCard({
  i18n,
  people,
  solvency,
  busy,
  onGrant,
  onRevoke,
  onTopup,
  onUnfreeze,
  onRefreeze,
}: {
  i18n: I18n
  people: GrantView[] | null
  solvency: number | null
  busy: ReadonlySet<string>
  onGrant: (email: string, tier: 'user' | 'admin') => Promise<string>
  onRevoke: (email: string) => void
  onTopup: (email: string, amount: number) => Promise<string>
  onUnfreeze: (email: string) => void
  onRefreeze: (email: string) => void
}) {
  const { t, lang } = i18n
  const [granting, setGranting] = useState(false)
  // Show only the accounts that owe, which are the debts an operator acts on.
  const [owingOnly, setOwingOnly] = useState(false)
  // Which row's top-up is open in the app's own dialog.
  const [topping, setTopping] = useState<GrantView | null>(null)
  // Which row's revoke is waiting on a confirmation.
  const [revoking, setRevoking] = useState<GrantView | null>(null)

  const shown = people && owingOnly ? people.filter((p) => p.wallet < 0) : people

  return (
    <div className="card">
      <CardHead label={t('people')} icon="users" tone="var(--brand)">
        <div className="head-actions">
          <button type="button" className={'btn ghost sm' + (owingOnly ? ' active' : '')} aria-pressed={owingOnly} onClick={() => setOwingOnly((v) => !v)}>
            {t('onlyOwing')}
          </button>
          <button type="button" className="btn sm" data-test="give-access" onClick={() => setGranting(true)}>
            <Ico name="userPlus" size={13} /> {t('giveAccessStart')}
          </button>
        </div>
      </CardHead>
      {shown === null ? (
        <div className="empty">{t('loading')}</div>
      ) : shown.length === 0 ? (
        <Empty icon="userPlus" text={owingOnly ? t('noOwing') : t('noGrants')} />
      ) : (
        shown.map((p) => (
          <div key={p.email} className="member-row">
            <Initials email={p.email} />
            <span className="member-email">{p.email}</span>
            <TierPill i18n={i18n} tier={p.tier} />
            {!p.bound && (
              <Pill tone="warn" icon="clock">
                {t('pending')}
              </Pill>
            )}
            {p.frozen && (
              <Pill tone="err" icon="alert">
                {t('frozen')}
              </Pill>
            )}
            <Tip text={t('walletOf', { email: p.email })}>
              <span className="muted small tabular member-wallet">{formatUSD(lang, p.wallet)}</span>
            </Tip>
            <RowMenu
              label={t('moreActions', { name: p.email })}
              test="person-menu"
              items={[
                { label: t('topupStart'), icon: 'wallet', onSelect: () => setTopping(p), disabled: busy.has('topup:' + p.email), test: 'add-credits' },
                ...(p.wallet < 0
                  ? [
                      p.frozen
                        ? { label: t('unfreeze'), hint: t('unfreezeTitle'), icon: 'check' as const, onSelect: () => onUnfreeze(p.email), disabled: busy.has('unfreeze:' + p.email), test: 'unfreeze' }
                        : { label: t('refreeze'), hint: t('refreezeTitle'), icon: 'alert' as const, onSelect: () => onRefreeze(p.email), disabled: busy.has('refreeze:' + p.email), test: 'refreeze' },
                    ]
                  : []),
                { label: t('revokeStart'), icon: 'x', onSelect: () => setRevoking(p), disabled: busy.has('revoke:' + p.email), danger: true, test: 'revoke' },
              ]}
            />
          </div>
        ))
      )}
      {solvency !== null && (
        <div className="usage-line admin-solvency" data-tip={t('solvencyTitle')}>
          {t('solvency')}
          <span className="v tabular">{formatUSD(lang, solvency)}</span>
        </div>
      )}
      {granting && <GrantSheet i18n={i18n} busy={busy.has('grant')} onGrant={onGrant} onClose={() => setGranting(false)} />}
      {revoking && (
        <Sheet
          i18n={i18n}
          title={t('adminRevokeTitle')}
          submit={t('revoke')}
          danger
          onClose={() => setRevoking(null)}
          onSubmit={() => {
            onRevoke(revoking.email)
            setRevoking(null)
          }}
          test="revoke-confirm"
        >
          <p className="muted">{t('adminRevokeBody', { email: revoking.email })}</p>
        </Sheet>
      )}
      {topping && <TopUpSheet i18n={i18n} email={topping.email} busy={busy.has('topup:' + topping.email)} onTopup={onTopup} onClose={() => setTopping(null)} />}
    </div>
  )
}

// TopUpSheet asks how many dollars to add. A refusal stays in it, with the
// amount.
function TopUpSheet({
  i18n,
  email,
  busy,
  onTopup,
  onClose,
}: {
  i18n: I18n
  email: string
  busy: boolean
  onTopup: (email: string, amount: number) => Promise<string>
  onClose: () => void
}) {
  const { t } = i18n
  const [draft, setDraft] = useState('10')
  const [error, setError] = useState('')
  const amount = parseUSD(draft)
  return (
    <Sheet
      i18n={i18n}
      title={t('topup')}
      submit={busy ? t('saving') : t('topup')}
      onClose={onClose}
      onSubmit={() => {
        if (amount === null) return
        setError('')
        void onTopup(email, amount).then((why) => (why ? setError(why) : onClose()))
      }}
      ready={amount !== null && amount >= 0}
      busy={busy}
      error={error}
      test="topup-confirm"
    >
      <p className="muted small">{t('topupPrompt', { email })}</p>
      <NumberField i18n={i18n} value={draft} onChange={setDraft} ariaLabel={t('topup')} />
    </Sheet>
  )
}

function GrantSheet({
  i18n,
  busy,
  onGrant,
  onClose,
}: {
  i18n: I18n
  busy: boolean
  onGrant: (email: string, tier: 'user' | 'admin') => Promise<string>
  onClose: () => void
}) {
  const { t } = i18n
  const [email, setEmail] = useState('')
  const [tier, setTier] = useState<'user' | 'admin'>('user')
  const [error, setError] = useState('')
  return (
    <Sheet
      i18n={i18n}
      title={t('giveAccessTitle')}
      submit={t('giveAccess')}
      onClose={onClose}
      onSubmit={() => {
        setError('')
        void onGrant(email.trim(), tier).then((why) => (why ? setError(why) : onClose()))
      }}
      ready={!!email.trim()}
      busy={busy}
      error={error}
      test="grant-confirm"
    >
      <label className="sheet-field">
        <span>{t('inviteEmailLabel')}</span>
        <input className="text" type="email" data-test="grant-email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('inviteEmail')} spellCheck={false} />
      </label>
      <GlassSelect
        value={tier}
        onChange={(v) => setTier(v === 'admin' ? 'admin' : 'user')}
        ariaLabel={t('access')}
        options={[
          { value: 'user', label: t('tierUser') },
          { value: 'admin', label: t('tierAdmin') },
        ]}
      />
      <p className="muted small">{t('grantHint')}</p>
    </Sheet>
  )
}
