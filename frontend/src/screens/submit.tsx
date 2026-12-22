// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// The New-project page asks for the paper. Each link is looked up as it is
// entered, and the name and collaborators, which have working defaults, wait
// under More options. Creating a project spends nothing, so the page knows
// nothing about credits.

import { useState } from 'react'
import { createProject, type ResolvedPaper, resolvePaper } from '../api'
import { invalidateProjects } from '../projects-store'
import { type I18n } from '../i18n'
import { createOutcome, generic, refusal } from '../errors'
import { Ico } from '../icons'
import { Seams, Tip } from '../ui'

// A paper row in the New-project form: the link, and its looked-up preview
// title or error, filled by the Look-up button.
type PaperRow = { url: string; preview?: ResolvedPaper; error?: string; resolving?: boolean }

export function SubmitScreen({ i18n, onSubmitted }: { i18n: I18n; onSubmitted: (projectId: string) => void }) {
  const { t } = i18n
  const [title, setTitle] = useState('')
  const [rows, setRows] = useState<PaperRow[]>([{ url: '' }])
  const [collaborators, setCollaborators] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const [more, setMore] = useState(false)

  const setRow = (i: number, patch: Partial<PaperRow>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)))
  const addRow = () => setRows((rs) => [...rs, { url: '' }])
  const removeRow = (i: number) => setRows((rs) => (rs.length > 1 ? rs.filter((_, k) => k !== i) : rs))

  // Look one link up and show the title it found, or why it could not. The
  // answer is dropped if the field has been edited since it was asked.
  const resolveRow = async (i: number, value: string) => {
    const url = value.trim()
    if (!url) return
    const settle = (patch: Partial<PaperRow>) => setRows((rs) => rs.map((r, k) => (k === i && r.url.trim() === url ? { ...r, ...patch } : r)))
    settle({ resolving: true, preview: undefined, error: undefined })
    try {
      settle({ preview: await resolvePaper(url), resolving: false })
    } catch (e) {
      const { status, offline } = refusal(e)
      settle({ error: offline ? t('errOffline') : status === 400 ? t('unresolvablePaper') : t('resolveFailed'), resolving: false })
    }
  }

  // Looked up once per link: leaving a field that already has its answer, or is
  // waiting for it, asks nothing again.
  const lookUp = (i: number) => {
    const row = rows[i]
    if (!row.preview && !row.error && !row.resolving) void resolveRow(i, row.url)
  }

  const submit = async () => {
    const papers = rows.map((r) => r.url.trim()).filter(Boolean)
    // A project may start empty, since it records papers and runs nothing,
    // but it may not start nameless, because the title falls back to the first
    // paper's reference and with no paper there is no fallback.
    if (papers.length === 0 && !title.trim()) {
      setErr(t('nameOrPaper'))
      // The name it asks for is under More options.
      setMore(true)
      return
    }
    if (busy) return
    setBusy(true)
    setErr('')
    const collabs = collaborators.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
    try {
      const { status, data } = await createProject(title.trim(), papers, collabs)
      const outcome = createOutcome(t, status, data)
      setRows((rs) => rs.map((r) => (outcome.rows.has(r.url.trim()) ? { ...r, error: outcome.rows.get(r.url.trim()) } : r)))
      setErr(outcome.banner)
      // The project exists either way. It records papers and runs nothing, so
      // there is no partial state to explain and nothing to keep the person here
      // for. A reference the server did not recognize is reported on its row and
      // can be added again from inside the project.
      if (outcome.ok) {
        invalidateProjects()
        onSubmitted(data.project_id!)
      }
    } catch (e) {
      setErr(generic(t, e, 'createFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="screen measured form">
      <form
        className="submit-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="screen-head">
          <h1 className="screen-title">
            <Seams i18n={i18n} k="newProject" />
          </h1>
          <p className="screen-desc">{t('newProjectDesc')}</p>
        </div>

        <div className="field">
          <label htmlFor="paper-0">{t('paperLinkLabel')}</label>
          {rows.map((row, i) => (
            <div key={i} className="paper-row">
              <div className="paper-row-input">
                <input
                  id={'paper-' + i}
                  className="text"
                  data-test="paper-link"
                  autoFocus={i === rows.length - 1}
                  aria-label={t('paperLinkLabel')}
                  value={row.url}
                  onChange={(e) => setRow(i, { url: e.target.value, preview: undefined, error: undefined, resolving: false })}
                  onPaste={(e) => {
                    // A link pasted into an empty field is the whole value, so
                    // it can be looked up at once.
                    const pasted = e.clipboardData.getData('text').trim()
                    if (!row.url && pasted) setTimeout(() => void resolveRow(i, pasted), 0)
                  }}
                  onBlur={() => lookUp(i)}
                  placeholder={t('paperPlaceholder')}
                  spellCheck={false}
                />
                {rows.length > 1 && (
                  <Tip text={t('removePaper')}>
                    <button type="button" className="icon-btn danger" aria-label={t('removePaper')} onClick={() => removeRow(i)}>
                      <Ico name="x" size={13} w={1.9} />
                    </button>
                  </Tip>
                )}
              </div>
              <div aria-live="polite">
                {row.resolving && <div className="paper-preview">{t('resolvingPaper')}</div>}
                {row.preview && (
                  <div className="paper-preview">
                    <Ico name="check" size={12} w={2.2} style={{ color: 'var(--ok)' }} /> {row.preview.title || row.preview.key}
                  </div>
                )}
                {row.error && (
                  <div className="paper-preview err">
                    <Ico name="alert" size={12} /> {row.error}
                  </div>
                )}
              </div>
            </div>
          ))}
          <button type="button" className="quiet-btn" onClick={addRow}>
            <Ico name="plus" size={12} w={2.2} /> {t('addPaper')}
          </button>
        </div>

        <details className="more" open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
          <summary>
            <Ico name="chevronRight" size={13} /> {t('moreOptions')}
          </summary>
          <div className="more-body">
            <label className="field">
              {t('projectNameLabel')}
              <input className="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('projectNamePlaceholder')} spellCheck={false} />
            </label>
            <label className="field">
              {t('collaboratorsLabel')}
              <input
                className="text"
                value={collaborators}
                onChange={(e) => setCollaborators(e.target.value)}
                placeholder={t('collaboratorsPlaceholder')}
                spellCheck={false}
              />
              <span className="attestation">{t('collaboratorsHint')}</span>
            </label>
          </div>
        </details>

        <div className="submit-input-row">
          <button type="submit" className="btn lg" disabled={busy}>
            {busy ? t('creatingProject') : t('createProjectBtn')}
          </button>
          <span className="attestation">{t('submitNoSpend')}</span>
        </div>
        {err && (
          <p className="err small" role="alert">
            {err}
          </p>
        )}
      </form>
    </div>
  )
}
