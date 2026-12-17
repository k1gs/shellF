import { safeCover } from './covers.mjs'
export function filmLink(input) {
  const m = String(input).match(
    /(?:^|[\s(<])(?:https?:\/\/)?(?:(?:www|m)\.)?kinopoisk\.ru\/(film|series)\/(\d{1,10})(?=[/?#\s),.]|$)/i
  )
  return m ? { id: m[2], url: 'https://www.kinopoisk.ru/' + m[1].toLowerCase() + '/' + m[2] + '/' } : null
}
async function wiki(domain, params, request) {
  const url = 'https://' + domain + '/w/api.php?' + new URLSearchParams({ format: 'json', ...params })
  const res = await request(url, {
    redirect: 'error',
    headers: { 'User-Agent': 'shellF/0.1 (personal film library)' },
    signal: AbortSignal.timeout(7500)
  })
  if (!res.ok) throw Error('Каталог недоступен')
  return res.json()
}
export async function movie({ source, title }, request = fetch) {
  const link = filmLink(source)
  let qid,
    name,
    article,
    language = 'ru',
    meta = ''
  const wd = (params) => wiki('www.wikidata.org', params, request)
  if (link) {
    const found = await wd({
      action: 'query',
      list: 'search',
      srsearch: 'haswbstatement:P2603=' + link.id,
      srlimit: 1
    })
    qid = found.query?.search?.[0]?.title
  } else {
    const q = String(title || '')
      .trim()
      .slice(0, 120)
    if (!q) return null
    const lang = /[а-яё]/i.test(q) ? 'ru' : 'en'
    const search = await wiki(
      lang + '.wikipedia.org',
      {
        action: 'query',
        generator: 'search',
        gsrsearch: q + (lang === 'ru' ? ' фильм' : ' film'),
        gsrlimit: 8,
        prop: 'pageprops',
        ppprop: 'wikibase_item'
      },
      request
    )
    const normalize = (x) =>
      x
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[^\p{L}\p{N}]/gu, '')
    const pages = Object.values(search.query?.pages || {}).sort((a, b) => a.index - b.index)
    const match = pages.find((p) => normalize(p.title.split(' (')[0]) === normalize(q))
    qid = match?.pageprops?.wikibase_item
  }
  if (!/^Q\d+$/.test(qid)) return null
  const entity = (
    await wd({
      action: 'wbgetentities',
      ids: qid,
      props: 'labels|sitelinks|claims',
      languages: 'ru|en',
      sitefilter: 'ruwiki|enwiki'
    })
  ).entities?.[qid]
  if (!entity) return null
  const claims = (id) => (entity.claims?.[id] || []).map((c) => c.mainsnak?.datavalue?.value)
  if (link && !claims('P2603').includes(link.id)) return null
  const kp = claims('P2603').find((x) => /^\d+$/.test(x))
  if (
    !link &&
    !kp &&
    !claims('P31').some((c) => ['Q11424', 'Q5398426', 'Q506240', 'Q202866', 'Q29168811'].includes(c?.id))
  )
    return null
  name = entity.labels?.ru?.value || entity.labels?.en?.value
  if (!name) return null
  meta =
    claims('P577')
      .map((v) => v?.time?.match(/^\+(\d{4})-/)?.[1])
      .filter(Boolean)
      .sort()[0] || ''
  if (!entity.sitelinks?.ruwiki) language = 'en'
  article = entity.sitelinks?.[language + 'wiki']?.title
  let page
  if (article) {
    const data = await wiki(
      language + '.wikipedia.org',
      {
        action: 'query',
        titles: article,
        prop: 'extracts|pageimages',
        exintro: 1,
        explaintext: 1,
        exchars: 1200,
        piprop: 'thumbnail',
        pithumbsize: 600,
        pilicense: 'any'
      },
      request
    )
    page = Object.values(data.query?.pages || {})[0]
  }
  const intro = page?.extract?.trim() || ''
  const first =
    intro.replace(/\s*\([^()]{1,110}\)/g, '').match(/^.{1,330}?[.!?](?=\s+[А-ЯЁA-Z]|\n|$)/)?.[0] ||
    intro.split('\n')[0].slice(0, 340)
  const other = intro
    .split('\n')
    .slice(1)
    .find((l) => /^(Сюжет|Действие|Картина|Фильм рассказывает)/.test(l))
    ?.match(/^.{1,300}?[.!?](?=\s|$)/)?.[0]
  return {
    title: name,
    meta,
    category: 'Фильмы и сериалы',
    desc: [first, other].filter(Boolean).join(' '),
    url: link?.url || (kp ? 'https://www.kinopoisk.ru/film/' + kp + '/' : ''),
    catalog: article
      ? 'https://' + language + '.wikipedia.org/wiki/' + encodeURIComponent(article.replaceAll(' ', '_'))
      : 'https://www.wikidata.org/wiki/' + qid,
    preview: safeCover(page?.thumbnail?.source),
    status: [name, meta, 'Wikidata', page && 'Википедия'].filter(Boolean).join(' · ')
  }
}
