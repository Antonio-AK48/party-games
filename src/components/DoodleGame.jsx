import { useEffect, useMemo, useRef, useState } from 'react'
import Avatar from './Avatar'
import DoodleCanvas, { CANVAS_BG } from './DoodleCanvas'
import Scoreboard from './Scoreboard'
import TimerBar from './TimerBar'
import useNow from '../hooks/useNow'
import useDoodleHostLoop from '../hooks/useDoodleHostLoop'
import { Screen, Panel, Label, Pill } from './ui'
import { sounds } from '../lib/sound'
import {
  playAgain,
  chooseDoodleWord,
  submitDoodleGuess,
  newDoodleStrokeId,
  beginDoodleStroke,
  appendDoodleChunk,
  removeDoodleStroke,
  clearDoodleCanvas,
} from '../lib/rooms'
import {
  CHOOSE_MS,
  DRAW_MS,
  hintCells,
  isCloseGuess,
  isCorrectGuess,
  toArr,
} from '../lib/doodle'

// Big palette, laid out as columns of hue so it scans like a paint box. The
// board is dark, so there's no pure black — the darkest swatches are deep
// tones that still read. A custom picker covers anything else.
const COLORS = [
  // neutrals
  '#ffffff', '#c9c3d6', '#8b8499', '#55506a',
  // reds + pinks
  '#ff4d6b', '#e0182d', '#ff2e88', '#ff8fc2',
  // oranges + yellows
  '#ff7a1a', '#ffb800', '#eaff32', '#fff27a',
  // greens
  '#8cff5a', '#2fd15b', '#0f8a3c', '#b7ff9e',
  // blues + teals
  '#22e0ff', '#1aa8a0', '#2f7bff', '#1c3fbf',
  // purples
  '#a463ff', '#6a2fd1', '#d36bff', '#c3a3ff',
  // skin + browns
  '#ffd6b0', '#e0a87a', '#a8673f', '#5c3a21',
]
const SIZES = [
  { label: 'S', size: 2 },
  { label: 'M', size: 5 },
  { label: 'L', size: 12 },
]
const ERASER_SIZE = 20

// ---- Word banner -------------------------------------------------------------

function WordBanner({ status, isDrawer, hasSolved, word, elapsedFrac }) {
  if (status === 'doodle-reveal') {
    return (
      <div className="mb-3 text-center">
        <Label className="mb-1">the word was</Label>
        <p className="display neon text-3xl sm:text-4xl">{word}</p>
      </div>
    )
  }
  if (isDrawer || hasSolved) {
    return (
      <div className="mb-3 text-center">
        <Label className="mb-1">{isDrawer ? 'draw this' : '✓ you got it'}</Label>
        <p
          className={`display text-3xl sm:text-4xl ${
            isDrawer ? 'neon-quiet accent-text' : 'text-lime'
          }`}
        >
          {word}
        </p>
      </div>
    )
  }
  const cells = hintCells(word, elapsedFrac)
  const letters = cells.filter((c) => c !== ' ').length
  return (
    <div className="mb-3 text-center">
      <Label className="mb-2">guess the word · {letters} letters</Label>
      <p className="hud flex flex-wrap justify-center gap-x-1.5 gap-y-1 text-2xl text-bright sm:text-3xl">
        {cells.map((c, i) =>
          c === ' ' ? (
            <span key={i} className="w-4" />
          ) : (
            <span
              key={i}
              className={`inline-block w-5 text-center sm:w-6 ${
                c === '_' ? 'text-faint' : 'accent-text'
              }`}
            >
              {c}
            </span>
          )
        )}
      </p>
    </div>
  )
}

// ---- Drawer toolbar ----------------------------------------------------------

