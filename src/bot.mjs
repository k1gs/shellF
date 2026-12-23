import { randomBytes } from 'node:crypto'
import { protectKey, restoreKey } from './core/vault.mjs'

function inlineCard(item, url) {
  const title = (item.title || 'Без названия').slice(0, 180)
  const meta = [item.category, item.price].filter(Boolean).join('  ·  ')
  const tags = item.tags?.map((tag) => '#' + tag.replace(/[\s-]+/g, '_')).join('  ')
  const entities = [{ type: 'bold', offset: 0, length: title.length }]
  if (meta) entities.push({ type: 'italic', offset: title.length + 1, length: meta.length })
  const text = [[title, meta].filter(Boolean).join('\n'), item.desc?.trim().slice(0, 2400), tags]
    .filter(Boolean)
    .join('\n\n')
  const reply_markup = {
    inline_keyboard: [[{ text: 'Открыть в shellF  ↗  ·  7 дней', url }]]
  }
  const cover = /^https:\/\//i.test(item.cover) ? item.cover : ''
  const photo = cover || (item.hasShot ? url + '/shot' : '')
  // Inline photos require JPEG. Other cover formats can use a Telegram link preview.
  if (photo && (!cover || /\.jpe?g(?:[?#]|$)/i.test(cover))) {
    return {
      type: 'photo',
      photo_url: photo,
      thumbnail_url: photo,
      caption: text.length > 1024 ? text.slice(0, 1023).replace(/[\uD800-\uDBFF]$/, '') + '…' : text,
      caption_entities: entities,
      reply_markup
    }
  }
  return {
    type: 'article',
    ...(cover ? { thumbnail_url: cover } : {}),
    input_message_content: {
      message_text: text,
      entities,
      link_preview_options: cover
        ? { url: cover, prefer_large_media: true, show_above_text: true }
        : { is_disabled: true }
    },
    reply_markup
  }
}

export function telegramApi(token, signal, request = fetch) {
  return async (method, body = {}) => {
    const timed = AbortSignal.any([signal, AbortSignal.timeout(method === 'getUpdates' ? 35000 : 12000)])
    const res = await request('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: timed,
      redirect: 'error'
    })
    if (!res.ok) throw Error('Telegram HTTP ' + res.status)
    const data = await res.json()
    if (!data.ok) throw Error('Telegram API')
    if (method !== 'getFile') return data.result
    const { file_path: path, file_size: size } = data.result
    if (!/^photos\/[\w.-]+\.jpe?g$/i.test(path) || !size || size > 1048000) throw Error('Photo size')
    const file = await request('https://api.telegram.org/file/bot' + token + '/' + path, {
      signal: timed,
      redirect: 'error'
    })
    if (!file.ok) throw Error('Photo')
    const bytes = Buffer.from(await file.arrayBuffer())
    if (bytes.length !== size || bytes[0] !== 255 || bytes[1] !== 216) throw Error('JPEG')
    return 'data:image/jpeg;base64,' + bytes.toString('base64')
  }
}

const botCategories = [
  'Фильмы и сериалы',
  'Аниме',
  'Игры',
  'Музыка',
  'Книги',
  'Манга',
  'Товары',
  'Софт',
  'Полезное',
  'Ссылки'
]
const draftMarkup = {
  inline_keyboard: [
    [
      { text: 'Сохранить', callback_data: 'save' },
      { text: 'Коллекция', callback_data: 'cat' },
      { text: 'Отмена', callback_data: 'cancel' }
    ]
  ]
}
const categoryMarkup = {
  inline_keyboard: [
    ...Array.from({ length: Math.ceil(botCategories.length / 2) }, (_, i) =>
      botCategories.slice(i * 2, i * 2 + 2).map((label, j) => ({
        text: label,
        callback_data: 'cat:' + (i * 2 + j)
      }))
    ),
    [{ text: '← Назад', callback_data: 'cat:back' }]
  ]
}

const browseMenuMarkup = {
  inline_keyboard: [
    [
      { text: 'Последние', callback_data: 'browse:recent' },
      { text: '🔍 Поиск (inline)', switch_inline_query_current_chat: '' }
    ],
    ...Array.from({ length: Math.ceil(botCategories.length / 2) }, (_, i) =>
      botCategories.slice(i * 2, i * 2 + 2).map((label, j) => ({
        text: label,
        callback_data: 'browse:cat:' + (i * 2 + j)
      }))
    )
  ]
}
const browseBackMarkup = {
  inline_keyboard: [
    [
      { text: '← Коллекции', callback_data: 'browse:menu' },
      { text: '🔍 Поиск (inline)', switch_inline_query_current_chat: '' }
    ]
  ]
}
function formatHits(hits, emptyText) {
  if (!hits.length) return emptyText
  return hits
    .map((it) =>
      [
        '• ' + it.title + ' (' + [it.category, it.state].filter(Boolean).join(' · ') + ')',
        it.price && '  Цена: ' + it.price,
        it.note && '  Заметка: ' + it.note.slice(0, 120),
        (it.productUrl || it.url) && '  ' + (it.productUrl || it.url)
      ]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n\n')
    .slice(0, 3500)
}

export function botSession({
  call,
  owner,
  pair,
  processCard,
  save,
  search,
  share,
  active,
  albumDelay = 1800
}) {
  const albums = new Map()
  const processed = new Set()
  let queue = Promise.resolve()
  function collect(m) {
    const key = m.media_group_id
    if (processed.has(key)) return
    const group = albums.get(key) || { items: new Map() }
    albums.set(key, group)
    group.items.set(m.message_id, m)
    clearTimeout(group.timer)
    group.timer = setTimeout(() => {
      albums.delete(key)
      processed.add(key)
      if (processed.size > 256) processed.delete(processed.values().next().value)
      const items = [...group.items.values()].sort((a, b) => a.message_id - b.message_id)
      const main = items.find((x) => x.caption?.trim()) || items[0]
      const caption = [...new Set(items.map((x) => x.caption?.trim()).filter(Boolean))].join('\n\n')
      const photo = main.photo || items.find((x) => x.photo)?.photo
      // Serialize album analysis even when several albums arrive together.
      queue = queue
        .then(() => handle({ message: { ...main, caption, photo, media_group_id: undefined } }))
        .catch(() => console.warn('Telegram album delivery failed'))
    }, albumDelay)
  }
  const drafts = new Map()
  const send = (chat_id, text, extra = {}) => call('sendMessage', { chat_id, text, ...extra })
  const summary = (d) =>
    [
      d.title,
      d.category,
      d.price && 'Цена на скриншоте · ' + d.price,
      d.desc,
      d.tags?.map((t) => '#' + t).join(' '),
      d.note && 'Заметка · ' + d.note,
      d.status
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 3500)
  return handle
  async function handle(update) {
    const iq = update.inline_query
    if (iq) {
      if (!active()) return
      const allowed = owner() && iq.from?.id === owner()
      const hits = allowed && search ? search(iq.query || '', 20) : []
      const results = hits.map((it, idx) => {
        const link = share?.(it.id, true)?.url
        if (!link) return null
        return {
          id: String(it.id ?? idx),
          title: ((it.hasShot && !it.cover ? '📷 Скриншот · ' : '') + (it.title || 'Без названия')).slice(
            0,
            120
          ),
          description: [it.category, it.price, it.desc || it.note].filter(Boolean).join(' · ').slice(0, 180),
          ...inlineCard(it, link)
        }
      })
      return call('answerInlineQuery', {
        inline_query_id: iq.id,
        results: results.filter(Boolean),
        ...(hits.length && !results.some(Boolean)
          ? { button: { text: 'Настроить ссылки shellF', start_parameter: 'links' } }
          : {}),
        cache_time: 0,
        is_personal: true
      })
    }
    const cb = update.callback_query,
      m = cb?.message || update.message
    const chat = m?.chat?.id
    if (!active() || m?.chat?.type !== 'private' || !chat || chat !== (cb?.from || m.from)?.id) return
    const text = (m.text || m.caption || '').trim()
    if (!owner()) {
      if (!cb && /^\/start [a-f0-9]{32}$/.test(text) && pair(text.slice(7), chat))
        await send(chat, 'Связь с shellF установлена. Перешли пост, ссылку или фото.')
      return
    }
    if (chat !== owner()) return
    if (!cb && m.via_bot) return
    if (!cb && m.media_group_id) return collect(m)
    if (text === '/start links')
      return send(
        chat,
        'Открой shellF под владельцем по публичному HTTPS-адресу или задай PUBLIC_URL на сервере и перезапусти его. Затем повтори поиск.'
      )
    if (text.startsWith('/start ')) return send(chat, 'Аккаунт уже привязан. /help')
    for (const [id, d] of drafts) if (d.expires < Date.now()) drafts.delete(id)
    if (cb) {
      if (cb.data?.startsWith('share:')) {
        await call('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {})
        if (!active() || !share) return
        try {
          const res = share(Number(cb.data.slice(6)))
          return send(
            chat,
            res.url.startsWith('http')
              ? 'Временная ссылка на 7 дней (без личной заметки):\n' + res.url
              : 'Открой сайт по HTTPS или задай PUBLIC_URL на сервере.'
          )
        } catch {
          return send(chat, 'Карточка не найдена или удалена.')
        }
      }
      if (cb.data?.startsWith('browse:')) {
        await call('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {})
        if (!active()) return
        if (cb.data === 'browse:menu') {
          return call('editMessageText', {
            chat_id: chat,
            message_id: m.message_id,
            text: 'Полка shellF · выбери коллекцию или используй inline-поиск:',
            reply_markup: browseMenuMarkup
          })
        }
        if (cb.data === 'browse:recent') {
          const hits = search ? search('', 8) : []
          return call('editMessageText', {
            chat_id: chat,
            message_id: m.message_id,
            text: 'Последние записи\n\n' + formatHits(hits, 'На полке пока пусто.'),
            reply_markup: browseBackMarkup
          })
        }
        if (/^browse:cat:\d+$/.test(cb.data)) {
          const cat = botCategories[Number(cb.data.slice(11))]
          if (!cat) return
          const hits = search ? search('cat:' + cat, 8) : []
          return call('editMessageText', {
            chat_id: chat,
            message_id: m.message_id,
            text: cat + '\n\n' + formatHits(hits, 'В коллекции «' + cat + '» пока пусто.'),
            reply_markup: browseBackMarkup
          })
        }
        return
      }
      const draft = drafts.get(m.message_id)
      await call('answerCallbackQuery', {
        callback_query_id: cb.id,
        text: draft ? '' : 'Черновик уже закрыт или устарел'
      }).catch(() => {})
      if (!active() || !draft) return
      const draftText = () => summary(draft) + '\n\nОтветь заметкой или исправлением. /help'
      if (cb.data === 'cat') {
        return call('editMessageText', {
          chat_id: chat,
          message_id: m.message_id,
          text: draftText(),
          reply_markup: categoryMarkup
        })
      }
      if (cb.data === 'cat:back') {
        return call('editMessageText', {
          chat_id: chat,
          message_id: m.message_id,
          text: draftText(),
          reply_markup: draftMarkup
        })
      }
      if (/^cat:\d+$/.test(cb.data)) {
        const picked = botCategories[Number(cb.data.slice(4))]
        if (!picked) return
        draft.category = picked
        return call('editMessageText', {
          chat_id: chat,
          message_id: m.message_id,
          text: draftText(),
          reply_markup: draftMarkup
        })
      }
      if (!['save', 'cancel'].includes(cb.data)) return
      let savedId
      if (cb.data === 'save') {
        try {
          savedId = save(draft)
        } catch (err) {
          console.warn('Telegram bot save failed:', err?.message || err)
          return send(chat, 'Не удалось сохранить: ' + (err?.message || 'ошибка сервера'))
        }
      }
      drafts.delete(m.message_id)
      return call('editMessageText', {
        chat_id: chat,
        message_id: m.message_id,
        text: cb.data === 'save' ? 'Сохранено в shellF\n' + summary(draft) : 'Добавление отменено',
        reply_markup: {
          inline_keyboard:
            cb.data === 'save' && savedId && share
              ? [[{ text: '🔗 Поделиться ссылкой', callback_data: 'share:' + savedId }]]
              : []
        }
      })
    }
    if (text === '/start' || text === '/help')
      return send(
        chat,
        'Перешли текст, ссылку или фото — соберу черновик. Ответь на карточку заметкой или правкой «Название: …», «Описание: …», «Цена: …», «Коллекция: …».\n\nБыстрый доступ к полке: /shelf, /recent, /find запрос или в любом чате напиши @имя_бота и слова из карточки. Выбери результат, чтобы отправить ссылку на 7 дней. Получатель увидит карточку и скриншот, личная заметка останется у тебя.',
        { reply_markup: browseMenuMarkup }
      )
    if (text === '/shelf')
      return send(chat, 'Полка shellF · выбери коллекцию или используй inline-поиск:', {
        reply_markup: browseMenuMarkup
      })
    if (text === '/recent') {
      const hits = search ? search('', 8) : []
      return send(chat, 'Последние записи\n\n' + formatHits(hits, 'На полке пока пусто.'), {
        reply_markup: browseBackMarkup
      })
    }
    const shareMatch = text.match(/^\/share(?:\s+([\s\S]+))?$/i)
    if (shareMatch && !m.forward_origin) {
      const q = (shareMatch[1] || '').trim()
      if (!q) return send(chat, 'Напиши название или #тег после команды, например: /share дюна')
      const hits = search ? search(q, 5) : []
      if (!hits.length) return send(chat, 'Ничего не нашлось по запросу «' + q.slice(0, 80) + '».')
      if (hits.length === 1 && share) {
        const res = share(hits[0].id)
        return send(
          chat,
          hits[0].title +
            '\n' +
            (res.url.startsWith('http')
              ? 'Временная ссылка на 7 дней (без личной заметки):\n' + res.url
              : 'Открой сайт по HTTPS или задай PUBLIC_URL на сервере.')
        )
      }
      return send(chat, 'Выбери карточку для временной ссылки (7 дней):', {
        reply_markup: {
          inline_keyboard: hits.map((it) => [
            { text: (it.title + ' · ' + it.category).slice(0, 60), callback_data: 'share:' + it.id }
          ])
        }
      })
    }
    const findMatch = text.match(/^\/(?:find|search)(?:\s+([\s\S]+))?$/i)
    if (findMatch && !m.forward_origin) {
      const q = (findMatch[1] || '').trim()
      if (!q) return send(chat, 'Напиши запрос после команды, например: /find дюна или /find #халява')
      const hits = search ? search(q, 5) : []
      return send(chat, formatHits(hits, 'Ничего не нашлось по запросу «' + q.slice(0, 80) + '».'))
    }
    if (/sk-or-[\w.-]{12,}|AIza[\w-]{20,}|AQ\.[\w.-]{20,}|\d{6,}:[\w-]{30,}/.test(text))
      return send(chat, 'Похоже на ключ. Не пересылай секреты боту.')
    if (m.reply_to_message && text && !m.forward_origin) {
      const d = drafts.get(m.reply_to_message.message_id)
      if (!d) return send(chat, 'Ответь на активный черновик.')
      const edit = text.match(/^(название|описание|цена|коллекция)\s*:\s*(.+)$/is)
      if (edit) {
        const field = edit[1].toLowerCase()
        if (field === 'коллекция') {
          const val = edit[2].trim().toLowerCase()
          const matched = botCategories.find(
            (c) => c.toLowerCase() === val || c.toLowerCase().startsWith(val)
          )
          if (!matched) return send(chat, 'Выбери коллекцию: ' + botCategories.join(', '))
          d.category = matched
        } else {
          const key = { название: 'title', описание: 'desc', цена: 'price' }[field]
          d[key] = edit[2].trim().slice(0, key === 'price' ? 40 : key === 'title' ? 180 : 1300)
          if (key === 'price') d.category = 'Товары'
        }
      } else d.note = text.slice(0, 1000)
      return send(chat, 'Обновлено\n' + summary(d))
    }
    if (!text && !m.photo) return send(chat, 'Пришли текст, ссылку или изображение как фото.')
    if (drafts.size >= 20) return send(chat, 'Сохрани или отмени один из 20 черновиков.')
    try {
      const photo = m.photo?.filter((x) => x.file_size && x.file_size <= 1048000).at(-1)
      if (m.photo && !photo && !text) return send(chat, 'Пришли фото меньшего размера.')
      const shot = photo
        ? await call('getFile', { file_id: photo.file_id }).catch((error) => {
            if (!text) throw error
          })
        : undefined
      if (!active()) return
      const origin = m.forward_origin
      const link =
        origin?.type === 'channel' && origin.chat?.username
          ? 'https://t.me/' + origin.chat.username + '/' + origin.message_id
          : ''
      const card = await processCard(text, shot)
      if (!active()) return
      const d = {
        ...card,
        id: undefined,
        title: card.title || text.slice(0, 120) || 'Скриншот',
        category: card.category || 'Ссылки',
        source: text,
        url: card.url || link,
        postText: origin ? text : card.postText,
        shot,
        cover: card.preview,
        state: 'Входящие',
        expires: Date.now() + 1800000
      }
      const reply = await send(chat, summary(d) + '\n\nОтветь заметкой или исправлением. /help', {
        reply_markup: draftMarkup
      })
      drafts.set(reply.message_id, d)
    } catch {
      if (active()) await send(chat, 'Не удалось разобрать. Попробуй ещё раз или отправь текст.')
    }
  }
}

export function createBot({ db, dir, processCard, save, search, share, fail, api = telegramApi }) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS telegram_bot(id INTEGER PRIMARY KEY, sealed BLOB NOT NULL, name TEXT, chat INTEGER, offset INTEGER DEFAULT 0)'
  )
  const sql = (s) => db.prepare(s)
  let config = sql('SELECT * FROM telegram_bot WHERE id=1').get()
  let controller,
    pin,
    issue = '',
    version = 0
  const state = () => ({ name: config?.name, linked: !!config?.chat, issue })
  function start(token) {
    controller?.abort()
    controller = new AbortController()
    const signal = controller.signal,
      call = api(token, signal),
      active = () => !signal.aborted
    const handle = botSession({
      call,
      active,
      save,
      search,
      share,
      processCard,
      owner: () => config?.chat,
      pair: (code, id) => {
        if (!pin || pin.expires < Date.now() || pin.code !== code) return false
        sql('UPDATE telegram_bot SET chat=? WHERE id=1').run(id)
        config.chat = id
        pin = null
        return true
      }
    })
    async function poll() {
      while (active()) {
        try {
          const updates = await call('getUpdates', {
            offset: config.offset,
            timeout: 25,
            limit: 5,
            allowed_updates: ['message', 'callback_query', 'inline_query']
          })
          if (!active()) return
          issue = ''
          for (const u of updates) {
            if (!active()) return
            config.offset = u.update_id + 1
            sql('UPDATE telegram_bot SET offset=? WHERE id=1').run(config.offset)
            await handle(u)
          }
        } catch {
          if (!active()) return
          issue = 'Ошибка Telegram. Проверь токен и убедись, что запущен один экземпляр бота.'
          await new Promise((resolve) => setTimeout(resolve, 5000))
        }
      }
    }
    void call('setMyCommands', {
      commands: [
        { command: 'shelf', description: 'Открыть полку и коллекции' },
        { command: 'recent', description: 'Последние сохранённые карточки' },
        { command: 'find', description: 'Поиск по полке' },
        { command: 'share', description: 'Создать временную ссылку на карточку' },
        { command: 'help', description: 'Справка' }
      ]
    }).catch(() => {})
    void poll()
  }
  if (config)
    try {
      start(restoreKey(config.sealed, dir))
    } catch {
      issue = 'Не удалось прочитать токен. Подключи заново.'
    }
  async function configure({ action, token }) {
    if (action === 'remove') {
      version++
      controller?.abort()
      pin = config = null
      issue = ''
      sql('DELETE FROM telegram_bot').run()
      return state()
    }
    if (action === 'set') {
      if (typeof token !== 'string' || !/^\d{5,16}:[\w-]{30,100}$/.test(token)) fail('Проверь формат токена')
      const run = ++version,
        call = api(token, new AbortController().signal)
      let me, hook
      try {
        me = await call('getMe')
        hook = await call('getWebhookInfo')
      } catch {
        fail('Telegram не подтвердил токен')
      }
      if (run !== version || !me?.is_bot) fail('Подключение отменено')
      if (hook.url) fail('Бот уже использует webhook. Создай отдельного бота для shellF.')
      sql('INSERT OR REPLACE INTO telegram_bot(id,sealed,name) VALUES(1,?,?)').run(
        protectKey(token, dir),
        me.username
      )
      config = { name: me.username, offset: 0 }
      issue = ''
      start(token)
    }
    if (!config || config.chat || !['set', 'pair'].includes(action)) fail('Проверь подключение')
    pin = { code: randomBytes(16).toString('hex'), expires: Date.now() + 600000 }
    return { ...state(), link: 'https://t.me/' + config.name + '?start=' + pin.code }
  }
  return { state, configure }
}
