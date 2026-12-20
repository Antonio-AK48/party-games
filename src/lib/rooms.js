import {
  ref,
  get,
  set,
  update,
  push,
  onValue,
  remove,
  runTransaction,
  serverTimestamp,
} from 'firebase/database'
import { db, ensureAuth } from './firebase'
import {
  buildMatchups,
  buildPromptOrder,
  buildRound3Items,
  ROUND_INTRO_MS,
  TIEBREAKER_SCORES_MS,
  TOTAL_ROUNDS,
} from './game'
import {
  buildInitialCipherState,
  CIPHER_MIN_PLAYERS,
  CIPHER_REVEAL_MS,
  generateCode,
  pickEncryptor,
  toArr as cipherToArr,
} from './cipher'
import {
  buildDoodleOrder,
  drawWordChoices,
  CHOOSE_MS,
  DRAW_MS,
  DOODLE_MIN_PLAYERS,
  DOODLE_REVEAL_MS,
  toArr as doodleToArr,
} from './doodle'
import {
  buildInitialTeamsState,
  drawCategoryWord,
  pickNextTeam,
  teamsStartProblem,
  teamsWinner,
  TEAMS_READY_MS,
  TEAMS_REVEAL_MS,
} from './doodleTeams'

// ---- Room data model (Realtime Database) -----------------------------------
// rooms/{CODE}
//   meta:    { status, hostId, round, voteIndex, phaseEndsAt, createdAt }
//   players: { {uid}: { name, score, isHost, joinedAt } }
//   rounds:  { {round}: { matchups: [ { prompt, authors:[uid,uid],
//                                       answers:{uid:text}, votes:{voter:author} } ] } }
// status: 'lobby' | 'answering' | 'voting' | 'results' | 'scoreboard'
// Transitions are host-authoritative (see useHostLoop); players only ever write
// their own answer/vote and the host writes meta + scores.
// ----------------------------------------------------------------------------

const CODE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

function randomCode() {
  return Array.from(
    { length: 4 },
    () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]
  ).join('')
}

// Generate a code that isn't already taken. A few tries is plenty at MVP scale.
async function freshCode() {
  for (let i = 0; i < 6; i++) {
    const code = randomCode()
    const snap = await get(ref(db, `rooms/${code}/meta`))
    if (!snap.exists()) return code
  }
  throw new Error('Could not allocate a free room code, please try again')
}

// ---- Lobby -----------------------------------------------------------------

// gameType picks which game lives in this room — 'captions' (Quiplash-style,
// the default) or 'cipher' (Decode). Lobby + game routing branch on this.
export async function createRoom(name, gameType = 'captions') {
  const uid = await ensureAuth()
  const code = await freshCode()
  await set(ref(db, `rooms/${code}`), {
    meta: {
      status: 'lobby',
      gameType,
      hostId: uid,
      round: 0,
      createdAt: serverTimestamp(),
    },
    players: {
      [uid]: {
        name,
        avatar: null, // chosen in the lobby (see claimAvatar)
        score: 0,
        isHost: true,
        joinedAt: serverTimestamp(),
      },
    },
  })
  return { code, uid }
}

export async function joinRoom(name, code) {
  const uid = await ensureAuth()
  const [metaSnap, playerSnap] = await Promise.all([
    get(ref(db, `rooms/${code}/meta`)),
    get(ref(db, `rooms/${code}/players/${uid}`)),
  ])
  if (!metaSnap.exists()) throw new Error("That room doesn't exist")
  const alreadyIn = playerSnap.exists()
  // New players can only join during the lobby; existing players may rejoin
  // anytime (e.g. after a refresh mid-game).
  if (!alreadyIn && metaSnap.val().status !== 'lobby') {
    throw new Error('That game has already started')
  }
  if (alreadyIn) {
    // Rejoin: only refresh the name, never touch a previously-picked avatar.
    await update(ref(db, `rooms/${code}/players/${uid}`), { name })
  } else {
    await update(ref(db, `rooms/${code}/players/${uid}`), {
      name,
      avatar: null, // chosen in the lobby (see claimAvatar)
      score: 0,
      isHost: false,
      joinedAt: serverTimestamp(),
    })
  }
  return { code, uid }
}

