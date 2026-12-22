import '../public/js/search.js'
import { aiProvider } from './core/recognize.mjs'
import { createBot } from './bot.mjs'
import { enrich, steamListing } from './core/enrich.mjs'
import { classify, tagsOf } from './core/classify.mjs'
import { categoryFor, readPage, productFromUrl } from './sources/page.mjs'
import { protectKey, restoreKey } from './core/vault.mjs'
import { telegramLink, telegramPost } from './sources/telegram.mjs'
import { filmLink, movie } from './sources/movie.mjs'
import { DatabaseSync } from 'node:sqlite'
import { covers, safeCover, imagePolicy } from './sources/covers.mjs'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const rootDir = fileURLToPath(new URL('..', import.meta.url)),
  publicDir = join(rootDir, 'public'),
  resolveModule = createRequire(import.meta.url).resolve
const env = process.env,
  dir = env.DATA_DIR ? resolve(env.DATA_DIR) : join(rootDir, 'data'),
  host = env.HOST || '127.0.0.1',
  port = Number(env.PORT || 4173)
mkdirSync(dir, { recursive: true })
const db = new DatabaseSync(join(dir, 'polka.sqlite'))
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS router_secret(owner INTEGER PRIMARY KEY, sealed BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shots(item INTEGER PRIMARY KEY, jpeg BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT UNIQUE,salt TEXT,hash BLOB);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid INTEGER,expires INTEGER);
CREATE TABLE IF NOT EXISTS invites(code TEXT PRIMARY KEY,expires INTEGER);
CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY,uid INTEGER,body TEXT);
CREATE TABLE IF NOT EXISTS shares(token TEXT PRIMARY KEY,item INTEGER NOT NULL,uid INTEGER NOT NULL,expires INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS remove_shot AFTER DELETE ON items BEGIN DELETE FROM shots WHERE item=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS remove_share AFTER DELETE ON items BEGIN DELETE FROM shares WHERE item=OLD.id; END;`)
const sql = (q) => db.prepare(q),
  token = () => randomBytes(24).toString('hex')
const envKey = env.GEMINI_API_KEY?.trim() || env.OPENROUTER_API_KEY?.trim() || '',
  envModel = env.AI_MODEL?.trim() || '',
  derive = promisify(scrypt)
let savedKey = '',
  savedModel = sql('SELECT v FROM settings WHERE k=?').get('ai_model')?.v || '',
  savedEndpoint = sql('SELECT v FROM settings WHERE k=?').get('ai_endpoint')?.v || '',
  keyVersion = 0,
  unreadable = false
const currentModel = (user) => (user?.id === 1 ? savedModel || envModel : '')
const currentEndpoint = (user) => (user?.id === 1 ? savedEndpoint : '')
const existing = sql('SELECT sealed FROM router_secret WHERE owner=1').get()
if (existing) {
  try {
    savedKey = restoreKey(existing.sealed, dir)
  } catch {
    unreadable = true
    console.warn('OpenRouter: не удалось открыть сохранённый ключ')
  }
}
const currentKey = (user) => (user?.id === 1 ? savedKey || envKey : '')
function routerError(status, provider = 'openrouter') {
  if (provider === 'gemini' || provider === 'vertex') {
    return (
      {
        400: 'Ключ Gemini отклонён или регион не поддерживается',
        401: 'Ключ Gemini отклонён или отозван',
        403: 'Доступ запрещён настройками Google AI / Vertex AI',
        404: 'Модель Gemini не найдена',
        429: 'Лимит Google AI исчерпан. Попробуй позже'
      }[status] || 'Google AI недоступен'
    )
  }
  return (
    {
      401: 'Ключ отклонён или отозван',
      402: 'OpenRouter отклонил запрос по балансу',
      403: 'Доступ запрещён настройками OpenRouter',
      404: 'Нет подходящей бесплатной модели',
      429: 'Лимит OpenRouter исчерпан. Попробуй позже'
    }[status] || 'OpenRouter недоступен'
  )
}
async function probeKey(candidate, targetProvider, checkModel) {
  if (targetProvider === 'vertex') {
    const response = await fetch(
      'https://aiplatform.googleapis.com/v1/publishers/google/models/' +
        encodeURIComponent(checkModel) +
        ':countTokens',
      {
        method: 'POST',
        headers: { 'x-goog-api-key': candidate, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'ping' }] }] }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      }
    )
    const info = await response.json().catch(() => null)
    return { response, info, valid: response.ok && Number.isInteger(info?.totalTokens) }
  }
  if (targetProvider === 'gemini') {
    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
      headers: { 'x-goog-api-key': candidate },
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    })
    const info = await response.json().catch(() => null)
    return { response, info, valid: response.ok && Array.isArray(info?.models) }
  }
  const response = await fetch('https://openrouter.ai/api/v1/key', {
    headers: { Authorization: 'Bearer ' + candidate },
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  })
  const info = await response.json().catch(() => null)
  return { response, info, valid: response.ok && !!info?.data }
}
async function configureRouter(body, user) {
  if (user?.id !== 1) fail('Только для владельца', 403)
  if (body.action === 'model') {
    const m = String(body.model || '').trim()
    if (m && !/^[\w.:/-]{2,120}$/.test(m)) fail('Проверь формат названия модели')
    if (m) sql('INSERT OR REPLACE INTO settings VALUES(?,?)').run('ai_model', m)
    else sql('DELETE FROM settings WHERE k=?').run('ai_model')
    savedModel = m
    return {
      configured: !!currentKey(user),
      provider: aiProvider(currentKey(user), currentEndpoint(user)),
      model: currentModel(user)
    }
  }
  if (body.action === 'remove') {
    keyVersion++
    sql('DELETE FROM router_secret WHERE owner=1').run()
    sql('DELETE FROM settings WHERE k=?').run('ai_endpoint')
    unreadable = false
    savedKey = ''
    savedEndpoint = ''
    return { configured: !!envKey, provider: aiProvider(envKey), model: currentModel(user) }
  }
  limit('router-check', 8)
  const candidate = body.action === 'check' ? currentKey(user) : String(body.key || '').trim()
  let provider = aiProvider(candidate, body.action === 'check' ? currentEndpoint(user) : '')
  if (!provider) fail('Проверь формат ключа (AIza… / AQ.… для Gemini или sk-or-… для OpenRouter)')
  const checkModel = currentModel(user) || 'gemini-3.5-flash-lite'
  const version = ++keyVersion
  let result
  try {
    result = await probeKey(candidate, provider, checkModel)
    if (!result.valid && candidate.startsWith('AQ.') && [400, 401, 403].includes(result.response.status)) {
      const alt = provider === 'gemini' ? 'vertex' : 'gemini'
      const retry = await probeKey(candidate, alt, checkModel)
      if (retry.valid) {
        result = retry
        provider = alt
      }
    }
  } catch {
    fail(
      provider === 'gemini' || provider === 'vertex'
        ? 'Не удалось связаться с Google AI. Проверь соединение.'
        : 'Не удалось связаться с OpenRouter. Проверь соединение.',
      503
    )
  }
  if (!result.response.ok) {
    const detail = result.info?.error?.message
    fail(
      routerError(result.response.status, provider) +
        (typeof detail === 'string' && detail.length < 180 ? ' · ' + detail : '')
    )
  }
  if (!result.valid || version !== keyVersion) fail('Проверка отменена. Повтори попытку.')
  if (body.action !== 'check') {
    try {
      const sealed = protectKey(candidate, dir)
      sql('INSERT OR REPLACE INTO router_secret VALUES(1,?)').run(sealed)
      if (provider === 'vertex' || provider === 'gemini') {
        sql('INSERT OR REPLACE INTO settings VALUES(?,?)').run('ai_endpoint', provider)
        savedEndpoint = provider
      } else {
        sql('DELETE FROM settings WHERE k=?').run('ai_endpoint')
        savedEndpoint = ''
      }
    } catch {
      fail('Не удалось сохранить ключ на сервере. Проверь доступ к хранилищу.', 500)
    }
    savedKey = candidate
    unreadable = false
  }
  const left = provider === 'openrouter' ? result.info.data.free_model_daily_requests?.remaining : null
  return {
    configured: true,
    provider,
    model: currentModel(user),
    remaining: Number.isInteger(left) ? left : null
  }
}
function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status })
}
const limits = new Map()
function limit(id, max) {
  const now = Date.now()
  for (const [k, v] of limits) if (v.end < now) limits.delete(k)
  if (!limits.has(id)) limits.set(id, { end: now + 60000, n: 0 })
  if (++limits.get(id).n > max) fail('Слишком много запросов. Попробуй через минуту.', 429)
}
async function github(repo) {
  const response = await fetch('https://api.github.com/repos/' + repo + '/readme', {
    headers: { Accept: 'application/vnd.github.raw+json', 'User-Agent': 'shellF-library' },
    redirect: 'error',
    signal: AbortSignal.timeout(7000)
  })
  if (!response.ok) throw Error()
  let doc = ''
  const decoder = new TextDecoder()
  for await (const bytes of response.body) {
    doc += decoder.decode(bytes, { stream: true })
    if (doc.length >= 12000) break
  }
  return doc.slice(0, 12000)
}
function screenshot(value) {
  if (
    typeof value !== 'string' ||
    value.length > 1400000 ||
    !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
  )
    fail('Нужен JPEG до 1 МБ')
  const bytes = Buffer.from(value.slice(23), 'base64')
  const eoi = bytes.lastIndexOf(Buffer.from([255, 217]))
  if (bytes.length < 32 || bytes[0] !== 255 || bytes[1] !== 216 || eoi < 30 || bytes.length - eoi > 64)
    fail('Некорректное изображение')
  return bytes.subarray(0, eoi + 2)
}
function ownShot(uid, id) {
  return sql(
    'SELECT jpeg FROM shots JOIN items ON items.id=shots.item WHERE items.uid=? AND shots.item=?'
  ).get(uid, id)?.jpeg
}
async function analyze({ source, ai, shot, shotId, catalogTitle, category }, user, progress) {
  if (user && typeof catalogTitle === 'string' && ['Аниме', 'Манга'].includes(category)) {
    return { title: catalogTitle.trim().slice(0, 130), category, status: 'Поиск по названию' }
  }
  const key = currentKey(user)
  if (ai && !key) fail('Сначала подключи OpenRouter в настройках')
  let image = ''
  if (ai && key && user) {
    if (shot) {
      screenshot(shot)
      image = shot
    } else if (shotId) {
      const jpeg = ownShot(user.id, shotId)
      if (!jpeg) fail('Скриншот не найден', 404)
      image = 'data:image/jpeg;base64,' + Buffer.from(jpeg).toString('base64')
    }
  }
  const original = String(source || '')
    .trim()
    .slice(0, 16000)
  // A private permalink is only a bookmark. Never fetch it or include it in the model prompt.
  const privatePattern =
    /(?:^|(?<=[\s(<]))(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:c\/\d+\/\d+|joinchat\/[\w-]+|\+[\w-]+)[^\s<>]*/gi
  const privateLink = original.match(privatePattern)?.[0]
  const supplied = privateLink ? original.replace(privatePattern, '').trim() : original
  if (privateLink && !supplied && !image) {
    return {
      status:
        'Закрытый Telegram. Ссылка остаётся в форме. Добавь ниже текст поста или приложи скриншот и нажми «Разобрать». Можно сохранить только ссылку во входящие.'
    }
  }
  if (!privateLink && filmLink(original)) {
    try {
      return (
        (await movie({ source: original })) || {
          category: 'Фильмы и сериалы',
          status: 'Нет записи для этого ID. Введи название и нажми «Найти фильм».'
        }
      )
    } catch {
      return { category: 'Фильмы и сериалы', status: 'Каталог временно недоступен. Повтори поиск позже.' }
    }
  }
  let telegram = null
  if (!privateLink && telegramLink(original)) {
    try {
      telegram = await telegramPost(original)
    } catch {}
    if (!telegram) return { status: 'Пост Telegram недоступен или без текста. Вставь текст или скриншот.' }
  } else if (!privateLink && /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\//i.test(original)) {
    return { status: 'Нужна ссылка на публичный пост. Для закрытого чата вставь текст или скриншот.' }
  }
  let post = telegram ? telegram.text : supplied
  const extra = telegram
    ? {
        preview: telegram.preview,
        repository: telegram.repo ? 'https://github.com/' + telegram.repo : '',
        postText: post,
        provider: 'Telegram'
      }
    : {}
  if (telegram && ai && progress) {
    progress(
      classify({
        ...extra,
        title: telegram.title,
        desc: telegram.desc,
        url: telegram.url,
        status: 'Пост загружен. Можно сохранить сейчас или дождаться ИИ.'
      })
    )
  }
  const match = post.match(/(?:^|\s|\()(?:https?:\/\/)?github\.com\/([\w.-]+\/[\w.-]+)/i)
  const repo = telegram?.repo || match?.[1].replace(/[.,]+$/, '').replace(/\.git$/, '')
  const url =
    (privateLink && privateLink.replace(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\//i, 'https://t.me/')) ||
    telegram?.url ||
    (repo ? 'https://github.com/' + repo : post.match(/https?:\/\/[^\s<>]+/i)?.[0] || '')
  let page,
    fromAddress = false
  if (user && !privateLink && !telegram && !repo && /^https?:\/\/\S+$/i.test(original)) {
    try {
      if (/^https:\/\/(?:www\.)?shikimori\.(?:one|io|me|org)\/(?:animes|mangas)\/[a-z]?\d+/i.test(original))
        return { url, status: 'Поиск по ID' }
      const listing = productFromUrl(original)
      const steam = await steamListing(original).catch(() => null)
      if (steam) {
        page = steam
        Object.assign(extra, steam)
        if (!ai || !steam.desc || /[а-яё]/i.test(steam.desc))
          return { ...steam, url, status: 'Карточка Steam' }
      }
      try {
        page ??= await readPage(original)
      } catch {
        if (!listing) throw Error('No page')
      }
      if (
        listing &&
        (!page?.title ||
          /доступ ограничен|проверка браузера|вы не робот|^ozon(?:\s|$)|подождите/i.test(page.title))
      ) {
        page = listing
        fromAddress = true
        extra.coverQuery = listing.query
      }
      extra.category = page.category
      post = [page.title, page.desc].filter(Boolean).join('\n')
    } catch {
      let category = 'Ссылки'
      try {
        category = categoryFor(new URL(original).hostname)
      } catch {}
      if (!image)
        return { url, category, status: 'Не удалось прочитать страницу. Вставь скриншот или текст.' }
      post = ''
    }
  }
  let readme = '',
    status = telegram
      ? ['Пост Telegram загружен']
      : fromAddress
        ? ['Название из ссылки Ozon · проверь транслитерацию']
        : page
          ? ['Страница загружена']
          : []
  if ((!telegram || ai) && repo && repo.split('/').every((x) => /^[\w-][\w.-]*$/.test(x))) {
    try {
      readme = await github(repo)
      status.push('README загружен')
    } catch {
      status.push('README недоступен')
    }
  }
  const clean = (s) =>
    s
      .replace(/<[^>]*>|!\[.*?\]\(.*?\)|https?:\/\/\S+/g, ' ')
      .replace(/[#*_|`>]/g, '')
      .trim()
  let desc = telegram
    ? telegram.desc
    : readme
        .split('\n')
        .map(clean)
        .find((x) => x.length > 45 && !x.startsWith('[')) || clean(post)
  let diagnostics
  if (ai && key && (desc || readme || image)) {
    const version = env.PREVIEW === '1' ? statSync(join(rootDir, 'src', 'core', 'recognize.mjs')).mtimeMs : 0
    const { recognize } = await import('./core/recognize.mjs?v=' + version)
    const result = await recognize({
      post: fromAddress
        ? 'Название товара из адреса магазина в транслитерации. Восстанови русский текст, сохрани бренд, серию и номер модели. В описании укажи только сведения из названия. ' +
          post
        : post,
      readme,
      image,
      key,
      model: currentModel(user),
      endpoint: currentEndpoint(user),
      routerError,
      active: () => currentKey(user) === key
    })
    diagnostics = result.diagnostics
    if (result.card) {
      const aiName = ['gemini', 'vertex'].includes(aiProvider(key)) ? 'Gemini' : 'OpenRouter'
      return {
        ...extra,
        ...result.card,
        category: page && page.category !== 'Ссылки' ? page.category : result.card.category,
        tags: [...(extra.tags || []), ...(result.card.tags || [])],
        title:
          page?.provider === 'Steam'
            ? page.title
            : /^https?:\/\/github\.com\/\S+$/i.test(original) && repo
              ? repo.split('/')[1]
              : result.card.title,
        url,
        diagnostics,
        status:
          page?.provider === 'Steam'
            ? 'Steam · перевод ' + aiName
            : fromAddress
              ? 'По названию из ссылки · проверь модель и описание'
              : diagnostics.length > 1
                ? 'Описание от ' + aiName + ' со второй попытки'
                : 'Описание от ' + aiName
      }
    }
    status.push(diagnostics.at(-1)?.issue || 'Разбор отменён')
  }
  const summary = desc.replace(/\s+/g, ' ').trim()
  const repeated = summary === clean(post) && !repo && !telegram && !page
  const heading = repeated ? summary.split(/\s+[—–]\s+|[.!?]\s+/)[0].slice(0, 75) : ''
  if (heading && summary.startsWith(heading) && summary.length > heading.length && heading.length < 75) {
    desc = summary.slice(heading.length).replace(/^[.!?\s—–]+/, '')
  }
  return {
    ...extra,
    title:
      page?.title ||
      telegram?.title ||
      heading ||
      repo?.split('/')[1] ||
      clean(post).split('\n')[0].slice(0, 65),
    desc: (page ? page.desc || '' : desc).slice(0, 550),
    url,
    diagnostics,
    status: [
      ...status,
      page && !page.desc
        ? 'Только название'
        : desc
          ? 'Выдержка без ИИ'
          : telegram
            ? 'Только медиа, без текста'
            : 'Добавь описание вручную'
    ].join(' · ')
  }
}
function saveItem(body, user) {
  const item = { tags: tagsOf(body.tags) }
  for (const k of [
    'title',
    'desc',
    'source',
    'url',
    'productUrl',
    'note',
    'category',
    'state',
    'postText',
    'repository',
    'meta',
    'catalog'
  ])
    item[k] = String(body[k] || '').slice(0, k === 'title' ? 180 : 16000)
  if (!item.title.trim()) fail('Введи название')
  item.price =
    item.category === 'Товары'
      ? String(body.price || '')
          .trim()
          .slice(0, 40)
      : ''
  item.fav = !!body.fav
  item.cover = safeCover(body.cover)
  item.provider = item.cover ? String(body.provider || '').slice(0, 50) : ''
  const json = JSON.stringify(item)
  const jpeg = body.shot == null ? null : screenshot(body.shot)
  db.exec('BEGIN IMMEDIATE')
  try {
    let id = body.id
    if (id) {
      if (!sql('UPDATE items SET body=? WHERE uid=? AND id=?').run(json, user.id, id).changes)
        fail('Нет записи', 404)
    } else id = sql('INSERT INTO items(uid,body) VALUES(?,?)').run(user.id, json).lastInsertRowid
    if (jpeg) sql('INSERT OR REPLACE INTO shots VALUES(?,?)').run(id, jpeg)
    else if (body.shot === null) sql('DELETE FROM shots WHERE item=?').run(id)
    db.exec('COMMIT')
    return Number(id)
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
const shareTtl = 7 * 86400000
let lastOrigin = (env.PUBLIC_URL || '').trim().replace(/\/+$/, '')
function rememberOrigin(req) {
  if (env.PUBLIC_URL?.trim()) return
  const origin = req.headers.origin
  if (typeof origin === 'string' && /^https?:\/\/[^/\s]+$/i.test(origin)) {
    lastOrigin = origin.replace(/\/+$/, '')
    return
  }
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host
  const proto = req.headers['x-forwarded-proto'] || (env.SECURE_COOKIE === '1' ? 'https' : 'http')
  if (typeof hostHeader === 'string' && /^[a-z0-9.:-]+$/i.test(hostHeader))
    lastOrigin = proto.split(',')[0].trim() + '://' + hostHeader.split(',')[0].trim()
}
function createShare(itemId, uid) {
  if (!sql('SELECT id FROM items WHERE id=? AND uid=?').get(itemId, uid)) fail('Нет записи', 404)
  const now = Date.now()
  sql('DELETE FROM shares WHERE expires<=?').run(now)
  const tok = randomBytes(18).toString('base64url')
  const expires = now + shareTtl
  sql('INSERT INTO shares(token,item,uid,expires) VALUES(?,?,?,?)').run(tok, itemId, uid, expires)
  return { token: tok, expires, url: lastOrigin ? lastOrigin + '/s/' + tok : '/s/' + tok }
}
const escHtml = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
function sharePageHtml(it, tok, hasShot, expires) {
  const imgSrc = it.cover || (hasShot ? '/s/' + tok + '/shot' : '')
  const links = []
  const seen = new Set()
  const privateTg = /(?:t\.me|telegram\.me)\/(?:c\/\d+|joinchat\/|\+)/i
  for (const raw of [it.productUrl, it.url, it.repository, it.catalog]) {
    if (!raw || privateTg.test(raw)) continue
    try {
      const u = new URL(raw)
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || seen.has(u.href)) continue
      seen.add(u.href)
      links.push({ href: u.href, label: u.hostname.replace(/^www\./, '') })
    } catch {}
  }
  const ogDesc = [it.category, it.price, it.desc].filter(Boolean).join(' · ').slice(0, 220)
  const until = new Date(expires).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta property="og:title" content="${escHtml(it.title)}">
${ogDesc ? `<meta property="og:description" content="${escHtml(ogDesc)}">` : ''}
${it.cover ? `<meta property="og:image" content="${escHtml(it.cover)}">` : ''}
<title>${escHtml(it.title)} — shellF</title>
<link rel="icon" href="/favicon.svg">
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;background:#071310;color:#eff7f3;font:500 15px/1.6 system-ui,-apple-system,Segoe UI,sans-serif;padding:24px 16px 48px;display:flex;justify-content:center}
main{width:min(680px,100%);background:#0c1e19;border:1px solid #1b3830;border-radius:20px;overflow:hidden;align-self:start}
.top{display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid #1b3830;font:700 13px ui-monospace,Consolas,monospace;color:#8fb0a5}
.brand{color:#eff7f3;font-size:16px}.brand b{color:#3df2b4}
.media{background:#050d0b;display:flex;justify-content:center;max-height:420px;overflow:hidden}
.media img{max-width:100%;max-height:420px;object-fit:contain;display:block}
.body{padding:22px 24px 26px}
.meta{font:600 12px ui-monospace,Consolas,monospace;color:#8fb0a5;margin-bottom:6px}
h1{margin:0 0 12px;font-size:clamp(22px,4vw,28px);line-height:1.25}
.price{font:700 16px ui-monospace,Consolas,monospace;color:#3df2b4;margin:0 0 12px}
.desc{margin:0 0 16px;white-space:pre-wrap;color:#d6e7e0}
.tags{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}
.tags span{font:600 12px ui-monospace,Consolas,monospace;padding:5px 10px;border-radius:999px;background:#112922;border:1px solid #1b3830;color:#3df2b4}
.links{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 18px}
.links a{display:inline-flex;align-items:center;gap:6px;padding:9px 14px;border-radius:10px;background:#112922;border:1px solid #1f443a;color:#3df2b4;text-decoration:none;font-weight:700;font-size:14px}
.links a:hover{border-color:#3df2b4}
.foot{padding:12px 24px;border-top:1px solid #1b3830;font:500 12px ui-monospace,Consolas,monospace;color:#729186}
</style>
</head>
<body>
<main>
<div class="top"><span class="brand">› shell<b>F</b>_</span><span>${escHtml(it.category || 'Карточка')}</span></div>
${imgSrc ? `<div class="media"><img referrerpolicy="no-referrer" src="${escHtml(imgSrc)}" alt="${escHtml(it.title)}"></div>` : ''}
<div class="body">
${it.meta ? `<div class="meta">${escHtml(it.meta)}</div>` : ''}
<h1>${escHtml(it.title)}</h1>
${it.price ? `<p class="price">${escHtml(it.price)}</p>` : ''}
${it.desc ? `<p class="desc">${escHtml(it.desc)}</p>` : ''}
${it.tags?.length ? `<div class="tags">${it.tags.map((t) => `<span>#${escHtml(t)}</span>`).join('')}</div>` : ''}
${links.length ? `<div class="links">${links.map((l) => `<a href="${escHtml(l.href)}" target="_blank" rel="noopener noreferrer">${escHtml(l.label)} ↗</a>`).join('')}</div>` : ''}
</div>
<div class="foot">Временная ссылка shellF · действует до ${escHtml(until)}</div>
</main>
</body>
</html>`
}
const botOwner = { id: 1 }
function searchOwnItems(uid, raw, max = 6) {
  const q = String(raw || '')
    .trim()
    .slice(0, 256)
  const items = sql(
    'SELECT id,body,EXISTS(SELECT 1 FROM shots WHERE item=items.id) AS attached FROM items WHERE uid=? ORDER BY id DESC'
  )
    .all(uid)
    .map((r) => ({ ...classify(JSON.parse(r.body), true), id: r.id, hasShot: !!r.attached }))
  if (q.startsWith('cat:'))
    return items.filter((it) => it.category.toLowerCase() === q.slice(4).toLowerCase()).slice(0, max)
  return searchShelf(items, q).slice(0, max)
}

// A Telegram query arrives on each keystroke. Reuse recent results without extending expiry.
const recentLinks = new Map()
function botShare(id, inline = false) {
  if (
    !/^https:\/\//i.test(lastOrigin) ||
    /^https:\/\/(localhost|127\.[\d.]+|\[::1\]|0\.0\.0\.0)(:|$)/i.test(lastOrigin)
  )
    return { url: '' }
  const recent = recentLinks.get(id)
  if (inline && recent?.until > Date.now() && recent.origin === lastOrigin) return recent.link
  const link = createShare(id, botOwner.id)
  if (inline) {
    if (recentLinks.size >= 200) recentLinks.delete(recentLinks.keys().next().value)
    recentLinks.set(id, { link, until: Date.now() + 60000, origin: lastOrigin })
  }
  return link
}
const bot = createBot({
  db,
  dir,
  fail,
  save: (card) => saveItem(card, botOwner),
  search: (q, max) => searchOwnItems(botOwner.id, q, max),
  share: botShare,
  processCard: async (source, shot) => {
    const ai = !!currentKey(botOwner)
    if (!source && !ai) return { status: 'Без ИИ · укажи название ответом на карточку' }
    const card = await enrich(await analyze({ source, shot, ai }, botOwner))
    const ghSource = card.repository || card.url || source
    if (
      !card.preview &&
      card.title &&
      (['Игры', 'Товары'].includes(card.category) || /github\.com\/[\w.-]+\/[\w.-]+/i.test(ghSource))
    ) {
      const list = await covers({
        title: card.coverQuery || card.title,
        category: card.category,
        source: ghSource
      }).catch(() => [])
      const choice = list.find(
        (c) =>
          card.category === 'Товары' ||
          c.provider.startsWith('GitHub') ||
          c.name.toLowerCase() === card.title.toLowerCase()
      )
      if (choice) {
        card.preview = choice.src
        card.provider = choice.provider
      }
    }
    return card
  }
})
const ownerExists = () => !!sql('SELECT id FROM users LIMIT 1').get()
const ocrFiles = new Map(
  [
    ['/ocr/tesseract.js', 'tesseract.js/dist/tesseract.min.js'],
    ['/ocr/worker.js', 'tesseract.js/dist/worker.min.js'],
    ['/ocr/core.wasm.js', 'tesseract.js-core/tesseract-core-lstm.wasm.js'],
    ...['eng', 'rus'].map((lang) => [
      '/ocr/' + lang + '.traineddata.gz',
      '@tesseract.js-data/' + lang + '/4.0.0_best_int/' + lang + '.traineddata.gz'
    ])
  ].map(([route, pkgPath]) => [route, resolveModule(pkgPath)])
)
const files = new Map()
const assetHash = createHash('sha256')
for (const f of [
  'app.webmanifest',
  '192.png',
  '512.png',
  'sw.js',
  'index.html',
  'favicon.svg',
  'style.css',
  'ru.woff2',
  'en.woff2',
  'js/icons.js',
  'js/demo.js',
  'js/reader.js',
  'js/shot.js',
  'js/router.js',
  'js/share.js',
  'js/app.js',
  'js/search.js',
  'js/library.js',
  'js/editor.js',
  'js/bot.js',
  'js/events.js'
]) {
  const content = readFileSync(join(publicDir, f))
  files.set('/' + f, content)
  if (f === 'style.css' || f.startsWith('js/')) assetHash.update(content)
}
const assetVersion = assetHash.digest('hex').slice(0, 10)
const stampHtml = (buf) =>
  Buffer.from(
    buf
      .toString('utf8')
      .replace(/(href|src)="(\/(?:style\.css|js\/[^"]+\.js))"/g, '$1="$2?v=' + assetVersion + '"')
  )
files.set('/index.html', stampHtml(files.get('/index.html')))
createServer(async (req, res) => {
  const send = (data) => res.end(JSON.stringify(data))
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: " +
      imagePolicy +
      "; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  )
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    const session = req.headers.cookie?.match(/(?:^|; *)polka=([a-f0-9]+)/)?.[1] || ''
    const user = sql('SELECT id,name FROM users JOIN sessions ON id=uid WHERE token=? AND expires>?').get(
      session,
      Date.now()
    )
    if (user?.id === 1) rememberOrigin(req)
    const shareMatch = req.method === 'GET' && path.match(/^\/s\/([A-Za-z0-9_-]{16,64})(\/shot)?$/)
    if (shareMatch) {
      const [, tok, isShot] = shareMatch
      const row = sql(
        'SELECT items.id,items.body,shares.expires,EXISTS(SELECT 1 FROM shots WHERE item=items.id) AS attached FROM shares JOIN items ON items.id=shares.item AND items.uid=shares.uid WHERE shares.token=? AND shares.expires>?'
      ).get(tok, Date.now())
      if (!row) {
        if (isShot) fail('Нет изображения', 404)
        res.statusCode = 404
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        return res.end(
          '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ссылка устарела — shellF</title><body style="margin:0;min-height:100dvh;display:grid;place-items:center;background:#071310;color:#eff7f3;font:600 16px system-ui,sans-serif;padding:24px;text-align:center"><div><p style="font:700 20px ui-monospace,Consolas,monospace;color:#3df2b4">› shellF_</p><p>Ссылка устарела или карточка удалена.</p></div></body></html>'
        )
      }
      if (isShot) {
        const jpeg = sql('SELECT jpeg FROM shots WHERE item=?').get(row.id)?.jpeg
        if (!jpeg) fail('Нет изображения', 404)
        res.setHeader('Content-Type', 'image/jpeg')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
        return res.end(jpeg)
      }
      const it = classify(JSON.parse(row.body), true)
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      return res.end(sharePageHtml(it, tok, !!row.attached, row.expires))
    }
    if (req.method === 'GET' && /^\/shot\/\d+$/.test(path)) {
      const jpeg = user && ownShot(user.id, Number(path.slice(6)))
      if (!jpeg) fail('Нет изображения', 404)
      res.setHeader('Content-Type', 'image/jpeg')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      return res.end(jpeg)
    }
    if (req.method === 'GET' && ocrFiles.has(path)) {
      if (path === '/ocr/worker.js')
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' data:"
        )
      res.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'application/octet-stream')
      res.setHeader('Cache-Control', 'private,max-age=86400')
      return res.end(readFileSync(ocrFiles.get(path)))
    }
    if (req.method === 'GET') {
      const f = path === '/' ? '/index.html' : path
      if (!files.has(f)) fail('Нет страницы', 404)
      res.setHeader(
        'Content-Type',
        {
          webmanifest: 'application/manifest+json',
          svg: 'image/svg+xml',
          html: 'text/html; charset=utf-8',
          js: 'text/javascript',
          css: 'text/css',
          png: 'image/png',
          woff2: 'font/woff2'
        }[f.split('.').pop()]
      )
      res.setHeader(
        'Cache-Control',
        f === '/index.html'
          ? 'no-store'
          : /\.(css|js)$/.test(f) && env.PREVIEW !== '1' && req.url.includes('?v=')
            ? 'public,max-age=31536000,immutable'
            : /\.(css|js)$/.test(f)
              ? 'no-cache'
              : 'private,max-age=3600'
      )
      return res.end(
        env.PREVIEW === '1' && /\.(html|css|js)$/.test(f)
          ? f === '/index.html'
            ? stampHtml(readFileSync(join(publicDir, f.slice(1))))
            : readFileSync(join(publicDir, f.slice(1)))
          : files.get(f)
      )
    }
    if (path === '/share' && req.method === 'POST') {
      res.writeHead(303, { Location: '/#share-error' })
      return res.end()
    }
    if (
      req.method !== 'POST' ||
      req.headers['content-type'] !== 'application/json' ||
      req.headers['sec-fetch-site'] === 'cross-site'
    )
      fail('Запрос отклонён', 403)
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      if ((size += chunk.length) > (user && ['/save', '/analyze'].includes(path) ? 1600000 : 128000))
        fail('Запись слишком большая')
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (path === '/bot') {
      if (user?.id !== 1) fail('Только владелец', 403)
      limit('bot-settings', 10)
      return send(await bot.configure(body))
    }
    if (path === '/router') return send(await configureRouter(body, user))
    if (path === '/state')
      return send({
        user,
        setup: !ownerExists(),
        bot: user?.id === 1 ? bot.state() : undefined,
        ai: !!currentKey(user),
        aiProvider: aiProvider(currentKey(user), currentEndpoint(user)),
        aiModel: currentModel(user),
        saved: user?.id === 1 && !!savedKey,
        unreadable: user?.id === 1 && unreadable,
        items: user
          ? sql(
              'SELECT id,body,EXISTS(SELECT 1 FROM shots WHERE item=items.id) AS attached FROM items WHERE uid=? ORDER BY id DESC'
            )
              .all(user.id)
              .map((r) => ({ ...classify(JSON.parse(r.body), true), id: r.id, attached: !!r.attached }))
          : []
      })
    if (path === '/login' || path === '/register') {
      limit('auth:' + req.socket.remoteAddress, 15)
      const name = String(body.name || '')
          .trim()
          .toLowerCase(),
        pass = String(body.pass || '')
      if (!/^[\p{L}\d_.-]{2,32}$/u.test(name) || pass.length < 10 || pass.length > 256)
        fail('Логин от 2 до 32 символов, пароль от 10 до 256.')
      const old = sql('SELECT * FROM users WHERE name=?').get(name)
      const salt = old?.salt || token(),
        hash = await derive(pass, salt, 64)
      let uid = old?.id
      if (path === '/register') {
        db.exec('BEGIN IMMEDIATE')
        try {
          if (
            ownerExists() &&
            !sql('DELETE FROM invites WHERE code=? AND expires>?').run(String(body.code || ''), Date.now())
              .changes
          )
            fail('Нужно действующее приглашение владельца.')
          if (sql('SELECT id FROM users WHERE name=?').get(name)) fail('Логин уже занят')
          uid = sql('INSERT INTO users(name,salt,hash) VALUES(?,?,?)').run(name, salt, hash).lastInsertRowid
          db.exec('COMMIT')
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
      } else if (!old || !timingSafeEqual(old.hash, hash)) fail('Неверный логин или пароль')
      const sid = token()
      sql('DELETE FROM sessions WHERE expires<=? OR token=?').run(Date.now(), session)
      sql('INSERT INTO sessions VALUES(?,?,?)').run(sid, uid, Date.now() + 30 * 86400000)
      res.setHeader(
        'Set-Cookie',
        'polka=' +
          sid +
          '; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000' +
          (env.SECURE_COOKIE === '1' ? '; Secure' : '')
      )
      return send({})
    }
    if (path === '/movie' && (user || env.PREVIEW === '1')) {
      limit('movie', 20)
      try {
        return send(
          classify(await movie(body)) || {
            status: 'Фильм не найден. Уточни название или вставь ссылку Кинопоиска.'
          }
        )
      } catch {
        fail('Не удалось получить данные фильма. Попробуй ещё раз.', 503)
      }
    }
    if (path === '/covers' && (user || env.PREVIEW === '1')) {
      limit('covers', 25)
      try {
        return send(await covers(body))
      } catch {
        fail('Каталог временно недоступен', 503)
      }
    }
    if (
      path === '/analyze' &&
      (user ||
        (env.PREVIEW === '1' && !body.ai && telegramLink(String(body.source || ''))) ||
        (!ownerExists() && env.PREVIEW === '1' && !envKey))
    ) {
      limit('analyze', 15)
      const progress =
        user && req.headers.accept === 'application/x-ndjson'
          ? (draft) => {
              res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
              res.setHeader('Cache-Control', 'no-store, no-transform')
              res.setHeader('X-Accel-Buffering', 'no')
              res.write(JSON.stringify({ draft }) + '\n')
            }
          : undefined
      return send(await enrich(await analyze(body, user, progress)))
    }
    if (!user) fail('Войди в аккаунт', 401)
    if (path === '/logout') {
      sql('DELETE FROM sessions WHERE token=?').run(session)
      return send({})
    }
    if (path === '/invite' && user.id === 1) {
      const code = token()
      sql('INSERT INTO invites VALUES(?,?)').run(code, Date.now() + 86400000)
      return send({ code })
    }
    if (path === '/share-link') {
      limit('share-link', 30)
      const { token: tok, expires } = createShare(Number(body.id), user.id)
      return send({ path: '/s/' + tok, expires })
    }
    if (path === '/save') {
      saveItem(body, user)
      return send({})
    }
    if (path === '/delete') {
      sql('DELETE FROM items WHERE id=? AND uid=?').run(body.id, user.id)
      return send({})
    }
    fail('Нет доступа', 403)
  } catch (e) {
    res.statusCode = e.status || 500
    send({ error: e.status ? e.message : 'Не удалось выполнить запрос' })
  }
}).listen(port, host, () => console.log('shellF http://' + host + ':' + port))
