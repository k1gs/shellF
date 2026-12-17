import assert from 'node:assert/strict'
import { botSession, createBot } from '../src/bot.mjs'
import { DatabaseSync } from 'node:sqlite'
import { recognize } from '../src/core/recognize.mjs'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'

const photo = 'data:image/jpeg;base64,example'
let owner = 0
const calls = [],
  saved = []
const handle = botSession({
  call: async (method, body) => {
    calls.push({ method, body })
    return method === 'getFile' ? photo : { message_id: calls.length }
  },
  active: () => true,
  owner: () => owner,
  pair: (pin, id) => {
    if (pin !== 'a'.repeat(32)) return false
    owner = id
    return true
  },
  processCard: async (text, shot) => ({
    title: text || 'Снимок',
    desc: 'Описание',
    category: 'Товары',
    price: shot ? '391 ₸' : ''
  }),
  save: (item) => saved.push(item)
})
function message(id, text, extra = {}) {
  return { message: { chat: { type: 'private', id }, from: { id }, text, ...extra } }
}
function button(id, message_id, data) {
  return {
    callback_query: { message: { chat: { type: 'private', id }, message_id }, id: 'q', from: { id }, data }
  }
}
await handle(message(7, '/start ' + 'b'.repeat(32)))
await handle(message(7, '/start ' + 'a'.repeat(32), { chat: { id: 7, type: 'group' } }))
assert.equal(calls.length, 0)
await handle(message(7, '/start ' + 'a'.repeat(32)))
await handle(message(8, 'unauthorized'))
assert.equal(calls.length, 1)
await handle(message(7, '', { caption: 'Паста', photo: [{ file_size: 123, file_id: 'photo' }] }))
const id = calls.length
assert.match(calls.at(-1).body.text, /391 ₸/)
await handle(button(8, id, 'save'))
assert.equal(saved.length, 0)
for (const text of ['Взять завтра', 'Цена: 399 ₸', 'Название: Зубная паста'])
  await handle(message(7, text, { reply_to_message: { message_id: id } }))
await handle(button(7, id, 'save'))
await handle(button(7, id, 'save'))
assert.equal(saved.length, 1)
assert.equal(saved[0].shot, photo)
assert.equal(saved[0].price, '399 ₸')
assert.equal(saved[0].note, 'Взять завтра')
assert.equal(saved[0].title, 'Зубная паста')
await handle(message(7, 'Новый пост'))
const cancel = calls.length
await handle(button(7, cancel, 'cancel'))
await handle(button(7, cancel, 'save'))
assert.equal(saved.length, 1)
for (const username of ['sample', undefined]) {
  const post = 'До $20 на регистрацию домена. Бонус действует первый месяц.'
  await handle(message(7, post, { forward_origin: { type: 'channel', chat: { username }, message_id: 42 } }))
  const draft = calls.length
  await handle(message(7, 'Описание: Скидка на домен', { reply_to_message: { message_id: draft } }))
  await handle(button(7, draft, 'save'))
  assert.equal(saved.at(-1).postText, post)
  assert.equal(saved.at(-1).desc, 'Скидка на домен')
  assert.equal(saved.at(-1).url, username ? 'https://t.me/sample/42' : '')
  assert.equal(saved.at(-1).state, 'Входящие')
}
const db = new DatabaseSync(':memory:')
const dir = 'data/test-' + randomUUID()
mkdirSync(dir, { recursive: true })
const bot = createBot({
  db,
  dir,
  fail: (msg) => {
    throw Error(msg)
  },
  api: () => async (method) => {
    if (method === 'getMe') return { is_bot: true, username: 'TestBot' }
    if (method === 'getWebhookInfo') return { url: '' }
    return new Promise(() => {})
  }
})
const token = '123456:' + 'z'.repeat(36)
const linked = await bot.configure({ action: 'set', token })
assert(!JSON.stringify(linked).includes(token))
assert.match(linked.link, /TestBot\?start=[a-f0-9]{32}$/)
assert(!Buffer.from(db.prepare('select sealed from telegram_bot').get().sealed).includes(token))
await bot.configure({ action: 'remove' })
assert.equal(bot.state().name, undefined)
db.close()
for (const price of ['391 ₸', '-42%', '391 ₸ 680 ₸', '680', '']) {
  const r = await recognize({
    post: '',
    image: photo,
    key: 'test',
    active: () => true,
    request: async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({ title: 'Зубная паста', desc: '', category: 'Товары', price })
            }
          }
        ]
      })
  })
  assert.equal(r.card.price, price === '391 ₸' ? price : undefined)
  assert.match(r.card.desc, /Зубная паста/)
}
console.log(
  'PASS bot pairing, access, notes, photo, edits, idempotent save, cancellation, encrypted token and price'
)
