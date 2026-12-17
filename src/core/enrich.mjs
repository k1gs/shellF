import { parseDocument, DomUtils } from 'htmlparser2'
import { safeCover } from '../sources/covers.mjs'
import { animeInfo } from '../sources/anime.mjs'
import { classify } from './classify.mjs'

export async function steamListing(source, request = fetch) {
  const id = source.match(/^https?:\/\/store\.steampowered\.com\/app\/(\d{1,10})(?:[/?#]|$)/i)?.[1]
  if (!id) return
  const response = await request(
    'https://store.steampowered.com/api/appdetails?appids=' + id + '&l=russian',
    {
      redirect: 'error',
      signal: AbortSignal.timeout(5500),
      headers: { 'User-Agent': 'shellF/1.0' }
    }
  )
  if (!response.ok) return
  const d = (await response.json())[id]?.data
  if (String(d?.steam_appid) !== id || !d.name) return
  const desc = DomUtils.textContent(parseDocument(d.short_description || ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500)
  const preview = safeCover(d.header_image) || safeCover(d.capsule_image)
  const tags = (d.genres || [])
    .map((g) => g.description)
    .filter(Boolean)
    .slice(0, 4)
  const year = d.release_date?.date?.match(/\b(?:19|20)\d{2}\b/)?.[0]
  return {
    title: d.name,
    desc,
    preview,
    tags,
    meta: [year, d.developers?.[0]].filter(Boolean).join(' · '),
    provider: 'Steam',
    category: d.type === 'software' ? 'Софт' : 'Игры'
  }
}

export async function enrich(card) {
  const inferred = classify(card)
  if (!inferred) return card
  const enriched = await animeInfo(inferred)
  const result = enriched === inferred ? inferred : classify(enriched)
  if (result.title && result.desc && result.title.trim().toLowerCase() === result.desc.trim().toLowerCase()) {
    result.desc = ''
    result.status = 'Только название · добавь описание'
  }
  if (!result.title && !card.category) delete result.category
  return result
}
