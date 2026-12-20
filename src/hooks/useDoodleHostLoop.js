import { useEffect, useRef } from 'react'
import {
  startDoodleTurn,
  startDoodleDrawing,
  endDoodleTurn,
} from '../lib/rooms'
import { scoreTurn, toArr } from '../lib/doodle'

// Host-authoritative phase pump for Doodle. Same shape as the other games'
// loops: only the host's tab writes transitions, everyone else renders.
//   doodle-active  → open the first turn
//   doodle-choose  → drawer picked (or timer ran out → auto-pick) → drawing
//   doodle-drawing → everyone solved / timer out / drawer left → score + reveal
//   doodle-reveal  → timer out → next turn, or the final scoreboard
//
// actedOnRef holds the phase key ("status#turn") we last acted on. Every
// transition changes that key, so until the write is echoed back we skip ticks
// rather than double-firing (choose → choose on a skipped turn included).
export default function useDoodleHostLoop({ room, code, isHost }) {
  const roomRef = useRef(room)
  const actedOnRef = useRef(null)

  useEffect(() => {
    roomRef.current = room
  }, [room])

  useEffect(() => {
    if (!isHost || !code) return
    const id = setInterval(tick, 500)
    return () => clearInterval(id)

    async function tick() {
      const r = roomRef.current
      if (!r?.meta || r.meta.gameType !== 'doodle') return
      const { status, phaseEndsAt } = r.meta

      const doodle = r.doodle
      if (!doodle || doodle.mode === 'teams') return
      const players = r.players || {}
      const t = doodle.turn ?? -1
      const key = `${status}#${t}`
      if (actedOnRef.current) {
        if (actedOnRef.current === key) return
        actedOnRef.current = null
      }
      const turn = doodle.turns?.[t] || {}
      const expired = phaseEndsAt ? Date.now() >= phaseEndsAt : false
      const drawerGone = turn.drawer && !players[turn.drawer]

      try {
        if (status === 'doodle-active') {
          actedOnRef.current = key
          await startDoodleTurn(code, 0, doodle, players)
        } else if (status === 'doodle-choose') {
          if (drawerGone) {
            actedOnRef.current = key
            await startDoodleTurn(code, t + 1, doodle, players)
          } else if (turn.word) {
            actedOnRef.current = key
            await startDoodleDrawing(code, t)
          } else if (expired) {
            actedOnRef.current = key
            await startDoodleDrawing(code, t, toArr(turn.choices)[0])
          }
        } else if (status === 'doodle-drawing') {
          const guessers = Object.keys(players).filter((u) => u !== turn.drawer)
          const solved = turn.solved || {}
          const allSolved =
            guessers.length > 0 && guessers.every((u) => solved[u] != null)
          if (expired || allSolved || drawerGone) {
            const points = scoreTurn(turn, guessers)
            const scores = {}
            Object.entries(points).forEach(([uid, pts]) => {
              if (players[uid]) scores[uid] = (players[uid].score || 0) + pts
            })
            actedOnRef.current = key
            await endDoodleTurn(code, t, turn.word, points, scores)
          }
        } else if (status === 'doodle-reveal' && expired) {
          // Either the next turn's 'doodle-choose' or 'doodle-scoreboard'.
          actedOnRef.current = key
          await startDoodleTurn(code, t + 1, doodle, players)
        }
      } catch {
        actedOnRef.current = null
      }
    }
  }, [isHost, code])
}
