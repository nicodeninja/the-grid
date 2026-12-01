// Storage backends for The Grid.
// - Firebase Realtime Database (the real, shared, permanent board)
// - Local demo (no config yet: saved in this browser only, synced across tabs)

const FB = 'https://www.gstatic.com/firebasejs/10.12.2/'
export const COOLDOWN = 60_000

export async function createBackend(cfg) {
  if (cfg && cfg.apiKey && cfg.databaseURL) return firebaseBackend(cfg)
  return localBackend()
}

async function firebaseBackend(cfg) {
  const [{ initializeApp }, A, D] = await Promise.all([
    import(FB + 'firebase-app.js'),
    import(FB + 'firebase-auth.js'),
    import(FB + 'firebase-database.js'),
  ])
  const app = initializeApp(cfg)
  const auth = A.getAuth(app)
  const cred = await A.signInAnonymously(auth)
  const uid = cred.user.uid
  const db = D.getDatabase(app)
  const { ref, onChildAdded, onChildChanged, onValue, query, orderByChild, limitToLast,
    update, push, serverTimestamp, runTransaction, get, onDisconnect, set } = D

  let offset = 0
  onValue(ref(db, '.info/serverTimeOffset'), (s) => { offset = s.val() || 0 })

  return {
    mode: 'firebase',
    uid,
    serverNow: () => Date.now() + offset,
    subscribePixels(onPixel, onReady) {
      const r = ref(db, 'pixels')
      onChildAdded(r, (s) => onPixel(s.key, s.val()))
      onChildChanged(r, (s) => onPixel(s.key, s.val()))
      get(r).then(() => onReady()).catch(() => onReady())
    },
    subscribeFeed(cb) {
      onValue(query(ref(db, 'log'), orderByChild('t'), limitToLast(14)), (s) => {
        const rows = []
        s.forEach((c) => { rows.push({ id: c.key, ...c.val() }) })
        cb(rows.reverse())
      })
    },
    subscribeStats(cb) {
      onValue(ref(db, 'stats/total'), (s) => cb(s.val() || 0))
    },
    subscribeOnline(cb) {
      const me = ref(db, 'online/' + uid)
      onValue(ref(db, '.info/connected'), (s) => {
        if (s.val()) onDisconnect(me).remove().then(() => set(me, true)).catch(() => {})
      })
      onValue(ref(db, 'online'), (s) => cb(s.size))
    },
    // Perks granted by an admin: { inf: true } and/or { credits: n, notice: n }
    subscribePerks(cb) {
      onValue(ref(db, `perks/${uid}`), (s) => cb(s.val() || {}), () => cb({}))
    },
    async clearNotice() {
      await set(ref(db, `perks/${uid}/notice`), null)
    },
    async myLast() {
      const s = await get(ref(db, `players/${uid}/last`))
      return s.val()
    },
    // creditsLeft: pass the new credit count when spending a free placement during a cooldown
    async place(x, y, c, n, creditsLeft = null) {
      const key = `${x}_${y}`
      const logKey = push(ref(db, 'log')).key
      const ts = serverTimestamp()
      const upd = {
        [`pixels/${key}`]: { c, n, t: ts, u: uid },
        [`players/${uid}`]: { last: ts, p: key, l: logKey },
        [`log/${logKey}`]: { x, y, c, n, t: ts, u: uid },
      }
      if (creditsLeft !== null) upd[`perks/${uid}/credits`] = creditsLeft
      await update(ref(db), upd)
      runTransaction(ref(db, 'stats/total'), (v) => (v || 0) + 1).catch(() => {})
    },

    // ---- admin (the database only accepts these from IDs listed under /admins) ----
    async isAdmin() {
      try { return (await get(ref(db, `admins/${uid}`))).val() === true } catch { return false }
    },
    async listOnline() {
      return Object.keys((await get(ref(db, 'online'))).val() || {}).filter((u) => u !== uid)
    },
    async listPlayers() {
      return Object.keys((await get(ref(db, 'players'))).val() || {}).filter((u) => u !== uid)
    },
    async setInfinite(on) {
      await set(ref(db, `perks/${uid}/inf`), on ? true : null)
    },
    async grant(uids, amount) {
      if (!uids.length) return 0
      const all = (await get(ref(db, 'perks'))).val() || {}
      const upd = {}
      for (const u of uids) {
        const p = all[u] || {}
        upd[`perks/${u}/credits`] = (p.credits || 0) + amount
        upd[`perks/${u}/notice`] = (p.notice || 0) + amount
      }
      await update(ref(db), upd)
      return uids.length
    },
  }
}

function localBackend() {
  const KEY = 'grid.demo'
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null } catch { return null } }
  let st = load() || { pixels: {}, log: [], total: 0, last: 0 }
  const save = () => localStorage.setItem(KEY, JSON.stringify(st))
  const chan = 'BroadcastChannel' in window ? new BroadcastChannel('grid-demo') : null
  const pixSubs = [], feedSubs = [], statSubs = []
  const emitAll = () => {
    feedSubs.forEach((f) => f(st.log.slice(0, 14)))
    statSubs.forEach((f) => f(st.total))
  }
  if (chan) chan.onmessage = (e) => {
    st = load() || st
    const { key } = e.data
    pixSubs.forEach((f) => f(key, st.pixels[key]))
    emitAll()
  }
  return {
    mode: 'demo',
    uid: 'demo',
    serverNow: () => Date.now(),
    subscribePixels(onPixel, onReady) {
      pixSubs.push(onPixel)
      for (const k in st.pixels) onPixel(k, st.pixels[k])
      setTimeout(onReady, 50)
    },
    subscribeFeed(cb) { feedSubs.push(cb); cb(st.log.slice(0, 14)) },
    subscribeStats(cb) { statSubs.push(cb); cb(st.total) },
    subscribeOnline(cb) { cb(1) },
    subscribePerks(cb) { cb({}) },
    async clearNotice() {},
    async myLast() { return st.last || null },
    async place(x, y, c, n) {
      const now = Date.now()
      if (now - st.last < COOLDOWN) throw new Error('PERMISSION_DENIED')
      const key = `${x}_${y}`
      st.pixels[key] = { c, n, t: now }
      st.log.unshift({ id: String(now), x, y, c, n, t: now })
      st.log = st.log.slice(0, 50)
      st.total++
      st.last = now
      save()
      pixSubs.forEach((f) => f(key, st.pixels[key]))
      emitAll()
      chan?.postMessage({ key })
    },
    async isAdmin() { return false },
    async listOnline() { return [] },
    async listPlayers() { return [] },
    async setInfinite() {},
    async grant() { return 0 },
  }
}
