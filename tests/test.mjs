import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const rootDir = fileURLToPath(new URL('..', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'shellf-test-'))
let server
async function restart() {
  if (server) {
    const done = once(server, 'exit')
    server.kill()
    await done
  }
  server = spawn(
    process.execPath,
    [
      '--import',
      pathToFileURL(join(rootDir, 'tests', 'mock-router.mjs')).href,
      join(rootDir, 'src', 'server.mjs')
    ],
    {
      env: {
        ...process.env,
        PORT: '4198',
        HOST: '127.0.0.1',
        DATA_DIR: dir,
        OPENROUTER_API_KEY: '',
        PREVIEW: '0'
      },
      stdio: ['ignore', 'pipe', 'inherit']
    }
  )
  const [line] = await once(server.stdout, 'data')
  assert.match(String(line), /shellF/)
}
try {
  await restart()
  const home = await fetch('http://127.0.0.1:4198/')
  const html = await home.text()
  const stamped = html.match(/\/js\/shot\.js\?v=([a-f0-9]+)/)
  assert(stamped, 'Expected versioned static asset URL in index.html')
  assert.equal(home.headers.get('cache-control'), 'no-store')
  const js = await fetch('http://127.0.0.1:4198' + stamped[0])
  assert.equal(js.status, 200)
  assert.match(js.headers.get('cache-control') || '', /immutable/)
  async function call(path, body = {}, cookie = '', expected = 200) {
    const r = await fetch('http://127.0.0.1:4198/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(body)
    })
    const data = await r.json()
    assert.equal(r.status, expected, JSON.stringify(data))
    return { ...data, cookie: r.headers.get('set-cookie')?.split(';')[0] }
  }
  const pass = randomUUID(),
    a = { name: 'owner', pass },
    b = { name: 'guest', pass }
  assert.equal((await call('state')).setup, true)
  const owner = (await call('register', a)).cookie
  await call('register', b, '', 400)
  const { code } = await call('invite', {}, owner)
  const guest = (await call('register', { ...b, code })).cookie
  await call('register', { name: 'extra', pass, code }, '', 400)
  await call('invite', {}, guest, 403)
  await call('bot', { action: 'pair' }, guest, 403)
  await call('bot', { action: 'pair' }, '', 403)
  await call('save', { title: 'Паста', category: 'Товары', price: '391 ₸' }, owner)
  const product = (await call('state', {}, owner)).items[0]
  assert.equal(product.price, '391 ₸')
  await call('delete', { id: product.id }, owner)
  const shot =
    'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q=='
  const key = 'sk-or-v1-' + 'x'.repeat(64)
  await call('router', { key }, '', 403)
  await call('router', { key }, guest, 403)
  const checked = await call('router', { key }, owner)
  await restart()
  assert.equal((await call('state', {}, owner)).saved, true)
  assert.equal(checked.remaining, 41)
  assert(!JSON.stringify(checked).includes(key))
  await call('router', { key: key + 'z' }, owner, 400)
  assert.equal((await call('router', { action: 'check' }, owner)).configured, true)
  assert(!JSON.stringify(await call('state', {}, owner)).includes(key))
  assert.equal((await call('state', {}, guest)).ai, false)
  const privateLink = 'https://t.me/c/98765/555'
  const onlyLink = await call('analyze', { source: privateLink, ai: true }, owner)
  assert.match(onlyLink.status, /Закрытый/)
  assert(!onlyLink.title)
  for (const args of [{ source: 'Бонус на домен\n' + privateLink }, { source: privateLink, shot }]) {
    const card = await call('analyze', { ...args, ai: true }, owner)
    assert.equal(card.title, args.shot ? 'Image' : 'Text')
    assert.equal(card.url, privateLink)
  }
  console.log('PASS private Telegram link, supplied text and screenshot')
  assert.equal((await call('analyze', { source: 'Hello', ai: true }, owner)).title, 'Text')
  assert.equal((await call('analyze', { shot, ai: true }, owner)).title, 'Image')
  const source =
    'https://ozon.kz/product/konstruktor-lego-creator-3in1-cherepaha-s-kuvshinkoy-31377-3254762068/'
  for (const ai of [false, true]) {
    const card = await call('analyze', { source, ai }, owner)
    assert.equal(card.category, 'Товары')
    assert.equal(card.coverQuery, 'lego creator 31377')
    assert.equal(card.url, source)
    if (!ai) assert.match(card.title, /31377$/)
  }
  console.log('PASS offline Ozon fallback with and without AI')
  await call('router', { action: 'remove' }, guest, 403)
  const geminiKey = 'AIzaSy' + 'x'.repeat(33)
  const gemChecked = await call('router', { key: geminiKey }, owner)
  assert.equal(gemChecked.provider, 'gemini')
  await call('router', { action: 'model', model: 'gemini-3.5-flash-lite' }, owner)
  assert.equal((await call('state', {}, owner)).aiModel, 'gemini-3.5-flash-lite')
  assert.equal((await call('state', {}, owner)).aiProvider, 'gemini')
  const gemCard = await call('analyze', { shot, ai: true }, owner)
  assert.equal(gemCard.title, 'Image')
  assert.match(gemCard.status, /Gemini/)
  await call('router', { action: 'model', model: '' }, owner)
  await call('router', { action: 'remove' }, owner)
  await restart()
  assert.equal((await call('state', {}, owner)).ai, false)
  await call('analyze', { shot, ai: true }, owner, 400)
  console.log('PASS mock OpenRouter: access, validation, rotation, text, image, removal')
  await call('save', { title: 'Bad', shot: 'data:text/plain,hello' }, owner, 400)
  await call(
    'save',
    {
      title: 'LocalSend',
      note: 'ПК',
      category: 'Полезное',
      productUrl: 'https://shop.example/item/123',
      shot
    },
    owner
  )
  const [item] = (await call('state', {}, owner)).items
  const getShot = (cookie) => fetch('http://127.0.0.1:4198/shot/' + item.id, { headers: { cookie } })
  assert.equal(item.productUrl, 'https://shop.example/item/123')
  assert.equal(item.attached, true)
  assert.equal(item.shot, undefined)
  assert.equal((await getShot(guest)).status, 404)
  assert.equal((await getShot('')).status, 404)
  assert.equal(Buffer.from(await (await getShot(owner)).arrayBuffer()).toString('base64'), shot.split(',')[1])
  assert.equal(item.note, 'ПК')
  assert.equal((await call('state', {}, guest)).items.length, 0)
  await call('save', { ...item, note: 'Сервер' }, owner)
  assert.equal((await getShot(owner)).status, 200)
  await call('save', { ...item, note: 'no' }, guest, 404)
  await call('logout', {}, owner)
  assert.equal((await call('state', {}, owner)).user, undefined)
  const second = (await call('login', a)).cookie
  assert.equal((await call('state', {}, second)).items[0].note, 'Сервер')
  await call('save', { ...item, shot: null }, second)
  assert.equal((await getShot(second)).status, 404)
  await call('save', { ...item, shot }, second)
  await call('share-link', { id: item.id }, guest, 404)
  await call('share-link', { id: item.id }, '', 401)
  const shared = await call('share-link', { id: item.id }, second)
  assert.match(shared.path, /^\/s\/[A-Za-z0-9_-]{16,}$/)
  const shareRes = await fetch('http://127.0.0.1:4198' + shared.path)
  assert.equal(shareRes.status, 200)
  const shareHtml = await shareRes.text()
  assert.match(shareHtml, /LocalSend/)
  assert(!shareHtml.includes('Сервер'), 'Private note must never appear on shared card')
  assert.equal((await fetch('http://127.0.0.1:4198' + shared.path + '/shot')).status, 200)
  await call('delete', item, second)
  assert.equal((await fetch('http://127.0.0.1:4198' + shared.path)).status, 404)
  assert.equal((await getShot(second)).status, 404)
  assert.equal((await call('state', {}, second)).items.length, 0)
  console.log('PASS registration, invitations, isolation, notes, screenshots, logout, login, delete')
} finally {
  if (server) {
    const done = once(server, 'exit')
    server.kill()
    await done
  }
  rmSync(dir, { recursive: true, force: true })
}