// Claim an avatar for this player, but only if no one else in the room already
// has it. Runs as a transaction on the players node so two people confirming the
// same avatar at the same time can't both win — the loser is told to pick again.
export async function claimAvatar(code, uid, avatarId) {
  const playersRef = ref(db, `rooms/${code}/players`)
  const res = await runTransaction(playersRef, (players) => {
    if (!players || !players[uid]) return players // nothing to update
    if (avatarId) {
      const takenByOther = Object.entries(players).some(
        ([id, p]) => id !== uid && p && p.avatar === avatarId
      )
      if (takenByOther) return undefined // abort: someone beat us to it
    }
    players[uid].avatar = avatarId || null
    return players
  })
  if (!res.committed) {
    throw new Error('That avatar was just taken — pick another')
  }
}

// Is this uid still a member of the room? Used to validate a remembered session
// before auto-rejoining.
export async function playerExists(code, uid) {
  const snap = await get(ref(db, `rooms/${code}/players/${uid}`))
  return snap.exists()
}

// Subscribe to the whole room. Returns the unsubscribe function.
export function subscribeRoom(code, cb) {
  return onValue(ref(db, `rooms/${code}`), (snap) => cb(snap.val()))
}

// Watch whether one player's record exists — how a client notices it was
// kicked. Returns the unsubscribe function.
export function subscribePlayerPresence(code, uid, cb) {
  return onValue(ref(db, `rooms/${code}/players/${uid}`), (snap) =>
    cb(snap.exists())
  )
}

export async function leaveRoom(code, uid) {
  await remove(ref(db, `rooms/${code}/players/${uid}`))
}

// Host removes a player (e.g. someone who wandered off). Same effect as them
// leaving: each game's host loop treats a missing player as gone, and the
// kicked client notices its own record vanish and drops back to the home
// screen. They can rejoin with the code while the room is still in the lobby.
export async function kickPlayer(code, uid) {
  await remove(ref(db, `rooms/${code}/players/${uid}`))
}

// ---- Round lifecycle (host) ------------------------------------------------

async function playersOrdered(code) {
  const snap = await get(ref(db, `rooms/${code}/players`))
  const val = snap.val() || {}
  return Object.entries(val)
    .map(([uid, p]) => ({ uid, name: p.name, joinedAt: p.joinedAt || 0 }))
    .sort((a, b) => a.joinedAt - b.joinedAt)
}

// Build a round's matchups and open the round-intro splash. The host loop then
// auto-advances to 'answering' once the splash duration elapses. Matchups are
// written here (not later) so all clients can pre-load them during the splash.
//
// Round TOTAL_ROUNDS uses the Author's Cut format instead (player-written
// prompts) — no matchups, no promptOrder draw; the host loop branches into the
// round3-* phases when the intro expires.
async function beginRound(code, round) {
  if (round === TOTAL_ROUNDS) {
    await update(ref(db), {
      [`rooms/${code}/meta/status`]: 'round-intro',
      [`rooms/${code}/meta/round`]: round,
      [`rooms/${code}/meta/voteIndex`]: 0,
      [`rooms/${code}/meta/judgeIndex`]: 0,
      [`rooms/${code}/meta/phaseEndsAt`]: Date.now() + ROUND_INTRO_MS,
      [`rooms/${code}/round3`]: null, // wipe any stragglers from a prior game
    })
    return
  }
  const [players, orderSnap] = await Promise.all([
    playersOrdered(code),
    get(ref(db, `rooms/${code}/meta/promptOrder`)),
  ])
  const matchups = buildMatchups(players, round, orderSnap.val())
  await update(ref(db), {
    [`rooms/${code}/rounds/${round}/matchups`]: matchups,
    [`rooms/${code}/meta/status`]: 'round-intro',
    [`rooms/${code}/meta/round`]: round,
    [`rooms/${code}/meta/voteIndex`]: 0,
    [`rooms/${code}/meta/phaseEndsAt`]: Date.now() + ROUND_INTRO_MS,
  })
}

// Splash → answering. Called by the host loop when the round-intro deadline
// passes. Kept as a tiny helper so the host loop stays declarative.
export async function startAnswering(code, durationMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'answering',
    phaseEndsAt: Date.now() + durationMs,
  })
}

export async function startGame(code) {
  const metaSnap = await get(ref(db, `rooms/${code}/meta`))
  const meta = metaSnap.val() || {}
  if (meta.gameType === 'cipher') return startCipherGame(code)
  if (meta.gameType === 'doodle') return startDoodleGame(code)
  // Default = captions (Quiplash-style).
  await update(ref(db, `rooms/${code}/meta`), {
    promptOrder: buildPromptOrder(),
  })
  return beginRound(code, 1)
}

