import { useEffect, useRef, useState } from 'react'
import Avatar from './Avatar'
import DoodleCanvas, { CANVAS_BG } from './DoodleCanvas'
import Scoreboard from './Scoreboard'
import DoodleTeamsGame from './DoodleTeamsGame'
import TimerBar from './TimerBar'
import useNow from '../hooks/useNow'
import useDoodleHostLoop from '../hooks/useDoodleHostLoop'
import { Screen, Panel, Label, Pill } from './ui'
import {
  Toolbar,
  GuessForm,
  GuessFeed,
} from './DoodleParts'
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
  COLORS,
  SIZES,
  ERASER_SIZE,
} from '../lib/doodle'

// ---- Word banner -------------------------------------------------------------

function WordBanner({ status, isDrawer, hasSolved, word, elapsedFrac }) {
  if (status === 'doodle-reveal') {
    return (
      <div className="mb-2 text-center">
        <Label className="mb-1">the word was</Label>
        <p className="display neon text-2xl sm:text-4xl">{word}</p>
      </div>
    )
  }
  if (isDrawer || hasSolved) {
    return (
      <div className="mb-2 text-center">
        <Label className="mb-1">{isDrawer ? 'draw this' : '✓ you got it'}</Label>
        <p
          className={`display text-2xl sm:text-4xl ${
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
    <div className="mb-2 text-center">
      <Label className="mb-1">guess the word · {letters} letters</Label>
      <p className="hud flex flex-wrap justify-center gap-x-1.5 gap-y-1 text-xl text-bright sm:text-3xl">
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

function DoodleFfaGame({ room, code, uid, isHost, onLeave }) {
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
            compact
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

// Doodle has two modes, fixed when the game starts: free-for-all (everyone
// guesses every drawing) and teams (pairs; only your partner guesses).
function DoodleGame(props) {
  if (props.room?.doodle?.mode === 'teams') {
    return (
      <div data-game="doodle">
        <DoodleTeamsGame {...props} />
      </div>
    )
  }
  return <DoodleFfaGame {...props} />
}

export default DoodleGame
