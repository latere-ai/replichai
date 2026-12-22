// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { GlassModal, GlassPopover } from 'latere-ui/react'
import { stepDollars, typedDollars } from './money'
import { createPortal } from 'react-dom'
import { Ico, type IconName } from './icons'
import type { I18n, TKey } from './i18n'

// The app's own pieces, for what neither the browser nor latere-ui provides:
// headings that break at their clauses, list rows, the money stepper, the
// one-number prompt, the tooltip and the status pill. Checkboxes, switches,
// selects, segmented controls, dialogs and popovers are latere-ui's, and a
// disclosure is the browser's <details>; each keeps the role, state and
// keyboard behavior of the native element.

/* ── Type ── */

// Seams renders a heading that breaks where its copy says it may. CSS picks a
// break by width alone, and `text-wrap: balance` only evens out line lengths;
// neither knows where a clause ends. So the copy marks each allowed break with
// `|`, each segment between seams renders unbreakable, and a translator moves
// the seam with the clause.
//
// The space joining two segments sits outside both spans, the only place the
// line may break. A string with no seam renders as itself.
//
// It takes the key, not the text, because `t()` hands every other consumer the
// sentence with the seams removed. It reads the string with no `vars`, so a
// heading with a {placeholder} in it must not carry seams.
export function Seams({ i18n, k }: { i18n: I18n; k: TKey }) {
  const parts = i18n.raw(k).split('|')
  if (parts.length === 1) return <>{parts[0]}</>
  const out: ReactNode[] = []
  parts.forEach((part, i) => {
    if (i > 0) out.push(' ')
    out.push(
      <span key={i} className="seam">
        {part}
      </span>,
    )
  })
  return <>{out}</>
}

/* ── Rows ── */

// RowLink is the link a list row opens through, for a row whose place has an
// address of its own: a project, a registry entry, a session. It wraps the
// row's title, and `.row-link::after` stretches its hit area over the whole
// row, so a click anywhere on the row follows it, and a middle-click, a
// modified click, open in a new tab and copy link all treat the row as the
// link it is. The row itself stays a block, because it holds controls and
// links of its own, which may not sit inside a link; they are drawn above the
// stretched area and keep their own clicks.
//
// A plain click is taken by the app, which opens the place without a page load
// and with what it already knows, such as the title. Any other click is left
// to the browser.
export function RowLink({ href, onOpen, children }: { href: string; onOpen: () => void; children: ReactNode }) {
  return (
    <a
      className="row-link"
      href={href}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        onOpen()
      }}
    >
      {children}
    </a>
  )
}

// openFromRow is the click handler of a row that opens through a RowLink. A
// figure that carries a tooltip sits above the row's link, so it can be
// hovered, and a click on it would otherwise do nothing; it opens the row as a
// click on the link would. A click on a control is the control's.
export function openFromRow(e: React.MouseEvent<HTMLElement>) {
  const target = e.target instanceof Element ? e.target : null
  if (!target || target.closest('a, button, input, select, textarea, summary, label')) return
  e.currentTarget.querySelector<HTMLAnchorElement>('a.row-link')?.click()
}

// RowButton is a list row that picks something within the screen and has no
// address of its own: an event in a transcript, a file in a session. It is a
// div rather than a <button> because a row holds controls of its own, and a
// button may not contain one; the role, the tab stop and the key handling make
// it one to the keyboard and to a screen reader.
//
// A key pressed on a control inside the row is that control's, not the row's.
export function RowButton({
  onOpen,
  selected,
  children,
  ...rest
}: { onOpen: () => void; selected?: boolean; children: ReactNode } & Omit<HTMLAttributes<HTMLDivElement>, 'onClick' | 'onKeyDown' | 'role' | 'tabIndex'>) {
  return (
    <div
      {...rest}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
    >
      {children}
    </div>
  )
}

/* ── Number field ── */

// NumberField is a plain text box with its own steppers. The native number
// input draws OS spinners that no stylesheet can reach, and its scroll-wheel
// behavior changes a value nobody meant to touch.
export function NumberField({
  i18n,
  value,
  onChange,
  min = 0,
  id,
  width = 104,
  ariaLabel,
  autoFocus,
}: {
  i18n: I18n
  value: string
  onChange: (next: string) => void
  min?: number
  id?: string
  width?: number
  ariaLabel?: string
  autoFocus?: boolean
}) {
  const { t } = i18n
  // Every field this draws holds money, so a value keeps its cents.
  const n = Number.parseFloat(value)
  const step = (by: number) => onChange(stepDollars(value, by, min))
  return (
    <div className="numf" style={{ width }}>
      <button type="button" className="numf-step" aria-label={t('stepDown')} onClick={() => step(-1)} disabled={Number.isFinite(n) && n <= min}>
        <Ico name="minus" size={12} w={2.2} />
      </button>
      <input
        id={id}
        aria-label={ariaLabel}
        autoFocus={autoFocus}
        className="numf-input tabular"
        inputMode="decimal"
        value={value}
        // Digits and one decimal point, at most two places. Shaping the value as
        // it is typed rather than validating it afterwards lets "12.", which is
        // not a number but is the keystroke before 12.50, survive long enough to
        // become one.
        onChange={(e) => onChange(typedDollars(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            step(1)
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            step(-1)
          }
        }}
      />
      <button type="button" className="numf-step" aria-label={t('stepUp')} onClick={() => step(1)}>
        <Ico name="plus" size={12} w={2.2} />
      </button>
    </div>
  )
}