// Decode (cipher) game start: auto-assigns teams, draws 4 keywords per team,
// and lands the room ready for the cipher host loop to kick off round 1.
async function startCipherGame(code) {
  const players = await playersOrdered(code)
  const uids = players.map((p) => p.uid)
  if (uids.length < CIPHER_MIN_PLAYERS) {
    throw new Error(`Decode needs at least ${CIPHER_MIN_PLAYERS} players`)
  }
  const initial = buildInitialCipherState(uids)
  await update(ref(db), {
    [`rooms/${code}/cipher`]: initial,
    [`rooms/${code}/meta/status`]: 'cipher-active',
    [`rooms/${code}/meta/round`]: initial.round,
    [`rooms/${code}/meta/phaseEndsAt`]: null,
  })
}

// ---- Cipher (Decode) phase writers -----------------------------------------
// All called by useCipherHostLoop on the host's tick except submitCipherClues,
// updateCipherGuess, and lockCipherGuess which are direct player actions.

// Open a new round: pick encryptors (round-robin within each team), generate
// fresh 3-digit codes for both teams, switch to the clues phase. `playersMap`
// (optional) limits encryptors to players still in the room.
export async function startCipherRound(code, round, cipherState, playersMap) {
  const present = (uids) =>
    playersMap ? uids.filter((u) => playersMap[u]) : uids
  const teamAPlayers = present(cipherToArr(cipherState?.teamA?.players))
  const teamBPlayers = present(cipherToArr(cipherState?.teamB?.players))
  const encryptors = {
    A: pickEncryptor(teamAPlayers, round),
    B: pickEncryptor(teamBPlayers, round),
  }
  const codes = {
    A: generateCode(),
    B: generateCode(),
  }
  await update(ref(db), {
    [`rooms/${code}/cipher/rounds/${round}/codes`]: codes,
    [`rooms/${code}/cipher/rounds/${round}/encryptors`]: encryptors,
    [`rooms/${code}/cipher/round`]: round,
    [`rooms/${code}/meta/round`]: round,
    [`rooms/${code}/meta/status`]: 'cipher-clues',
    [`rooms/${code}/meta/phaseEndsAt`]: null,
  })
}

// The team's encryptor left or was kicked before writing clues — hand the job
// to a teammate who's still here so the round isn't stuck forever.
export async function reassignCipherEncryptor(code, round, team, uid) {
  await set(
    ref(db, `rooms/${code}/cipher/rounds/${round}/encryptors/${team}`),
    uid
  )
}

// Encryptor submits the three clues for their team this round.
export async function submitCipherClues(code, round, team, clues) {
  await set(
    ref(db, `rooms/${code}/cipher/rounds/${round}/clues/${team}`),
    clues
  )
}

// Save a team's working guess (any team member can call; latest write wins).
// `own` is the team's guess of their own code; `opp` is their intercept attempt.
export async function updateCipherGuess(code, round, team, own, opp) {
  await update(
    ref(db, `rooms/${code}/cipher/rounds/${round}/guesses/${team}`),
    { own, opp, locked: false }
  )
}

// Commit a team's own-code decode before the opponent's clues are revealed. This
// is the gate for the two-step guess: the team can't see the enemy clues (and so
// can't start intercepting) until their own code is locked in. Round 1 skips this
// and goes straight to lockCipherGuess, since there's no interception yet.
export async function lockCipherOwnGuess(code, round, team) {
  await update(
    ref(db, `rooms/${code}/cipher/rounds/${round}/guesses/${team}`),
    { ownLocked: true }
  )
}

// Lock a team's guess — host loop advances once both teams are locked.
export async function lockCipherGuess(code, round, team) {
  await update(
    ref(db, `rooms/${code}/cipher/rounds/${round}/guesses/${team}`),
    { locked: true }
  )
}

// Status-only flip when both teams have submitted clues — opens guessing.
export async function startCipherGuessing(code) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'cipher-guessing',
    phaseEndsAt: null,
  })
}

// Write a round's evaluated result + new team token totals; switch to reveal.
export async function applyCipherResult(code, round, result, teamA, teamB) {
  await update(ref(db), {
    [`rooms/${code}/cipher/rounds/${round}/result`]: result,
    [`rooms/${code}/cipher/teamA/intercepts`]: teamA.intercepts,
    [`rooms/${code}/cipher/teamA/miscoms`]: teamA.miscoms,
    [`rooms/${code}/cipher/teamB/intercepts`]: teamB.intercepts,
    [`rooms/${code}/cipher/teamB/miscoms`]: teamB.miscoms,
    [`rooms/${code}/meta/status`]: 'cipher-reveal',
    [`rooms/${code}/meta/phaseEndsAt`]: Date.now() + CIPHER_REVEAL_MS,
  })
}

