import { useEffect, useState } from 'react'
import confetti from 'canvas-confetti'
import Avatar from './Avatar'
import DoodleCanvas, { CANVAS_BG } from './DoodleCanvas'
import TimerBar from './TimerBar'
import useNow from '../hooks/useNow'
import useDoodleTeamsHostLoop from '../hooks/useDoodleTeamsHostLoop'
import { Screen, Label, Btn } from './ui'
import { Toolbar, GuessForm, GuessFeed } from './DoodleParts'
import { sounds } from '../lib/sound'
import {
  playAgain,
  submitDoodleGuess,
  newDoodleStrokeId,
  beginDoodleStroke,
  appendDoodleChunk,
  removeDoodleStroke,
  clearDoodleCanvas,
} from '../lib/rooms'
import {
  COLORS,
  SIZES,
  ERASER_SIZE,
  isCloseGuess,
  isCorrectGuess,
  toArr,
} from '../lib/doodle'
import {
  CATEGORIES,
  MAX_STREAK,
  TEAMS_READY_MS,
  categoryById,
} from '../lib/doodleTeams'

// ---- Category colour code -----------------------------------------------------

function CategoryChip({ cat, big = false }) {
  return (
    <span
      style={{ '--cut': big ? '8px' : '5px', backgroundColor: cat.color }}
      className={`cut hud inline-flex items-center gap-1.5 font-bold text-ink ${
        big ? 'px-4 py-2 text-sm' : 'px-2 py-1 text-[0.58rem]'
      }`}
    >
      {cat.label}
      {cat.points > 1 && <span>· ×{cat.points}</span>}
    </span>
  )
}

// Always on screen, so everyone learns what each colour means.
function Legend({ active }) {
  return (
    <div className="mb-4 flex flex-wrap justify-center gap-1.5">
      {CATEGORIES.map((c) => (
        <span
          key={c.id}
          className={`transition ${active && active !== c.id ? 'opacity-35' : ''}`}
        >
          <CategoryChip cat={c} />
        </span>
      ))}
    </div>
  )
}

// ---- Teams strip ----------------------------------------------------------------

