import { firebaseConfig } from './firebase-config.js'
import { createBackend, COOLDOWN } from './backend.js'

// ================= constants & helpers =================
const SIZE = 100
const MAX_S = 64
const $ = (id) => document.getElementById(id)

const PRESETS = [
  0x6d001a, 0xbe0039, 0xff4500, 0xffa800, 0xffd635, 0xfff8b8, 0x00a368, 0x00cc78,
  0x7eed56, 0x00756f, 0x009eaa, 0x00ccc0, 0x2450a4, 0x3690ea, 0x51e9f4, 0x493ac1,
  0x6a5cff, 0x94b3ff, 0x811e9f, 0xb44ac0, 0xe4abff, 0xde107f, 0xff3881, 0xff99aa,
  0x6d482f, 0x9c6926, 0xffb470, 0x000000, 0x515252, 0x898d90, 0xd4d7d9, 0xffffff,
]

const toHex = (c) => '#' + c.toString(16).padStart(6, '0').toUpperCase()
function parseHex(s) {
  let t = s.trim().replace(/^#/, '')
  if (/^[0-9a-f]{3}$/i.test(t)) t = t.split('').map((ch) => ch + ch).join('')
  return /^[0-9a-f]{6}$/i.test(t) ? parseInt(t, 16) : null
}
function hsvToRgb({ h, s, v }) {
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)) }
  return (Math.round(f(5) * 255) << 16) | (Math.round(f(3) * 255) << 8) | Math.round(f(1) * 255)
}
function rgbToHsv(c) {
  const r = ((c >> 16) & 255) / 255, g = ((c >> 8) & 255) / 255, b = (c & 255) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min
  let h = 0
  if (d) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60; if (h < 0) h += 360
  }
  return { h, s: max ? d / max : 0, v: max }
}
const luminance = (c) => (0.299 * ((c >> 16) & 255) + 0.587 * ((c >> 8) & 255) + 0.114 * (c & 255)) / 255
function timeAgo(t, now) {
  const d = Math.max(0, Math.round((now - t) / 1000))
  if (d < 5) return 'just now'
  if (d < 60) return `${d}s ago`
  const m = Math.floor(d / 60); if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60); if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}
const fmtCountdown = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
const fmtNum = (n) => n.toLocaleString('en-US')
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e }
const store = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v } catch { return d } },
  set: (k, v) => { try { localStorage.setItem(k, v) } catch {} },
}

// ================= state =================
const viewport = $('viewport'), board = $('board'), overlay = $('overlay')
const bctx = board.getContext('2d')
const pixels = new Map() // "x_y" -> {c, n, t}
const view = { s: 1, tx: 0, ty: 0 }
let anim = null, dirty = true, touched = false
let sel = null, hover = null
let color = Number(store.get('grid.color', 0xff4500)); if (!(color >= 0 && color <= 0xffffff)) color = 0xff4500
let recentColors = []; try { recentColors = JSON.parse(store.get('grid.recent', '[]')).filter((n) => typeof n === 'number').slice(0, 10) } catch {}
let showGrid = store.get('grid.grid', '1') !== '0'
let deadline = 0, placing = false, backend = null, feedRows = [], wasCooling = false
let perks = {}, isAdmin = false
// Admin perks: infinite placing, or free credits that skip the cooldown
const freePlace = () => perks.inf === true || (perks.credits || 0) > 0
const isCooling = () => deadline > Date.now() && !freePlace()

bctx.fillStyle = '#ffffff'
bctx.fillRect(0, 0, SIZE, SIZE)

function colorAt(p) {
  const px = pixels.get(`${p.x}_${p.y}`)
  return px ? px.c : 0xffffff
}
function drawPixel(x, y, c) {
  bctx.fillStyle = toHex(c)
  bctx.fillRect(x, y, 1, 1)
}

// ================= toast =================
let toastT = 0
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.hidden = false
  clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2600)
}

