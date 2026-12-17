const normal = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim()
async function read(path, signal, kind) {
  const response = await fetch('https://shikimori.io/api/' + kind + path, {
    headers: { 'User-Agent': 'shellF/1.0' },
    redirect: 'error',
    signal
  })
  if (!response.ok) throw Error('catalog')
  return response.json()
}
export async function animeInfo(card, get = read) {
  const direct = card?.url?.match(
    /^https:\/\/(?:www\.)?shikimori\.(?:one|io|me|org)\/(animes|mangas)\/[a-z]?(\d{1,9})(?:[-/?#]|$)/i
  )
  const kind = direct?.[1] || (card?.category === 'Манга' ? 'mangas' : 'animes')
  if (
    !direct &&
    (!['Аниме', 'Манга'].includes(card?.category) ||
      !card.title ||
      /неизвест|не определ|unknown|https?:|@/i.test(card.title))
  )
    return card
  const title = (card.title || '').replace(/\s*\(\d{4}\)$/, '').trim()
  const q = normal(title)
  if (!direct && (!q || q === 'аниме' || q === 'манга' || q.length > 130)) return card
  const signal = AbortSignal.timeout(6500)
  try {
    const hits = direct ? [] : await get('?limit=6&search=' + encodeURIComponent(title), signal, kind)
    const matches = hits.filter((h) => [h.name, h.russian].some((n) => normal(n) === q))
    if (matches.length > 1) throw Error()
    const hit = direct ? { id: Number(direct[2]) } : matches[0] || hits[0]
    if (!Number.isInteger(hit?.id)) throw Error()
    const d = await get('/' + hit.id, signal, kind)
    const names = [d.name, d.russian, ...(d.english || []), ...(d.synonyms || []), ...(d.japanese || [])].map(
      normal
    )
    const short =
      names.some((n) => n.startsWith(q + ' ')) &&
      q.length >= 5 &&
      !hits.slice(1).some((h) => [h.name, h.russian].some((n) => normal(n).startsWith(q + ' ')))
    if (d.id !== hit.id || (!direct && !names.includes(q) && !short)) throw Error()
    const path = d.image?.original || ''
    const preview = new RegExp(
      '^/system/' + kind + '/original/' + hit.id + '[.](jpg|png|webp)([?][0-9]+)?$'
    ).test(path)
      ? 'https://shikimori.io' + path
      : ''
    const category = kind === 'mangas' ? 'Манга' : 'Аниме'
    const genres = (d.genres || [])
      .map((g) => g.russian)
      .filter(Boolean)
      .slice(0, 3)
    const year = d.aired_on?.slice(0, 4)
    const info = {
      ...card,
      category,
      title: d.russian || d.name || title,
      tags: [...genres, ...(card.tags || [])],
      catalog: 'https://shikimori.io/' + kind + '/' + hit.id,
      meta: [
        year,
        d.kind === 'tv' ? 'Сериал' : d.kind === 'movie' ? 'Фильм' : '',
        d.episodes > 1 ? d.episodes + ' эп.' : ''
      ]
        .filter(Boolean)
        .join(' · '),
      ...(preview ? { preview, provider: 'Shikimori' } : {}),
      status: 'Совпадение · Shikimori'
    }
    const text = (d.description || '')
      .split('[spoiler')[0]
      .replace(/\[[^\]]+\]/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!/[а-яё]/i.test(text)) return info
    const sentences = Array.from(
      new Intl.Segmenter('ru', { granularity: 'sentence' }).segment(text),
      (s) => s.segment
    )
    let desc = sentences.slice(0, 2).join('').trim()
    if (desc.length > 370) desc = desc.slice(0, 365).replace(/\s+\S*$/, '') + '…'
    return { ...info, desc, status: 'Краткое описание · Shikimori' }
  } catch {
    return { ...card, status: 'Не удалось подтвердить описание в Shikimori. Проверь название.' }
  }
}
