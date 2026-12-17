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
    .filter(Boolean)
const exclusions = new Set(
  'compatible case strap cover protector replacement adapter charger cable bundle pro ultra max plus lite mini enterprise accessories accessory ремешок чехол кабель адаптер зарядка обзор review comparison vs'.split(
    ' '
  )
)
const strictExclusions = new Set(['for', 'для'])
const stopWords = new Set(
  'для с со и на в во из по от под без к при ароматом запахом вкусом упаковка набор комплект шт штук мл л г гр кг мг см мм капсул капсулы таблеток таблетки with and the of in pack pcs ml kg'.split(
    ' '
  )
)
export function simplifyProductQuery(title) {
  const base = productName(title)
    .replace(/\([^)]{1,60}\)/g, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:шт\.?|штук|мл|л|г|гр|кг|мг|см|мм|капсул[аы]?|таблет(?:ок|ки))\b/giu, ' ')
  const tokens = words(base).filter((t) => !stopWords.has(t) && !/^\d{1,3}$/.test(t))
  if (!tokens.length) return ''
  const latinOrModel = tokens.filter((t) => /[a-z]/i.test(t) || /\d{3,}/.test(t))
  const other = tokens.filter((t) => !latinOrModel.includes(t))
  const chosen =
    tokens.length <= 6
      ? tokens
      : [
          ...new Set([...latinOrModel.slice(0, 4), ...other.slice(0, Math.max(2, 6 - latinOrModel.length))])
        ].slice(0, 6)
  return chosen.join(' ').slice(0, 85).trim()
}
function brandQuery(title) {
  const tokens = words(productName(title)).filter(
    (t) => /[a-z]/i.test(t) && t.length >= 2 && !stopWords.has(t)
  )
  if (tokens.length < 2) return ''
  return tokens.slice(0, 4).join(' ').slice(0, 60)
}
export function matchesProduct(title, name, relaxed = false) {
  const terms = words(title),
    candidate = words(name)
  if (!terms[0] || !candidate[0]) return false
  if (
    candidate.some((t) => !terms.includes(t) && (exclusions.has(t) || (!relaxed && strictExclusions.has(t))))
  )
    return false
  if (!relaxed) return terms.every((t) => candidate.includes(t))
  const significant = terms.filter((t) => !stopWords.has(t) && !/^\d{1,3}$/.test(t))
  const pool = significant.length ? significant : terms
  const required = pool.filter((t) => /[a-z]/i.test(t) || /\d{3,}/.test(t))
  if (required.length && !required.every((t) => candidate.includes(t))) return false
  const matched = pool.filter((t) => candidate.includes(t)).length
  const minNeeded = pool.length <= 2 ? pool.length : Math.max(2, Math.ceil(pool.length * 0.55))
  return matched >= minNeeded
}
export function imageHits(name, html, relaxed = false) {
  const doc = parseDocument(html)
  const imgs = DomUtils.findAll((el) => el.name === 'img', doc.children)
  const query = words(name).join(' ')
  const collect = (soft) => {
    const results = []
    const terms = words(name).filter((t) => !stopWords.has(t))
    for (const {
      attribs: { alt, src }
    } of imgs) {
      if (
        !alt ||
        !src?.startsWith('https://imgs.search.brave.com/') ||
        src.length > 2048 ||
        !matchesProduct(name, alt, soft)
      )
        continue
      const label = words(alt).join(' ')
      const hits = terms.filter((t) => words(alt).includes(t)).length
      const score =
        label === query
          ? 0
          : label.startsWith(query + ' ')
            ? 1
            : label.includes(query)
              ? 2
              : 3 + Math.max(0, terms.length - hits)
      results.push({ title: alt.slice(0, 180), src, score })
    }
    return results.sort((a, b) => a.score - b.score).slice(0, 10)
  }
  const strict = collect(false)
  if (strict.length || !relaxed) return strict
  return collect(true)
}
export async function searchBraveImages(searchQuery, title = searchQuery, relaxed = true) {
  const response = await fetch('https://search.brave.com/images?q=' + encodeURIComponent(searchQuery), {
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
  return imageHits(title, Buffer.concat(chunks).toString(), relaxed)
}
async function imageSearch(name, relaxed = false) {
  return searchBraveImages(name, name, relaxed)
}
export async function productCovers(title, add, read, search = imageSearch) {
  const name = productName(title)
  if (!name || /https?:|@|sk-or-/i.test(name)) return
  const tried = new Set()
  const queries = []
  if (name.length <= 95) queries.push([name, words(name).length > 3])
  const short = simplifyProductQuery(name)
  if (short && words(short).join(' ') !== words(name).join(' ')) queries.push([short, true])
  const brand = brandQuery(name)
  if (brand && !queries.some(([q]) => words(q).join(' ') === brand)) queries.push([brand, true])
  for (const [q, relaxed] of queries) {
    const key = words(q).join(' ')
    if (!key || tried.has(key)) continue
    tried.add(key)
    try {
      const hits = await search(q, relaxed)
      for (const hit of hits) add(hit.title, hit.src, 'Brave Images')
      if (hits.length) return
    } catch {}
  }
  const lookupName = short || name.slice(0, 95)
  const q = encodeURIComponent(lookupName)
  try {
    const catalog = await read(
      'https://www.jbhifi.com.au/search/suggest.json?q=' + q + '&resources[type]=product'
    )
    const hits = catalog.resources.results.products.filter(
      (p) => p.image && matchesProduct(lookupName, p.title)
    )
    if (hits.length) {
      for (const p of hits) add(p.title, p.image, 'JB Hi-Fi')
      return
    }
  } catch {}
  const lang = /[а-яё]/i.test(lookupName) ? 'ru' : 'en'
  const data = await read(
    'https://' +
      lang +
      '.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=' +
      q +
      '&gsrlimit=5&prop=pageimages&piprop=thumbnail&pithumbsize=600&pilicense=any&format=json'
  )
  for (const p of Object.values(data.query?.pages || {}))
    if (matchesProduct(lookupName, p.title)) add(p.title, p.thumbnail?.source, 'Википедия')
}