// ================= view math =================
const vp = () => ({ w: viewport.clientWidth, h: viewport.clientHeight })
const minScale = () => { const { w, h } = vp(); return Math.min(1, (Math.min(w, h) * 0.5) / SIZE) }
function clampView(v) {
  const { w, h } = vp()
  const s = Math.max(minScale(), Math.min(MAX_S, v.s))
  const bw = SIZE * s, m = 80
  return { s, tx: Math.min(w - m, Math.max(m - bw, v.tx)), ty: Math.min(h - m, Math.max(m - bw, v.ty)) }
}
function setView(v) { touched = true; anim = null; Object.assign(view, clampView(v)); dirty = true }
function animateTo(v, dur = 380) { touched = true; anim = { from: { ...view }, to: clampView(v), t0: performance.now(), dur } }
function fitView() {
  const { w, h } = vp()
  const mobile = w < 760
  const top = 56, bottom = mobile ? 96 : 84
  const availH = Math.max(120, h - top - bottom)
  const availW = mobile ? w - 16 : w - 120
  const s = Math.max(0.1, Math.min(availW, availH) / SIZE)
  return { s, tx: (w - SIZE * s) / 2, ty: top + (availH - SIZE * s) / 2 }
}
function centerOn(p, s) {
  const { w, h } = vp()
  return { s, tx: w / 2 - (p.x + 0.5) * s, ty: h / 2 - (p.y + 0.5) * s - 40 }
}
function zoomAround(factor, ax, ay, animate = false) {
  const { w, h } = vp()
  const v = anim ? anim.to : view
  const cx = ax ?? w / 2, cy = ay ?? h / 2
  const s = Math.max(minScale(), Math.min(MAX_S, v.s * factor))
  const next = { s, tx: cx - (cx - v.tx) * (s / v.s), ty: cy - (cy - v.ty) * (s / v.s) }
  animate ? animateTo(next, 220) : setView(next)
}
function toBoard(clientX, clientY) {
  const r = viewport.getBoundingClientRect()
  const x = Math.floor((clientX - r.left - view.tx) / view.s)
  const y = Math.floor((clientY - r.top - view.ty) / view.s)
  return x >= 0 && y >= 0 && x < SIZE && y < SIZE ? { x, y } : null
}

