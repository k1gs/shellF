import assert from 'node:assert/strict'
import { filmLink, movie } from '../src/sources/movie.mjs'
const source = 'https://www.kinopoisk.ru/film/3442/'
assert.equal(filmLink(source + '?foo=bar').url, source)
assert.equal(filmLink('https://kinopoisk.ru/series/123/').id, '123')
assert.equal(filmLink('https://other.example/kinopoisk.ru/film/3442/'), null)
assert.equal(filmLink('https://www.kinopoisk.ru.fake/film/3442/'), null)
const request = async (url) => {
  const u = new URL(url)
  assert(['www.wikidata.org', 'ru.wikipedia.org'].includes(u.hostname))
  if (u.searchParams.get('action') === 'wbgetentities')
    return Response.json({
      entities: {
        Q1: {
          labels: { ru: { value: 'Пример' } },
          sitelinks: { ruwiki: { title: 'Пример (фильм)' } },
          claims: {
            P2603: [{ mainsnak: { datavalue: { value: '3442' } } }],
            P577: [{ mainsnak: { datavalue: { value: { time: '+2004-01-01' } } } }]
          }
        }
      }
    })
  if (u.hostname === 'www.wikidata.org') return Response.json({ query: { search: [{ title: 'Q1' }] } })
  return Response.json({
    query: {
      pages: {
        1: {
          extract: 'Пример (англ. Example) — фильм 2004 года. Второе предложение.',
          thumbnail: { source: 'https://upload.wikimedia.org/example.jpg' }
        }
      }
    }
  })
}
const result = await movie({ source }, request)
assert.equal(result.meta, '2004')
assert.equal(result.desc, 'Пример — фильм 2004 года.')
assert.equal(result.preview, 'https://upload.wikimedia.org/example.jpg')
assert.equal(result.url, source)
assert.equal(await movie({ source: source.replace('3442', '1234') }, request), null)
console.log('PASS Kinopoisk lookup, verified ID, cover, year and summary')