// Game over.
export async function endCipherGame(code, winner) {
  await update(ref(db), {
    [`rooms/${code}/cipher/winner`]: winner,
    [`rooms/${code}/meta/status`]: 'cipher-scoreboard',
    [`rooms/${code}/meta/phaseEndsAt`]: null,
  })
}

// ---- Doodle (draw-and-guess) -----------------------------------------------
// Phase pump: useDoodleHostLoop. Statuses:
//   doodle-choose → doodle-drawing → doodle-reveal → (next turn) … → doodle-scoreboard
// Players write only their own guesses/solves; the drawer writes the word and
// strokes; the host writes everything else.

// Host's lobby choices for Doodle: { mode: 'ffa' | 'teams', drawSecs, target }.
// Kept in meta so they survive "play again".
export async function setDoodleSettings(code, patch) {
  await update(ref(db, `rooms/${code}/meta/doodleSettings`), patch)
}

async function startDoodleGame(code) {
  const [players, settingsSnap] = await Promise.all([
    playersOrdered(code),
    get(ref(db, `rooms/${code}/meta/doodleSettings`)),
  ])
  const settings = settingsSnap.val() || {}
  const uids = players.map((p) => p.uid)
  let doodle
  if (settings.mode === 'teams') {
    const problem = teamsStartProblem(uids.length)
    if (problem) throw new Error(problem)
    doodle = buildInitialTeamsState(uids, settings)
  } else {
    if (uids.length < DOODLE_MIN_PLAYERS) {
      throw new Error(`Doodle needs at least ${DOODLE_MIN_PLAYERS} players`)
    }
    doodle = { mode: 'ffa', order: buildDoodleOrder(uids), turn: -1 }
  }
  await update(ref(db), {
    [`rooms/${code}/doodle`]: doodle,
    [`rooms/${code}/meta/status`]: 'doodle-active',
    [`rooms/${code}/meta/round`]: 0,
    [`rooms/${code}/meta/phaseEndsAt`]: null,
  })
}

// Open turn `t` (or the next one whose drawer is still in the room). Clears the
// previous turn's strokes so the room snapshot every client downloads stays
// small. Ends the game if no turns remain.
export async function startDoodleTurn(code, t, doodle, playersMap) {
  const order = doodleToArr(doodle?.order)
  let next = t
  while (next < order.length && !playersMap?.[order[next]]) next++
  if (next >= order.length) return endDoodleGame(code, playersMap)

  const used = Object.values(doodle?.turns || {})
    .map((x) => x?.word)
    .filter(Boolean)
  const updates = {
    [`rooms/${code}/doodle/turns/${next}`]: {
      drawer: order[next],
      choices: drawWordChoices(used),
    },
    [`rooms/${code}/doodle/turn`]: next,
    [`rooms/${code}/meta/round`]: next + 1,
    [`rooms/${code}/meta/status`]: 'doodle-choose',
    [`rooms/${code}/meta/phaseEndsAt`]: Date.now() + CHOOSE_MS,
  }
  const prev = doodle?.turn
  if (Number.isInteger(prev) && prev >= 0 && prev !== next) {
    updates[`rooms/${code}/doodle/turns/${prev}/strokes`] = null
  }
  await update(ref(db), updates)
}

// Drawer picks a word (host watches for it and opens drawing).
export async function chooseDoodleWord(code, t, word) {
  await set(ref(db, `rooms/${code}/doodle/turns/${t}/word`), word)
}

// Open the drawing phase. `word` is passed when the host auto-picks because
// the drawer ran out the choose timer; `durationMs` overrides the free-for-all
// default (teams use the host's chosen draw time).
export async function startDoodleDrawing(code, t, word, durationMs = DRAW_MS) {
  const updates = {
    [`rooms/${code}/doodle/turns/${t}/drawStartedAt`]: serverTimestamp(),
    [`rooms/${code}/meta/status`]: 'doodle-drawing',
    [`rooms/${code}/meta/phaseEndsAt`]: Date.now() + durationMs,
  }
  if (word) updates[`rooms/${code}/doodle/turns/${t}/word`] = word
  await update(ref(db), updates)
}

// Score the turn and show the reveal. `points` is this turn's earnings;
// `scores` the new running totals.
export async function endDoodleTurn(code, t, word, points, scores) {
  const updates = {
    [`rooms/${code}/doodle/turns/${t}/result`]: { word: word || '', points },
    [`rooms/${code}/meta/status`]: 'doodle-reveal',
    [`rooms/${code}/meta/phaseEndsAt`]: Date.now() + DOODLE_REVEAL_MS,
  }
  Object.entries(scores).forEach(([uid, score]) => {
    updates[`rooms/${code}/players/${uid}/score`] = score
  })
  await update(ref(db), updates)
}

