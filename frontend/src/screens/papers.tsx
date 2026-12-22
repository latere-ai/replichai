// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a project is about: the papers card, each paper carrying the sessions
// that are runs of it, the citation and abstract under its title, and the
// dialogs that correct a paper's record or refile it under another project.

import { Fragment, type ReactNode, useEffect, useState } from 'react'
import {
  addPaper,
  editPaper,
  type Job,
  listModels,
  type Me,
  type RuntimeOption,
  movePaper,
  type Project,
  type ProjectCredits,
  type ProjectPaper,
  refreshPapers,
  removePaper,
  startSession,
} from '../api'
import { retryProjects, useProjects, useProjectsFailed } from '../projects-store'
import { countOf, type I18n } from '../i18n'
import { addPaperErrLabel, movePaperErrLabel, removePaperErrLabel, startErrLabel } from '../errors'
import { formatUSD } from '../money'
import { Ico } from '../icons'
import { type Choice, RuntimePick, runtimesFrom } from '../runtime-pick'
import { citationBits, type Grouped, type PaperGroup } from '../papers'
import { GlassSelect } from 'latere-ui/react'
import { RowMenu, Sheet, Tip } from '../ui'
import { pathOf } from '../routes'
import { isMine } from '../account'
import { CardHead, Empty } from './shared'
import { DeleteSessionDialog, SessionRow } from './sessions'