/* ── Sheet ── */

// Sheet is the dialog that makes one change. Its title says which, its body is
// the few fields the change needs, and its button says the verb, so a page
// shows what is set and holds no open form. Enter sends it, and it opens on its
// first field. A refusal is shown inside it, with everything typed still there.
export function Sheet({
  i18n,
  title,
  submit,
  onSubmit,
  onClose,
  ready = true,
  busy = false,
  error,
  width,
  test,
  danger,
  children,
}: {
  i18n: I18n
  title: string
  // The change takes something away, so its button says so in the warning tone.
  danger?: boolean
  // The verb on the button.
  submit: string
  onSubmit: () => void
  onClose: () => void
  // Whether everything the change needs is there.
  ready?: boolean
  busy?: boolean
  error?: ReactNode
  width?: string
  // The data-test of the button that makes the change.
  test?: string
  children: ReactNode
}) {
  const form = useId()
  // The field is focused from an effect rather than through autoFocus: the
  // dialog's focus trap records what had focus when it opened, to return it on
  // close, and that has to be the control that opened the sheet.
  useEffect(() => {
    const el = document.getElementById(form)
    el?.querySelector<HTMLElement>('input:not([type="hidden"]), textarea')?.focus()
  }, [form])
  // The request goes on whether or not the sheet is up, so it stays until the
  // answer is in.
  const close = () => {
    if (!busy) onClose()
  }
  return (
    <GlassModal
      open
      title={title}
      width={width}
      onClose={close}
      closeOnScrim={!busy}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={close} disabled={busy}>
            {i18n.t('cancel')}
          </button>
          <button type="submit" form={form} className={danger ? 'btn ghost danger' : 'btn'} disabled={!ready || busy} data-test={test}>
            {submit}
          </button>
        </>
      }
    >
      <form
        id={form}
        className="sheet"
        aria-label={title}
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (ready && !busy) onSubmit()
        }}
      >
        {children}
        {error && (
          <p className="err small sheet-err" role="alert">
            <Ico name="alert" size={13} /> {error}
          </p>
        )}
      </form>
    </GlassModal>
  )
}

/* ── Grouped rows ── */

// Group is a set of rows under one heading: settings, people, papers. `action`
// is the one quiet control the heading offers.
export function Group({ title, action, note, children, ...rest }: { title?: ReactNode; action?: ReactNode; note?: ReactNode; children: ReactNode } & Omit<HTMLAttributes<HTMLElement>, 'title'>) {
  return (
    <section {...rest} className={'group' + (rest.className ? ' ' + rest.className : '')}>
      {(title || action) && (
        <div className="group-top">
          {title && <h2 className="group-title">{title}</h2>}
          {action && <div className="group-action">{action}</div>}
        </div>
      )}
      <div className="group-rows">{children}</div>
      {note && <p className="group-note">{note}</p>}
    </section>
  )
}

// SettingRow is one thing that is set: its name and what it is set to. With
// onClick the whole row opens the sheet that changes it.
export function SettingRow({ label, value, hint, onClick, test }: { label: ReactNode; value?: ReactNode; hint?: ReactNode; onClick?: () => void; test?: string }) {
  const inner = (
    <>
      <span className="setting-label">
        {label}
        {hint && <span className="setting-hint">{hint}</span>}
      </span>
      <span className="setting-value">{value}</span>
      {onClick && <Ico name="chevronRight" size={14} className="setting-go" />}
    </>
  )
  return onClick ? (
    <button type="button" className="setting" onClick={onClick} data-test={test}>
      {inner}
    </button>
  ) : (
    <div className="setting" data-test={test}>
      {inner}
    </div>
  )
}

/* ── Menu ── */

export type MenuEntry = {
  label: string
  icon?: IconName
  // A download or another address: the item is a real link, so the browser
  // saves or opens it itself.
  href?: string
  // What choosing it does, where the label alone does not say.
  hint?: string
  onSelect?: () => void
  danger?: boolean
  disabled?: boolean
  test?: string
}

