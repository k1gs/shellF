import { parseDocument, DomUtils } from 'htmlparser2'

export function productName(text) {
  const title = text.trim().replace(/\s+/g, ' ')
  const cleaned = title.replace(
    /\s+(?:(?:MR|VR) )?(?:смешанная реальность|виртуальная реальность|一体机|混合现实|虚拟现实).*$/i,
    ''
  )
  return cleaned
}
const words = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
const exclusions = new Set(
  'for compatible case strap cover protector replacement adapter charger cable bundle pro ultra max plus lite mini enterprise accessories accessory для ремешок чехол кабель адаптер зарядка обзор review comparison vs'.split(
    ' '
  )
)
export function matchesProduct(title, name) {
  const terms = words(title),
    candidate = words(name)
  if (!terms[0] || !terms.every((t) => candidate.includes(t))) return false
  return !candidate.some((t) => !terms.includes(t) && exclusions.has(t))
}
export function imageHits(name, html) {
  const doc = parseDocument(html)
  const results = []
  const query = words(name).join(' ')
  for (const {
    attribs: { alt, src }
  } of DomUtils.findAll((el) => el.name === 'img', doc.children)) {
    if (
      !alt ||
      !src?.startsWith('https://imgs.search.brave.com/') ||
      src.length > 2048 ||
      !matchesProduct(name, alt)
    )
      continue
    const label = words(alt).join(' ')
    const score = label === query ? 0 : label.startsWith(query + ' ') ? 1 : label.includes(query) ? 2 : 3
    results.push({ title: alt.slice(0, 180), src, score })
  }
  return results.sort((a, b) => a.score - b.score).slice(0, 10)
}
async function imageSearch(name) {
  const response = await fetch('https://search.brave.com/images?q=' + encodeURIComponent(name), {
    redirect: 'error',
    signal: AbortSignal.timeout(6500),
    headers: { Accept: 'text/html' }
  })
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html'))
    throw Error('Image search unavailable')
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 2500000) break
    chunks.push(chunk)
  }
  return imageHits(name, Buffer.concat(chunks).toString())
}
export async function productCovers(title, add, read, search = imageSearch) {
  const name = productName(title)
  if (!name || name.length > 95 || /https?:|@|sk-or-/i.test(name)) return
  try {
    const hits = await search(name)
    for (const hit of hits) add(hit.title, hit.src, 'Brave Images')
    if (hits.length) return
  } catch {}
  const q = encodeURIComponent(name)
  try {
    const catalog = await read(
      'https://www.jbhifi.com.au/search/suggest.json?q=' + q + '&resources[type]=product'
    )
    const hits = catalog.resources.results.products.filter((p) => p.image && matchesProduct(name, p.title))
    if (hits.length) {
      for (const p of hits) add(p.title, p.image, 'JB Hi-Fi')
      return
    }
  } catch {}
  const lang = /[а-яё]/i.test(name) ? 'ru' : 'en'
  const data = await read(
    'https://' +
      lang +
      '.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=' +
      q +
      '&gsrlimit=5&prop=pageimages&piprop=thumbnail&pithumbsize=600&pilicense=any&format=json'
  )
  for (const p of Object.values(data.query?.pages || {}))
    if (matchesProduct(name, p.title)) add(p.title, p.thumbnail?.source, 'Википедия')
}