// PapersCard is what a project is about, and where a run is started. Each
// paper carries the sessions that are runs of it.
//
// Adding a paper and starting a session are separate acts. Adding a paper costs
// nothing; starting a session spends. Kept apart, creating a project is never
// refused for money, and a paper whose only run failed stays in its project.
export function PapersCard({
  i18n,
  me,
  project,
  grouped,
  loading,
  credits,
  mayWork,
  onOpenSession,
  onChanged,
  onRefresh,
  findings,
  onAllocate,
}: {
  i18n: I18n
  me: Me
  project: Project
  grouped: Grouped
  loading: boolean
  credits?: ProjectCredits
  // Whether this caller may work here as owner or collaborator. Reading needs no
  // role: a public project's papers are what it is about, and the public zone
  // exists so a visitor can check that. Adding a paper and starting a run need
  // one.
  mayWork: boolean
  onOpenSession: (job: Job) => void
  // Something was spent, so the wallet is re-read too.
  onChanged: () => void
  // Papers and sessions moved; re-read them without touching the wallet.
  onRefresh: () => void | Promise<void>
  // What a paper's newest graded run found, drawn above the paper's sessions.
  findings?: (group: PaperGroup) => ReactNode
  // Opens the sheet that moves credits into the project, where this reader may.
  onAllocate?: () => void
}) {
  const { t } = i18n
  const [adding, setAdding] = useState(false)
  const [busyKey, setBusyKey] = useState('')
  const [err, setErr] = useState('')
  // Where the next session runs and on what: the runtime, the Effort level
  // and, on the Latere platform, one specific model. Not persisted, because a
  // remembered choice would quietly become the project's policy.
  const [choice, setChoice] = useState<Choice>({ runtime: '', tier: '', model: '' })
  const [runtimes, setRuntimes] = useState<RuntimeOption[]>([])
  // The session waiting on a delete confirmation. One dialog for the card
  // rather than one per row, the way the projects list holds its trash dialog.
  const [dropping, setDropping] = useState<Job | null>(null)
  // The paper waiting on a move. One dialog for the card, as above.
  const [moving, setMoving] = useState<ProjectPaper | null>(null)
  // The paper being corrected, and whether a fill-in is running.
  const [editing, setEditing] = useState<ProjectPaper | null>(null)
  const [filling, setFilling] = useState(false)
  const [filled, setFilled] = useState<number | null>(null)
  const refresh = onRefresh
  // Only the owner may remove a session, the same rule as for projects. The
  // trashed clause matches the server, which refuses every write on a project
  // in the trash.
  const mayDelete = isMine(me, project.owner) && !project.deleted_at
  // A published project takes no new papers or sessions, because the signed
  // attestation covers what it held when it was signed. The controls that add
  // either are replaced by the sentence the server refuses with, so the reason
  // is on the screen before anybody tries.
  const published = project.visibility === 'public'
  const mayAdd = mayWork && !published

  // The tiers and their prices come from the server. Read once per mount, and
  // only where somebody can start a run; a reader of a public project is offered
  // nothing to choose.
  useEffect(() => {
    if (!mayAdd) return
    let live = true
    listModels()
      .then((r) => live && setRuntimes(runtimesFrom(r)))
      // A deployment that cannot list them leaves the control out rather than
      // showing an error: the Start button still works, on the default tier.
      .catch(() => {})
    return () => {
      live = false
    }
  }, [mayAdd])

  const start = async (key: string) => {
    if (busyKey) return
    setBusyKey(key)
    setErr('')
    try {
      await startSession(project.id, key, choice)
      // The button stays busy until the new session is in the list, so the
      // person never sees it free again over a list that does not show it.
      await refresh()
      onChanged()
    } catch (e) {
      setErr(startErrLabel(t, e, me.credits))
    } finally {
      setBusyKey('')
    }
  }

  const remove = async (key: string) => {
    setErr('')
    try {
      await removePaper(project.id, key)
      refresh()
    } catch (e) {
      setErr(removePaperErrLabel(t, e))
    }
  }

  // Whether the project can afford another run, so the button says so before
  // it is pressed. A run paid from the person's own Latere wallet does not draw
  // on the project's credits, so the project's balance does not hold it back.
  const chosen = runtimes.find((r) => r.name === choice.runtime) ?? runtimes.find((r) => r.default)
  const short = chosen?.payer !== 'person' && !!credits && credits.available < credits.start_reserve
  const shortWhy = credits ? t('startNeedsCredits', { reserve: formatUSD(i18n.lang, credits.start_reserve) }) : ''
  // The one filled button on the page is the next thing to do: start the first
  // paper nobody has run. A project whose papers have all run is for reading.
  const nextKey = grouped.papers.find((g) => g.sessions.length === 0)?.paper.key
  const canPick = runtimes.length > 0 && runtimes[0].efforts.length > 0

  return (
    <div className="card">
      <CardHead label={t('papers')} icon="fileText" tone="var(--accent)">
        <span className="head-actions">
          {filled !== null && !filling && (
            <span className="muted small" data-test="fill-in-result">
              {filled > 0 ? countOf(t, 'fillInDone', filled) : t('fillInNothing')}
            </span>
          )}
          {/* The fill-in looks up missing bibliography details. Offered only
              when some paper is missing them. */}
          {mayWork && grouped.papers.some((g) => needsDetails(g.paper)) && (
            <button
              className="btn ghost sm"
              data-test="fill-in-papers"
              disabled={filling}
              onClick={async () => {
                setFilling(true)
                setErr('')
                try {
                  const got = await refreshPapers(project.id)
                  setFilled(got.filled)
                  refresh()
                } catch {
                  setErr(t('fillInFailed'))
                } finally {
                  setFilling(false)
                }
              }}
            >
              <Ico name="repeat" size={12} /> {filling ? t('fillingIn') : t('fillIn')}
            </button>
          )}
          {/* The model the next Start runs on. One control for the card, not
              one per row: the choice is not made per paper. */}
          {mayAdd && canPick && (
            <span className="tier-pick">
              <span className="muted small">{t('modelTier')}</span>
              <RuntimePick i18n={i18n} runtimes={runtimes} value={choice} onChange={setChoice} />
              <Tip text={t('modelTierHint')}>
                <span className="muted small tier-hint" aria-label={t('modelTierHint')}>
                  <Ico name="info" size={13} />
                </span>
              </Tip>
            </span>
          )}
          {mayAdd && (
            <button type="button" className={'btn sm' + (grouped.papers.length === 0 ? '' : ' ghost')} data-test="add-paper" onClick={() => setAdding(true)}>
              <Ico name="plus" size={12} w={2.2} /> {t('addPaperBtn')}
            </button>
          )}
        </span>
      </CardHead>
      {mayWork && published && (
        <div className="card-pad">
          <span className="attestation" data-test="published-note">
            {t('errProjectPublic')}
          </span>
        </div>
      )}
      {mayAdd && short && credits && grouped.papers.length > 0 && (
        <div className="needs" data-test="needs-credits">
          <Ico name="wallet" size={14} />
          <span>{t('creditsShort', { reserve: formatUSD(i18n.lang, credits.start_reserve) })}</span>
          {onAllocate && (
            <button type="button" className="btn sm" onClick={onAllocate}>
              {t('allocateStart')}
            </button>
          )}
        </div>
      )}
      {err && (
        <div className="card-pad">
          <span className="err small" role="alert">
            <Ico name="alert" size={13} /> {err}
          </span>
        </div>
      )}
      {loading ? null : grouped.papers.length === 0 && grouped.other.length === 0 ? (
        <Empty icon="fileText" text={t('projectNoPapers')} />
      ) : (
        <div className="rows">
          {grouped.papers.map((g) => (
            <div className="paper-group" key={g.paper.key}>
              <div className="paper-head">
                <div className="paper-id">
                  <h3 className="paper-title">{g.paper.title || t('paperUntitled')}</h3>
                  <Citation i18n={i18n} paper={g.paper} />
                  <Abstract i18n={i18n} text={g.paper.record?.abstract} />
                  <div className="paper-facts">
                    <a className="paper-ref" href={g.paper.ref} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
                      {shortRef(g.paper.ref)}
                    </a>
                    {/* The count is the length of what this row lists. The
                        server sends one too, but it is the input to the
                        never-remove-a-run rule, not a second answer to the
                        same question. */}
                    <span className="paper-state">{g.sessions.length > 0 ? countOf(t, 'sessionCount', g.sessions.length) : t('paperNeverRun')}</span>
                  </div>
                </div>
                <div className="paper-actions">
                  {mayAdd &&
                    (short ? (
                      <Tip text={shortWhy}>
                        <button className="btn ghost sm" disabled>
                          <Ico name="sparkles" size={12} /> {t('startSession')}
                        </button>
                      </Tip>
                    ) : (
                      <button
                        className={'btn sm' + (g.paper.key === nextKey ? '' : ' ghost')}
                        disabled={!!busyKey || !!me.frozen}
                        data-tip={me.frozen ? t('frozenControl') : undefined}
                        onClick={() => start(g.paper.key)}
                      >
                        <Ico name="sparkles" size={12} /> {busyKey === g.paper.key ? t('startingSession') : t('startSession')}
                      </button>
                    ))}
                  {/* Moving is offered whether or not the paper has been run. A
                      paper filed under the wrong project is usually noticed
                      after a replication, which is when removing it stops
                      being allowed. */}
                  {mayWork && (
                    <RowMenu
                      label={t('moreActions', { name: g.paper.title || shortRef(g.paper.ref) })}
                      test="paper-menu"
                      items={[
                        { label: t('editPaper'), icon: 'pencil', test: 'edit-paper', onSelect: () => setEditing(g.paper) },
                        { label: t('movePaper'), icon: 'folder', test: 'move-paper', onSelect: () => setMoving(g.paper) },
                        g.sessions.length === 0 && { label: t('removePaper'), icon: 'x', danger: true, test: 'remove-paper', onSelect: () => void remove(g.paper.key) },
                      ]}
                    />
                  )}
                </div>
              </div>
              {findings?.(g)}
              {g.sessions.map((s) => (
                <SessionRow
                  key={s.id}
                  i18n={i18n}
                  job={s}
                  nested
                  canDelete={mayDelete}
                  href={pathOf({ name: 'session', projectId: project.id, jobId: s.id })}
                  onOpen={() => onOpenSession(s)}
                  onChanged={refresh}
                  onSettled={onChanged}
                  onDelete={setDropping}
                />
              ))}
            </div>
          ))}
          {/* A run whose paper the project no longer holds. A paper with no runs
              can be removed, and a job's key is a string rather than a
              reference, so a session can outlive the row it started from. It is
              still a run this project paid for. */}
          {grouped.other.length > 0 && (
            <div className="paper-group">
              {/* A label, not a row: nothing here is a paper to start or open. */}
              <div className="group-head">{t('otherSessions')}</div>
              {grouped.other.map((s) => (
                <SessionRow
                  key={s.id}
                  i18n={i18n}
                  job={s}
                  nested
                  canDelete={mayDelete}
                  href={pathOf({ name: 'session', projectId: project.id, jobId: s.id })}
                  onOpen={() => onOpenSession(s)}
                  onChanged={refresh}
                  onSettled={onChanged}
                  onDelete={setDropping}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {adding && (
        <AddPaperSheet
          i18n={i18n}
          projectID={project.id}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false)
            refresh()
            // The title resolves after the answer, so a second read a moment
            // later picks up the paper's name.
            setTimeout(refresh, 1500)
          }}
        />
      )}

      {dropping && (
        <DeleteSessionDialog
          i18n={i18n}
          job={dropping}
          onClose={() => setDropping(null)}
          onDone={() => {
            setDropping(null)
            refresh()
          }}
        />
      )}

      {editing && (
        <EditPaperDialog
          i18n={i18n}
          project={project}
          paper={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null)
            refresh()
          }}
        />
      )}

      {moving && (
        <MovePaperDialog
          i18n={i18n}
          project={project}
          paper={moving}
          onClose={() => setMoving(null)}
          onDone={() => {
            setMoving(null)
            refresh()
          }}
        />
      )}
    </div>
  )
}

// AddPaperSheet records one paper under the project. A refusal stays in the
// sheet with the link still in it.
function AddPaperSheet({ i18n, projectID, onClose, onAdded }: { i18n: I18n; projectID: string; onClose: () => void; onAdded: () => void }) {
  const { t } = i18n
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const add = async () => {
    setBusy(true)
    setErr('')
    try {
      await addPaper(projectID, url.trim())
      onAdded()
    } catch (e) {
      setErr(addPaperErrLabel(t, e))
      setBusy(false)
    }
  }
  return (
    <Sheet i18n={i18n} title={t('addPaperTitle')} submit={busy ? t('addingPaper') : t('addPaperBtn')} onSubmit={add} onClose={onClose} ready={!!url.trim()} busy={busy} error={err} test="add-paper-confirm">
      <label className="field">
        {t('paperLinkLabel')}
        <input className="text" data-test="add-paper-input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t('paperPlaceholder')} spellCheck={false} />
      </label>
      <p className="sheet-hint">{t('addPaperHint')}</p>
    </Sheet>
  )
}

// needsDetails is the client's half of the server's rule: a paper whose record
// has no authors, no venue or no year is one the fill-in has something to do
// for. A title alone does not count: a title is what a paper is called, and the
// record is what it is.
function needsDetails(p: ProjectPaper): boolean {
  const r = p.record
  return !r || !r.authors?.length || !r.venue || !r.year
}

// Citation renders a paper's bibliography the way a reference list would: the
// authors, then where and when it appeared. It is one muted line under the
// title, because it is what a reader scans a project by rather than what they
// click.
//
// Three authors, then "et al.": a fifteen-author paper would otherwise fill the
// whole row, and the full list is in the correction dialog for anyone who needs
// it. A paper whose record nobody could fill in says so, which also invites the
// owner to fill it in.
function Citation({ i18n, paper }: { i18n: I18n; paper: ProjectPaper }) {
  const { t } = i18n
  const bits = citationBits(paper.record, t('etAl'))
  if (bits.length === 0) {
    return (
      <span className="paper-cite" data-test="citation-missing">
        {t('paperNoDetails')}
      </span>
    )
  }
  return (
    <span className="paper-cite" data-test="citation">
      {bits.map((b, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="paper-cite-dot" />}
          <span>{b}</span>
        </Fragment>
      ))}
    </span>
  )
}

// Abstract is what the paper is about, in its own source's words. Three lines,
// then "more": enough to tell two papers apart while a project of six still
// shows its sessions. Expanding is per paper and per visit, and not stored.
function Abstract({ i18n, text }: { i18n: I18n; text?: string }) {
  const { t } = i18n
  const [open, setOpen] = useState(false)
  if (!text) return null
  // The clamp is CSS. The control is offered from a length that cannot fit in
  // three lines at this measure, rather than from a measurement that would
  // force a reflow.
  const long = text.length > 260
  return (
    <div className="paper-abstract-wrap">
      <p className={'paper-abstract' + (open ? ' open' : '')} data-test="paper-abstract">
        {text}
      </p>
      {/* Outside the paragraph, not after its last word: the clamp hides
          whatever overflows the third line, and a control inside it is exactly
          what overflows. */}
      {long && (
        <button
          className="paper-more"
          data-test="paper-abstract-toggle"
          onClick={(e) => {
            e.stopPropagation()
            setOpen((v) => !v)
          }}
        >
          {open ? t('showLess') : t('showMore')}
        </button>
      )}
    </div>
  )
}

// shortRef renders a reference as the identifier it is: a DOI or arXiv id
// without the URL scaffolding, and anything else as its host and last segment.
// The full reference is the link's target, so nothing is lost by not printing
// a long URL that would take a third of the row.
export function shortRef(ref: string): string {
  const trimmed = ref.trim()
  const doi = trimmed.match(/10\.\d{4,9}\/\S+/)
  if (doi) return doi[0]
  const arxiv = trimmed.match(/arxiv\.org\/(?:abs|pdf)\/([\w.]+?)(?:v\d+)?(?:\.pdf)?$/i)
  if (arxiv) return 'arXiv:' + arxiv[1]
  try {
    const u = new URL(trimmed)
    const last = u.pathname.split('/').filter(Boolean).pop()
    return last ? `${u.hostname}/${last}` : u.hostname
  } catch {
    return trimmed
  }
}

// EditPaperDialog corrects a paper's record. What it writes is permanent: the
// server marks every corrected field, so the next lookup fills only what is
// still empty and never puts a source's wrong answer back.
//
// Authors are one field, one per line, which is what a reference manager
// pastes.
function EditPaperDialog({
  i18n,
  project,
  paper,
  onClose,
  onDone,
}: {
  i18n: I18n
  project: Project
  paper: ProjectPaper
  onClose: () => void
  onDone: () => void
}) {
  const { t } = i18n
  const r = paper.record ?? {}
  const [title, setTitle] = useState(paper.title ?? '')
  const [authors, setAuthors] = useState((r.authors ?? []).join('\n'))
  const [venue, setVenue] = useState(r.venue ?? '')
  const [year, setYear] = useState(r.year ? String(r.year) : '')
  const [volume, setVolume] = useState(r.volume ?? '')
  const [issue, setIssue] = useState(r.issue ?? '')
  const [pages, setPages] = useState(r.pages ?? '')
  const [publisher, setPublisher] = useState(r.publisher ?? '')
  const [abstract, setAbstract] = useState(r.abstract ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const save = async () => {
    if (busy) return
    const n = Number(year.trim())
    if (year.trim() !== '' && (!Number.isInteger(n) || n < 1600 || n > 2200)) {
      setErr(t('editPaperBadYear'))
      return
    }
    setBusy(true)
    setErr('')
    try {
      // Everything the dialog shows is sent, because everything it shows is
      // something the person just looked at and let stand.
      await editPaper(project.id, paper.key, {
        title: title.trim(),
        authors: authors
          .split('\n')
          .map((a) => a.trim())
          .filter(Boolean),
        venue: venue.trim(),
        year: year.trim() === '' ? 0 : n,
        volume: volume.trim(),
        issue: issue.trim(),
        pages: pages.trim(),
        publisher: publisher.trim(),
        abstract: abstract.trim(),
      })
      onDone()
    } catch {
      setErr(t('editPaperFailed'))
      setBusy(false)
    }
  }

  const field = (label: string, value: string, set: (v: string) => void, test: string) => (
    <label className="field">
      {label}
      <input className="text" value={value} onChange={(e) => set(e.target.value)} data-test={test} />
    </label>
  )

  return (
    <Sheet i18n={i18n} title={t('editPaperTitle')} submit={busy ? t('saving') : t('save')} onSubmit={save} onClose={onClose} busy={busy} error={err} test="edit-paper-save" width="34rem">
      <p className="sheet-hint">{paper.ref}</p>
      <p>{t('editPaperBody')}</p>
      {field(t('paperFieldTitle'), title, setTitle, 'paper-title')}
      <label className="field">
        {t('paperFieldAuthors')}
        <textarea className="text" rows={4} value={authors} onChange={(e) => setAuthors(e.target.value)} data-test="paper-authors" />
        <span className="sheet-hint">{t('paperFieldAuthorsHint')}</span>
      </label>
      {field(t('paperFieldVenue'), venue, setVenue, 'paper-venue')}
      {field(t('paperFieldYear'), year, setYear, 'paper-year')}
      <label className="field">
        {t('paperFieldAbstract')}
        <textarea className="text" rows={5} value={abstract} onChange={(e) => setAbstract(e.target.value)} data-test="paper-abstract-field" />
        <span className="sheet-hint">{t('paperFieldAbstractHint')}</span>
      </label>
      <details className="more">
        <summary>
          <Ico name="chevronRight" size={13} /> {t('moreOptions')}
        </summary>
        <div className="more-body">
          {field(t('paperFieldVolume'), volume, setVolume, 'paper-volume')}
          {field(t('paperFieldIssue'), issue, setIssue, 'paper-issue')}
          {field(t('paperFieldPages'), pages, setPages, 'paper-pages')}
          {field(t('paperFieldPublisher'), publisher, setPublisher, 'paper-publisher')}
        </div>
      </details>
    </Sheet>
  )
}

// MovePaperDialog refiles one paper, and its replications, under another
// project.
//
// The destinations are the caller's own projects that are private and not in
// the trash, the same three things the server checks, so the list offers
// nothing that would be refused. The server also lets a lead of either end
// move a paper, which this picker does not list.
function MovePaperDialog({
  i18n,
  project,
  paper,
  onClose,
  onDone,
}: {
  i18n: I18n
  project: Project
  paper: ProjectPaper
  onClose: () => void
  onDone: () => void
}) {
  const { t } = i18n
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  // Where the paper may go: every other private, live project of the reader's,
  // read from the shared list rather than fetched again for the dialog.
  const all = useProjects()
  const loadFailed = useProjectsFailed()
  const targets = all === null ? null : all.filter((p) => p.id !== project.id && p.visibility === 'private' && !p.deleted_at)
  useEffect(() => {
    if (!to && targets && targets.length > 0) setTo(targets[0].id)
  }, [targets, to])

  const go = async () => {
    if (!to || busy) return
    setBusy(true)
    setErr('')
    try {
      await movePaper(project.id, paper.key, to)
      onDone()
    } catch (e) {
      setErr(movePaperErrLabel(t, e))
      setBusy(false)
    }
  }

  const nowhere = targets !== null && targets.length === 0
  return (
    <Sheet i18n={i18n} title={t('movePaperTitle')} submit={busy ? t('movingPaper') : t('movePaperConfirm')} onSubmit={go} onClose={onClose} ready={!!to} busy={busy} error={err} test="move-paper-confirm">
      <p className="sheet-hint">{paper.title || paper.ref}</p>
      <p>{t('movePaperBody')}</p>
      {targets === null && loadFailed ? (
        <p className="err small" data-test="move-projects-failed">
          {t('projectsLoadFailed')}{' '}
          <button type="button" className="btn ghost sm" onClick={retryProjects}>
            {t('retry')}
          </button>
        </p>
      ) : targets === null ? (
        <p className="muted small">{t('loading')}</p>
      ) : nowhere ? (
        <p className="muted small">{t('movePaperNowhere')}</p>
      ) : (
        <div className="field">
          {t('movePaperTo')}
          <GlassSelect value={to} options={targets.map((p) => ({ value: p.id, label: p.title }))} onChange={setTo} ariaLabel={t('movePaperTo')} />
        </div>
      )}
    </Sheet>
  )
}
