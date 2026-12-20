import { useCallback, useEffect, useMemo, useRef } from 'react'
import { COORD_SCALE, encodePoints, parseStrokes } from '../lib/doodle'

// Shared drawing surface. Everyone renders the strokes stored in RTDB; the
// drawer additionally renders their in-progress stroke locally (so it feels
// instant) and streams it out as small chunks every FLUSH_MS.
//
// Coordinates are stored on a 0..COORD_SCALE grid and the canvas is locked to
// 4:3, so a drawing looks the same on every screen size.

export const CANVAS_BG = '#0b0716'
const FLUSH_MS = 70

// Line width scales with the canvas so thickness is resolution-independent.
const widthFor = (size, w) => Math.max(1, (size * w) / 500)

function drawStroke(ctx, stroke, w, h) {
  const pts = stroke.pts
  if (!pts.length) return
  const sx = w / COORD_SCALE
  const sy = h / COORD_SCALE
  const lw = widthFor(stroke.size, w)
  ctx.strokeStyle = stroke.color
  ctx.fillStyle = stroke.color
  if (pts.length === 1) {
    ctx.beginPath()
    ctx.arc(pts[0][0] * sx, pts[0][1] * sy, lw / 2, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  ctx.lineWidth = lw
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(pts[0][0] * sx, pts[0][1] * sy)
  // Smooth through midpoints — reads as hand-drawn rather than polygonal.
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = ((pts[i][0] + pts[i + 1][0]) / 2) * sx
    const my = ((pts[i][1] + pts[i + 1][1]) / 2) * sy
    ctx.quadraticCurveTo(pts[i][0] * sx, pts[i][1] * sy, mx, my)
  }
  const last = pts[pts.length - 1]
  ctx.lineTo(last[0] * sx, last[1] * sy)
  ctx.stroke()
}

function DoodleCanvas({
  strokes,
  canDraw = false,
  color = '#f4efff',
  size = 4,
  newStrokeId,
  onBeginStroke,
  onChunk,
}) {
  const wrapRef = useRef(null)
  const canvasRef = useRef(null)
  const dimsRef = useRef({ w: 0, h: 0, dpr: 1 })
  const activeRef = useRef(null) // { id, color, size, pts, pending, n }
  const flushTimer = useRef(null)

  const parsed = useMemo(() => parseStrokes(strokes), [strokes])
  const parsedRef = useRef(parsed)

  const redraw = useCallback(() => {
    const canvas = canvasRef.current
    const { w, h, dpr } = dimsRef.current
    if (!canvas || !w) return
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = CANVAS_BG
    ctx.fillRect(0, 0, w, h)
    const activeId = activeRef.current?.id
    parsedRef.current.forEach((s) => {
      if (s.id !== activeId) drawStroke(ctx, s, w, h)
    })
    if (activeRef.current) drawStroke(ctx, activeRef.current, w, h)
  }, [])

  useEffect(() => {
    parsedRef.current = parsed
    redraw()
  }, [parsed, redraw])

  // Keep the backing store matched to the element's size × devicePixelRatio.
  useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas) return
    const resize = () => {
      const w = canvas.clientWidth
      if (!w) return
      const h = Math.round((w * 3) / 4)
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      dimsRef.current = { w, h, dpr }
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      canvas.style.height = `${h}px`
      redraw()
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(wrap)
    return () => ro.disconnect()
  }, [redraw])

  const flush = useCallback(() => {
    const a = activeRef.current
    if (!a || !a.pending.length) return
    onChunk?.(a.id, a.n++, encodePoints(a.pending))
    a.pending = []
  }, [onChunk])

  const endStroke = useCallback(() => {
    if (!activeRef.current) return
    flush()
    activeRef.current = null
    clearInterval(flushTimer.current)
    flushTimer.current = null
  }, [flush])

  // Drawer lost the pen (timer ran out) mid-stroke: ship what we have.
  useEffect(() => {
    if (!canDraw) endStroke()
  }, [canDraw, endStroke])

  useEffect(() => () => clearInterval(flushTimer.current), [])

  const toPoint = (e) => {
    const rect = canvasRef.current.getBoundingClientRect()
    const clamp = (v) => Math.min(COORD_SCALE, Math.max(0, Math.round(v)))
    return [
      clamp(((e.clientX - rect.left) / rect.width) * COORD_SCALE),
      clamp(((e.clientY - rect.top) / rect.height) * COORD_SCALE),
    ]
  }

  const handleDown = (e) => {
    if (!canDraw || activeRef.current) return
    e.preventDefault()
    canvasRef.current.setPointerCapture?.(e.pointerId)
    const pt = toPoint(e)
    const id = newStrokeId()
    activeRef.current = { id, color, size, pts: [pt], pending: [], n: 1 }
    onBeginStroke?.(id, { color, size, c: { 0: encodePoints([pt]) } })
    flushTimer.current = setInterval(flush, FLUSH_MS)
    redraw()
  }

  const handleMove = (e) => {
    const a = activeRef.current
    if (!a) return
    e.preventDefault()
    const events = e.nativeEvent.getCoalescedEvents?.() || [e.nativeEvent]
    let added = false
    events.forEach((ev) => {
      const pt = toPoint(ev)
      const last = a.pts[a.pts.length - 1]
      // Drop sub-pixel jitter: keeps payloads small without visible loss.
      if (Math.abs(pt[0] - last[0]) + Math.abs(pt[1] - last[1]) < 3) return
      a.pts.push(pt)
      a.pending.push(pt)
      added = true
    })
    if (added) redraw()
  }

  return (
    <div ref={wrapRef} className="cut-frame cut-sm w-full">
      <canvas
        ref={canvasRef}
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerUp={endStroke}
        onPointerCancel={endStroke}
        onLostPointerCapture={endStroke}
        style={{ touchAction: 'none', '--cut': '12px' }}
        className={`cut block w-full ${canDraw ? 'cursor-crosshair' : ''}`}
      />
    </div>
  )
}

export default DoodleCanvas
