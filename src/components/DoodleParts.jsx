import { useEffect, useMemo, useRef, useState } from 'react'
import { Panel, Label } from './ui'
import { COLORS, SIZES } from '../lib/doodle'

// Pieces shared by both Doodle modes (free-for-all and teams): the drawer's
// paint box and the guess box + feed.

// ---- Drawer toolbar ----------------------------------------------------------

export function Toolbar({ color, setColor, size, setSize, eraser, setEraser, onUndo, onClear }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap items-center gap-1">
        {COLORS.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`colour ${c}`}
            onClick={() => {
              setColor(c)
              setEraser(false)
            }}
            style={{ backgroundColor: c, '--cut': '5px' }}
            className={`cut h-7 w-7 transition sm:h-8 sm:w-8 ${
              !eraser && color === c
                ? 'scale-110 shadow-[inset_0_0_0_3px_var(--color-ink)]'
                : 'opacity-85 hover:opacity-100'
            }`}
          />
        ))}
        {/* Anything not in the box: the native picker, showing the current
            custom colour when one is selected. */}
        <label
          title="Custom colour"
          style={{
            '--cut': '5px',
            background: COLORS.includes(color)
              ? 'conic-gradient(#ff4d6b, #ffb800, #eaff32, #8cff5a, #22e0ff, #2f7bff, #a463ff, #ff2e88, #ff4d6b)'
              : color,
          }}
          className={`cut relative h-7 w-7 cursor-pointer sm:h-8 sm:w-8 ${
            !eraser && !COLORS.includes(color)
              ? 'scale-110 shadow-[inset_0_0_0_3px_var(--color-ink)]'
              : ''
          }`}
        >
          <input
            type="color"
            value={color}
            onChange={(e) => {
              setColor(e.target.value)
              setEraser(false)
            }}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>
      </div>
      <span className="mx-1 hidden h-7 w-px bg-line sm:block" />
      <div className="flex gap-1.5">
        {SIZES.map((s) => (
          <ToolBtn
            key={s.label}
            active={!eraser && size === s.size}
            onClick={() => {
              setSize(s.size)
              setEraser(false)
            }}
          >
            {s.label}
          </ToolBtn>
        ))}
        <ToolBtn active={eraser} onClick={() => setEraser(!eraser)}>
          eraser
        </ToolBtn>
      </div>
      <div className="ml-auto flex gap-1.5">
        <ToolBtn onClick={onUndo}>↶ undo</ToolBtn>
        <ToolBtn onClick={onClear} danger>
          clear
        </ToolBtn>
      </div>
    </div>
  )
}

function ToolBtn({ children, active, danger, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ '--cut': '6px' }}
      className={`cut hud h-9 min-w-9 border px-2.5 text-[0.62rem] transition ${
        active
          ? 'border-[var(--accent)] bg-[var(--accent)] text-ink'
          : danger
            ? 'border-rose/50 bg-surface text-rose hover:bg-rose/15'
            : 'border-line-bright bg-surface text-muted hover:text-bright'
      }`}
    >
      {children}
    </button>
  )
}

// ---- Guessing ----------------------------------------------------------------

export function GuessForm({ onGuess }) {
  const [text, setText] = useState('')
  // Private feedback on your last guess — never written to the room.
  const [note, setNote] = useState(null)

  // onGuess returns 'close' / 'wrong' / 'correct'. Only this guesser sees
  // the verdict; everyone else just sees the guess in the feed.
  const handle = (e) => {
    e.preventDefault()
    const g = text.trim()
    if (!g) return
    const res = onGuess(g)
    setNote(
      res === 'close'
        ? { tone: 'close', text: `“${g}” is so close!` }
        : res === 'wrong'
          ? { tone: 'wrong', text: `✗ “${g}” isn’t it — keep guessing` }
          : null
    )
    setText('')
  }

  return (
    <form onSubmit={handle} className="mt-3">
      <div className="flex gap-2">
        <div className="cut-frame cut-sm flex-1 bg-line transition focus-within:bg-[var(--accent)]">
          <input
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              if (note) setNote(null)
            }}
            maxLength={40}
            autoFocus
            autoComplete="off"
            autoCapitalize="off"
            enterKeyHint="send"
            placeholder="type your guess…"
            className="cut-face w-full bg-surface px-4 py-3 text-bright placeholder:text-faint focus:outline-none"
          />
        </div>
        <button
          type="submit"
          className="cut cut-sm hud shrink-0 bg-[var(--accent)] px-5 text-sm font-bold text-ink hover:brightness-115"
        >
          guess
        </button>
      </div>
      {note && (
        <p
          key={note.text}
          className={`hud animate-rise mt-2 text-[0.68rem] ${
            note.tone === 'close' ? 'text-amber' : 'text-rose'
          }`}
        >
          {note.text}
        </p>
      )}
    </form>
  )
}

export function GuessFeed({ guesses, playersMap, myUid }) {
  const listRef = useRef(null)
  const items = useMemo(() => {
    const g = guesses || {}
    return Object.keys(g)
      .sort()
      .map((k) => ({ id: k, ...g[k] }))
      .slice(-60)
  }, [guesses])

  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [items.length])

  return (
    <Panel sm bodyClassName="p-3">
      <Label className="mb-2">guesses</Label>
      <ul ref={listRef} className="max-h-64 space-y-1 overflow-y-auto pr-1 text-sm lg:max-h-80">
        {items.length === 0 && (
          <li className="text-faint">No guesses yet…</li>
        )}
        {items.map((it) => {
          const name = playersMap[it.uid]?.name || 'Someone'
          const mine = it.uid === myUid
          return it.correct ? (
            <li key={it.id} className="font-semibold text-lime">
              ✓ {mine ? 'You' : name} got it!
            </li>
          ) : (
            <li key={it.id} className="break-words">
              <span className={mine ? 'accent-text font-semibold' : 'text-muted'}>
                {name}:
              </span>{' '}
              <span className="text-bright">{it.text}</span>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

