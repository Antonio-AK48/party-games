// ---- Doodle Teams ------------------------------------------------------------
// The team variant of Doodle. Players are split into pairs. Each turn one team
// plays: one partner draws, the other guesses — nobody else may guess. Every
// turn draws a coloured category (object / person·place·animal / action /
// food / hard) and a word from it. Get it in time and the team scores and
// goes again (up to MAX_STREAK turns in a row); miss and play passes to the
// next team. Partners swap drawer/guesser every time their team plays. First
// team to the target score wins.
//
// rooms/{code}/doodle (mode 'teams'):
//   mode: 'teams', target, drawMs
//   teams: [ { players: [uid, uid], score, next: 0|1 } ]   next = who draws next
//   currentTeam, streak, turn
//   turns: { {t}: { team, drawer, guesser, category, word, drawStartedAt,
//                   strokes, guesses, solved: { {uid}: ts },
//                   result: { correct, points, word } } }

import decks from '../data/doodle_team_words'
import { normalize, toArr } from './doodle'

export const TEAMS_MIN_PLAYERS = 4
export const TEAMS_READY_MS = 5_000
export const TEAMS_REVEAL_MS = 5_000
export const MAX_STREAK = 3

export const DRAW_TIME_OPTIONS = [20, 30, 45] // seconds
export const TARGET_OPTIONS = [5, 7, 10]
export const DEFAULT_DRAW_SECS = 30
export const DEFAULT_TARGET = 5

// The colour code. Order is the order shown in the legend.
export const CATEGORIES = [
  { id: 'object', label: 'Object', hint: 'a thing you can hold or use', color: '#eaff32', points: 1 },
  { id: 'noun', label: 'Person · Place · Animal', hint: 'who, where, or what creature', color: '#2f7bff', points: 1 },
  { id: 'action', label: 'Action', hint: 'a verb — something you do', color: '#ff7a1a', points: 1 },
  { id: 'food', label: 'Food', hint: 'anything you eat or drink', color: '#2fd15b', points: 1 },
  { id: 'hard', label: 'Hard', hint: 'tricky ideas — worth double', color: '#ff4d6b', points: 2 },
]

export function categoryById(id) {
  return CATEGORIES.find((c) => c.id === id) || CATEGORIES[0]
}

function shuffle(input) {
  const a = [...input]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

// Even player count of at least TEAMS_MIN_PLAYERS → pairs. Returns an error
// message for the lobby, or null when the room can start.
export function teamsStartProblem(playerCount) {
  if (playerCount < TEAMS_MIN_PLAYERS) {
    return `teams need ${TEAMS_MIN_PLAYERS}+ players`
  }
  if (playerCount % 2 !== 0) return 'teams need an even number of players'
  return null
}

export function buildTeams(playerUids) {
  const s = shuffle(playerUids)
  const teams = []
  for (let i = 0; i + 1 < s.length; i += 2) {
    teams.push({ players: [s[i], s[i + 1]], score: 0, next: 0 })
  }
  return teams
}

export function buildInitialTeamsState(playerUids, { drawSecs, target } = {}) {
  return {
    mode: 'teams',
    teams: buildTeams(playerUids),
    target: target || DEFAULT_TARGET,
    drawMs: (drawSecs || DEFAULT_DRAW_SECS) * 1000,
    currentTeam: -1,
    streak: 0,
    turn: -1,
  }
}

// A team can play only while both partners are still in the room.
export function teamIsComplete(team, playersMap) {
  const ps = toArr(team?.players)
  return ps.length === 2 && ps.every((u) => playersMap?.[u])
}

// Random category, then a word from it not used yet this game.
export function drawCategoryWord(usedWords = []) {
  const cat = CATEGORIES[Math.floor(Math.random() * CATEGORIES.length)]
  const used = new Set(usedWords.map(normalize))
  const deck = decks[cat.id] || []
  const fresh = deck.filter((w) => !used.has(normalize(w)))
  const pool = fresh.length ? fresh : deck
  return { category: cat.id, word: pool[Math.floor(Math.random() * pool.length)] }
}

// Who plays next. The team that just scored keeps going (up to MAX_STREAK
// turns in a row); otherwise play moves to the next complete team. Returns
// { teamIdx, streak } or null when fewer than two teams can still play.
export function pickNextTeam(state, playersMap) {
  const teams = toArr(state?.teams)
  const playable = teams.map((t) => teamIsComplete(t, playersMap))
  if (playable.filter(Boolean).length < 2) return null

  const cur = state?.currentTeam ?? -1
  const last = state?.turns?.[state?.turn]
  const streak = state?.streak || 0
  if (
    cur >= 0 &&
    playable[cur] &&
    last?.result?.correct &&
    streak < MAX_STREAK
  ) {
    return { teamIdx: cur, streak: streak + 1 }
  }
  for (let step = 1; step <= teams.length; step++) {
    const idx = (cur + step + teams.length) % teams.length
    if (playable[idx]) return { teamIdx: idx, streak: 1 }
  }
  return null
}

// Highest score wins; equal top scores are a tie (null winner).
export function teamsWinner(teams) {
  const list = toArr(teams)
  const top = Math.max(...list.map((t) => t.score || 0))
  const leaders = list
    .map((t, i) => ({ i, score: t.score || 0 }))
    .filter((t) => t.score === top)
  return leaders.length === 1 ? leaders[0].i : null
}
