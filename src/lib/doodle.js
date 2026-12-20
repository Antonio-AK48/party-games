// ---- Doodle (draw-and-guess) game logic -------------------------------------
// Each turn one player is the drawer: they pick one of WORD_CHOICES words, then
// draw it live on a shared canvas while everyone else types guesses. Faster
// correct guesses score more; the drawer scores for every player who gets it.
// Every player draws the same number of times (see turnsPerPlayer).
//
// Pure helpers only — no Firebase, no React. Writers live in rooms.js and the
// phase pump in useDoodleHostLoop.
//
// rooms/{code}/doodle:
//   order:  [uid, …]          one entry per turn (drawer for that turn)
//   turn:   index into order  (current turn)
//   turns:  { {t}: { drawer, choices:[w,w,w], word, drawStartedAt (server ts),
//                    strokes: { {pushId}: { color, size, c: { {n}: "x,y;x,y" } } },
//                    guesses: { {pushId}: { uid, text?, correct?, at } },
//                    solved:  { {uid}: server ts },
//                    result:  { word, points: { {uid}: n } } } }

import words from '../data/doodle_words'

export const DOODLE_MIN_PLAYERS = 2
export const WORD_CHOICES = 3
export const CHOOSE_MS = 15_000
export const DRAW_MS = 80_000
export const DOODLE_REVEAL_MS = 6_000

export const GUESS_MAX_POINTS = 150
export const GUESS_MIN_POINTS = 50
export const DRAWER_MAX_POINTS = 100

function shuffle(input) {
  const a = [...input]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export function toArr(x) {
  if (!x) return []
  if (Array.isArray(x)) return x.filter((v) => v != null)
  return Object.values(x)
}

// Small groups draw twice so the game isn't over in five minutes; bigger
// groups once so it doesn't drag.
export function turnsPerPlayer(playerCount) {
  return playerCount <= 4 ? 2 : 1
}

// Drawer order for the whole game: one shuffled lap, repeated.
export function buildDoodleOrder(playerUids) {
  const lap = shuffle(playerUids)
  const laps = turnsPerPlayer(playerUids.length)
  return Array.from({ length: laps }, () => lap).flat()
}

// WORD_CHOICES fresh words, avoiding any already used this game.
export function drawWordChoices(usedWords = []) {
  const used = new Set(usedWords.map(normalize))
  const fresh = words.filter((w) => !used.has(normalize(w)))
  return shuffle(fresh.length >= WORD_CHOICES ? fresh : words).slice(
    0,
    WORD_CHOICES
  )
}

// ---- Guess checking ---------------------------------------------------------

// Lowercase, strip accents and punctuation, drop all whitespace — so
// "Ice-Cream", "ice cream" and "icecream" are the same guess.
export function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '')
}

export function isCorrectGuess(guess, word) {
  const g = normalize(guess)
  if (!g) return false
  const w = normalize(word)
  // Accept a trailing plural "s" either way (cat/cats).
  return g === w || g === `${w}s` || `${g}s` === w
}

function editDistance(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]
    dp[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]
      dp[j] = Math.min(
        dp[j] + 1,
        dp[j - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
      prev = tmp
    }
  }
  return dp[b.length]
}

// One typo away (two for long words) — the guesser gets a private "so close".
export function isCloseGuess(guess, word) {
  const g = normalize(guess)
  const w = normalize(word)
  if (!g || w.length < 4 || g === w) return false
  return editDistance(g, w) <= (w.length >= 8 ? 2 : 1)
}

// ---- Hints ------------------------------------------------------------------

// Deterministic pseudo-random letter order per word, so every client reveals
// the same letters at the same moment without anyone writing them down.
function revealOrder(word) {
  let h = 2166136261
  for (const ch of word) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  const idx = [...word].map((_, i) => i).filter((i) => /[a-z0-9]/i.test(word[i]))
  for (let i = idx.length - 1; i > 0; i--) {
    h = Math.imul(h ^ i, 16777619)
    const j = Math.abs(h) % (i + 1)
    ;[idx[i], idx[j]] = [idx[j], idx[i]]
  }
  return idx
}

