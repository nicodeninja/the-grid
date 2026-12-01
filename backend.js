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
    async myLast() {
      const s = await get(ref(db, `players/${uid}/last`))
      return s.val()
    },
    async place(x, y, c, n) {
      const key = `${x}_${y}`
      const logKey = push(ref(db, 'log')).key
      const ts = serverTimestamp()
      await update(ref(db), {
        [`pixels/${key}`]: { c, n, t: ts, u: uid },
        [`players/${uid}`]: { last: ts, p: key, l: logKey },
        [`log/${logKey}`]: { x, y, c, n, t: ts, u: uid },
      })
      runTransaction(ref(db, 'stats/total'), (v) => (v || 0) + 1).catch(() => {})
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
    serverNow: () => Date.now(),
    subscribePixels(onPixel, onReady) {
      pixSubs.push(onPixel)
      for (const k in st.pixels) onPixel(k, st.pixels[k])
      setTimeout(onReady, 50)
    },
    subscribeFeed(cb) { feedSubs.push(cb); cb(st.log.slice(0, 14)) },
    subscribeStats(cb) { statSubs.push(cb); cb(st.total) },
    subscribeOnline(cb) { cb(1) },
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
  }
}
