import { recognize } from '../src/core/recognize.mjs'
import assert from 'node:assert/strict'
const card = { title: 'LocalSend', category: 'Софт', desc: 'Локальная передача файлов.' }
const reply = (content, finish_reason = 'stop') => ({ choices: [{ finish_reason, message: { content } }] })
async function run(...responses) {
  const attempts = []
  const r = await recognize({
    post: 'test',
    key: 'fake',
    active: () => true,
    routerError: (n) => 'HTTP ' + n,
    request: async (_, opts) => {
      attempts.push(JSON.parse(opts.body))
      return Response.json(responses.shift())
    }
  })
  assert.equal(attempts[0].response_format.type, 'json_schema')
  assert(attempts.every((x) => x.model === 'openrouter/free'))
  if (attempts.length === 2) assert(!attempts[1].response_format)
  return r
}
const success = reply([{ type: 'text', text: 'ответ: ' + JSON.stringify(card) + '\n' }])
for (const first of [
  reply(''),
  reply('broken'),
  reply('null'),
  reply('', 'length'),
  { error: { code: 503 } }
]) {
  const r = await run(first, success)
  assert.deepEqual(r.card, card)
  assert.equal(r.diagnostics.length, 2)
}
for (const code of [401, 402, 403, 429]) {
  const r = await run({ error: { code } })
  assert.equal(r.diagnostics.length, 1)
  assert.equal(r.card, undefined)
}
const failed = await run(reply('', 'length'), reply(''))
assert.equal(failed.diagnostics[0].issue, 'Исчерпан лимит токенов')
assert.equal(failed.diagnostics[1].issue, 'Пустой ответ')
const visionFallbackPayloads = []
const textFallback = await recognize({
  post: 'Подробный пост про шпаргалку по выбору моделей Anthropic для разных задач.',
  image: 'data:image/jpeg;base64,abc',
  key: 'fake',
  active: () => true,
  routerError: (n) => 'HTTP ' + n,
  request: async (_, opts) => {
    const body = JSON.parse(opts.body)
    visionFallbackPayloads.push(body)
    return visionFallbackPayloads.length === 1
      ? Response.json({ error: { code: 503 } })
      : Response.json(success)
  }
})
assert.equal(textFallback.card.title, 'LocalSend')
assert(Array.isArray(visionFallbackPayloads[0].messages[1].content))
assert.equal(typeof visionFallbackPayloads[1].messages[1].content, 'string')
const geminiCalls = []
const geminiRes = await recognize({
  post: 'Утилита LocalSend для локальной передачи файлов без облака.',
  image: 'data:image/jpeg;base64,abc',
  key: 'AIzaSyTestKey12345678901234567890',
  active: () => true,
  routerError: (n) => 'HTTP ' + n,
  request: async (url, opts) => {
    geminiCalls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) })
    if (geminiCalls.length === 1) return Response.json({ error: { code: 429 } }, { status: 429 })
    return Response.json({
      candidates: [
        {
          finishReason: 'STOP',
          content: { parts: [{ text: JSON.stringify(card) }] }
        }
      ],
      usageMetadata: { candidatesTokenCount: 42 }
    })
  }
})
assert.equal(geminiRes.card.title, 'LocalSend')
assert.equal(geminiCalls.length, 2)
assert.match(geminiCalls[0].url, /gemini-3\.5-flash-lite:generateContent$/)
assert.match(geminiCalls[1].url, /gemini-3\.8-flash:generateContent$/)
assert.equal(geminiCalls[0].headers['x-goog-api-key'], 'AIzaSyTestKey12345678901234567890')
assert.equal(geminiCalls[0].body.contents[0].parts[1].inlineData.mimeType, 'image/jpeg')
const vertexCalls = []
const vertexRes = await recognize({
  post: 'Утилита LocalSend для локальной передачи файлов без облака.',
  key: 'AQ.Ab8RN6TestVertexExpressKey1234567890',
  endpoint: 'vertex',
  active: () => true,
  routerError: (n) => 'HTTP ' + n,
  request: async (url, opts) => {
    vertexCalls.push({ url, headers: opts.headers })
    return Response.json({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(card) }] } }]
    })
  }
})
assert.equal(vertexRes.card.title, 'LocalSend')
assert.match(
  vertexCalls[0].url,
  /^https:\/\/aiplatform\.googleapis\.com\/v1\/publishers\/google\/models\/gemini-3\.5-flash-lite:generateContent$/
)
assert.equal(vertexCalls[0].headers['x-goog-api-key'], 'AQ.Ab8RN6TestVertexExpressKey1234567890')
console.log('PASS structured cards, empty, malformed, length, nested errors, bounded retries')
import { safeCover, matchesGame } from '../src/sources/covers.mjs'
import {
  matchesProduct,
  productName,
  productCovers,
  imageHits,
  simplifyProductQuery
} from '../src/sources/products.mjs'
const messy = 'Pico 4 Ultra MR смешанная реальность一体机'
assert.equal(productName(messy), 'Pico 4 Ultra')
assert.equal(productName('PICO 4 Ultra Enterprise'), 'PICO 4 Ultra Enterprise')
assert(!matchesProduct('PICO 4', 'PICO 4 Ultra'))
assert(!matchesProduct('PICO 4 Ultra', 'BOBOVR Strap for PICO 4 Ultra'))
assert(matchesProduct('Sony WH-1000XM5', 'Sony WH-1000XM5 Headphones Black'))
for (const title of [messy, 'Sony WH-1000XM5', 'Кофемолка ручная']) {
  const expected = productName(title)
  const images = []
  const src = 'https://imgs.search.brave.com/test'
  await productCovers(
    title,
    (label, url) => images.push([label, safeCover(url)]),
    assert.fail,
    async (name) => {
      assert.equal(name, expected)
      return imageHits(
        name,
        '<img alt="Case for ' +
          name +
          '" src="' +
          src +
          '/case"><img alt="' +
          name +
          '" src="https://example.org/img"><img alt="' +
          name +
          '" src="' +
          src +
          '">'
      )
    }
  )
  assert.deepEqual(images, [[expected, src]])
}
assert.equal(safeCover('https://cdn.shopify.com/unrelated.png'), '')
assert.equal(
  safeCover('https://opengraph.githubassets.com/1/k1gs/shellF'),
  'https://opengraph.githubassets.com/1/k1gs/shellF'
)
assert.equal(
  safeCover('https://repository-images.githubusercontent.com/12345/abcdef'),
  'https://repository-images.githubusercontent.com/12345/abcdef'
)
assert(!matchesGame('Alan Wake 2', 'Beat Saber - Monstercat Mixtape 2 - Alan Walker - "Wake Up"'))
assert(matchesGame('Alan Wake 2', 'Alan Wake II'))
assert(matchesGame('Elden Ring', 'ELDEN RING'))
assert.equal(
  simplifyProductQuery('Киссы KIX Aroma Sense для стирки с ароматом розового перец и тонка, 52 шт.'),
  'kix aroma sense киссы стирки розового'
)
assert(matchesProduct('kix aroma sense стирки', 'Капсулы для стирки KIX Aroma Sense 52 шт', true))
assert(!matchesProduct('kix aroma sense', 'Чехол для KIX Aroma Sense', true))
const ozonQueries = []
const ozonImages = []
await productCovers(
  'Киссы KIX Aroma Sense для стирки с ароматом розового перец и тонка, 52 шт.',
  (label, url) => ozonImages.push([label, safeCover(url)]),
  assert.fail,
  async (q, relaxed) => {
    ozonQueries.push([q, relaxed])
    if (ozonQueries.length === 1) return []
    return imageHits(
      q,
      '<img alt="Капсулы для стирки KIX Aroma Sense 52 шт" src="https://imgs.search.brave.com/kix">',
      relaxed
    )
  }
)
assert.equal(ozonQueries.length, 2)
assert.equal(ozonImages[0]?.[1], 'https://imgs.search.brave.com/kix')
const product = (desc) => reply(JSON.stringify({ title: messy, category: 'Товары', desc }))
const translated = await run(product('一体机'), product('Автономная гарнитура'))
assert.equal(translated.card.title, 'Pico 4 Ultra')
assert.equal(translated.card.desc, 'Автономная гарнитура')
console.log('PASS product translation, matching and covers')