// MenuList takes the keyboard on its first entry when it opens, and the arrows
// walk the entries. Focus moves in an effect: the popover around the list is not
// displayed until its layout effect has run, and nothing in it takes focus
// before that.
function MenuList({ label, children }: { label: string; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true })
  }, [])
  const move = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')]
    const at = all.indexOf(document.activeElement as HTMLElement)
    const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? -1 : null
    if (to === null) return
    e.preventDefault()
    all[(to + all.length) % all.length]?.focus()
  }
  return (
    <div className="menu" role="menu" aria-label={label} onKeyDown={move} ref={list}>
      {children}
    </div>
  )
}

// RowMenu holds what else can be done with one row, behind a single button.
// The menu closes and gives the button its focus back before an item acts, so
// a dialog the item opens returns there when it closes.
export function RowMenu({ label, items, test }: { label: string; items: (MenuEntry | false | null | undefined)[]; test?: string }) {
  const shown = items.filter(Boolean) as MenuEntry[]
  if (shown.length === 0) return null
  return (
    <GlassPopover
      className="row-menu"
      surface="solid"
      placement="bottom-end"
      trigger={({ open, id }) => (
        <button type="button" className="icon-btn" aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} data-test={test}>
          <Ico name="more" size={15} w={2} />
        </button>
      )}
    >
      {({ close }) => (
        <MenuList label={label}>
          {shown.map((item) => {
            const body = (
              <>
                {item.icon && <Ico name={item.icon} size={14} />}
                {item.hint ? (
                  <span>
                    {item.label}
                    <span className="menu-hint">{item.hint}</span>
                  </span>
                ) : (
                  item.label
                )}
              </>
            )
            const cls = 'menu-item' + (item.danger ? ' danger' : '')
            return item.href ? (
              <a key={item.label} role="menuitem" className={cls} href={item.href} data-test={item.test} onClick={close}>
                {body}
              </a>
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                className={cls}
                disabled={item.disabled}
                data-test={item.test}
                onClick={() => {
                  close()
                  item.onSelect?.()
                }}
              >
                {body}
              </button>
            )
          })}
        </MenuList>
      )}
    </GlassPopover>
  )
}

/* ── States ── */

// LoadFailed says that a read did not arrive and offers it again, so a failure
// never looks like an empty list.
export function LoadFailed({ i18n, text, onRetry }: { i18n: I18n; text: string; onRetry: () => void }) {
  return (
    <div className="empty" role="alert">
      <span className="empty-ico">
        <Ico name="alert" size={17} />
      </span>
      {text}
      <button type="button" className="btn ghost sm" onClick={onRetry}>
        {i18n.t('retry')}
      </button>
    </div>
  )
}

/* ── Tooltip ── */

// Tip is the app's own tooltip; the `title` attribute is drawn by the browser,
// appears after a delay nobody controls, and cannot be themed. A trigger
// declares its text with `data-tip`, and TipHost draws the bubble.
//
// `data-tip-side="right"` is for a trigger in a vertical stack, such as the
// folded navigation rail, where the rows above and below are neighbors, so the
// bubble goes out to the side instead.
type TipSide = 'bottom' | 'right'

// tipAttrs applies the tooltip to an element directly, for the cases where a
// wrapper element would break an ARIA relationship.
export function tipAttrs(text: string) {
  return { 'data-tip': text, className: 'tip' }
}

export function Tip({ text, children }: { text?: string; children: ReactNode }) {
  if (!text) return <>{children}</>
  return (
    <span className="tip" data-tip={text}>
      {children}
    </span>
  )
}

// The bubble's attributes for the top layer. Spread rather than written as JSX
// because @types/react 18 does not declare `popover`.
const TOP_LAYER: Record<string, string> = { popover: 'manual' }

// raise shows the bubble in the top layer. An engine without the Popover API
// ignores the attribute and draws the same fixed bubble in place; one that
// refuses to show it gets the attribute removed, so it is drawn in place rather
// than left display:none.
function raise(el: HTMLElement) {
  if (typeof el.showPopover !== 'function' || !el.hasAttribute('popover')) return
  try {
    if (!el.matches(':popover-open')) el.showPopover()
  } catch {
    el.removeAttribute('popover')
  }
}

