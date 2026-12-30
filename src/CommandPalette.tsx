import { translate as tr } from './i18n'
import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowDown, ArrowUp, CircleX, Command, CornerDownLeft, Search, type LucideIcon } from 'lucide-react'
import './command-palette.css'

export type PaletteCommand = {
  id: string
  label: string
  group: string
  keywords?: string | readonly string[]
  shortcut?: string
  run: () => void
  icon?: LucideIcon
  disabled?: boolean
}

type Props = {
  commands: readonly PaletteCommand[]
  onClose: () => void
  initialQuery?: string
  placeholder?: string
}

function normalize(text: string) {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

type Field = { text: string; compact: string; initials: string; penalty: number }
function field(text: string, penalty: number): Field {
  const value = normalize(text)
  const words = value.split(' ')
  return { text: value, compact: words.join(''), initials: words.map((x) => x[0]).join(''), penalty }
}
function fields(c: PaletteCommand) {
  const words = typeof c.keywords === 'string' ? [c.keywords] : (c.keywords ?? [])
  return [
    field(c.label, 0),
    ...words.map((word) => field(word, 13)),
    field(c.group, 30),
    field(c.id, 26),
    ...(words.length > 1 ? [field(words.join(' '), 24)] : []),
  ].filter((x) => x.text)
}

// Lower scores rank first. Keep short queries literal except for word initials.
// This avoids broad accidental matches in the long list of module names.
function score(term: string, f: Field) {
  const { text, compact, initials, penalty } = f
  if (text === term || compact === term) return penalty
  if (text.startsWith(term) || compact.startsWith(term)) return penalty + 8
  if (text.includes(' ' + term)) return penalty + 12
  if (term.length >= 2 && initials.startsWith(term)) return penalty + 16
  if (compact.includes(term)) return penalty + 20
  if (term.length < 3 || !/^\w+$/.test(term)) return Infinity
  let i = 0,
    start = -1
  for (const c of term) {
    const next = compact.indexOf(c, i)
    if (next < 0) return Infinity
    if (start === -1) start = next
    i = next + 1
  }
  const gaps = i - start - term.length
  return gaps <= term.length * 2 ? penalty + 48 + gaps + Math.min(start, 12) : Infinity
}

function matches(entries: { command: PaletteCommand; index: Field[] }[], query: string) {
  if (!query.trim()) return entries.map((x) => x.command)
  const q = normalize(query.toLowerCase())
  if (!q)
    return entries
      .filter((x) => x.command.label.includes(query.trim()) || x.command.shortcut?.includes(query.trim()))
      .map((x) => x.command)
  const terms = [...new Set(q.split(' '))]
  const out: { command: PaletteCommand; rank: number }[] = []
  for (const { command, index } of entries) {
    let rank = 0
    for (const word of terms) {
      let best = Infinity
      for (const f of index) best = Math.min(best, score(word, f))
      rank += best
      if (!Number.isFinite(rank)) break
    }
    if (!Number.isFinite(rank)) continue
    if (index[0]?.text === q) rank -= 30
    else if (index[0]?.text.startsWith(q)) rank -= 12
    out.push({ command, rank })
  }
  return out.sort((a, b) => a.rank - b.rank).map((x) => x.command)
}

export function CommandPalette({
  commands,
  onClose,
  initialQuery = '',
  placeholder = tr('Search commands…'),
}: Props) {
  const [query, change] = useState(initialQuery)
  const [selection, select] = useState<string>()
  const unique = useId()
  const input = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const pointer = useRef(false)
  const outside = useRef(false)
  const composing = useRef(false)
  const index = useMemo(() => commands.map((command) => ({ command, index: fields(command) })), [commands])
  const rows = useMemo(() => matches(index, query), [index, query])
  const enabled = useMemo(() => rows.filter((r) => !r.disabled), [rows])
  const selected = enabled.findIndex((c) => c.id === selection)
  const active = enabled[Math.max(selected, 0)]
  const activeIndex = active ? rows.indexOf(active) : -1
  const results = unique + '-results'
  const option = (i: number) => unique + '-command-' + i
  const searching = !!query.trim()
  const count = rows.length + ' ' + tr(rows.length === 1 ? 'command' : 'commands')
  const status = rows.length && !enabled.length ? tr('No available commands') : count

  useLayoutEffect(() => {
    const d = dialog.current!
    const before = document.activeElement
    d.showModal()
    input.current!.focus({ preventScroll: true })
    input.current!.select()
    return () => {
      d.close()
      if (before instanceof HTMLElement && before.isConnected && document.activeElement === document.body)
        before.focus({ preventScroll: true })
    }
  }, [])

  useLayoutEffect(() => {
    if (pointer.current) return
    const box = list.current
    if (!box) return
    const row = box.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!row || activeIndex === 0) {
      box.scrollTop = 0
      return
    }
    const area = box.getBoundingClientRect()
    const r = row.getBoundingClientRect()
    if (r.top < area.top + 6) box.scrollTop += r.top - area.top - 6
    if (r.bottom > area.bottom - 6) box.scrollTop += r.bottom - area.bottom + 6
  }, [activeIndex, query])

  function search(value: string) {
    pointer.current = false
    select(undefined)
    change(value)
  }
  function dismiss(action?: PaletteCommand) {
    if (action?.disabled || !dialog.current?.open) return
    // Restore the old focus before a command can open another modal or file picker.
    dialog.current.close()
    onClose()
    action?.run()
  }
  function keyDown(e: KeyboardEvent<HTMLDialogElement>) {
    // Keep workstation hotkeys and the MIDI keyboard out of text input.
    e.stopPropagation()
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
      e.preventDefault()
      if (!e.repeat) dismiss()
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      const elements = [...e.currentTarget.querySelectorAll<HTMLElement>('input,button')]
      const at = elements.indexOf(document.activeElement as HTMLElement)
      elements[(at + (e.shiftKey ? -1 : 1) + elements.length) % elements.length].focus()
      return
    }
    if (e.key === 'Enter' && e.target === input.current) {
      e.preventDefault()
      if (!e.repeat && active) dismiss(active)
      return
    }
    const n = enabled.length
    if (!n) return
    const at = Math.max(0, selected)
    const page = Math.max(1, Math.floor((list.current?.clientHeight ?? 240) / 42) - 1)
    let next: number
    switch (e.key) {
      case 'ArrowDown':
        next = (at + 1) % n
        break
      case 'ArrowUp':
        next = (at + n - 1) % n
        break
      case 'PageUp':
        next = Math.max(0, at - page)
        break
      case 'PageDown':
        next = Math.min(n - 1, at + page)
        break
      case 'Home':
      case 'End':
        if (query && !(e.ctrlKey || e.metaKey)) return
        next = e.key === 'Home' ? 0 : n - 1
        break
      default:
        return
    }
    e.preventDefault()
    pointer.current = false
    input.current?.focus({ preventScroll: true })
    select(enabled[next].id)
  }
  return (
    <dialog
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      className="wl-commands"
      onCancel={(e) => {
        e.preventDefault()
        if (!composing.current) dismiss()
      }}
      onPointerDown={(e) => {
        outside.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (outside.current && e.target === e.currentTarget) dismiss()
      }}
      onKeyDown={keyDown}
    >
      <div className="wl-commands-body">
        <div className="wl-commands-input">
          <Search size={22} aria-hidden="true" />
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-label="Search commands"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={placeholder}
            value={query}
            maxLength={220}
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={results}
            aria-activedescendant={active ? option(activeIndex) : undefined}
            onCompositionStart={() => {
              composing.current = true
            }}
            onCompositionEnd={() => {
              composing.current = false
            }}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                search('')
                input.current?.focus()
              }}
            >
              <CircleX size={17} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="wl-commands-close"
            aria-label="Close command palette"
            onClick={() => dismiss()}
          >
            <kbd>esc</kbd>
          </button>
        </div>
        <div ref={list} id={results} className="wl-commands-list" role="listbox" aria-label="Commands">
          {rows.map((c, i) => {
            const Icon = c.icon ?? Command
            const current = c === active
            return (
              <Fragment key={c.id}>
                {!searching && c.group && rows[i - 1]?.group !== c.group && (
                  <div role="presentation" aria-hidden="true" className="wl-commands-heading">
                    {c.group}
                  </div>
                )}
                <div
                  id={option(i)}
                  role="option"
                  aria-label={c.label}
                  aria-selected={current}
                  aria-disabled={!!c.disabled}
                  aria-describedby={option(i) + '-detail'}
                  title={c.label}
                  className="wl-commands-row"
                  onPointerMove={(e) => {
                    if (!c.disabled && e.pointerType === 'mouse' && (e.movementX || e.movementY)) {
                      pointer.current = true
                      select(c.id)
                    }
                  }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => dismiss(c)}
                >
                  <Icon size={17} aria-hidden="true" />
                  <span className="wl-commands-label">{c.label}</span>
                  <span id={option(i) + '-detail'} className="wl-commands-meta">
                    <span className={searching ? 'wl-commands-group' : 'wl-commands-sr'}>{c.group}</span>
                    {c.disabled ? <span>Unavailable</span> : c.shortcut ? <kbd>{c.shortcut}</kbd> : null}
                  </span>
                </div>
              </Fragment>
            )
          })}
        </div>
        {!rows.length && (
          <div className="wl-commands-empty">
            <strong>No matching commands</strong>
            <span>Try a different name or keyword.</span>
          </div>
        )}
        <div className="wl-commands-footer">
          <span role="status" aria-live="polite" aria-atomic="true">
            {status}
          </span>
          {!!enabled.length && (
            <div aria-hidden="true">
              <kbd>
                <ArrowUp size={12} />
              </kbd>
              <kbd>
                <ArrowDown size={12} />
              </kbd>
              <span>Navigate</span>
              <kbd>
                <CornerDownLeft size={12} />
              </kbd>
              <span>Run</span>
            </div>
          )}
        </div>
      </div>
    </dialog>
  )
}
