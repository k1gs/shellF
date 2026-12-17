self.addEventListener('install', (e) => e.waitUntil(self.skipWaiting()))
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  const req = e.request,
    url = new URL(req.url)
  if (url.origin === location.origin && url.pathname === '/share' && req.method === 'POST')
    e.respondWith(receive(req).catch(() => Response.redirect(location.origin + '/#share-error', 303)))
})
async function receive(req) {
  const origin = req.headers.get('origin')
  if (origin && origin !== 'null' && origin !== location.origin)
    return new Response('Forbidden', { status: 403 })
  if (req.headers.get('sec-fetch-site') === 'cross-site') return new Response('Forbidden', { status: 403 })
  const body = await req.formData()
  const file = body.get('image')
  if (body.getAll('image').length > 1 || file?.size > 12582912) throw Error()
  const cache = await caches.open('shellf-share')
  const now = Date.now()
  for (const key of await cache.keys()) {
    if (now - Number(new URL(key.url).searchParams.get('t')) > 600000) await cache.delete(key)
  }
  const id = now + '-' + crypto.randomUUID()
  await cache.put('/pending/' + id + '?t=' + now, new Response(body))
  return Response.redirect(location.origin + '/#share=' + id, 303)
}
