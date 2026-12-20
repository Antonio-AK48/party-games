import { useEffect, useRef } from 'react'
import {
  startTeamsTurn,
  startDoodleDrawing,
  endTeamsTurn,
  endTeamsGame,
} from '../lib/rooms'
import { toArr } from '../lib/doodle'
import { categoryById, teamsWinner } from '../lib/doodleTeams'

// Host-authoritative phase pump for Doodle Teams:
//   doodle-active  → first turn
//   doodle-ready   → timer out → drawing (the "get ready" card)
//   doodle-drawing → partner guessed / timer out / a partner left → reveal
//   doodle-reveal  → timer out → a team hit the target? scoreboard : next turn
// Same "status#turn" guard as the free-for-all loop.
export default function useDoodleTeamsHostLoop({ room, code, isHost }) {
  const roomRef = useRef(room)
  const actedOnRef = useRef(null)

  useEffect(() => {
    roomRef.current = room
  }, [room])

  useEffect(() => {
    if (!isHost || !code) return
    const id = setInterval(tick, 400)
    return () => clearInterval(id)

    async function tick() {
      const r = roomRef.current
      if (!r?.meta || r.meta.gameType !== 'doodle') return
      const doodle = r.doodle
      if (doodle?.mode !== 'teams') return
      const { status, phaseEndsAt } = r.meta
      const players = r.players || {}
      const t = doodle.turn ?? -1
      const key = `${status}#${t}`
      if (actedOnRef.current) {
        if (actedOnRef.current === key) return
        actedOnRef.current = null
      }
      const turn = doodle.turns?.[t] || {}
      const expired = phaseEndsAt ? Date.now() >= phaseEndsAt : false
      const pairGone =
        turn.drawer && (!players[turn.drawer] || !players[turn.guesser])

      try {
        if (status === 'doodle-active') {
          actedOnRef.current = key
          await startTeamsTurn(code, doodle, players)
        } else if (status === 'doodle-ready') {
          if (pairGone) {
            actedOnRef.current = key
            await startTeamsTurn(code, doodle, players)
          } else if (expired) {
            actedOnRef.current = key
            await startDoodleDrawing(code, t, null, doodle.drawMs || 30_000)
          }
        } else if (status === 'doodle-drawing') {
          const correct = turn.solved?.[turn.guesser] != null
          if (correct || expired || pairGone) {
            const points = correct ? categoryById(turn.category).points : 0
            const team = toArr(doodle.teams)[turn.team] || {}
            actedOnRef.current = key
            await endTeamsTurn(
              code,
              t,
              turn.team,
              correct,
              points,
              turn.word,
              (team.score || 0) + points
            )
          }
        } else if (status === 'doodle-reveal' && expired) {
          actedOnRef.current = key
          const teams = toArr(doodle.teams)
          const target = doodle.target || 5
          if (teams.some((tm) => (tm.score || 0) >= target)) {
            await endTeamsGame(code, teamsWinner(teams))
          } else {
            await startTeamsTurn(code, doodle, players)
          }
        }
      } catch {
        actedOnRef.current = null
      }
    }
  }, [isHost, code])
}