import { classify, tagsOf } from '../src/core/classify.mjs'
const deal = classify({ category: 'Ссылки', desc: 'Бесплатный домен и промокод на регистрацию' })
assert.equal(deal.category, 'Полезное')
assert.deepEqual(deal.tags, ['домены', 'халява', 'промокоды'])
assert.deepEqual(tagsOf(['#Linux', 'linux', 'open source', '<x>']), ['linux', 'open-source'])
assert.equal(classify({ url: 'https://github.com/example/tool' }).category, 'Софт')
assert.equal(classify({ category: 'Ссылки', title: 'Блог' }).category, 'Ссылки')
assert.equal(classify({ ...deal, category: 'Ссылки', tags: [] }, true).category, 'Ссылки')
console.log('PASS tags, category rules and manual overrides')

import { animeInfo } from '../src/sources/anime.mjs'
const noise = reply(JSON.stringify({ ...card, title: 'LocalSend文字', desc: 'Передача 파일файлов。' }))
const cleaned = await run(noise, noise)
assert.equal(cleaned.card.title, 'LocalSend')
assert(!/[文字파일]/u.test(cleaned.card.desc))
const anime = { title: 'Тетрадь смерти', category: 'Аниме', desc: 'Кадр из сериала' }
const hit = { id: 1535, russian: anime.title, name: 'Death Note' }
const synopsis = await animeInfo(anime, async (path) =>
  path.startsWith('?')
    ? [hit]
    : { ...hit, description: '[character=1]Герой[/character] находит тетрадь. Вторая фраза. Третья фраза.' }
)
assert.equal(synopsis.desc, 'Герой находит тетрадь. Вторая фраза.')
assert.equal((await animeInfo(anime, async () => [])).desc, anime.desc)
assert.equal((await animeInfo(anime, async () => [hit, hit])).desc, anime.desc)
console.log('PASS multilingual cleanup, anime matching, ambiguity and fallback')
