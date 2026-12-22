// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings: one screen with a sub-tab per real path. Account is what you are
// on the platform, Profile is what you publish as, one row per field. The
// fields are shared with the publish wizard and live in shared.tsx.

import { useCallback, useEffect, useState } from 'react'
import { getProfile, type Me, type Profile, saveProfile } from '../api'
import { type I18n } from '../i18n'
import { profileSaveErrText } from '../errors'
import { Ico } from '../icons'
import { type Navigate, type SettingsTab } from '../routes'
import { GlassSwitch } from 'latere-ui/react'
import { Group, LoadFailed, Seams, SettingRow, Sheet } from '../ui'
import { useTheme } from '../theme'
import { Avatar, profileFields, type TextField, ThemeSwitcher, TierPill } from './shared'

// SettingsScreen shows the Account and Profile sub-tabs, each a real path.
// Switching a tab navigates, so Back returns to the previous tab and a link
// opens on the tab it names.
export function SettingsScreen({
  i18n,
  me,
  theme,
  tab,
  navigate,
}: {
  i18n: I18n
  me: Me
  theme: ReturnType<typeof useTheme>
  tab?: SettingsTab
  navigate: Navigate
}) {
  const { t } = i18n
  const cur: SettingsTab = tab ?? 'account'
  const tabs: { k: SettingsTab; label: string }[] = [
    { k: 'account', label: t('settingsAccount') },
    { k: 'profile', label: t('settingsProfile') },
  ]
  return (
    <div className="screen measured form">
      <div className="screen-head">
        <h1 className="screen-title">
          <Seams i18n={i18n} k="settings" />
        </h1>
      </div>
      <div className="detail-tabs" style={{ marginBottom: 18 }}>
        {tabs.map((tb) => (
          <button key={tb.k} className={'tab' + (cur === tb.k ? ' on' : '')} onClick={() => navigate({ name: 'settings', tab: tb.k })}>
            {tb.label}
          </button>
        ))}
      </div>
      <div className="stack">
        {cur === 'account' && <AccountCard i18n={i18n} me={me} theme={theme} />}
        {cur === 'profile' && <ProfileCard i18n={i18n} />}
      </div>
    </div>
  )
}

// AccountCard is identity, access, appearance, and sign-out: what you are on
// the platform, kept apart from what you publish as on the Profile tab.
function AccountCard({ i18n, me, theme }: { i18n: I18n; me: Me; theme: ReturnType<typeof useTheme> }) {
  const { t } = i18n
  return (
    <>
      <div className="profile-head">
        <Avatar me={me} size={44} />
        <div className="profile-id">
          <div className="profile-name">{me.name ?? me.email}</div>
          {me.name && <div className="profile-email">{me.email}</div>}
        </div>
      </div>
      <Group>
        <SettingRow label={t('access')} value={<TierPill i18n={i18n} tier={me.tier} />} />
        <SettingRow label={t('theme')} value={<ThemeSwitcher i18n={i18n} theme={theme} />} />
      </Group>
      <a className="btn ghost" href="/logout" style={{ alignSelf: 'flex-start' }}>
        <Ico name="logOut" size={13} /> {t('signOut')}
      </a>
    </>
  )
}

// ProfileCard is the researcher identity a sign-off is published under. It is a
// default, not the record: a published project reports the snapshot taken when
// it was signed, so editing here changes nothing already public.
function ProfileCard({ i18n }: { i18n: I18n }) {
  const { t } = i18n
  const [p, setP] = useState<Profile | null>(null)
  // A profile that did not arrive is not an empty one: saving over it would
  // send blanks, so nothing is offered until it is read.
  const [failed, setFailed] = useState(false)
  const [editing, setEditing] = useState<TextField | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(() => {
    setFailed(false)
    getProfile()
      .then((got) => setP(got ?? {}))
      .catch(() => setFailed(true))
  }, [])
  useEffect(load, [load])

  // Sends the whole profile with one change in it, and says why if refused.
  const save = async (change: Partial<Profile>): Promise<boolean> => {
    if (!p || busy) return false
    setBusy(true)
    setErr('')
    try {
      setP(await saveProfile({ ...p, ...change }))
      return true
    } catch (e) {
      setErr(profileSaveErrText(t, e))
      return false
    } finally {
      setBusy(false)
    }
  }
  const done = () => {
    setEditing(null)
    setErr('')
  }

  if (failed) return <LoadFailed i18n={i18n} text={t('profileLoadFailed')} onRetry={load} />
  if (!p) return <div className="empty">{t('loading')}</div>
  const fields = profileFields(t)
  const field = fields.find((f) => f.k === editing)
  return (
    <>
      <Group title={t('profileTitle')} note={t('profileIntro')}>
        {fields.map((f) => (
          <SettingRow
            key={f.k}
            test={'profile-' + f.k}
            label={f.label}
            value={p[f.k] || <span className="muted">{t('notSet')}</span>}
            onClick={() => {
              setErr('')
              setEditing(f.k)
            }}
          />
        ))}
      </Group>

      {/* The public page is a decision, not a field. Turning it on publishes
          nothing new, since every one of these fields already appears on any
          sign-off; it publishes the aggregation, and that is its owner's call
          to make. */}
      <Group note={t('profilePublicHint')}>
        <div className="setting">
          <span className="setting-label">
            {t('profilePublicLabel')}
            {p.public && p.handle && (
              <a className="setting-hint link" href={`/u/${p.handle}`}>
                /u/{p.handle}
              </a>
            )}
          </span>
          <span className="setting-value">
            <GlassSwitch
              value={!!p.public}
              disabled={busy}
              onChange={(on) => void save({ public: on })}
              label={t('profilePublicLabel')}
            />
          </span>
        </div>
      </Group>
      {err && !field && (
        <p className="err small" role="alert">
          {err}
        </p>
      )}

      {field && (
        <FieldSheet
          key={field.k}
          i18n={i18n}
          field={field}
          value={p[field.k] ?? ''}
          busy={busy}
          error={err}
          onClose={done}
          onSave={(v) => void save({ [field.k]: v }).then((ok) => ok && done())}
        />
      )}
    </>
  )
}

function FieldSheet({
  i18n,
  field,
  value,
  busy,
  error,
  onSave,
  onClose,
}: {
  i18n: I18n
  field: ReturnType<typeof profileFields>[number]
  value: string
  busy: boolean
  error: string
  onSave: (v: string) => void
  onClose: () => void
}) {
  const { t } = i18n
  const [draft, setDraft] = useState(value)
  return (
    <Sheet i18n={i18n} title={field.label} submit={busy ? t('saving') : t('save')} onSubmit={() => onSave(draft)} onClose={onClose} ready={draft !== value} busy={busy} error={error} test="profile-save">
      <input className="text" type={field.type ?? 'text'} aria-label={field.label} data-test="profile-input" value={draft} placeholder={field.placeholder} onChange={(e) => setDraft(e.target.value)} />
    </Sheet>
  )
}