// ================= render loop =================
let lastPct = -1
function frame(t) {
  requestAnimationFrame(frame)
  if (anim) {
    const k = Math.min(1, (t - anim.t0) / anim.dur), e = 1 - Math.pow(1 - k, 3)
    view.s = anim.from.s * Math.pow(anim.to.s / anim.from.s, e)
    view.tx = anim.from.tx + (anim.to.tx - anim.from.tx) * e
    view.ty = anim.from.ty + (anim.to.ty - anim.from.ty) * e
    if (k >= 1) anim = null
    dirty = true
  }
  const { s, tx, ty } = view
  if (dirty) {
    board.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${s})`
    dirty = false
  }

  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const { w, h } = vp()
  if (overlay.width !== Math.round(w * dpr) || overlay.height !== Math.round(h * dpr)) {
    overlay.width = Math.round(w * dpr); overlay.height = Math.round(h * dpr)
  }
  const ctx = overlay.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  if (showGrid && s >= 8) {
    ctx.strokeStyle = `rgba(0,0,0,${Math.min(0.16, (s - 8) / 60 + 0.05)})`
    ctx.lineWidth = 1
    ctx.beginPath()
    const x0 = Math.max(0, Math.floor(-tx / s)), x1 = Math.min(SIZE, Math.ceil((w - tx) / s))
    const y0 = Math.max(0, Math.floor(-ty / s)), y1 = Math.min(SIZE, Math.ceil((h - ty) / s))
    for (let x = x0; x <= x1; x++) { const px = Math.round(tx + x * s) + 0.5; ctx.moveTo(px, ty + y0 * s); ctx.lineTo(px, ty + y1 * s) }
    for (let y = y0; y <= y1; y++) { const py = Math.round(ty + y * s) + 0.5; ctx.moveTo(tx + x0 * s, py); ctx.lineTo(tx + x1 * s, py) }
    ctx.stroke()
  }

  if (hover && (!sel || hover.x !== sel.x || hover.y !== sel.y)) {
    const sz = Math.max(s, 3)
    const x = tx + hover.x * s + (s - sz) / 2, y = ty + hover.y * s + (s - sz) / 2
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.5; ctx.strokeRect(x - 1, y - 1, sz + 2, sz + 2)
    ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1; ctx.strokeRect(x - 2.5, y - 2.5, sz + 5, sz + 5)
  }

  if (sel) {
    const pulse = (Math.sin(t / 260) + 1) / 2
    const sz = Math.max(s, 14)
    const x = tx + sel.x * s + (s - sz) / 2, y = ty + sel.y * s + (s - sz) / 2
    ctx.globalAlpha = isCooling() ? 0.35 : 0.55 + pulse * 0.4
    ctx.fillStyle = toHex(color)
    if (s >= 6) ctx.fillRect(tx + sel.x * s, ty + sel.y * s, s, s)
    ctx.globalAlpha = 1
    const pad = 4 + pulse * 2, L = Math.max(5, sz * 0.35)
    const draw = (stroke, lw) => {
      ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.beginPath()
      const xa = x - pad, ya = y - pad, xb = x + sz + pad, yb = y + sz + pad
      ctx.moveTo(xa, ya + L); ctx.lineTo(xa, ya); ctx.lineTo(xa + L, ya)
      ctx.moveTo(xb - L, ya); ctx.lineTo(xb, ya); ctx.lineTo(xb, ya + L)
      ctx.moveTo(xb, yb - L); ctx.lineTo(xb, yb); ctx.lineTo(xb - L, yb)
      ctx.moveTo(xa + L, yb); ctx.lineTo(xa, yb); ctx.lineTo(xa, yb - L)
      ctx.stroke()
    }
    draw('rgba(0,0,0,0.75)', 5)
    draw('rgba(255,255,255,1)', 2.5)
  }
}

// ================= pointer input =================
const pointers = new Map()
let gesture = null
viewport.addEventListener('wheel', (e) => {
  e.preventDefault()
  const r = viewport.getBoundingClientRect()
  const speed = e.ctrlKey ? 0.012 : e.deltaMode === 1 ? 0.05 : 0.0018
  zoomAround(Math.exp(-e.deltaY * speed), e.clientX - r.left, e.clientY - r.top)
}, { passive: false })

viewport.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  viewport.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  anim = null
  const ps = [...pointers.values()]
  if (ps.length === 1) {
    gesture = { start: ps[0], tx: view.tx, ty: view.ty, moved: false, pinch: false }
  } else if (ps.length === 2 && gesture) {
    const r = viewport.getBoundingClientRect()
    Object.assign(gesture, {
      pinch: true,
      d0: Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y),
      m0: { x: (ps[0].x + ps[1].x) / 2 - r.left, y: (ps[0].y + ps[1].y) / 2 - r.top },
      s0: view.s, tx: view.tx, ty: view.ty,
    })
  }
  setWheel(false)
})
viewport.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') {
    const p = toBoard(e.clientX, e.clientY)
    if (p?.x !== hover?.x || p?.y !== hover?.y) { hover = p; updateCoords() }
  }
  if (!pointers.has(e.pointerId)) return
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  const g = gesture
  if (!g) return
  const ps = [...pointers.values()]
  if (g.pinch && ps.length >= 2) {
    const r = viewport.getBoundingClientRect()
    const d = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y)
    const m = { x: (ps[0].x + ps[1].x) / 2 - r.left, y: (ps[0].y + ps[1].y) / 2 - r.top }
    const s = Math.max(minScale(), Math.min(MAX_S, g.s0 * (d / g.d0)))
    setView({ s, tx: m.x - (g.m0.x - g.tx) * (s / g.s0), ty: m.y - (g.m0.y - g.ty) * (s / g.s0) })
    g.moved = true
  } else if (!g.pinch) {
    const dx = e.clientX - g.start.x, dy = e.clientY - g.start.y
    if (!g.moved && Math.hypot(dx, dy) > 5) { g.moved = true; viewport.classList.add('is-panning') }
    if (g.moved) setView({ s: view.s, tx: g.tx + dx, ty: g.ty + dy })
  }
})
function endPointer(e) {
  const g = gesture
  pointers.delete(e.pointerId)
  if (pointers.size === 0) {
    viewport.classList.remove('is-panning')
    if (g && !g.moved && !g.pinch && e.type === 'pointerup') {
      const p = toBoard(e.clientX, e.clientY)
      if (p && e.altKey) setColor(colorAt(p))
      else if (p) { select(p); if (view.s < 4) animateTo(centerOn(p, 18), 500) }
      else select(null)
    }
    gesture = null
  } else if (pointers.size === 1 && g) {
    const rest = [...pointers.values()][0]
    gesture = { start: rest, tx: view.tx, ty: view.ty, moved: true, pinch: false }
  }
}
viewport.addEventListener('pointerup', endPointer)
viewport.addEventListener('pointercancel', endPointer)
viewport.addEventListener('pointerleave', () => { hover = null; updateCoords() })
viewport.addEventListener('contextmenu', (e) => e.preventDefault())

// ================= selection / info =================
let hashT = 0
function select(p) {
  sel = p
  updateCoords()
  renderDock()
  if (p) { clearTimeout(hashT); hashT = setTimeout(() => history.replaceState(null, '', `#${p.x},${p.y}`), 300) }
}
function updateCoords() {
  const p = hover || sel
  $('coords').textContent = p ? `${p.x}, ${p.y}` : ''
}
function renderDock() {
  const box = $('dockInfo')
  box.replaceChildren()
  box.hidden = !sel
  if (!sel) return
  const px = pixels.get(`${sel.x}_${sel.y}`)
  const c = px ? px.c : 0xffffff
  const sw = el('span', 'feed-sw'); sw.style.background = toHex(c); sw.title = toHex(c)
  box.append(sw, el('span', 'xy', `${sel.x}, ${sel.y}`))
  const meta = el('span', 'meta')
  if (px && px.n) { meta.append(el('b', null, px.n)); meta.append(` · ${timeAgo(px.t, backend ? backend.serverNow() : Date.now())}`) }
  else meta.textContent = 'empty'
  box.append(meta)
  const pick = el('button', 'chip', 'Pick'); pick.title = 'Use this color (I)'; pick.onclick = () => setColor(c)
  const share = el('button', 'chip', 'Share'); share.onclick = sharePixel
  box.append(pick, share)
}
async function sharePixel() {
  if (!sel) return
  const url = `${location.origin}${location.pathname}#${sel.x},${sel.y},${Math.round(Math.max(view.s, 12))}`
  try { await navigator.clipboard.writeText(url); toast('Link to this pixel copied') } catch { toast(`Pixel (${sel.x}, ${sel.y})`) }
}
function flyTo(p) { select(p); animateTo(centerOn(p, Math.max(view.s, 20)), 700) }

