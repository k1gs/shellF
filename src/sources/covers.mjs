import { animeInfo } from './anime.mjs'
import { productCovers, searchBraveImages } from './products.mjs'
// Keep previous CDN origins available for already saved cards.
const hosts = [
  'shikimori.io',
  'shared.cloudflare.steamstatic.com',
  'cdn.akamai.steamstatic.com',
  'imgs.search.brave.com',
  'lf16-statics.picovr.com',
  'cdn.shopify.com',
  'upload.wikimedia.org',
  'thumb.wikimedia.org',
  'shared.akamai.steamstatic.com',
  'shared.fastly.steamstatic.com',
  'covers.openlibrary.org',
  'avatars.githubusercontent.com',
  '*.mzstatic.com',
  '*.telesco.pe',
  '*.cdn-telegram.org'
]
export const imagePolicy = hosts.map((h) => 'https://' + h).join(' ')
export function safeCover(value) {
  try {
    const u = new URL(value)
    if (
      u.hostname === 'shikimori.io' &&
      !/^\/system\/(?:animes|mangas)\/original\/\d+\.(jpg|png|webp)$/.test(u.pathname)
    )
      return ''
    if (u.hostname === 'cdn.shopify.com' && !u.pathname.startsWith('/s/files/1/0024/9803/5810/')) return ''
    if (
      u.hostname === 'lf16-statics.picovr.com' &&
      !u.pathname.startsWith('/obj/pico-fe-sg/official-website/static/image/')
    )
      return ''
    if (
      u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      (hosts.includes(u.hostname) ||
        (/^cdn\d+\.(?:telesco\.pe|cdn-telegram\.org)$/.test(u.hostname) && u.pathname.startsWith('/file/')) ||
        /^is\d+-ssl\.mzstatic\.com$/.test(u.hostname))
    )
      return u.href
  } catch {}
  return ''
}
const roman = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6' }
const gameWords = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) => roman[w] || w)
export function matchesGame(query, name) {
  const q = gameWords(query).join(' '),
    candidate = gameWords(name).join(' ')
  return !!q && (' ' + candidate + ' ').includes(' ' + q + ' ')
}
async function json(url) {
  const r = await fetch(url, {
    headers: { 'User-Agent': 'Polka/0.1 (personal library)' },
    redirect: 'error',
    signal: AbortSignal.timeout(6500)
  })
  if (!r.ok) throw Error('catalog')
  return r.json()
}
export async function covers({ title, category, source }) {
  let query = String(title || '')
    .trim()
    .slice(0, 150)
  const text = String(source || '') + ' ' + query
  const gh = text.match(/(?:^|\s|\()(?:https?:\/\/)?github\.com\/([\w.-]+)\/[\w.-]+/i)
  const steam = text.match(/store\.steampowered\.com\/app\/(\d+)/i)
  async function steamArt(id) {
    try {
      const data = (await json('https://store.steampowered.com/api/appdetails?appids=' + id))[id]?.data
      if (data) {
        add(data.name, data.header_image, 'Steam')
        add(data.name, data.capsule_image, 'Steam')
      }
    } catch {}
  }
  const result = []
  const add = (name, url, provider) => {
    const src = safeCover(url)
    if (src && !result.some((x) => x.src === src)) result.push({ name, src, provider })
  }
  if (category === 'Товары') {
    await productCovers(query, add, json)
    return result.slice(0, 5)
  }
  if (gh) add(gh[1], 'https://avatars.githubusercontent.com/' + gh[1] + '?s=160', 'GitHub · автор')
  else if (steam) await steamArt(steam[1])
  else if (query && !/^https?:/i.test(query)) {
    const q = encodeURIComponent(query)
    if (['Аниме', 'Манга'].includes(category)) {
      const info = await animeInfo({ category, title: query })
      if (info.preview) add(info.title, info.preview, 'Shikimori')
    }
    if (category === 'Игры') {
      const data = await json(
        'https://store.steampowered.com/api/storesearch/?term=' + q + '&l=russian&cc=kz'
      )
      const games = data.items.filter((g) => g.type === 'app' && matchesGame(query, g.name))
      const exact = games.find((g) => gameWords(g.name).join(' ') === gameWords(query).join(' '))
      if (exact) await steamArt(exact.id)
      for (const g of games.slice(0, 5)) add(g.name, g.tiny_image, 'Steam')
    }
    if (category === 'Музыка') {
      const data = await json('https://itunes.apple.com/search?term=' + q + '&entity=album&limit=5')
      for (const a of data.results)
        add(
          a.artistName + ' — ' + a.collectionName,
          a.artworkUrl100?.replace('100x100bb', '600x600bb'),
          'Apple Music'
        )
    }
    if (!result.length && (category === 'Книги' || category === 'Манга')) {
      const data = await json('https://openlibrary.org/search.json?fields=title,cover_i&q=' + q + '&limit=6')
      for (const b of data.docs)
        if (b.cover_i)
          add(b.title, 'https://covers.openlibrary.org/b/id/' + b.cover_i + '-M.jpg', 'Open Library')
    }
    if (!result.length) {
      const lang = /[а-яё]/i.test(query) ? 'ru' : 'en'
      const data = await json(
        'https://' +
          lang +
          '.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=' +
          q +
          '&gsrlimit=7&prop=pageimages&piprop=thumbnail&pithumbsize=600&pilicense=any&format=json'
      )
      for (const page of Object.values(data.query?.pages || {}).sort((a, b) => a.index - b.index))
        add(page.title, page.thumbnail?.source, 'Википедия')
    }
    if (!result.length && query.length <= 95 && !/https?:|@|sk-or-/i.test(query)) {
      const hint = {
        Игры: ' game cover',
        'Фильмы и сериалы': ' poster',
        Аниме: ' anime',
        Манга: ' manga',
        Книги: ' book cover',
        Музыка: ' album cover'
      }[category]
      try {
        const hits = await searchBraveImages(query + (hint || ''), query, true)
        for (const hit of hits) add(hit.title, hit.src, 'Brave Images')
      } catch {}
    }
  }
  return result.slice(0, 5)
}
