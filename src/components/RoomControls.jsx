import { useState } from 'react'
import Avatar from './Avatar'
import { Btn, Label, Panel } from './ui'

// Always-on controls while you're in a room, pinned top-left (the mute toggle
// owns top-right):
//   - exit: leave the room from any screen, with a confirm so a stray tap
//     mid-game doesn't drop you out.
//   - players (host of a Doodle room only): list everyone in the room with a
//     kick button, for clearing out someone who wandered off.

function Overlay({ children, onClose }) {
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/80 p-5 backdrop-blur-sm"
      onClick={onClose}
    >
      <div className="w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  )
}

function CornerBtn({ children, onClick, label }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="cut cut-sm hud flex h-11 items-center gap-2 border border-line bg-surface/80 px-3.5 text-[0.65rem] text-muted backdrop-blur transition hover:border-line-bright hover:text-bright"
    >
      {children}
    </button>
  )
}

function RoomControls({ players, myUid, isHost, canKick, inGame, onLeave, onKick }) {
  const [confirmExit, setConfirmExit] = useState(false)
  const [showPlayers, setShowPlayers] = useState(false)
  const [pendingKick, setPendingKick] = useState(null) // uid awaiting confirm
  const [kickError, setKickError] = useState('')

  const others = players.filter((p) => p.uid !== myUid)

  const doKick = async (uid) => {
    setKickError('')
    try {
      await onKick(uid)
      setPendingKick(null)
    } catch {
      setKickError('Could not remove that player — try again')
    }
  }

  return (
    <>
      <div className="fixed-tl fixed z-50 flex gap-2">
        <CornerBtn label="Exit room" onClick={() => setConfirmExit(true)}>
          ← exit
        </CornerBtn>
        {canKick && others.length > 0 && (
          <CornerBtn label="Manage players" onClick={() => setShowPlayers(true)}>
            players
            <span className="accent-text tabular-nums">{players.length}</span>
          </CornerBtn>
        )}
      </div>

      {confirmExit && (
        <Overlay onClose={() => setConfirmExit(false)}>
          <Panel ticks bodyClassName="p-6 text-center">
            <Label accent className="mb-3">exit room</Label>
            <p className="mb-6 text-muted">
              {inGame
                ? 'Leave this game? You won’t be able to jump back in until it’s over.'
                : 'Leave this room?'}
              {isHost && others.length > 0 && (
                <span className="mt-2 block text-sm text-faint">
                  You’re the host — the game runs from your device, so it will
                  stop moving if you go.
                </span>
              )}
            </p>
            <div className="flex flex-col gap-2.5">
              <Btn variant="danger" onClick={onLeave}>
                yes, exit
              </Btn>
              <Btn variant="ghost" onClick={() => setConfirmExit(false)}>
                stay
              </Btn>
            </div>
          </Panel>
        </Overlay>
      )}

      {canKick && showPlayers && (
        <Overlay
          onClose={() => {
            setShowPlayers(false)
            setPendingKick(null)
          }}
        >
          <Panel ticks bodyClassName="p-5">
            <Label accent className="mb-4">players in this room</Label>
            <ul className="mb-5 max-h-[60vh] space-y-2 overflow-y-auto">
              {players.map((p) => (
                <li key={p.uid} className="flex items-center gap-3">
                  <Avatar name={p.name} avatar={p.avatar} className="w-9 h-9 text-sm" />
                  <span className="min-w-0 flex-1 truncate font-semibold">
                    {p.name}
                  </span>
                  {p.uid === myUid ? (
                    <span className="hud text-[0.6rem] text-faint">you · host</span>
                  ) : pendingKick === p.uid ? (
                    <span className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => doKick(p.uid)}
                        style={{ '--cut': '6px' }}
                        className="cut hud bg-rose px-3 py-2 text-[0.6rem] font-bold text-ink"
                      >
                        confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingKick(null)}
                        style={{ '--cut': '6px' }}
                        className="cut hud border border-line-bright px-3 py-2 text-[0.6rem] text-muted"
                      >
                        cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setPendingKick(p.uid)}
                      style={{ '--cut': '6px' }}
                      className="cut hud border border-rose/50 px-3 py-2 text-[0.6rem] text-rose transition hover:bg-rose/15"
                    >
                      kick
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {kickError && <p className="mb-3 text-center text-sm text-rose">{kickError}</p>}
            <Btn
              variant="ghost"
              onClick={() => {
                setShowPlayers(false)
                setPendingKick(null)
              }}
            >
              done
            </Btn>
          </Panel>
        </Overlay>
      )}
    </>
  )
}

export default RoomControls