// ================= colors =================
const palette = $('palette')
const swatches = PRESETS.map((c) => {
  const b = el('button', 'sw'); b.style.background = toHex(c); b.setAttribute('aria-label', toHex(c))
  b.onclick = () => setColor(c); palette.append(b); return b
})
function setColor(c) {
  color = c
  store.set('grid.color', String(c))
  const cc = $('currentColor')
  cc.style.background = toHex(c)
  $('currentHex').textContent = toHex(c)
  swatches.forEach((b, i) => b.classList.toggle('active', PRESETS[i] === c))
  $('placeBtn').style.setProperty('--c', toHex(c))
  wheelSync()
}
function renderRecent() {
  const box = $('recentColors')
  box.hidden = recentColors.length === 0
  box.replaceChildren(el('span', null, 'Recent'))
  recentColors.forEach((c) => {
    const b = el('button', 'sw sm'); b.style.background = toHex(c); b.setAttribute('aria-label', toHex(c))
    b.onclick = () => setColor(c); box.append(b)
  })
}

// ---- color wheel (hue × saturation disc + brightness) ----
const W = 128
const gwCanvas = $('gwCanvas')
let hsv = rgbToHsv(color), drawnV = -1
function drawWheel() {
  if (drawnV === hsv.v) return
  drawnV = hsv.v
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const px = Math.round(W * dpr)
  gwCanvas.width = px; gwCanvas.height = px
  const ctx = gwCanvas.getContext('2d')
  const img = ctx.createImageData(px, px)
  const R = px / 2
  for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) {
    const dx = x + 0.5 - R, dy = y + 0.5 - R, d = Math.sqrt(dx * dx + dy * dy)
    if (d > R) continue
    let h = (Math.atan2(dy, dx) * 180) / Math.PI; if (h < 0) h += 360
    const c = hsvToRgb({ h, s: Math.min(1, d / (R - 1)), v: hsv.v })
    const i = (y * px + x) * 4
    img.data[i] = (c >> 16) & 255; img.data[i + 1] = (c >> 8) & 255; img.data[i + 2] = c & 255
    img.data[i + 3] = d > R - 1 ? Math.round((R - d) * 255) : 255
  }
  ctx.putImageData(img, 0, 0)
}
function wheelSync() {
  if (hsvToRgb(hsv) !== color) {
    const n = rgbToHsv(color)
    hsv = { h: n.s === 0 ? hsv.h : n.h, s: n.s, v: n.v }
  }
  if ($('wheelPop').hidden) return
  drawWheel()
  const a = (hsv.h * Math.PI) / 180
  const knob = $('gwKnob')
  knob.style.left = `${W / 2 + Math.cos(a) * hsv.s * (W / 2)}px`
  knob.style.top = `${W / 2 + Math.sin(a) * hsv.s * (W / 2)}px`
  knob.style.background = toHex(color)
  $('gwSlider').value = String(Math.round(hsv.v * 1000))
  $('gwSlider').style.background = `linear-gradient(90deg, #000, ${toHex(hsvToRgb({ h: hsv.h, s: hsv.s, v: 1 }))})`
  $('gwVal').textContent = `V ${Math.round(hsv.v * 100)}%`
  $('gwSwatch').style.background = toHex(color)
  if (document.activeElement !== $('gwHex')) $('gwHex').value = toHex(color)
  $('gwR').textContent = `R ${(color >> 16) & 255}`
  $('gwG').textContent = `G ${(color >> 8) & 255}`
  $('gwB').textContent = `B ${color & 255}`
}
function commitHsv(next) { hsv = next; setColor(hsvToRgb(next)) }
let wheelDrag = false
function wheelPick(e) {
  const r = gwCanvas.getBoundingClientRect()
  const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2)
  let h = (Math.atan2(dy, dx) * 180) / Math.PI; if (h < 0) h += 360
  commitHsv({ h, s: Math.min(1, Math.hypot(dx, dy) / (r.width / 2)), v: hsv.v === 0 ? 1 : hsv.v })
}
gwCanvas.addEventListener('pointerdown', (e) => { wheelDrag = true; gwCanvas.setPointerCapture(e.pointerId); wheelPick(e) })
gwCanvas.addEventListener('pointermove', (e) => wheelDrag && wheelPick(e))
gwCanvas.addEventListener('pointerup', () => (wheelDrag = false))
gwCanvas.addEventListener('pointercancel', () => (wheelDrag = false))
$('gwSlider').addEventListener('input', (e) => commitHsv({ ...hsv, v: Number(e.target.value) / 1000 }))
$('gwHex').addEventListener('input', (e) => { const p = parseHex(e.target.value); if (p !== null) setColor(p) })
$('gwHex').addEventListener('blur', () => ($('gwHex').value = toHex(color)))
$('gwRandom').onclick = () => setColor(Math.floor(Math.random() * 0x1000000))
function setWheel(open) {
  $('wheelPop').hidden = !open
  $('currentColor').classList.toggle('open', open)
  if (open) wheelSync()
}
$('currentColor').onclick = () => setWheel($('wheelPop').hidden)

