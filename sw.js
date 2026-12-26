/* Opens the preview: decrypts each file as the page asks for it. The key is in this browser only (gate.html puts it there). */
const BASE = '/portal-shop-preview/'
const PUBLIC = /^(f\/|gate\/|lock\.json$|sw\.js$)/

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

function saved() {
  return new Promise((done) => {
    const open = indexedDB.open('portal-shop-preview', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('key')
    open.onerror = () => done()
    open.onsuccess = () => {
      const db = open.result, get = db.transaction('key').objectStore('key').get('key')
      get.onsuccess = () => { db.close(); done(get.result && get.result.until > Date.now() ? get.result.key : undefined) }
      get.onerror = () => { db.close(); done() }
    }
  })
}
const gunzip = (buf) => new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
async function read(key, name, zipped) {
  const r = await fetch(BASE + 'f/' + name)
  if (!r.ok) throw new Error('missing')
  const all = await r.arrayBuffer()
  const buf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12), additionalData: new TextEncoder().encode(name) }, key, all.slice(12))
  return zipped ? gunzip(buf) : buf
}

/** Which file is which. Looked up again each time a page is opened, in case there's a newer version. */
let list, listName
async function files(key, fresh) {
  if (list && !fresh) return list
  const { list: name } = await (await fetch(BASE + 'lock.json', { cache: 'no-store' })).json()
  if (list && name === listName) return list
  list = JSON.parse(new TextDecoder().decode(await read(key, name, true)))
  listName = name
  return list
}

/** The last video, since a browser asks for one in pieces. */
let film
async function answer(request, url) {
  const page = request.mode === 'navigate', key = await saved()
  if (!key) { list = undefined; return page ? fetch(request) : new Response('', { status: 403 }) }
  let all
  try { all = await files(key, page) } catch { return page ? fetch(request) : Response.error() }
  let path = decodeURIComponent(url.pathname.slice(BASE.length)), status = 200
  if (path === '' || path.endsWith('/')) path += 'index.html'
  if (!all[path] && all[path + '/index.html']) return Response.redirect(url.origin + url.pathname + '/' + url.search, 302)
  if (!all[path]) { if (!page) return new Response('', { status: 404 }); path = '404.html'; status = 404 }
  const [name, type, , zipped] = all[path]
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '')
  const body = film && film.name === name ? film.body : await read(key, name, zipped)
  const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }
  if (!type.startsWith('video/')) return new Response(body, { status, headers: { ...headers, 'Content-Length': String(body.byteLength) } })
  film = { name, body }
  headers['Accept-Ranges'] = 'bytes'
  if (!range || (!range[1] && !range[2])) return new Response(body, { headers: { ...headers, 'Content-Length': String(body.byteLength) } })
  const size = body.byteLength
  const from = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2])), to = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  if (from > to) return new Response('', { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
  return new Response(body.slice(from, to + 1), { status: 206, headers: { ...headers, 'Content-Range': `bytes ${from}-${to}/${size}`, 'Content-Length': String(to - from + 1) } })
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (url.origin !== location.origin || !url.pathname.startsWith(BASE) || PUBLIC.test(url.pathname.slice(BASE.length)) || (e.request.method !== 'GET' && e.request.method !== 'HEAD')) return
  e.respondWith(answer(e.request, url).catch(() => (e.request.mode === 'navigate' ? fetch(e.request) : Response.error())))
})