// TipHost draws every tooltip in the app, from one bubble portalled to <body>
// and shown in the browser's top layer. Every card in the app rounds its
// corners with `overflow: hidden`, which would clip a bubble positioned inside
// the trigger, and a dialog paints over anything outside the top layer; one
// fixed bubble there is the only placement no container or dialog can cover.
// latere-ui's GlassTooltip is positioned inside its trigger, so it is clipped
// by the same cards and has no side placement for the folded rail.
//
// It listens on the document rather than per trigger: `data-tip` stays a plain
// attribute, so a tip can sit on an element that cannot take a wrapper, such as
// a radio inside a radiogroup, and no call site owns hover state.
export function TipHost() {
  const [tip, setTip] = useState<{ text: string; side: TipSide; rect: DOMRect } | null>(null)
  // Placement is a second pass: it needs the bubble's own size, which only
  // exists once the text is in the DOM.
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const bubble = useRef<HTMLDivElement>(null)
  const trigger = useRef<Element | null>(null)

  useEffect(() => {
    const hide = () => {
      trigger.current = null
      setTip(null)
      setAt(null)
    }
    const show = (el: Element) => {
      // Crossing from a button into its own icon resolves to the same trigger.
      // Re-raising the bubble there would restart the animation on every pixel.
      if (el === trigger.current) return
      const text = el.getAttribute('data-tip')
      if (!text) return hide()
      trigger.current = el
      setAt(null)
      // The side is an attribute rather than only a class, because a trigger
      // that cannot take the `tip` class still needs to ask for one: `.tip` is
      // an `inline-flex`, and the rail's nav rows are flex rows of their own
      // that it would undo.
      const side: TipSide = el.getAttribute('data-tip-side') === 'right' ? 'right' : 'bottom'
      setTip({ text, side, rect: el.getBoundingClientRect() })
    }
    // One pointer handler covers entering and leaving: whatever is under the
    // pointer either carries a tip or dismisses the one that is up.
    const move = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.('[data-tip]')
      el ? show(el) : hide()
    }
    // A trigger that is clicked often disappears, because a row is removed or a
    // dialog opens over it, and the bubble would outlive it.
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && hide()
    document.addEventListener('pointerover', move)
    document.addEventListener('focusin', move)
    document.addEventListener('focusout', hide)
    document.addEventListener('pointerdown', hide)
    document.addEventListener('keydown', esc)
    // A fixed bubble does not travel with a trigger inside a scroll container,
    // so anything that moves the page under it takes it down.
    document.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    window.addEventListener('blur', hide)
    return () => {
      document.removeEventListener('pointerover', move)
      document.removeEventListener('focusin', move)
      document.removeEventListener('focusout', hide)
      document.removeEventListener('pointerdown', hide)
      document.removeEventListener('keydown', esc)
      document.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
      window.removeEventListener('blur', hide)
    }
  }, [])

  useLayoutEffect(() => {
    if (!tip || !bubble.current) return
    // A popover is display:none until shown, so it is raised before it is measured.
    raise(bubble.current)
    const b = bubble.current.getBoundingClientRect()
    const M = 6 // the gap from the trigger, and the margin from the viewport
    const above = tip.rect.top - b.height - M
    const below = tip.rect.bottom + M
    // The preferred side, unless it has no room and the other one does.
    const fits = (top: number) => top >= M && top + b.height <= window.innerHeight - M
    // Beside the trigger rather than under it: level with its middle, clear of
    // its right edge. Nothing flips here, because the vertical stack this is for has a
    // neighbor above and below, and the clamp below keeps it on screen.
    const beside = tip.side === 'right'
    const top = beside ? tip.rect.top + tip.rect.height / 2 - b.height / 2 : fits(below) || !fits(above) ? below : above
    const left = beside ? tip.rect.right + M : tip.rect.left + tip.rect.width / 2 - b.width / 2
    setAt({
      // Pulled back inside for a trigger near the viewport's edge, where the
      // header's wallet pill sits, and a centered bubble would hang off the screen.
      left: Math.min(Math.max(M, left), Math.max(M, window.innerWidth - b.width - M)),
      top: Math.min(Math.max(M, top), Math.max(M, window.innerHeight - b.height - M)),
    })
  }, [tip])

  if (!tip) return null
  // Hidden from the accessibility tree: the trigger carries its own label, and a
  // second reading of it is noise. It cannot be hovered either, because a bubble
  // that takes the pointer would dismiss itself.
  return createPortal(
    <div
      ref={bubble}
      {...TOP_LAYER}
      className="tip-bubble"
      aria-hidden="true"
      // Measured off-screen on the first pass, placed on the second.
      style={at ? { left: at.left, top: at.top } : { left: 0, top: 0, visibility: 'hidden' }}
    >
      {tip.text}
    </div>,
    document.body,
  )
}

/* ── Pill ── */

export type Tone = 'neutral' | 'brand' | 'ok' | 'warn' | 'err' | 'run'

// Pill is the rounded status mark: a role, a tier, a phase, a count. `dot`
// gives it a leading bullet; `pulse` makes that bullet breathe for something
// still in flight.
export function Pill({ tone = 'neutral', icon, dot, pulse, children }: { tone?: Tone; icon?: IconName; dot?: boolean; pulse?: boolean; children: ReactNode }) {
  return (
    <span className={`pill pill-${tone}` + (pulse ? ' pulse' : '')}>
      {dot && <span className="pill-dot" />}
      {icon && <Ico name={icon} size={11} w={2} />}
      {children}
    </span>
  )
}