function TeamCard({ index, team, playersMap, active, turn, target, myUid }) {
  const pair = toArr(team.players)
  return (
    <div
      className={`cut-frame cut-sm transition ${
        active ? 'bg-[var(--accent)] shadow-[var(--accent-glow)]' : 'bg-line'
      }`}
    >
      <div className={`cut-face cut-sm p-3 ${active ? 'bg-[var(--accent)]/10' : ''}`}>
        <div className="mb-2 flex items-baseline justify-between">
          <span
            className={`hud whitespace-nowrap text-[0.62rem] ${active ? 'accent-text' : 'text-faint'}`}
          >
            {active ? '▶ ' : ''}team {index + 1}
          </span>
          <span className="hud whitespace-nowrap text-2xl tabular-nums">
            {team.score || 0}
            <span className="text-[0.6rem] text-faint">/{target}</span>
          </span>
        </div>
        <ul className="space-y-1">
          {pair.map((u) => {
            const p = playersMap[u]
            const role =
              active && turn?.drawer === u
                ? '✏️'
                : active && turn?.guesser === u
                  ? '💬'
                  : null
            return (
              <li key={u} className={`flex items-center gap-2 ${p ? '' : 'opacity-40'}`}>
                <Avatar name={p?.name} avatar={p?.avatar} className="w-6 h-6 text-xs" />
                <span className="min-w-0 flex-1 truncate text-sm">
                  {p?.name || 'left'}
                  {u === myUid && <span className="text-faint"> (you)</span>}
                </span>
                {role && <span>{role}</span>}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

// One-line scores for the drawing/reveal screens, so the canvas and the
// drawer's tools (or the guess box) fit on a phone without scrolling.
function ScoreStrip({ teams, activeIdx, target, playersMap }) {
  return (
    <div className="mb-3 flex flex-wrap gap-1.5">
      {teams.map((tm, i) => {
        const active = i === activeIdx
        const initials = toArr(tm.players)
          .map((u) => (playersMap[u]?.name || '?')[0].toUpperCase())
          .join('+')
        return (
          <span
            key={i}
            style={{ '--cut': '6px' }}
            className={`cut hud inline-flex flex-1 items-center justify-between gap-2 whitespace-nowrap border px-2.5 py-1.5 text-[0.62rem] ${
              active
                ? 'border-[var(--accent)] bg-[var(--accent)]/15 accent-text'
                : 'border-line bg-surface text-faint'
            }`}
          >
            <span>
              {active ? '▶ ' : ''}t{i + 1} · {initials}
            </span>
            <span className="text-sm tabular-nums text-bright">
              {tm.score || 0}
              <span className="text-[0.55rem] text-faint">/{target}</span>
            </span>
          </span>
        )
      })}
    </div>
  )
}

// ---- Final scoreboard -------------------------------------------------------------

function TeamsScoreboard({ doodle, playersMap, isHost, onPlayAgain, onLeave }) {
  const teams = toArr(doodle.teams).map((t, i) => ({ ...t, i }))
  const winner = doodle.winner ?? -1
  const sorted = [...teams].sort((a, b) => (b.score || 0) - (a.score || 0))
  const names = (t) =>
    toArr(t.players)
      .map((u) => playersMap[u]?.name || 'someone')
      .join(' & ')

  useEffect(() => {
    if (winner < 0) return
    sounds.winner()
    confetti({ particleCount: 140, spread: 80, origin: { y: 0.4 } })
    const id = setTimeout(() => {
      confetti({ particleCount: 60, angle: 60, spread: 65, origin: { x: 0, y: 0.6 } })
      confetti({ particleCount: 60, angle: 120, spread: 65, origin: { x: 1, y: 0.6 } })
    }, 400)
    return () => clearTimeout(id)
  }, [winner])

  return (
    <Screen>
      <div className="mb-10 text-center">
        {winner >= 0 ? (
          <>
            <Label accent className="mb-4">winners</Label>
            <h2
              data-text={`Team ${winner + 1}`}
              className="glitch display neon text-5xl sm:text-7xl"
            >
              Team {winner + 1}
            </h2>
            <p className="mt-4 text-lg text-muted">{names(teams[winner] || {})}</p>
          </>
        ) : (
          <>
            <Label className="mb-4">final result</Label>
            <h2 className="display neon text-4xl sm:text-6xl">It&apos;s a tie</h2>
          </>
        )}
      </div>

      <ol className="space-y-2.5">
        {sorted.map((t, rank) => (
          <li
            key={t.i}
            className={`cut-frame cut-sm ${
              t.i === winner ? 'bg-[var(--accent)] shadow-[var(--accent-glow)]' : 'bg-line'
            }`}
          >
            <div className="cut-face cut-sm flex items-center gap-4 p-4">
              <span className="hud w-8 text-lg tabular-nums text-faint">
                {String(rank + 1).padStart(2, '0')}
              </span>
              <span className="flex -space-x-2">
                {toArr(t.players).map((u) => (
                  <Avatar
                    key={u}
                    name={playersMap[u]?.name}
                    avatar={playersMap[u]?.avatar}
                    className="w-10 h-10 text-base"
                  />
                ))}
              </span>
              <span className="min-w-0 flex-1">
                <span className="hud block text-[0.6rem] text-faint">team {t.i + 1}</span>
                <span className="block truncate font-semibold">{names(t)}</span>
              </span>
              <span className="hud text-2xl tabular-nums">{t.score || 0}</span>
            </div>
          </li>
        ))}
      </ol>

      <div className="mt-10 flex flex-col gap-3 sm:flex-row">
        {isHost ? (
          <Btn onClick={onPlayAgain} className="flex-1">
            ↻ play again
          </Btn>
        ) : (
          <div className="cut-frame cut-sm flex-1 bg-line">
            <div className="cut-face bg-surface px-5 py-3.5 text-center">
              <span className="hud text-sm text-faint">waiting for the host…</span>
            </div>
          </div>
        )}
        <Btn variant="ghost" onClick={onLeave} className="sm:w-48">
          back to home
        </Btn>
      </div>
    </Screen>
  )
}

// ---- Main ---------------------------------------------------------------------------

function DoodleTeamsGame({ room, code, uid, isHost, onLeave }) {
  useDoodleTeamsHostLoop({ room, code, isHost })
  const now = useNow(250)

  const [color, setColor] = useState(COLORS[0])
  const [size, setSize] = useState(SIZES[1].size)
  const [eraser, setEraser] = useState(false)

  const status = room?.meta?.status
  const doodle = room?.doodle || {}
  const playersMap = room?.players || {}
  const t = doodle.turn ?? -1
  const turn = doodle.turns?.[t] || {}
  const correct = turn.result?.correct

  useEffect(() => {
    if (status !== 'doodle-reveal') return
    if (correct) sounds.submit()
    else sounds.reveal()
  }, [status, t, correct])

  if (status === 'doodle-scoreboard') {
    return (
      <TeamsScoreboard
        doodle={doodle}
        playersMap={playersMap}
        isHost={isHost}
        onPlayAgain={() => playAgain(code)}
        onLeave={onLeave}
      />
    )
  }

  if (t < 0 || !turn.drawer) {
    return (
      <Screen width="max-w-md" className="text-center">
        <p className="text-muted">Pairing up the teams…</p>
      </Screen>
    )
  }

  const teams = toArr(doodle.teams)
  const target = doodle.target || 5
  const drawMs = doodle.drawMs || 30_000
  const cat = categoryById(turn.category)
  const role =
    turn.drawer === uid ? 'drawer' : turn.guesser === uid ? 'guesser' : 'watcher'
  const drawerName = playersMap[turn.drawer]?.name || 'Someone'
  const guesserName = playersMap[turn.guesser]?.name || 'Someone'
  const phaseEndsAt = room.meta.phaseEndsAt
  const secondsLeft = phaseEndsAt
    ? Math.ceil(Math.max(0, phaseEndsAt - now) / 1000)
    : null
  const goesAgain =
    correct &&
    (doodle.streak || 0) < MAX_STREAK &&
    (teams[turn.team]?.score || 0) < target

  const handleGuess = (g) => {
    const ok = isCorrectGuess(g, turn.word)
    submitDoodleGuess(code, t, uid, g, ok).catch(() => {})
    if (ok) return 'correct'
    return isCloseGuess(g, turn.word) ? 'close' : 'wrong'
  }

  const handleUndo = () => {
    const ids = Object.keys(turn.strokes || {}).sort()
    const last = ids[ids.length - 1]
    if (last) removeDoodleStroke(code, t, last).catch(() => {})
  }

  // What this player sees of the word: the drawer and the other teams know
  // it; only the guesser sees blanks.
  const letterCount = (turn.word || '').replace(/[^a-z0-9]/gi, '').length
  const wordLine =
    role === 'guesser' && status !== 'doodle-reveal' ? (
      <p className="hud text-xl tracking-[0.3em] text-bright sm:text-3xl">
        {(turn.word || '')
          .split('')
          .map((c) => (/[a-z0-9]/i.test(c) ? '_' : c === ' ' ? '  ' : c))
          .join('')}
        <span className="ml-3 align-middle text-xs tracking-normal text-faint">
          {letterCount} letters
        </span>
      </p>
    ) : (
      <p className="display neon-quiet text-2xl sm:text-4xl">{turn.word}</p>
    )

  return (
    <Screen center={false} width="max-w-5xl">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="animate-blink h-1.5 w-1.5 accent-bg" />
          <span className="hud text-[0.68rem] accent-text">doodle · teams</span>
        </div>
        <span className="hud text-[0.62rem] text-faint">first to {target}</span>
      </div>

      {status !== 'doodle-ready' && (
        <ScoreStrip
          teams={teams}
          activeIdx={turn.team}
          target={target}
          playersMap={playersMap}
        />
      )}

      {status === 'doodle-ready' && (
      <>
      <div className={`mb-4 grid gap-2.5 ${teams.length > 2 ? 'sm:grid-cols-3' : 'grid-cols-2'}`}>
        {teams.map((tm, i) => (
          <TeamCard
            key={i}
            index={i}
            team={tm}
            playersMap={playersMap}
            active={i === turn.team}
            turn={turn}
            target={target}
            myUid={uid}
          />
        ))}
      </div>

      <Legend active={turn.category} />
      </>
      )}

      {status === 'doodle-ready' && (
        <ReadyCard
          cat={cat}
          role={role}
          word={turn.word}
          teamNo={turn.team + 1}
          drawerName={drawerName}
          guesserName={guesserName}
          secondsLeft={secondsLeft}
        />
      )}

      {status === 'doodle-drawing' && (
        <TimerBar compact secondsLeft={secondsLeft} total={drawMs / 1000} />
      )}

      {(status === 'doodle-drawing' || status === 'doodle-reveal') && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0">
            <div className="mb-2 flex flex-col items-center gap-1 text-center">
              {status === 'doodle-reveal' && <CategoryChip cat={cat} />}
              {status === 'doodle-reveal' ? (
                <RevealLine
                  correct={correct}
                  points={turn.result?.points || 0}
                  word={turn.word}
                  teamNo={turn.team + 1}
                  goesAgain={goesAgain}
                />
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <CategoryChip cat={cat} />
                    <Label>
                    {role === 'drawer'
                      ? `draw this for ${guesserName}`
                      : role === 'guesser'
                        ? `${drawerName} is drawing for you`
                        : `${drawerName} → ${guesserName}`}
                    </Label>
                  </div>
                  {wordLine}
                </>
              )}
            </div>
            <DoodleCanvas
              strokes={turn.strokes}
              canDraw={role === 'drawer' && status === 'doodle-drawing'}
              color={eraser ? CANVAS_BG : color}
              size={eraser ? ERASER_SIZE : size}
              newStrokeId={() => newDoodleStrokeId(code, t)}
              onBeginStroke={(id, s) => beginDoodleStroke(code, t, id, s).catch(() => {})}
              onChunk={(id, n, chunk) =>
                appendDoodleChunk(code, t, id, n, chunk).catch(() => {})
              }
            />
            {status === 'doodle-drawing' && role === 'drawer' && (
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
            {status === 'doodle-drawing' && role === 'guesser' && (
              <GuessForm key={t} onGuess={handleGuess} />
            )}
            {status === 'doodle-drawing' && role === 'watcher' && (
              <p className="hud mt-3 text-center text-[0.62rem] text-faint">
                only {guesserName} can guess this one — no shouting!
              </p>
            )}
          </div>
          <aside>
            <GuessFeed guesses={turn.guesses} playersMap={playersMap} myUid={uid} />
          </aside>
        </div>
      )}
    </Screen>
  )
}

function ReadyCard({ cat, role, word, teamNo, drawerName, guesserName, secondsLeft }) {
  return (
    <div
      className="cut-frame mx-auto max-w-xl"
      style={{ backgroundColor: cat.color }}
    >
      <div
        className="cut-face p-6 text-center sm:p-7"
        style={{
          backgroundColor: `color-mix(in srgb, ${cat.color} 14%, var(--color-surface))`,
        }}
      >
        <span className="mb-4 inline-block">
          <CategoryChip cat={cat} big />
        </span>
        <p className="mb-5 text-sm text-muted">{cat.hint}</p>
        <p className="mb-5 text-base sm:text-lg">
          <span className="font-bold">Team {teamNo}</span> ·{' '}
          <span className="font-semibold">{drawerName}</span> draws ✏️{' '}
          <span className="font-semibold">{guesserName}</span> guesses 💬
        </p>
        {role === 'drawer' ? (
          <>
            <Label className="mb-1">your word</Label>
            <p className="display neon break-words text-4xl sm:text-5xl">{word}</p>
          </>
        ) : role === 'guesser' ? (
          <p className="display neon-quiet text-3xl">Get ready to guess!</p>
        ) : (
          <>
            <Label className="mb-1">the word (shh)</Label>
            <p className="display text-3xl text-muted">{word}</p>
          </>
        )}
        <p className="hud mt-6 text-[0.65rem] text-faint">
          drawing starts in {secondsLeft ?? Math.ceil(TEAMS_READY_MS / 1000)}…
        </p>
      </div>
    </div>
  )
}

function RevealLine({ correct, points, word, teamNo, goesAgain }) {
  return correct ? (
    <div>
      <p className="display text-2xl text-lime sm:text-4xl">✓ {word}</p>
      <p className="hud mt-1 text-[0.7rem] text-lime">
        +{points} team {teamNo}
        {goesAgain ? ' · they go again!' : ''}
      </p>
    </div>
  ) : (
    <div>
      <p className="hud text-[0.68rem] text-rose">time&apos;s up — the word was</p>
      <p className="display text-2xl sm:text-4xl">{word}</p>
      <p className="hud mt-1 text-[0.65rem] text-faint">next team&apos;s up</p>
    </div>
  )
}

export default DoodleTeamsGame