// Final standings are frozen like Captions so the winner can't shift if
// someone leaves the room on the scoreboard.
async function endDoodleGame(code, playersMap) {
  const finalStandings = Object.values(playersMap || {})
    .map((p) => ({
      name: p.name,
      avatar: p.avatar || null,
      score: p.score || 0,
    }))
    .sort((a, b) => b.score - a.score)
  await update(ref(db), {
    [`rooms/${code}/finalStandings`]: finalStandings,
    [`rooms/${code}/meta/status`]: 'doodle-scoreboard',
    [`rooms/${code}/meta/phaseEndsAt`]: null,
  })
}

// ---- Doodle Teams (host) ----
// doodle-ready → doodle-drawing → doodle-reveal → (next turn) … → doodle-scoreboard

// Pick who plays next (see pickNextTeam), draw a category + word, and show the
// "get ready" card. Ends the game if fewer than two full teams remain.
export async function startTeamsTurn(code, doodle, playersMap) {
  const next = pickNextTeam(doodle, playersMap)
  if (!next) return endTeamsGame(code, teamsWinner(doodle?.teams))
  const team = doodleToArr(doodle.teams)[next.teamIdx]
  const pair = doodleToArr(team.players)
  const drawerIdx = team.next === 1 ? 1 : 0
  const used = Object.values(doodle?.turns || {})
    .map((x) => x?.word)
    .filter(Boolean)
  const { category, word } = drawCategoryWord(used)
  const t = (doodle.turn ?? -1) + 1
  const updates = {
    [`rooms/${code}/doodle/turns/${t}`]: {
      team: next.teamIdx,
      drawer: pair[drawerIdx],
      guesser: pair[1 - drawerIdx],
      category,
      word,
    },
    [`rooms/${code}/doodle/turn`]: t,
    [`rooms/${code}/doodle/currentTeam`]: next.teamIdx,
    [`rooms/${code}/doodle/streak`]: next.streak,
    // Partners alternate: whoever guessed this time draws next time.
    [`rooms/${code}/doodle/teams/${next.teamIdx}/next`]: 1 - drawerIdx,
    [`rooms/${code}/meta/round`]: t + 1,
    [`rooms/${code}/meta/status`]: 'doodle-ready',
    [`rooms/${code}/meta/phaseEndsAt`]: Date.now() + TEAMS_READY_MS,
  }
  if (t > 0) updates[`rooms/${code}/doodle/turns/${t - 1}/strokes`] = null
  await update(ref(db), updates)
}

export async function endTeamsTurn(code, t, teamIdx, correct, points, word, newScore) {
  const updates = {
    [`rooms/${code}/doodle/turns/${t}/result`]: { correct, points, word: word || '' },
    [`rooms/${code}/meta/status`]: 'doodle-reveal',
    [`rooms/${code}/meta/phaseEndsAt`]: Date.now() + TEAMS_REVEAL_MS,
  }
  if (correct) updates[`rooms/${code}/doodle/teams/${teamIdx}/score`] = newScore
  await update(ref(db), updates)
}

// winner = team index, or null for a tie.
export async function endTeamsGame(code, winner) {
  await update(ref(db), {
    [`rooms/${code}/doodle/winner`]: winner ?? -1,
    [`rooms/${code}/meta/status`]: 'doodle-scoreboard',
    [`rooms/${code}/meta/phaseEndsAt`]: null,
  })
}

// A guess. Correct guesses never write their text (it would spoil the word in
// the feed) — they record a server-timestamped solve plus a "got it" line.
export async function submitDoodleGuess(code, t, uid, text, correct) {
  const base = `rooms/${code}/doodle/turns/${t}`
  if (correct) {
    await update(ref(db), {
      [`${base}/solved/${uid}`]: serverTimestamp(),
      [`${base}/guesses/${push(ref(db, `${base}/guesses`)).key}`]: {
        uid,
        correct: true,
        at: serverTimestamp(),
      },
    })
  } else {
    await push(ref(db, `${base}/guesses`), {
      uid,
      text,
      at: serverTimestamp(),
    })
  }
}

// ---- Doodle strokes (drawer only) ----
// A stroke streams as numbered chunks so each write is tiny; see doodle.js.

export function newDoodleStrokeId(code, t) {
  return push(ref(db, `rooms/${code}/doodle/turns/${t}/strokes`)).key
}