// ================= placing & countdown =================
function burst(p, c) {
  const b = $('burst')
  b.replaceChildren()
  b.style.left = `${view.tx + (p.x + 0.5) * view.s}px`
  b.style.top = `${view.ty + (p.y + 0.5) * view.s}px`
  b.style.setProperty('--c', toHex(c))
  for (let i = 0; i < 10; i++) { const s = el('span'); s.style.setProperty('--a', `${i * 36}deg`); b.append(s) }
  b.hidden = false
  setTimeout(() => (b.hidden = true), 750)
}
async function syncCooldown() {
  if (!backend) return
  try {
    const last = await backend.myLast()
    if (last) deadline = Math.max(deadline, Date.now() + (last + COOLDOWN - backend.serverNow()))
  } catch {}
}
async function place() {
  if (!backend) { toast('Still connecting…'); return }
  if (!sel) { toast('Select a pixel on the board first'); return }
  if (placing) return
  const btn = $('placeBtn')
  if (isCooling()) { btn.classList.remove('shake'); void btn.offsetWidth; btn.classList.add('shake'); return }
  const p = sel, c = color, key = `${p.x}_${p.y}`
  const prev = pixels.get(key)
  const name = ($('nameInput').value.trim() || 'anonymous').slice(0, 20)
  const useCredit = deadline > Date.now() && perks.inf !== true && (perks.credits || 0) > 0
  placing = true; btn.disabled = true
  drawPixel(p.x, p.y, c)
  try {
    await backend.place(p.x, p.y, c, name, useCredit ? perks.credits - 1 : null)
    deadline = Date.now() + COOLDOWN
    recentColors = [c, ...recentColors.filter((x) => x !== c)].slice(0, 10)
    store.set('grid.recent', JSON.stringify(recentColors))
    renderRecent()
    burst(p, c)
  } catch (err) {
    drawPixel(p.x, p.y, prev ? prev.c : 0xffffff)
    const msg = String(err && (err.code || err.message) || '')
    if (/PERMISSION_DENIED|permission/i.test(msg)) { await syncCooldown(); toast(deadline > Date.now() ? 'Still cooling down' : 'Placement rejected') }
    else toast('Could not place — check your connection')
  } finally {
    placing = false; btn.disabled = false
  }
}
$('placeBtn').onclick = place