function Toolbar({ color, setColor, size, setSize, eraser, setEraser, onUndo, onClear }) {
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

function GuessForm({ onGuess }) {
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

function GuessFeed({ guesses, playersMap, myUid }) {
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

// ---- Sidebar roster ----------------------------------------------------------

function PlayerList({ playersMap, drawer, solved, points, myUid }) {
  const list = Object.entries(playersMap)
    .map(([uid, p]) => ({ uid, ...p, score: p.score || 0 }))
    .sort((a, b) => b.score - a.score)
  return (
    <Panel sm bodyClassName="p-3">
      <Label className="mb-2">players</Label>
      <ul className="space-y-1.5">
        {list.map((p) => {
          const gained = points?.[p.uid]
          return (
            <li key={p.uid} className="flex items-center gap-2">
              <Avatar name={p.name} avatar={p.avatar} className="w-7 h-7 text-xs" />
              <span className="min-w-0 flex-1 truncate text-sm">
                {p.name}
                {p.uid === myUid && <span className="text-faint"> (you)</span>}
              </span>
              {p.uid === drawer && <span title="drawing">✏️</span>}
              {solved?.[p.uid] != null && <span className="text-lime">✓</span>}
              {gained != null && (
                <span className="hud text-[0.62rem] text-lime">+{gained}</span>
              )}
              <span className="hud w-12 text-right text-sm tabular-nums">{p.score}</span>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

// ---- Main --------------------------------------------------------------------

function DoodleGame({ room, code, uid, isHost, onLeave }) {
  useDoodleHostLoop({ room, code, isHost })
  const now = useNow(250)

  const [color, setColor] = useState(COLORS[0])
  const [size, setSize] = useState(SIZES[1].size)
  const [eraser, setEraser] = useState(false)

  const status = room?.meta?.status
  const doodle = room?.doodle
  const playersMap = room?.players || {}
  const t = doodle?.turn ?? -1
  const turn = doodle?.turns?.[t] || {}
  const isDrawer = turn.drawer === uid
  const solved = turn.solved || {}
  const hasSolved = solved[uid] != null
  const solvedCount = Object.keys(solved).length

  // Sound cues: your own solve chimes in handleGuess; a tap when anyone else
  // solves; the drumroll-ding on each reveal.
  const prevSolved = useRef({ count: solvedCount, mine: hasSolved })
  useEffect(() => {
    const p = prevSolved.current
    const others = solvedCount - (hasSolved ? 1 : 0) - (p.count - (p.mine ? 1 : 0))
    if (others > 0) sounds.vote()
    prevSolved.current = { count: solvedCount, mine: hasSolved }
  }, [solvedCount, hasSolved])
  useEffect(() => {
    if (status === 'doodle-reveal') sounds.reveal()
  }, [status, t])

  if (!room?.meta) return null

  if (status === 'doodle-scoreboard') {
    const standings = toArr(room.finalStandings)
    const players =
      standings.length > 0
        ? standings
        : Object.values(playersMap).map((p) => ({
            name: p.name,
            avatar: p.avatar || null,
            score: p.score || 0,
          }))
    return (
      <div data-game="doodle">
        <Scoreboard
          players={players}
          isFinal
          isHost={isHost}
          onPlayAgain={() => playAgain(code)}
          onLeave={onLeave}
        />
      </div>
    )
  }

  if (!doodle || t < 0 || !turn.drawer) {
    return (
      <div data-game="doodle">
        <Screen width="max-w-md" className="text-center">
          <p className="text-muted">Sharpening the pencils…</p>
        </Screen>
      </div>
    )
  }

  const totalTurns = toArr(doodle.order).length
  const drawerName = playersMap[turn.drawer]?.name || 'Someone'
  const phaseEndsAt = room.meta.phaseEndsAt
  const msLeft = phaseEndsAt ? Math.max(0, phaseEndsAt - now) : 0
  const secondsLeft = phaseEndsAt ? Math.ceil(msLeft / 1000) : null
  const elapsedFrac = 1 - msLeft / DRAW_MS

  const strokeColor = eraser ? CANVAS_BG : color
  const strokeSize = eraser ? ERASER_SIZE : size

  const handleGuess = (g) => {
    const correct = isCorrectGuess(g, turn.word)
    if (correct) sounds.submit()
    submitDoodleGuess(code, t, uid, g, correct).catch(() => {})
    if (!correct && isCloseGuess(g, turn.word)) return 'close'
    return correct ? 'correct' : 'wrong'
  }

  const handleUndo = () => {
    const ids = Object.keys(turn.strokes || {}).sort()
    const last = ids[ids.length - 1]
    if (last) removeDoodleStroke(code, t, last).catch(() => {})
  }

  return (
    <div data-game="doodle">
      <Screen center={false} width="max-w-5xl">

        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="animate-blink h-1.5 w-1.5 accent-bg" />
            <span className="hud text-[0.68rem] accent-text">doodle</span>
          </div>
          <span className="hud text-[0.62rem] text-faint">
            turn {t + 1}/{totalTurns}
          </span>
        </div>

        {(status === 'doodle-choose' || status === 'doodle-drawing') && (
          <TimerBar
            secondsLeft={secondsLeft}
            total={status === 'doodle-choose' ? CHOOSE_MS / 1000 : DRAW_MS / 1000}
          />
        )}

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0">
            {status === 'doodle-choose' ? (
              <ChoosePanel
                isDrawer={isDrawer}
                drawerName={drawerName}
                drawer={playersMap[turn.drawer]}
                choices={toArr(turn.choices)}
                picked={turn.word}
                onPick={(w) => chooseDoodleWord(code, t, w).catch(() => {})}
              />
            ) : (
              <>
                <WordBanner
                  status={status}
                  isDrawer={isDrawer}
                  hasSolved={hasSolved}
                  word={turn.word || ''}
                  elapsedFrac={elapsedFrac}
                />
                <DoodleCanvas
                  strokes={turn.strokes}
                  canDraw={isDrawer && status === 'doodle-drawing'}
                  color={strokeColor}
                  size={strokeSize}
                  newStrokeId={() => newDoodleStrokeId(code, t)}
                  onBeginStroke={(id, s) =>
                    beginDoodleStroke(code, t, id, s).catch(() => {})
                  }
                  onChunk={(id, n, chunk) =>
                    appendDoodleChunk(code, t, id, n, chunk).catch(() => {})
                  }
                />
                {status === 'doodle-drawing' && isDrawer && (
                  <Toolbar
                    color={color}
                    setColor={setColor}
                    size={size}
                    setSize={setSize}
                    eraser={eraser}
                    setEraser={setEraser}
                    onUndo={handleUndo}
                    onClear={() => clearDoodleCanvas(code, t).catch(() => {})}
                  />
                )}
                {status === 'doodle-drawing' && !isDrawer && !hasSolved && (
                  <GuessForm key={t} onGuess={handleGuess} />
                )}
                {status === 'doodle-drawing' && !isDrawer && (
                  <p className="hud mt-2 text-center text-[0.62rem] text-faint">
                    {drawerName} is drawing
                  </p>
                )}
                {status === 'doodle-reveal' && (
                  <p className="mt-3 text-center text-sm text-muted">
                    {solvedCount === 0
                      ? 'Nobody got it!'
                      : `${solvedCount} player${solvedCount === 1 ? '' : 's'} got it.`}
                  </p>
                )}
              </>
            )}
          </div>

          <aside className="flex flex-col gap-4">
            <PlayerList
              playersMap={playersMap}
              drawer={turn.drawer}
              solved={solved}
              points={status === 'doodle-reveal' ? turn.result?.points : null}
              myUid={uid}
            />
            {status !== 'doodle-choose' && (
              <GuessFeed guesses={turn.guesses} playersMap={playersMap} myUid={uid} />
            )}
          </aside>
        </div>
      </Screen>
    </div>
  )
}

function ChoosePanel({ isDrawer, drawerName, drawer, choices, picked, onPick }) {
  if (isDrawer) {
    return (
      <Panel ticks glow bodyClassName="p-6 sm:p-8 text-center">
        <Label accent className="mb-2">your turn to draw</Label>
        <h2 className="display mb-6 text-3xl sm:text-4xl">Pick a word</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {choices.map((w) => (
            <button
              key={w}
              type="button"
              disabled={!!picked}
              onClick={() => onPick(w)}
              className={`cut-frame cut-sm transition hover:bg-[var(--accent)] disabled:cursor-default ${
                picked === w ? 'bg-[var(--accent)]' : ''
              }`}
            >
              <span className="cut-face cut-sm block px-4 py-5 text-xl font-bold capitalize">
                {w}
              </span>
            </button>
          ))}
        </div>
        <p className="mt-5 text-xs text-faint">
          Don&apos;t pick in time and the first one is chosen for you.
        </p>
      </Panel>
    )
  }
  return (
    <Panel bodyClassName="p-8 text-center">
      <div className="flex flex-col items-center">
        <Avatar
          name={drawer?.name}
          avatar={drawer?.avatar}
          className="mb-4 w-24 h-24 text-4xl shadow-[var(--accent-glow)]"
          cut="20%"
        />
        <Pill tone="accent" className="mb-3">✏️ up next</Pill>
        <p className="text-lg text-muted">
          <span className="font-bold text-bright">{drawerName}</span> is picking a
          word…
        </p>
      </div>
    </Panel>
  )
}

export default DoodleGame