export function beginDoodleStroke(code, t, id, stroke) {
  return set(ref(db, `rooms/${code}/doodle/turns/${t}/strokes/${id}`), stroke)
}

export function appendDoodleChunk(code, t, id, n, chunk) {
  return set(
    ref(db, `rooms/${code}/doodle/turns/${t}/strokes/${id}/c/${n}`),
    chunk
  )
}

export function removeDoodleStroke(code, t, id) {
  return remove(ref(db, `rooms/${code}/doodle/turns/${t}/strokes/${id}`))
}

export function clearDoodleCanvas(code, t) {
  return remove(ref(db, `rooms/${code}/doodle/turns/${t}/strokes`))
}

export function beginNextRound(code, round) {
  return beginRound(code, round)
}

// Reset the room back to the lobby with the same players (names + avatars
// preserved) and scores cleared, ready for a new game with the existing group.
// Wipes rounds, tiebreaker, and the prompt shuffle so the next start draws fresh.
export async function playAgain(code) {
  const snap = await get(ref(db, `rooms/${code}/players`))
  const players = snap.val() || {}
  const updates = {
    [`rooms/${code}/meta/status`]: 'lobby',
    [`rooms/${code}/meta/round`]: 0,
    [`rooms/${code}/meta/voteIndex`]: null,
    [`rooms/${code}/meta/judgeIndex`]: null,
    [`rooms/${code}/meta/phaseEndsAt`]: null,
    [`rooms/${code}/meta/promptOrder`]: null,
    [`rooms/${code}/rounds`]: null,
    [`rooms/${code}/round3`]: null,
    [`rooms/${code}/tiebreaker`]: null,
    [`rooms/${code}/finalStandings`]: null,
    [`rooms/${code}/cipher`]: null,
    [`rooms/${code}/doodle`]: null,
  }
  Object.keys(players).forEach((uid) => {
    updates[`rooms/${code}/players/${uid}/score`] = 0
  })
  await update(ref(db), updates)
}

// ---- Phase transitions (host) ----------------------------------------------

// Open a matchup for voting in its locked read window. phaseEndsAt is left null
// on purpose — the actual vote clock only starts once the read window (and any
// intervention claimed during it) clears, written by startVoteClock from the
// host loop. See isVotingLocked.
export async function startVoting(code, voteIndex, lockMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'voting',
    voteIndex,
    voteLockEndsAt: Date.now() + lockMs,
    phaseEndsAt: null,
  })
}

// Start the VOTE_MS countdown the moment the read/intervention lock lifts, so a
// matchup that was held open for an intervention still gets the full voting time.
export async function startVoteClock(code, durationMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    phaseEndsAt: Date.now() + durationMs,
  })
}

export async function showResults(code, durationMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'results',
    phaseEndsAt: Date.now() + durationMs,
  })
}

// ---- Tie-breaker (host) ----------------------------------------------------
// Triggered only when the final round ends with exactly two players tied for
// the top score. Stored at rooms/{code}/tiebreaker with the same shape as a
// matchup (authors/answers/votes), but lives outside the rounds tree so it
// doesn't disturb the regular round flow. authors[0] and authors[1] are the
// tied players. Non-authors vote; vote winner gets +1 score to break the tie.

export async function startTiebreaker(code, scores, authors) {
  // Enter the tie-breaker through the standings splash, not straight into the
  // prompt — gives everyone a beat to see who tied before the roast battle.
  const updates = {
    [`rooms/${code}/tiebreaker`]: { authors },
    [`rooms/${code}/meta/status`]: 'tiebreaker-scores',
    [`rooms/${code}/meta/phaseEndsAt`]: Date.now() + TIEBREAKER_SCORES_MS,
  }
  Object.entries(scores).forEach(([uid, score]) => {
    updates[`rooms/${code}/players/${uid}/score`] = score
  })
  await update(ref(db), updates)
}

export async function showTiebreakerVersus(code, durationMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'tiebreaker-versus',
    phaseEndsAt: Date.now() + durationMs,
  })
}

export async function startTiebreakerAnswering(code, durationMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'tiebreaker-answering',
    phaseEndsAt: Date.now() + durationMs,
  })
}

export async function startTiebreakerVoting(code, durationMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'tiebreaker-voting',
    phaseEndsAt: Date.now() + durationMs,
  })
}

export async function showTiebreakerResults(code, durationMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'tiebreaker-results',
    phaseEndsAt: Date.now() + durationMs,
  })
}