function tick() {
  const now = Date.now()
  const remaining = Math.max(0, deadline - now)
  const cooling = remaining > 0 && !freePlace()
  const btn = $('placeBtn')
  btn.classList.toggle('cooling', cooling)
  btn.classList.toggle('idle', !cooling && !sel)
  $('cdRing').toggleAttribute('hidden', !cooling)
  if (cooling) {
    $('ringFg').style.strokeDashoffset = String(97.4 * (remaining / COOLDOWN))
    $('placeMain').textContent = fmtCountdown(remaining)
    $('placeMain').className = 'mono'
    $('placeSub').textContent = 'next pixel'
    document.title = `${fmtCountdown(remaining)} · The Grid`
  } else {
    $('placeMain').textContent = placing ? 'Placing…'
      : perks.inf === true ? 'Place pixel ∞'
      : remaining > 0 && perks.credits > 0 ? `Place pixel · ${perks.credits} free`
      : 'Place pixel'
    $('placeMain').className = ''
    $('placeSub').textContent = sel ? 'space / enter' : 'select a pixel'
    document.title = deadline ? '● Ready to place · The Grid' : 'The Grid Experiment'
    if (wasCooling) { btn.classList.remove('ready-pop'); void btn.offsetWidth; btn.classList.add('ready-pop') }
  }
  wasCooling = cooling
}
setInterval(tick, 200)
setInterval(() => { renderFeed(); if (sel) renderDock() }, 5000)

// ================= feed & stats =================
let seenFeed = new Set()
function renderFeed() {
  const list = $('feedList')
  list.replaceChildren()
  if (!feedRows.length) { list.append(el('li', 'muted', 'No pixels yet. Be the first.')); return }
  const now = backend ? backend.serverNow() : Date.now()
  for (const r of feedRows) {
    const li = el('li', seenFeed.has(r.id) ? '' : 'fresh')
    const sw = el('span', 'feed-sw'); sw.style.background = toHex(r.c)
    li.append(sw, el('span', 'feed-name', r.n || 'anonymous'), el('span', 'mono feed-xy', `${r.x},${r.y}`), el('span', 'feed-t', timeAgo(r.t, now)))
    li.onclick = () => flyTo({ x: r.x, y: r.y })
    list.append(li)
  }
  seenFeed = new Set(feedRows.map((r) => r.id))
}
function setFeed(open) {
  $('feed').hidden = !open
  $('feedToggle').classList.toggle('on', open)
  if (open) renderFeed()
}
$('feedToggle').onclick = () => setFeed($('feed').hidden)
$('feedClose').onclick = () => setFeed(false)

