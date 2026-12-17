import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import { metadata, publicAddress, productFromUrl } from '../src/sources/page.mjs'
const html =
  '<title>Fallback</title><meta property="og:title" content="A &amp; B"><meta name="description" content="Details">'
assert.deepEqual(metadata(html, 'www.ozon.ru'), { title: 'A & B', desc: 'Details', category: 'Товары' })
assert.equal(metadata(html, 'shikimori.one').category, 'Аниме')
assert.throws(() => metadata('<title>Access Denied</title>', 'example.com'))
for (const source of [
  'http://127.0.0.1',
  'http://[::1]',
  'https://example.com:444',
  'http://a@example.com',
  'file:///test'
]) {
  await assert.rejects(publicAddress(new URL(source), async () => [{ address: '8.8.8.8' }]))
}
for (const address of ['10.0.0.1', '::ffff:127.0.0.1', '169.254.169.254', '::1', 'fc00::1']) {
  await assert.rejects(
    publicAddress(new URL('https://example.com'), async () => [{ address: '8.8.8.8' }, { address }])
  )
}
const app = readFileSync(new URL('../public/js/editor.js', import.meta.url), 'utf8')
const handlers = {},
  nodes = {},
  requests = []
function $(key) {
  return (nodes[key] ??= {
    querySelector: $,
    addEventListener() {},
    classList: { add() {}, remove() {}, toggle() {} },
    value: ''
  })
}
const form = $('#editor')
form.isConnected = true
const f = (form.elements = {
  tags: $('tags'),
  price: $('price'),
  productUrl: $('productUrl'),
  source: $('source'),
  title: $('title'),
  desc: $('desc'),
  category: $('category'),
  note: $('note')
})
f.source.value = 'private source'
f.note.value = 'private note'
const ctx = {
  setTimeout,
  clearTimeout,
  $,
  document: { addEventListener: (k, fn) => (handlers[k] = fn) },
  box: { open: true },
  demo: false,
  data: { ai: true },
  categories: ['Фильмы и сериалы', 'Аниме', 'Товары'],
  states: [],
  menu: [],
  page: 0,
  filmURL: () => false,
  toast: assert.fail,
  modal: (html) => assert(!html.includes('name="ai"')),
  btn() {},
  picture() {},
  options() {},
  esc() {},
  api: (route, body) => new Promise((resolve) => requests.push({ route, body, resolve }))
}
runInNewContext(
  readFileSync(new URL('../public/js/shot.js', import.meta.url), 'utf8') +
    '\ncompressShot=async file=>file.name;\n' +
    app +
    '\nedit()',
  ctx
)
const tick = () => new Promise((r) => setImmediate(r))
async function paste(name) {
  handlers.paste({
    target: { closest: () => false },
    preventDefault() {},
    clipboardData: { getData: () => '', files: [{ type: 'image/png', name }] }
  })
  await tick()
}
await paste('first')
await paste('second')
assert.equal(requests.length, 2)
assert.deepEqual({ ...requests[1].body }, { ai: true, shot: 'second' })
f.title.value = 'Моё название'
requests[1].resolve({ title: 'Товар', desc: 'Описание', category: 'Товары' })
await tick()
requests[0].resolve({ title: 'Old', desc: 'Old', category: 'Аниме' })
await tick()
assert.equal(f.title.value, 'Моё название')
assert.equal(f.desc.value, 'Описание')
assert.equal(f.category.value, 'Товары')
assert.equal(f.note.value, 'private note')
assert.equal($('#shop').hidden, false)
assert.equal(requests.length, 2)
f.title.value = ''
await paste('third')
requests[2].resolve({ title: 'PICO 4 Ultra', category: 'Товары', desc: 'Гарнитура' })
await tick()
assert.equal(requests[3].route, 'covers')
assert.equal(requests[3].body.title, 'PICO 4 Ultra')
ctx.Image = class {
  set src(value) {
    this.naturalWidth = this.naturalHeight = 200
    if (value === 'bad') this.onerror()
    else this.onload()
  }
}
const buttons = []
$('#choices').replaceChildren = () => (buttons.length = 0)
$('#choices').append = (b) => buttons.push(b)
ctx.document.createElement = () => ({})
requests[3].resolve([
  { src: 'bad', name: 'bad' },
  { src: 'good', name: 'good' }
])
await tick()
assert.equal(buttons[0].title, 'good')
assert.equal(buttons[0].className, 'selected')
await tick()
console.log('PASS public metadata, address checks, image paste, stale results, manual edits')

const listing = productFromUrl(
  'https://ozon.kz/product/konstruktor-lego-creator-3in1-cherepaha-s-kuvshinkoy-31377-3254762068/?at=private'
)
assert.equal(listing.query, 'lego creator 31377')
assert.equal(listing.title, 'konstruktor lego creator 3in1 cherepaha s kuvshinkoy 31377')
assert.equal(productFromUrl('https://ozon.ru/product/12345/'), undefined)
assert.equal(productFromUrl('https://fakeozon.kz/product/name-123/'), undefined)
assert.equal(
  productFromUrl('https://www.ozon.ru/product/smartfon-samsung-galaxy-s24-123456/').query,
  'samsung galaxy s24'
)