export async function submitTiebreakerAnswer(code, uid, text) {
  await set(ref(db, `rooms/${code}/tiebreaker/answers/${uid}`), text)
}

export async function submitTiebreakerVote(code, voterUid, authorUid) {
  await set(ref(db, `rooms/${code}/tiebreaker/votes/${voterUid}`), authorUid)
}

// `finalStandings` (optional, only passed at game-end) is a frozen snapshot of
// [{ uid, name, avatar, score }] used so the final scoreboard's displayed
// winner doesn't shift if someone leaves the room afterwards.
export async function applyScores(code, scores, finalStandings) {
  const updates = {
    [`rooms/${code}/meta/status`]: 'scoreboard',
    [`rooms/${code}/meta/phaseEndsAt`]: null,
  }
  Object.entries(scores).forEach(([uid, score]) => {
    updates[`rooms/${code}/players/${uid}/score`] = score
  })
  if (finalStandings) {
    updates[`rooms/${code}/finalStandings`] = finalStandings
  }
  await update(ref(db), updates)
}

// ---- Player actions --------------------------------------------------------

export async function submitAnswer(code, round, matchupId, uid, text) {
  await set(
    ref(db, `rooms/${code}/rounds/${round}/matchups/${matchupId}/answers/${uid}`),
    text
  )
}

// ---- Drafts ---------------------------------------------------------------
// What a player types is mirrored to a `drafts` slot as they type, so a phase
// that times out (or a player who disconnects mid-sentence) still counts what
// they wrote instead of "(no answer)". Drafts sit beside the answers rather
// than in them because the host reads a present answer as "this player is
// done" — a draft must never end the phase early.

const toList = (x) => (!x ? [] : Array.isArray(x) ? x : Object.values(x))

export async function saveAnswerDraft(code, round, matchupId, uid, text) {
  await set(
    ref(db, `rooms/${code}/rounds/${round}/matchups/${matchupId}/drafts/${uid}`),
    text
  )
}

// Fold every unsubmitted draft into its answer slot. The host calls this the
// moment the answering phase expires, just before voting opens.
export async function promoteAnswerDrafts(code, round, matchups) {
  const updates = {}
  toList(matchups).forEach((m, i) => {
    const answers = m.answers || {}
    const drafts = m.drafts || {}
    toList(m.authors).forEach((uid) => {
      const draft = (drafts[uid] || '').trim()
      if (answers[uid] == null && draft) {
        updates[`rooms/${code}/rounds/${round}/matchups/${i}/answers/${uid}`] =
          draft
      }
    })
  })
  if (Object.keys(updates).length) await update(ref(db), updates)
}

export async function saveRound3PromptDraft(code, uid, text) {
  await set(ref(db, `rooms/${code}/round3/prompts/${uid}/draft`), text)
}

export async function saveRound3AnswerDraft(code, itemIndex, uid, text) {
  await set(
    ref(db, `rooms/${code}/round3/items/${itemIndex}/drafts/${uid}`),
    text
  )
}

export async function promoteRound3AnswerDrafts(code, items) {
  const updates = {}
  toList(items).forEach((it, i) => {
    const answers = it.answers || {}
    const drafts = it.drafts || {}
    toList(it.assigned).forEach((uid) => {
      const draft = (drafts[uid] || '').trim()
      if (answers[uid] == null && draft) {
        updates[`rooms/${code}/round3/items/${i}/answers/${uid}`] = draft
      }
    })
  })
  if (Object.keys(updates).length) await update(ref(db), updates)
}

export async function saveTiebreakerDraft(code, uid, text) {
  await set(ref(db, `rooms/${code}/tiebreaker/drafts/${uid}`), text)
}

export async function promoteTiebreakerDrafts(code, tiebreaker) {
  const updates = {}
  const answers = tiebreaker?.answers || {}
  const drafts = tiebreaker?.drafts || {}
  toList(tiebreaker?.authors).forEach((uid) => {
    const draft = (drafts[uid] || '').trim()
    if (answers[uid] == null && draft) {
      updates[`rooms/${code}/tiebreaker/answers/${uid}`] = draft
    }
  })
  if (Object.keys(updates).length) await update(ref(db), updates)
}

export async function submitVote(code, round, matchupId, voterUid, authorUid) {
  await set(
    ref(db, `rooms/${code}/rounds/${round}/matchups/${matchupId}/votes/${voterUid}`),
    authorUid
  )
}

// ---- Experimental wagers (betting + intervention) --------------------------