// ================= misc controls =================
$('zoomIn').onclick = () => zoomAround(1.6, undefined, undefined, true)
$('zoomOut').onclick = () => zoomAround(1 / 1.6, undefined, undefined, true)
$('fitBtn').onclick = () => animateTo(fitView(), 450)
function setGrid(on) { showGrid = on; store.set('grid.grid', on ? '1' : '0'); $('gridBtn').classList.toggle('on', on) }
$('gridBtn').onclick = () => setGrid(!showGrid)
$('helpBtn').onclick = () => ($('help').hidden = false)
$('helpClose').onclick = () => { $('help').hidden = true; store.set('grid.seenHelp', '1') }
$('help').addEventListener('click', (e) => { if (e.target === $('help')) $('help').hidden = true })
const nameInput = $('nameInput')
nameInput.value = store.get('grid.name', '')
nameInput.addEventListener('input', () => store.set('grid.name', nameInput.value))
nameInput.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') nameInput.blur() })

window.addEventListener('keydown', (e) => {
  const tg = e.target
  if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA')) return
  const step = e.shiftKey ? 10 : 1
  const move = (dx, dy) => {
    e.preventDefault()
    if (!sel) {
      const { w, h } = vp()
      select({
        x: Math.max(0, Math.min(SIZE - 1, Math.floor((w / 2 - view.tx) / view.s))),
        y: Math.max(0, Math.min(SIZE - 1, Math.floor((h / 2 - view.ty) / view.s))),
      })
      return
    }
    const n = { x: Math.max(0, Math.min(SIZE - 1, sel.x + dx)), y: Math.max(0, Math.min(SIZE - 1, sel.y + dy)) }
    const { w, h } = vp()
    const sx = view.tx + n.x * view.s, sy = view.ty + n.y * view.s, m = 120
    if (sx < m || sy < m || sx > w - m || sy > h - m - 140) animateTo(centerOn(n, view.s), 250)
    select(n)
  }
  switch (e.key) {
    case 'ArrowLeft': case 'a': case 'A': move(-step, 0); break
    case 'ArrowRight': case 'd': case 'D': move(step, 0); break
    case 'ArrowUp': case 'w': case 'W': move(0, -step); break
    case 'ArrowDown': case 's': case 'S': move(0, step); break
    case ' ': case 'Enter': e.preventDefault(); place(); break
    case '+': case '=': zoomAround(1.6, undefined, undefined, true); break
    case '-': case '_': zoomAround(1 / 1.6, undefined, undefined, true); break
    case '0': case 'Home': animateTo(fitView(), 450); break
    case 'g': case 'G': setGrid(!showGrid); break
    case 'c': case 'C': setWheel($('wheelPop').hidden); break
    case 'i': case 'I': if (sel) setColor(colorAt(sel)); break
    case 'f': case 'F': if (sel) animateTo(centerOn(sel, Math.max(view.s, 24)), 450); break
    case '?': $('help').hidden = !$('help').hidden; break
    case 'Escape': setWheel(false); setFeed(false); $('help').hidden = true; select(null); break
  }
})

// ================= admin panel (hold Q + Z) =================
const held = new Set()
window.addEventListener('keydown', (e) => {
  const tg = e.target
  if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA')) return
  held.add(e.key.toLowerCase())
  if (held.has('q') && held.has('z') && !e.repeat) { held.clear(); setAdmin($('admin').hidden) }
})
window.addEventListener('keyup', (e) => held.delete(e.key.toLowerCase()))
window.addEventListener('blur', () => held.clear())

function admStatus(msg) { $('admStatus').textContent = msg }
async function refreshAdminCounts() {
  try {
    const [on, pl] = await Promise.all([backend.listOnline(), backend.listPlayers()])
    $('admOnline').textContent = `to the ${on.length} other ${on.length === 1 ? 'person' : 'people'} online now`
    $('admPlayers').textContent = `to all ${pl.length} other ${pl.length === 1 ? 'player' : 'players'} who have placed`
  } catch { admStatus('Could not load player counts') }
}
async function setAdmin(open) {
  if (open && !isAdmin && backend) isAdmin = await backend.isAdmin() // re-check, in case you were just added
  if (open && !isAdmin) return // not an admin: Q + Z does nothing
  $('admin').hidden = !open
  if (open) { $('admInf').checked = perks.inf === true; refreshAdminCounts() }
}
$('adminClose').onclick = () => setAdmin(false)
$('admInf').onchange = async (e) => {
  try { await backend.setInfinite(e.target.checked); admStatus(e.target.checked ? 'Infinite placing ON' : 'Infinite placing OFF') }
  catch { e.target.checked = !e.target.checked; admStatus('Not allowed') }
}
async function admGrant(btnId, inputId, list, label) {
  const btn = $(btnId)
  const n = Math.floor(Number($(inputId).value))
  if (!(n >= 1 && n <= 1000)) { admStatus('Enter a number from 1 to 1000'); return }
  btn.disabled = true
  try {
    const uids = await list()
    const count = await backend.grant(uids, n)
    admStatus(count ? `${label} ${n} placement${n === 1 ? '' : 's'} to ${count} ${count === 1 ? 'person' : 'people'}` : 'Nobody to send to right now')
  } catch { admStatus('Not allowed') }
  finally { btn.disabled = false; refreshAdminCounts() }
}
$('admGive').onclick = () => admGrant('admGive', 'admGiveN', () => backend.listOnline(), 'Gave')
$('admGift').onclick = () => admGrant('admGift', 'admGiftN', () => backend.listPlayers(), 'Gifted')

