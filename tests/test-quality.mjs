import assert from 'node:assert/strict'
import { classify } from '../src/core/classify.mjs'
import { metadata } from '../src/sources/page.mjs'
import { animeInfo } from '../src/sources/anime.mjs'
import { safeCover } from '../src/sources/covers.mjs'
import { steamListing, enrich } from '../src/core/enrich.mjs'
const repository = 'https://github.com/example/project'
const cases = [
  ['Как настроить Docker на сервере', 'Софт', 'Полезное', { repository }],
  ['Подборка утилит для Linux', 'Ссылки', 'Полезное', { repository }],
  ['Промокод на VPS', 'Софт', 'Полезное'],
  ['Регистрация домена с бонусом', 'Ссылки', 'Полезное'],
  ['Онлайн-конвертер изображений', 'Ссылки', 'Полезное'],
  ['Бесплатная утилита для Linux', 'Полезное', 'Софт', { repository }],
  ['Программа для передачи файлов', 'Ссылки', 'Софт'],
  ['Как приручить дракона', 'Фильмы и сериалы', 'Фильмы и сериалы'],
  ['Игра в стиле аниме', 'Аниме', 'Игры', { url: 'https://store.steampowered.com/app/456/' }],
  ['Скидка на смартфон', 'Ссылки', 'Товары', { url: 'https://ozon.kz/product/abc-123/' }],
  ['Просто блог', 'Ссылки', 'Ссылки'],
  ['Манга Берсерк', 'Ссылки', 'Манга'],
  ['Альбом музыканта', 'Ссылки', 'Музыка'],
  ['Книга про Docker', 'Ссылки', 'Книги'],
  ['Аниме про путешествия', 'Ссылки', 'Аниме']
]
for (const [title, category, expected, extra] of cases)
  assert.equal(classify({ title, category, ...extra }).category, expected, title)
const jsonLd = (o) => '<script type="application/ld+json">' + JSON.stringify(o) + '</script>'
const product = metadata(
  '<title>Shop</title>' +
    jsonLd({
      '@graph': [
        {
          '@type': 'Product',
          name: 'Device 37',
          description: '<b>Bluetooth</b>',
          offers: { price: 300, priceCurrency: 'KZT' }
        }
      ]
    }),
  'example.org'
)
assert.equal(product.category, 'Товары')
assert.match(product.desc, /Bluetooth.*300 KZT/)
const app = await steamListing('https://store.steampowered.com/app/456/', async () =>
  Response.json({
    456: {
      data: {
        steam_appid: 456,
        name: 'Game',
        short_description: '<b>Test</b> &amp; Play',
        genres: [{ description: 'Стратегия' }],
        header_image: 'https://shared.akamai.steamstatic.com/test.jpg'
      }
    }
  })
)
assert.equal(app.desc, 'Test & Play')
assert.equal((await enrich(app)).tags[0], 'стратегия')
const manga = await animeInfo({ url: 'https://shikimori.io/mangas/2-berserk' }, async (path, _, kind) => {
  assert.equal(path, '/2')
  assert.equal(kind, 'mangas')
  return {
    id: 2,
    russian: 'Берсерк',
    aired_on: '1989-08-25',
    image: { original: '/system/mangas/original/2.jpg?123' },
    description: 'История странствующего воина.',
    genres: [{ russian: 'Фэнтези' }]
  }
})
assert.equal(manga.meta, '1989')
assert.equal(manga.category, 'Манга')
assert.equal(safeCover(manga.preview), 'https://shikimori.io/system/mangas/original/2.jpg?123')
assert.equal(safeCover('https://shikimori.io/redirect'), '')
assert.equal((await enrich({ title: 'Пример', desc: 'Пример' })).desc, '')
console.log('PASS', cases.length, 'category scenarios, JSON-LD, Steam, manga and duplicates')
