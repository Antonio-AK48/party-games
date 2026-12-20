import { useEffect, useState } from 'react'
import Home from './components/Home'
import CreateForm from './components/CreateForm'
import JoinForm from './components/JoinForm'
import Lobby from './components/Lobby'
import Game from './components/Game'
import CipherGame from './components/CipherGame'
import DoodleGame from './components/DoodleGame'
import SetupNotice from './components/SetupNotice'
import useRoom from './hooks/useRoom'
import { isConfigured, ensureAuth } from './lib/firebase'
import {
  createRoom,
  joinRoom,
  leaveRoom,
  startGame,
  playerExists,
  claimAvatar,
} from './lib/rooms'
import { saveSession, loadSession, clearSession } from './lib/session'
import { isMuted, toggleMuted } from './lib/sound'

// Small floating speaker button — toggles sound app-wide, persists to localStorage.
function MuteToggle() {
  const [muted, setMuted] = useState(isMuted())
  return (
    <button
      type="button"
      onClick={() => setMuted(toggleMuted())}
      aria-label={muted ? 'Unmute sounds' : 'Mute sounds'}
      title={muted ? 'Sounds off' : 'Sounds on'}
      className="cut cut-sm fixed-tr fixed z-50 flex h-11 w-11 items-center justify-center border border-line bg-surface/80 text-sm text-muted backdrop-blur transition hover:border-line-bright hover:text-bright"
    >
      {muted ? '🔇' : '🔊'}
    </button>
  )
}

function Shell({ children }) {
  return (
    <main className="min-h-screen text-bright">
      {/* CRT refresh band drifting down over everything. */}
      <div aria-hidden className="sweep animate-scan" />
      <MuteToggle />
      {children}
    </main>
  )
}

function App() {
  const [view, setView] = useState('home') // 'home' | 'create' | 'join'
  // Which game the create flow is spinning up — 'captions' (default),
  // 'cipher' or 'doodle'.
  const [createGameType, setCreateGameType] = useState('captions')
  const [session, setSession] = useState(null) // { code, uid }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Only "restoring" when there's a backend to restore against.
  const [restoring, setRestoring] = useState(isConfigured)
  const [inviteCode, setInviteCode] = useState('')

  // On load: rejoin a remembered room (survives refresh/disconnect), otherwise
  // honor a ?room=CODE invite link by jumping to the prefilled join screen.
  useEffect(() => {
    if (!isConfigured) return
    let cancelled = false
    ;(async () => {
      const saved = loadSession()
      if (saved?.code) {
        try {
          const uid = await ensureAuth()
          if (!cancelled && (await playerExists(saved.code, uid))) {
            setSession({ code: saved.code, uid })
            setRestoring(false)
            return
          }
        } catch {
          // fall through to invite/home
        }
        clearSession()
      }
      if (cancelled) return
      const roomParam = new URLSearchParams(window.location.search).get('room')
      if (roomParam && /^[A-Za-z]{4}$/.test(roomParam)) {
        setInviteCode(roomParam.toUpperCase())
        setView('join')
      }
      setRestoring(false)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const room = useRoom(session?.code)

  // Until Firebase keys are filled in, nothing else can work — guide the user.
  if (!isConfigured) {
    return (
      <Shell>
        <SetupNotice />
      </Shell>
    )
  }

  if (restoring) {
    return (
      <Shell>
        <div className="min-h-screen flex flex-col items-center justify-center gap-4">
          <div className="flex gap-1.5">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="animate-breathe h-2 w-2 accent-bg"
                style={{ animationDelay: `${i * 0.24}s` }}
              />
            ))}
          </div>
          <span className="hud text-[0.65rem] text-faint">restoring session…</span>
        </div>
      </Shell>
    )
  }

  const backHome = () => {
    setView('home')
    setError('')
  }

  const handleCreate = async (name) => {
    setBusy(true)
    setError('')
    try {
      const s = await createRoom(name, createGameType)
      saveSession(s.code)
      setSession(s)
    } catch (e) {
      setError(e.message || 'Could not create the room')
    } finally {
      setBusy(false)
    }
  }

  const handleJoin = async (name, code) => {
    setBusy(true)
    setError('')
    try {
      const s = await joinRoom(name, code)
      saveSession(s.code)
      setSession(s)
    } catch (e) {
      setError(e.message || 'Could not join the room')
    } finally {
      setBusy(false)
    }
  }

  const handleLeave = async () => {
    if (session) {
      try {
        await leaveRoom(session.code, session.uid)
      } catch {
        // best-effort cleanup; leaving the view matters more than the write
      }
    }
    clearSession()
    setSession(null)
    backHome()
  }

  // ---- In a room: render lobby or game from live room state ----------------
  if (session) {
    const status = room?.meta?.status
    const players = room?.players
      ? Object.entries(room.players)
          .map(([uid, p]) => ({
            uid,
            name: p.name,
            avatar: p.avatar || null,
            score: p.score || 0,
            joinedAt: p.joinedAt || 0,
          }))
          .sort((a, b) => a.joinedAt - b.joinedAt)
      : []
    const isHost = room?.meta?.hostId === session.uid

    if (!status || status === 'lobby') {
      return (
        <Shell>
          <Lobby
            code={session.code}
            myUid={session.uid}
            players={players}
            isHost={isHost}
            gameType={room?.meta?.gameType || 'captions'}
            onLeave={handleLeave}
            onStart={() => startGame(session.code)}
            onPickAvatar={(id) => claimAvatar(session.code, session.uid, id)}
          />
        </Shell>
      )
    }

    const gameType = room?.meta?.gameType || 'captions'
    return (
      <Shell>
        {gameType === 'cipher' ? (
          <CipherGame
            room={room}
            code={session.code}
            uid={session.uid}
            isHost={isHost}
            onLeave={handleLeave}
          />
        ) : gameType === 'doodle' ? (
          <DoodleGame
            room={room}
            code={session.code}
            uid={session.uid}
            isHost={isHost}
            onLeave={handleLeave}
          />
        ) : (
          <Game
            room={room}
            code={session.code}
            uid={session.uid}
            isHost={isHost}
            onLeave={handleLeave}
          />
        )}
      </Shell>
    )
  }

  // ---- Not in a room: home / create / join --------------------------------
  return (
    <Shell>
      {view === 'home' && (
        <Home
          onCreate={(gameType) => {
            setCreateGameType(gameType)
            setView('create')
          }}
          onJoin={() => setView('join')}
        />
      )}
      {view === 'create' && (
        <CreateForm
          onSubmit={handleCreate}
          onBack={backHome}
          busy={busy}
          error={error}
          gameType={createGameType}
        />
      )}
      {view === 'join' && (
        <JoinForm
          onSubmit={handleJoin}
          onBack={backHome}
          busy={busy}
          error={error}
          initialCode={inviteCode}
        />
      )}
    </Shell>
  )
}

export default App