window.addEventListener('resize', () => {
  Object.assign(view, touched ? clampView(view) : fitView())
  dirty = true
})

// ================= boot =================
function initView() {
  const m = /^#(\d+),(\d+)(?:,(\d+(?:\.\d+)?))?$/.exec(location.hash)
  Object.assign(view, fitView())
  dirty = true
  if (m) {
    const p = { x: Math.min(SIZE - 1, +m[1]), y: Math.min(SIZE - 1, +m[2]) }
    select(p)
    animateTo(centerOn(p, m[3] ? +m[3] : 24), 900)
  }
}

async function boot() {
  setColor(color)
  setGrid(showGrid)
  renderRecent()
  renderDock()
  initView()
  requestAnimationFrame(frame)
  if (!store.get('grid.seenHelp', '')) $('help').hidden = false

  try {
    backend = await createBackend(firebaseConfig)
  } catch (err) {
    const box = $('loading')
    box.classList.add('error')
    const code = String(err && (err.code || err.message) || err)
    $('loadingText').textContent = /admin-restricted|operation-not-allowed/.test(code)
      ? 'Could not connect: enable Anonymous sign-in in Firebase (Authentication → Sign-in method).'
      : `Could not connect to the grid (${code}). Try reloading.`
    return
  }

  let ready = false
  let pending = 0
  backend.subscribePixels((key, val) => {
    if (!val) return
    const [x, y] = key.split('_').map(Number)
    if (!(x >= 0 && x < SIZE && y >= 0 && y < SIZE) || !Number.isInteger(x) || !Number.isInteger(y)) return
    const c = Number(val.c)
    if (!(c >= 0 && c <= 0xffffff)) return
    pixels.set(key, { c, n: typeof val.n === 'string' ? val.n.slice(0, 20) : '', t: Number(val.t) || 0 })
    drawPixel(x, y, c)
    if (ready) {
      $('statPainted').textContent = fmtNum(pixels.size)
      if (sel && sel.x === x && sel.y === y) renderDock()
    } else if (++pending % 2000 === 0) {
      $('loadingText').textContent = `syncing the grid · ${fmtNum(pending)} pixels`
    }
  }, () => {
    ready = true
    $('loading').hidden = true
    $('statPainted').textContent = fmtNum(pixels.size)
    renderDock()
  })
  backend.subscribeFeed((rows) => { feedRows = rows.filter((r) => r.x < SIZE && r.y < SIZE); renderFeed() })
  backend.subscribeStats((total) => ($('statTotal').textContent = fmtNum(total)))
  backend.subscribeOnline((n) => ($('statOnline').textContent = fmtNum(Math.max(1, n))))
  window.gridPlayerId = backend.uid
  backend.subscribePerks((p) => {
    perks = p || {}
    if (perks.notice > 0) {
      toast(`🎁 You got ${perks.notice} free placement${perks.notice === 1 ? '' : 's'} — no cooldown!`)
      backend.clearNotice().catch(() => {})
    }
    if (!$('admin').hidden) $('admInf').checked = perks.inf === true
  })
  backend.isAdmin().then((a) => { isAdmin = a })
  await syncCooldown()
  if (backend.mode === 'demo') toast('Demo mode — add your Firebase config to make the board shared')
}
boot()
