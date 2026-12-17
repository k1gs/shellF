import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import http from 'node:http'
import https from 'node:https'
import ipaddr from 'ipaddr.js'
import { parseDocument, DomUtils } from 'htmlparser2'

export function categoryFor(host) {
  if (/(^|\.)(ozon\.(ru|kz|by)|wildberries\.(ru|kz|by))$/i.test(host)) return 'Товары'
  if (/(^|\.)(shikimori\.(one|me|org)|myanimelist\.net|anilist\.co)$/i.test(host)) return 'Аниме'
  return 'Ссылки'
}
// The final number identifies the listing, not the manufacturer's model.
export function productFromUrl(source) {
  try {
    const u = new URL(source)
    if (
      !/^https?:$/.test(u.protocol) ||
      u.username ||
      u.password ||
      u.port ||
      !/(^|\.)ozon\.(kz|ru|by)$/i.test(u.hostname)
    )
      return
    const slug = decodeURIComponent(u.pathname).match(/^\/product\/([\p{L}\d_-]+)-\d+\/?$/iu)?.[1]
    if (!slug || !/\p{L}/u.test(slug)) return
    const title = slug.replace(/[-_]+/g, ' ').trim().slice(0, 180)
    const tokens = title
      .replace(
        /^(konstruktor|smartfon|planshet|naushniki|noutbuk|televizor|monitor|fotoapparat|chasy|igra|kolonka|klaviatura|mysh) /i,
        ''
      )
      .split(' ')
    const code = tokens.findLast((t) => /^\d{4,8}$/.test(t) && !/^20[012]\d$/.test(t))
    const query =
      code && tokens[0] !== code
        ? [...new Set([...tokens.slice(0, 2), code])].join(' ')
        : tokens.slice(0, 7).join(' ')
    return { title, query, category: 'Товары' }
  } catch {}
}
export function metadata(html, host) {
  const doc = parseDocument(html)
  const tags = DomUtils.findAll((el) => el.name === 'meta' || el.name === 'title', doc.children)
  const meta = new Map()
  for (const el of tags) {
    const { property, name, content } = el.attribs
    if (el.name === 'title') meta.set('title', DomUtils.textContent(el))
    else if (content) meta.set((property || name || '').toLowerCase(), content)
  }
  const pick = (...names) => names.map((n) => meta.get(n)?.replace(/\s+/g, ' ').trim()).find(Boolean) || ''
  const types = {
    Product: 'Товары',
    Book: 'Книги',
    VideoGame: 'Игры',
    MusicAlbum: 'Музыка',
    MusicRecording: 'Музыка',
    Movie: 'Фильмы и сериалы',
    TVSeries: 'Фильмы и сериалы',
    SoftwareApplication: 'Софт',
    HowTo: 'Полезное'
  }
  let structured
  for (const tag of DomUtils.findAll(
    (el) => el.name === 'script' && el.attribs.type === 'application/ld+json',
    doc.children
  ).slice(0, 10)) {
    try {
      const raw = JSON.parse(DomUtils.textContent(tag))
      const list = Array.isArray(raw) ? raw : raw?.['@graph'] || [raw]
      structured = list.find(
        (x) =>
          typeof x?.name === 'string' && typeof x['@type'] === 'string' && Object.hasOwn(types, x['@type'])
      )
      if (structured) break
    } catch {}
  }
  const title = (structured?.name || pick('og:title', 'twitter:title', 'title')).slice(0, 180)
  let desc = pick('og:description', 'twitter:description', 'description')
  if (typeof structured?.description === 'string')
    desc = structured.description
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const offer = structured?.offers
  if (
    structured?.['@type'] === 'Product' &&
    /^\d+(?:[.,]\d+)?$/.test(offer?.price) &&
    /^[A-Z]{3}$/.test(offer?.priceCurrency)
  ) {
    desc = [desc, 'Цена на странице: ' + offer.price + ' ' + offer.priceCurrency].filter(Boolean).join(' · ')
  }
  desc = desc.slice(0, 1200)
  if (
    (!title && !desc) ||
    /captcha|access denied|just a moment|доступ ограничен|проверка браузера|подтвердите, что вы/i.test(title)
  )
    throw Error('No metadata')
  const category = structured
    ? types[structured['@type']]
    : /product/i.test(pick('og:type'))
      ? 'Товары'
      : categoryFor(host)
  return { title, desc, category }
}
export async function publicAddress(url, resolve = lookup) {
  const host = url.hostname
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !host.includes('.') ||
    isIP(host) ||
    !/^[a-z0-9.-]+$/i.test(host) ||
    /\.(localhost|local|internal|lan|home|arpa)\.?$/i.test(host)
  )
    throw Error('Invalid URL')
  const ips = await resolve(host, { all: true })
  if (!ips.length || ips.some(({ address }) => ipaddr.process(address).range() !== 'unicast'))
    throw Error('Non-public address')
  return ips.find((a) => a.family === 4) || ips[0]
}
export async function readPage(source) {
  let url = new URL(source)
  const signal = AbortSignal.timeout(8500)
  for (let i = 0; i < 4; i++) {
    // Pin the connection to the checked IP, preserving the hostname for TLS.
    const { address, family } = await publicAddress(url)
    signal.throwIfAborted()
    const res = await new Promise((resolve, reject) => {
      const client = url.protocol === 'https:' ? https : http
      client
        .get(
          url,
          {
            agent: false,
            signal,
            family,
            autoSelectFamily: false,
            lookup: (_, opts, cb) => cb(null, address, family),
            headers: {
              Accept: 'text/html,application/xhtml+xml',
              'Accept-Encoding': 'identity',
              'User-Agent': 'shellF/1.0'
            }
          },
          resolve
        )
        .on('error', reject)
    })
    try {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        url = new URL(res.headers.location, url)
        continue
      }
      if (
        res.statusCode !== 200 ||
        !/^(text\/html|application\/xhtml\+xml)\b/i.test(res.headers['content-type'])
      )
        throw Error('No HTML')
      const chunks = []
      let size = 0
      for await (const chunk of res) {
        chunks.push(chunk)
        size += chunk.length
        if (size >= 524288) break
      }
      return metadata(Buffer.concat(chunks).toString(), url.hostname)
    } finally {
      res.destroy()
    }
  }
  throw Error('Redirect limit')
}
