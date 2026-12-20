import '../public/js/search.js'
import assert from 'node:assert/strict'
import { botSession, createBot } from '../src/bot.mjs'
import { DatabaseSync } from 'node:sqlite'
import { recognize } from '../src/core/recognize.mjs'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'

const memory = [
  { title: 'Пример', note: 'Anthropic', postText: 'токенов', tags: ['софт'] },
  { title: 'Токены Anthropic', desc: 'Прошивка', catalog: 'https://example.org/ёж', tags: ['Софт'] }
]
assert.deepEqual(searchShelf(memory, 'токены anthropic'), [memory[1], memory[0]])
assert.deepEqual(searchShelf(memory, '#софт прошивка еж'), [memory[1]])
assert.deepEqual(searchShelf(memory, 'anthropic #токены'), [])
const photo = 'data:image/jpeg;base64,example'
let owner = 0
const calls = [],
  saved = []
const handle = botSession({
  albumDelay: 10,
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
  save: (item) => {
    const id = saved.length + 1
    saved.push({ ...item, id })
    return id
  },
  share: (id) => ({ url: 'https://shelf.example/s/tok-' + id }),
  search: (q) => {
    const lower = String(q || '').toLowerCase()
    if (!lower) return saved
    if (lower.startsWith('cat:')) return saved.filter((it) => it.category.toLowerCase() === lower.slice(4))
    return saved.filter((it) =>
      [it.title, it.desc, it.note, it.category].join(' ').toLowerCase().includes(lower)
    )
  }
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
await handle(button(7, cancel, 'cat'))
assert(calls.at(-1).body.reply_markup.inline_keyboard.length > 2)
await handle(button(7, cancel, 'cat:2'))
assert.match(calls.at(-1).body.text, /Игры/)
await handle(message(7, 'Коллекция: Фильмы', { reply_to_message: { message_id: cancel } }))
assert.match(calls.at(-1).body.text, /Фильмы и сериалы/)
await handle(button(7, cancel, 'cancel'))
await handle(button(7, cancel, 'save'))
assert.equal(saved.length, 1)
await handle(message(7, '/find Зубная'))
assert.match(calls.at(-1).body.text, /Зубная паста.*399 ₸/s)
await handle(message(7, '/share Зубная'))
assert.match(calls.at(-1).body.text, /https:\/\/shelf\.example\/s\/tok-1/)
await handle(message(7, '/find несуществующее'))
assert.match(calls.at(-1).body.text, /Ничего не нашлось/)
await handle({ inline_query: { id: 'iq-bad', from: { id: 8 }, query: '' } })
assert.equal(calls.at(-1).method, 'answerInlineQuery')
assert.deepEqual(calls.at(-1).body.results, [])
assert.equal(calls.at(-1).body.is_personal, true)
assert.equal(calls.at(-1).body.cache_time, 0)
await handle({ inline_query: { id: 'iq-ok', from: { id: 7 }, query: 'Зубная' } })
assert.equal(calls.at(-1).body.results.length, 1)
assert.equal(calls.at(-1).body.results[0].title, 'Зубная паста')
assert(!calls.at(-1).body.results[0].input_message_content.message_text.includes('Взять завтра'))
const result = calls.at(-1).body.results[0]
assert.equal(result.reply_markup.inline_keyboard[0][0].url, 'https://shelf.example/s/tok-1')
const { message_text: text, entities } = result.input_message_content
assert(!text.includes('https://'))
assert.match(text, /\n\nОписание/)
assert.deepEqual(
  entities.map(({ type, offset, length }) => [type, text.slice(offset, offset + length)]),
  [
    ['bold', 'Зубная паста'],
    ['italic', 'Товары  ·  399 ₸']
  ]
)
const inlinePhoto = async (cover) => {
  const run = botSession({
    owner: () => 7,
    active: () => true,
    search: () => [{ ...saved[0], hasShot: true, cover, desc: '📷'.repeat(700) }],
    share: () => ({ url: 'https://shelf.example/s/photo' }),
    call: async (_, body) => body.results[0]
  })
  return run({ inline_query: { id: 'photo', from: { id: 7 }, query: '' } })
}
const shotResult = await inlinePhoto('')
assert.equal(shotResult.type, 'photo')
assert.match(shotResult.title, /Скриншот/)
assert.equal(shotResult.photo_url, 'https://shelf.example/s/photo/shot')
assert.equal(shotResult.reply_markup.inline_keyboard[0][0].url, 'https://shelf.example/s/photo')
assert(!shotResult.input_message_content)
assert(shotResult.caption.length <= 1024 && shotResult.caption.isWellFormed())
assert(!shotResult.caption.includes('Взять завтра'))
assert.deepEqual(shotResult.caption_entities, entities)
const jpg = 'https://example.org/cover.jpg?v=1'
assert.equal((await inlinePhoto(jpg)).photo_url, jpg)
const png = 'https://example.org/cover.png'
assert.equal((await inlinePhoto(png)).input_message_content.link_preview_options.url, png)
await handle(message(7, '/shelf'))
const shelfMsg = calls.length
await handle(button(7, shelfMsg, 'browse:recent'))
assert.match(calls.at(-1).body.text, /Зубная паста/)
await handle(button(7, shelfMsg, 'browse:cat:6'))
assert.match(calls.at(-1).body.text, /Товары/)
const beforeVia = calls.length
await handle(message(7, 'Зубная паста\nТовары · 399 ₸', { via_bot: { id: 99, is_bot: true } }))
assert.equal(calls.length, beforeVia)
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
const before = calls.length
function part(id, caption = '', user = 7, group = 'arke') {
  return handle(
    message(user, '', {
      message_id: id,
      media_group_id: group,
      caption,
      photo: [{ file_size: 123, file_id: String(id) }],
      forward_origin: { type: 'channel', chat: { username: 'sample' }, message_id: id }
    })
  )
}
await part(2)
await part(3, 'Чужой текст', 8)
await part(1, 'Arke — файловый менеджер')
for (let i = 4; i <= 10; i++) await part(i)
await new Promise((resolve) => setTimeout(resolve, 40))
assert.deepEqual(
  calls.slice(before).map((c) => c.method),
  ['getFile', 'sendMessage']
)
assert.equal(calls[before].body.file_id, '1')
await handle(button(7, calls.length, 'save'))
assert.equal(saved.at(-1).postText, 'Arke — файловый менеджер')
assert.equal(saved.at(-1).url, 'https://t.me/sample/1')
const after = calls.length
await part(11)
await part(12, '', 7, 'other')
await part(13, '', 7, 'other')
await new Promise((resolve) => setTimeout(resolve, 40))
assert.deepEqual(
  calls.slice(after).map((c) => c.method),
  ['getFile', 'sendMessage']
)
assert.equal(calls[after].body.file_id, '12')
console.log('PASS Telegram album grouping, late delivery, sender isolation and caption selection')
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