// Array of display cells for the guessers: a letter, '_' for hidden letters,
// or ' ' / '-' / etc. kept as-is. One letter at 50% elapsed, another at 75%
// (never more than a third of the word).
export function hintCells(word, elapsedFrac) {
  const w = String(word || '')
  const letters = [...w].filter((c) => /[a-z0-9]/i.test(c)).length
  let count = elapsedFrac >= 0.75 ? 2 : elapsedFrac >= 0.5 ? 1 : 0
  count = Math.min(count, Math.floor(letters / 3))
  const shown = new Set(revealOrder(w).slice(0, count))
  return [...w].map((c, i) =>
    /[a-z0-9]/i.test(c) ? (shown.has(i) ? c : '_') : c
  )
}

// ---- Scoring ----------------------------------------------------------------

// Linear from GUESS_MAX_POINTS at the first instant to GUESS_MIN_POINTS at the
// buzzer. Rounded to 5 so the numbers read cleanly.
export function guesserPoints(elapsedFrac) {
  const f = Math.min(1, Math.max(0, elapsedFrac || 0))
  const raw = GUESS_MAX_POINTS - (GUESS_MAX_POINTS - GUESS_MIN_POINTS) * f
  return Math.round(raw / 5) * 5
}

export function drawerPoints(solvers, guessers) {
  if (!guessers || !solvers) return 0
  return Math.round(((DRAWER_MAX_POINTS * solvers) / guessers) / 5) * 5
}

// Points earned this turn, by uid. `guesserUids` = everyone still in the room
// except the drawer. solved timestamps and drawStartedAt are both server
// timestamps, so client clock skew doesn't affect speed scoring.
export function scoreTurn(turn, guesserUids) {
  const points = {}
  const solved = turn?.solved || {}
  const start = turn?.drawStartedAt || 0
  let solvers = 0
  guesserUids.forEach((uid) => {
    const at = solved[uid]
    if (at == null) return
    solvers++
    points[uid] = guesserPoints(start ? (at - start) / DRAW_MS : 0)
  })
  if (turn?.drawer) {
    points[turn.drawer] = drawerPoints(solvers, guesserUids.length)
  }
  return points
}

// ---- Paint box -------------------------------------------------------------

// Big palette, laid out as columns of hue so it scans like a paint box. The
// board is dark, so there's no pure black — the darkest swatches are deep
// tones that still read. A custom picker covers anything else.
export const COLORS = [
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
export const SIZES = [
  { label: 'S', size: 2 },
  { label: 'M', size: 5 },
  { label: 'L', size: 12 },
]
export const ERASER_SIZE = 20

// ---- Stroke encoding --------------------------------------------------------
// Points are normalised to 0..1000 on both axes (the canvas has a fixed 4:3
// aspect) so a drawing looks identical on a phone and a TV. A chunk is a
// compact string "x,y;x,y;…" — strokes stream as a series of chunks.

export const COORD_SCALE = 1000

export function encodePoints(pts) {
  return pts.map(([x, y]) => `${x},${y}`).join(';')
}

export function decodeStroke(s) {
  const pts = []
  toArr(s?.c).forEach((chunk) => {
    if (typeof chunk !== 'string' || !chunk) return
    chunk.split(';').forEach((p) => {
      const [x, y] = p.split(',')
      const nx = Number(x)
      const ny = Number(y)
      if (Number.isFinite(nx) && Number.isFinite(ny)) pts.push([nx, ny])
    })
  })
  return pts
}

// Ordered list of strokes ready to draw. Push ids sort chronologically.
export function parseStrokes(strokes) {
  if (!strokes) return []
  return Object.keys(strokes)
    .sort()
    .map((id) => ({
      id,
      color: strokes[id]?.color || '#f4efff',
      size: strokes[id]?.size || 4,
      pts: decodeStroke(strokes[id]),
    }))
}