// Back your own answer with an even-money bet, written alongside the answer and
// hidden (UI-side) until results. Stored under the matchup so it travels with it.
export async function placeBet(code, round, matchupId, uid, stake) {
  await set(
    ref(db, `rooms/${code}/rounds/${round}/matchups/${matchupId}/bets/${uid}`),
    stake
  )
}

// Reserve the (single) intervention slot the instant a player hits "step in",
// before they've typed anything. The host keeps voting locked for everyone while
// this claim is live, so no vote can land before the intervention is submitted.
// Transaction = first claimer wins; a simultaneous challenger is rejected.
export async function claimIntervention(code, round, matchupId, uid) {
  const claimRef = ref(
    db,
    `rooms/${code}/rounds/${round}/matchups/${matchupId}/interventionClaim`
  )
  const res = await runTransaction(claimRef, (cur) => {
    if (cur) return undefined // someone's already stepping in — abort
    return { uid, at: Date.now() }
  })
  if (!res.committed) {
    throw new Error('Someone is already stepping in on this one')
  }
}

// Drop a claim if the player backs out — releases the voting lock for everyone.
// Only removes the claim when it's actually theirs (no-op otherwise).
export async function releaseIntervention(code, round, matchupId, uid) {
  const claimRef = ref(
    db,
    `rooms/${code}/rounds/${round}/matchups/${matchupId}/interventionClaim`
  )
  await runTransaction(claimRef, (cur) => {
    if (cur && cur.uid === uid) return null // remove my claim
    return undefined // not mine (or already gone) — leave it untouched
  })
}

// Step into a flopped matchup with a third answer + stake. There's exactly one
// slot per matchup, so this runs as a transaction: the first writer wins and any
// simultaneous challenger is rejected.
export async function intervene(code, round, matchupId, uid, text, stake) {
  const ivRef = ref(
    db,
    `rooms/${code}/rounds/${round}/matchups/${matchupId}/intervention`
  )
  const res = await runTransaction(ivRef, (cur) => {
    if (cur) return undefined // slot already taken — abort
    return { uid, answer: text, stake }
  })
  if (!res.committed) {
    throw new Error('Someone already stepped in on this one')
  }
}

// ---- Round 3: "Author's Cut" -----------------------------------------------

export async function startRound3Prompts(code, durationMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'round3-prompts',
    phaseEndsAt: Date.now() + durationMs,
  })
}

// All players submitted their prompt — compute the assignment and open the
// answering phase. The items list is written here so all clients see the same
// shuffled order.
export async function startRound3Answering(code, durationMs) {
  const snap = await get(ref(db, `rooms/${code}/round3/prompts`))
  const items = buildRound3Items(snap.val() || {})
  await update(ref(db), {
    [`rooms/${code}/round3/items`]: items,
    [`rooms/${code}/meta/status`]: 'round3-answering',
    [`rooms/${code}/meta/phaseEndsAt`]: Date.now() + durationMs,
  })
}

// Open (or advance) the judging phase for one specific prompt. Round 3 runs
// sequentially: judging[i] → results[i] → judging[i+1] → … so every player
// reads the same prompt together while the author picks live.
export async function startRound3Judging(code, judgeIndex, durationMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'round3-judging',
    judgeIndex,
    phaseEndsAt: Date.now() + durationMs,
  })
}

// Begin (or advance) the sequential reveal — each prompt's results in turn.
export async function showRound3Reveal(code, judgeIndex, durationMs) {
  await update(ref(db, `rooms/${code}/meta`), {
    status: 'round3-results',
    judgeIndex,
    phaseEndsAt: Date.now() + durationMs,
  })
}

export async function submitRound3Prompt(code, uid, text) {
  await set(ref(db, `rooms/${code}/round3/prompts/${uid}/text`), text)
}

export async function submitRound3Answer(code, itemIndex, uid, text) {
  await set(
    ref(db, `rooms/${code}/round3/items/${itemIndex}/answers/${uid}`),
    text
  )
}

export async function submitRound3Choice(code, itemIndex, chosenUid) {
  await set(
    ref(db, `rooms/${code}/round3/items/${itemIndex}/chosen`),
    chosenUid
  )
}

// Pick a random answerer for a single item — fires when its author runs out
// the per-prompt judging timer, so the answerers aren't punished for a flaky
// judge.
export async function autopickRound3(code, items, index) {
  const it = items?.[index]
  if (!it || it.chosen != null) return
  const answerers = Object.keys(it.answers || {})
  if (answerers.length === 0) return
  const pick = answerers[Math.floor(Math.random() * answerers.length)]
  await set(ref(db, `rooms/${code}/round3/items/${index}/chosen`), pick)
}
