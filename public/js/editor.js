function edit(it = {}) {
  const ai = !!data.ai && !demo
  const options = (list, val) =>
    list.map((s) => '<option ' + (val === s ? 'selected' : '') + '>' + s + '</option>').join('')
  const link = /^https?:\/\//i.test(it.url)
    ? '<a target="_blank" rel="noopener noreferrer" href="' + esc(it.url) + '">Открыть источник ↗</a>'
    : ''
  modal(`<h2>${it.id ? 'Редактирование' : 'Добавить на полку'}</h2>
 <form id="editor">
 <div class="capture">${btn('attach', 'image-plus', 'Скриншот', 'soft')}<input hidden id="file" type="file" accept="image/jpeg,image/png,image/webp"><small>Файл или Ctrl + V</small></div>
 <div class="shotPreview"></div>
 <label>Пост, ссылка или название<textarea name="source" rows="3" placeholder="Кинопоиск, Telegram, GitHub или текст…">${esc(it.source || it.url)}</textarea></label>
 <div class="actions">${btn('parse', 'sparkles', ai ? 'Разобрать с ИИ' : 'Разобрать', 'soft')}${link}</div>
 <small id="status">${demo ? 'Демо · изменения останутся в этом браузере' : ai ? 'Ctrl + V отправит картинку в OpenRouter. Кнопка отправит и текст источника.' : 'Без ключа нажми «Разобрать» для локального чтения текста.'}</small>
 <div id="shop" hidden><label>Есть ссылка на товар?<input name="productUrl" value="${esc(it.productUrl)}" inputmode="url" placeholder="Вставь ссылку из магазина · необязательно"></label></div>
 <div id="postDetails"></div>
 <label>Название<input name="title" maxlength="180" value="${esc(it.title)}" placeholder="Название находки"></label>
 <div class="split"><label>Коллекция<select name="category">${options(categories, it.category || (page >= 4 && page < 14 ? menu[page] : 'Полезное'))}</select></label>
 <label>Статус<select name="state">${options(states, it.state || (page === 1 ? states[3] : states[0]))}</select></label></div>
 <label id="priceLabel" hidden>Цена на скриншоте<input name="price" maxlength="40" placeholder="Сумма и валюта" value="${esc(it.price)}"></label>
 <div class="coverBar">${btn('movie', 'clapperboard', 'Найти фильм', 'soft')}${btn('covers', 'image', 'Найти обложку', 'soft')}<small id="coverStatus"></small></div>
 <div id="choices"></div>
 <label>Краткое описание<textarea name="desc" rows="3" placeholder="Чем это полезно?">${esc(it.desc)}</textarea></label>
 <label>Теги<input name="tags" maxlength="420" placeholder="#домены #халява" value="${esc((it.tags || []).map((t) => '#' + t).join(' '))}"></label>
 <label>Моя заметка<textarea name="note" rows="2" placeholder="Например, поставить на Orange Pi для бэкапов">${esc(it.note)}</textarea></label>
 <div class="actions"><button class="primary">Сохранить</button>${it.id ? btn('item:' + it.id, 'undo-2', 'Отмена') : ''}${!it.id ? btn('quick', 'inbox', 'Во входящие') : ''}${it.id ? btn('delete', 'trash-2', 'Удалить') : ''}</div></form>`)
  const form = $('#editor'),
    f = form.elements,
    parse = $('[data-a=parse]')
  const shot = (form.shot = shotEditor(form, it))
  const quick = form.querySelector('[data-a=quick]')
  if (quick)
    quick.onclick = () => {
      f.state.value = states[3]
      form.requestSubmit()
    }
  let catalogInfo = null,
    categoryEdited = false
  f.category.addEventListener('change', () => {
    categoryEdited = true
  })
  let film = null
  let parsed = '',
    cover = it.cover || '',
    provider = it.provider || '',
    revision = 0
  let originalPost = it.postText || '',
    repository = it.repository || '',
    postUrl = it.url || ''
  const details = $('#postDetails')
  function showPost() {
    const anchor = (url, label) =>
      '<a target="_blank" rel="noopener noreferrer" href="' + esc(url) + '">' + label + ' ↗</a>'
    details.innerHTML =
      (/^https:\/\/t\.me\//i.test(postUrl) && postUrl !== it.url ? anchor(postUrl, 'Telegram') : '') +
      (/^https:\/\/github\.com\//i.test(repository) ? anchor(repository, 'GitHub') : '') +
      (originalPost
        ? '<details><summary>Исходный пост</summary><p>' + esc(originalPost) + '</p></details>'
        : '')
  }
  showPost()
  f.source.addEventListener('input', () => {
    if (postUrl && postUrl.includes('t.me/')) {
      originalPost = repository = postUrl = ''
      showPost()
      if (provider === 'Telegram') {
        cover = provider = ''
        display([])
      }
    }
  })
  const choices = $('#choices'),
    caption = $('#coverStatus')
  function display(list) {
    choices.replaceChildren()
    caption.textContent = provider
    for (const entry of list) {
      const b = document.createElement('button')
      b.type = 'button'
      b.title = entry.name
      b.className = entry.src === cover ? 'selected' : ''
      b.innerHTML = picture(entry.src, entry.name) + '<span>' + esc(entry.name) + '</span>'
      b.onclick = () => {
        revision++
        autoCover = ''
        cover = entry.src
        provider = entry.provider
        display(list)
      }
      choices.append(b)
    }
    if (cover) {
      const b = document.createElement('button')
      b.type = 'button'
      b.title = 'Убрать обложку'
      b.textContent = 'Убрать'
      b.onclick = () => {
        revision++
        autoCover = ''
        cover = provider = ''
        display(list)
      }
      choices.append(b)
    }
  }
  if (cover) display([{ name: it.title, src: cover, provider }])
  let suggested = '',
    tagsEdited = false
  f.tags.addEventListener('input', () => {
    tagsEdited = true
  })
  function suggestTags(card) {
    if (tagsEdited || (it.id && it.tags?.length) || !card.tags) return
    suggested = f.tags.value = card.tags.map((t) => '#' + t).join(' ')
  }
  const fillMovie = (match) => {
    suggestTags(match)
    const source = f.source.value.trim()
    f.category.value = categories[0]
    showShop()
    film = match
    parsed = source
    f.title.value = match.title
    if (match.desc) f.desc.value = match.desc
    if (match.preview && (!cover || provider === 'Википедия')) {
      cover = match.preview
      provider = 'Википедия'
      display([{ src: cover, name: match.title, provider }])
    }
  }
  const findMovie = async (byURL) => {
    const title = f.title.value.trim() || f.source.value.trim()
    const source = f.source.value.trim()
    if (!byURL && (!title || filmURL(title))) return toast('Введи название фильма')
    const run = ++revision
    const status = form.querySelector('#status')
    status.textContent = 'Ищу фильм и постер…'
    f.category.value = categories[0]
    try {
      const match = await api('movie', byURL ? { source } : { title })
      if (!form.isConnected || !box.open || run !== revision) return
      status.textContent = match.status
      if (!match.title) return
      fillMovie(match)
      void rememberPoster(match)
    } catch (e) {
      status.textContent = e.message
    }
  }
  form.querySelector('[data-a=movie]').onclick = () => findMovie(false)
  form.autoFilm = () => {
    if (!it.id && filmURL(f.source.value) && !f.title.value.trim()) findMovie(true)
  }
  f.source.addEventListener('paste', () => setTimeout(form.autoFilm, 0))
  const shop = form.querySelector('#shop')
  const productLink = (text) => text.match(/https?:\/\/[^\s<>"，。！？【】]+/i)?.[0] || ''
  const showShop = () => {
    form.querySelector('[data-a=movie]').classList.toggle('irrelevant', f.category.value !== categories[0])
    form.querySelector('#priceLabel').hidden = f.category.value !== 'Товары'
    shop.hidden = !(
      f.productUrl.value ||
      (f.category.value === 'Товары' && !/^https?:\/\/\S+$/i.test(f.source.value.trim()))
    )
  }
  f.productUrl.addEventListener('input', () => {
    const url = productLink(f.productUrl.value)
    if (url) f.productUrl.value = url
  })
  f.category.addEventListener('change', showShop)
  f.source.addEventListener('input', showShop)
  showShop()
  const checkImage = (entry) =>
    new Promise((resolve) => {
      const img = new Image()
      const finish = (ok) => {
        clearTimeout(timer)
        img.onload = img.onerror = null
        resolve(ok)
      }
      const timer = setTimeout(() => finish(false), 5500)
      img.referrerPolicy = 'no-referrer'
      img.onload = () => finish(img.naturalWidth > 32 && img.naturalHeight > 32)
      img.onerror = () => finish(false)
      img.src = entry.src
    })
  let autoCover = '',
    pendingCover = null
  function trackCover(task) {
    pendingCover = task
    task.finally(() => {
      if (pendingCover === task) pendingCover = null
    })
  }
  const lookup = async (automatic = false, query = '') => {
    const title = query || f.title.value.trim() || f.source.value.trim().split('\n')[0],
      source = f.source.value,
      category = f.category.value
    if (!title) return (caption.textContent = 'Укажи название')
    const run = ++revision
    caption.textContent = 'Поиск…'
    try {
      const list = await api('covers', { title, source: repository || source, category })
      if (run !== revision || !form.isConnected) return
      if (!list.length) {
        caption.textContent = 'Совпадений нет'
        return
      }
      const key = (s) =>
        s
          .normalize('NFKC')
          .toLowerCase()
          .replace(/[^\p{L}\d]+/gu, ' ')
          .trim()
      for (const entry of list) {
        if (
          (['Википедия', 'Open Library', 'Apple Music', 'Steam'].includes(entry.provider) ||
            (entry.provider === 'Brave Images' && category !== 'Товары')) &&
          !source.includes('store.steampowered.com/app/')
        ) {
          entry.manual =
            key(entry.name) !== key(title) && !entry.name.split(' — ').some((t) => key(t) === key(title))
        }
      }
      list.sort((a, b) => Number(!!a.manual) - Number(!!b.manual))
      const replaceSteam =
        category === 'Игры' && provider === 'Steam' && cover && !list.some((e) => e.src === cover)
      if (!cover || replaceSteam) {
        caption.textContent = 'Проверяю фото…'
        const checks = list.map(checkImage)
        for (const check of checks) {
          const ok = await check
          if (run !== revision || !form.isConnected || !box.open) return
          if (ok) break
          list.shift()
        }
        if (!list.length) {
          caption.textContent = 'Не удалось загрузить фото'
          return
        }
      }
      if (
        category === 'Игры' &&
        list[0].provider === 'Steam' &&
        source.includes('store.steampowered.com/app/') &&
        (!f.title.value || f.title.value === source)
      )
        f.title.value = list[0].name
      if (!cover && list[0].manual) {
        display(list)
        caption.textContent = 'Нет точного совпадения · выбери обложку'
        return
      }
      if (!cover || replaceSteam) {
        cover = list[0].src
        provider = list[0].provider
        if (automatic === true) autoCover = cover
      } else if (!list.some((e) => e.src === cover)) list.unshift({ name: 'Текущая', src: cover, provider })
      display(list)
    } catch (e) {
      if (run === revision) caption.textContent = 'Обложка недоступна. Можно оставить скриншот.'
    }
  }
  $('[data-a=covers]').onclick = () => trackCover(lookup())
  if (it.id && it.category === 'Игры' && it.provider === 'Steam' && /\/apps\/\d+\/header\.jpg$/.test(cover))
    void lookup()
  for (const el of [f.title, f.category, f.source])
    el.addEventListener('input', () => {
      film = null
      catalogInfo = null
      revision++
      caption.textContent = provider
    })

  const feedback = form.querySelector('#status'),
    hint = feedback.textContent
  const generated = {}
  function completeCard(v) {
    showShop()
    feedback.textContent = [
      v.status,
      v.reason && v.title && v.category === f.category.value ? v.category + ' · ' + v.reason : '',
      v.meta
    ]
      .filter(Boolean)
      .join(' · ')
    if (!v.title || f.title.value !== v.title || v.category !== f.category.value) return
    if (v.preview && cover === v.preview && autoCover === cover) return
    if (autoCover && cover === autoCover) {
      cover = provider = autoCover = ''
      display([])
    }
    if (v.catalog || v.meta) catalogInfo = v
    if (cover && cover !== autoCover) return
    if (v.preview) {
      const run = ++revision
      caption.textContent = 'Проверяю обложку…'
      trackCover(
        checkImage({ src: v.preview }).then((ok) => {
          if (run !== revision || !box.open || !form.isConnected) return
          if (ok) {
            autoCover = cover = v.preview
            provider = v.provider || 'Источник'
            display([{ name: v.title, src: cover, provider }])
          } else if (v.provider === 'Steam' || repository) return lookup(true)
          else caption.textContent = 'Картинка источника недоступна'
        })
      )
      return
    }
    if (
      v.category === 'Товары' ||
      v.category === 'Игры' ||
      repository ||
      (v.category === 'Софт' && v.url?.includes('github.com/'))
    ) {
      trackCover(lookup(true, v.coverQuery))
    } else if (['Музыка', 'Книги'].includes(v.category) && !/^https?:/i.test(v.title)) {
      trackCover(lookup(true))
    }
  }
  form.resetShot = () => {
    if (!tagsEdited && suggested) f.tags.value = suggested = ''
    revision++
    catalogInfo = null
    if (autoCover && cover === autoCover) {
      autoCover = cover = provider = ''
      display([])
    }
    feedback.textContent = hint
    parse.disabled = false
    for (const name of ['title', 'desc', 'category', 'price']) {
      if (generated[name] === f[name].value) f[name].value = name === 'category' ? initialCategory : ''
      delete generated[name]
    }
    showShop()
  }
  const initialCategory = f.category.value
  form.autoShot = async () => {
    if (!ai) {
      feedback.textContent =
        'Для авторазбора подключи OpenRouter в настройках. «Разобрать» прочитает текст локально.'
      return
    }
    const run = shot.version(),
      active = () => form.isConnected && box.open && run === shot.version()
    const source = f.source.value,
      category = f.category.value
    const fillCategory = !it.id && !f.title.value && !f.desc.value
    parse.disabled = true
    feedback.textContent = 'OpenRouter разбирает скриншот…'
    try {
      const v = await api('analyze', { ai: true, shot: shot.change() })
      if (!active()) return
      feedback.textContent = v.status
      if (source !== f.source.value || filmURL(source) || film) return
      for (const name of ['title', 'desc', 'price']) {
        if (!f[name].value && v[name]) generated[name] = f[name].value = v[name]
      }
      suggestTags(v)
      if (!categoryEdited && fillCategory && category === f.category.value && categories.includes(v.category))
        generated.category = f.category.value = v.category
      showShop()
      if (generated.title) completeCard(v)
      if (v.category === categories[0] && v.title)
        caption.textContent = 'Для поиска постера нажми «Найти фильм»'
    } catch (e) {
      if (active()) feedback.textContent = e.message
    } finally {
      if (active()) parse.disabled = false
    }
  }
  parse.onclick = async () => {
    const source = f.source.value.trim()
    if (form.classList.contains('loadingShot')) return toast('Идёт подготовка изображения')
    const version = shot.version()
    if (filmURL(source)) return findMovie(true)
    if (!source && !shot.current() && f.title.value.trim() && f.category.value === categories[0])
      return findMovie(false)
    const byTitle = !source && !shot.current() && f.title.value.trim()
    if (byTitle && !['Аниме', 'Манга'].includes(f.category.value))
      return toast('Добавь скриншот, ссылку или текст')
    if (!source && !shot.current() && !byTitle) return toast('Добавь скриншот, ссылку или текст')
    if (source && f.category.value === categories[0] && !source.includes('://') && source.length < 100 && !ai)
      return findMovie(false)
    if (shot.current() && !ai && !source) {
      const status = form.querySelector('#status')
      parse.disabled = true
      status.textContent = 'Читаю текст на устройстве…'
      try {
        const match = await similarPoster(shot.current()).catch(() => null)
        if (version !== shot.version() || !box.open || !form.isConnected) return
        if (match) {
          fillMovie(match)
          status.textContent = 'Совпадение с недавним постером · ' + match.status
          return
        }
        const result = await readShot(shot.current())
        if (version !== shot.version() || !box.open || !form.isConnected) return
        if (result.category === 'Товары') {
          if (!categoryEdited) f.category.value = 'Товары'
          if (!f.price.value) f.price.value = result.price
          if (!f.title.value.trim()) f.title.value = result.title
          if (!f.desc.value.trim()) f.desc.value = result.text
          showShop()
          status.textContent = result.inferred
            ? 'Цена распознана приблизительно. Проверь валюту и сумму.'
            : 'Товар · проверь название и цену со скриншота.'
          return
        }
        if (!f.title.value.trim()) f.title.value = result.title
        if (!f.desc.value.trim() && result.text !== result.title && result.text.length < 160)
          f.desc.value = result.text
        status.textContent = result.title
          ? 'Проверь распознанное название. Для постера нажми «Найти фильм».'
          : 'Не удалось уверенно прочитать название. Введи его ниже и нажми «Найти фильм» или подключи OpenRouter.'
      } catch {
        status.textContent = 'Не удалось запустить распознавание. Введи название для поиска фильма.'
      } finally {
        parse.disabled = false
      }
      return
    }
    const before = {
      price: f.price.value,
      title: f.title.value,
      desc: f.desc.value,
      category: f.category.value
    }
    parse.disabled = true
    let hasDraft = false
    const current = () =>
      form.isConnected && box.open && version === shot.version() && source === f.source.value.trim()
    const applyDraft = (v) => {
      if (!current()) return
      hasDraft = true
      originalPost = v.postText || ''
      postUrl = v.url
      repository = v.repository || ''
      showPost()
      for (const name of ['title', 'desc', 'category', 'price']) {
        if (!v[name] || before[name] !== f[name].value || before[name] || name === 'category') continue
        before[name] = f[name].value = v[name]
      }
      if (!categoryEdited && before.category === f.category.value && categories.includes(v.category))
        before.category = f.category.value = v.category
      suggestTags(v)
      completeCard(v)
    }
    feedback.textContent = 'Читаю источник…'
    const started = Date.now()
    const timer = setInterval(() => {
      if (!current()) return
      const seconds = Math.floor((Date.now() - started) / 1000)
      feedback.textContent =
        (hasDraft ? 'Пост загружен · жду ИИ. Можно сохранить сейчас.' : 'Идёт разбор…') +
        ' · ' +
        seconds +
        ' с'
    }, 1000)
    try {
      const local = () => ({
        title: source.match(/github\.com\/[^/\s]+\/([\w.-]+)/i)?.[1] || source.slice(0, 65),
        desc: source.slice(0, 550),
        status: 'Локальный фрагмент · без ИИ'
      })
      const isTelegram = /(?:^|[\s(<])(?:https?:\/\/)?(?:t\.me|telegram\.me)\//i.test(source)
      const v =
        byTitle && !demo
          ? await api('analyze', { catalogTitle: byTitle, category: before.category })
          : demo && !isTelegram && (!data.setup || data.ai)
            ? local()
            : await api(
                'analyze',
                {
                  source,
                  ai,
                  shot: ai ? shot.change() : undefined,
                  shotId: ai && shot.current() && shot.change() === undefined ? it.id : undefined
                },
                isTelegram && ai ? applyDraft : undefined
              ).catch((e) => {
                if (demo && !isTelegram) return local()
                throw e
              })
      if (!form.isConnected || !box.open || version !== shot.version() || source !== f.source.value.trim())
        return
      if (byTitle && (f.title.value !== before.title || f.category.value !== before.category)) return
      if (isTelegram) {
        if (!v.url) {
          $('#status').textContent = v.status
          return
        }
        originalPost = v.postText || ''
        repository = v.repository || ''
        postUrl = v.url
        showPost()
      }
      parsed = source
      for (const name of ['title', 'desc', 'price']) {
        if (v[name] && before[name] === f[name].value) f[name].value = v[name]
      }
      if (!categoryEdited && before.category === f.category.value && categories.includes(v.category))
        f.category.value = v.category
      suggestTags(v)
      completeCard(v)
      if (shot.current() && ai && v.category === categories[0] && v.title && !film)
        caption.textContent = 'Для поиска постера нажми «Найти фильм»'
    } catch (e) {
      if (current())
        feedback.textContent =
          (hasDraft ? 'Пост загружен, можно сохранить. ' : '') +
          (e.name === 'TimeoutError' ? 'Время ожидания истекло. Повтори разбор.' : e.message)
    } finally {
      clearInterval(timer)
      if (form.isConnected && version === shot.version()) {
        if (!current()) feedback.textContent = 'Источник изменился. Нажми «Разобрать» ещё раз.'
        parse.disabled = false
      }
    }
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    if (form.classList.contains('loadingShot')) return toast('Идёт подготовка изображения')
    if (filmURL(f.source.value) && !film && !it.id && !f.title.value.trim() && f.state.value !== states[3])
      return toast('Дождись результата или сохрани ссылку во входящие')
    if (pendingCover && f.state.value !== states[3]) {
      const run = revision
      caption.textContent = 'Жду обложку перед сохранением…'
      await pendingCover
      if (run !== revision || !form.isConnected || !box.open) return
    }
    const obj = {
      ...it,
      ...Object.fromEntries(new FormData(form)),
      cover,
      provider,
      repository,
      postText: originalPost
    }
    obj.tags = [
      ...new Set(
        obj.tags
          .normalize('NFKC')
          .toLowerCase()
          .split(/[\s,;]+/)
          .map((t) => t.replace(/^#+/, ''))
          .filter(Boolean)
      )
    ]
    if (obj.tags.length > 12 || obj.tags.some((t) => !/^[\p{L}\d][\p{L}\d_+-]{0,31}$/u.test(t))) {
      f.tags.focus()
      return toast('До 12 тегов по 32 символа. Используй буквы, цифры, +, - и _')
    }
    if (obj.category !== 'Товары') obj.price = ''
    if (obj.productUrl.trim()) {
      try {
        const u = new URL(productLink(obj.productUrl))
        if (u.username || u.password) throw Error()
        obj.productUrl = u.href
      } catch {
        f.productUrl.focus()
        return toast('Вставь ссылку на товар с https:// или очисти поле')
      }
    } else obj.productUrl = ''
    if (shot.change() !== undefined) obj.shot = shot.change()
    const url =
      (postUrl.startsWith('https://t.me/') && postUrl) ||
      obj.source.match(/https?:\/\/github\.com\/[^/\s]+\/[\w.-]+/i)?.[0] ||
      obj.source.match(/https?:\/\/[^\s<>]+/i)?.[0] ||
      ''
    if (catalogInfo && obj.category === catalogInfo.category && obj.title === catalogInfo.title) {
      obj.catalog = catalogInfo.catalog || ''
      obj.meta = catalogInfo.meta || ''
    } else if (obj.title !== it.title || obj.category !== it.category) {
      obj.meta = ''
      obj.catalog = ''
    }
    if (film) {
      obj.meta = film.meta
      obj.catalog = film.catalog
    }
    obj.url = film?.url || url
    obj.title =
      obj.title.trim() ||
      url ||
      obj.source.trim().slice(0, 70) ||
      (shot.current() ? 'Скриншот · ' + new Date().toLocaleString('ru-RU') : '')
    if (!obj.title) return toast('Введи название или вставь текст')
    if (!it.id && !parsed && !f.title.value.trim()) obj.state = states[3]
    if (
      obj.url &&
      items.some(
        (x) =>
          x.id !== obj.id &&
          (x.url === obj.url ||
            x.repository === obj.url ||
            (repository && (x.url === repository || x.repository === repository)))
      ) &&
      !confirm('Такая ссылка уже есть. Сохранить ещё раз?')
    )
      return
    const submit = form.querySelector('button.primary')
    if (submit.disabled) return
    submit.disabled = true
    try {
      if (!it.id) {
        query = ''
        page = obj.state === states[3] ? 1 : menu.indexOf(obj.category)
      }
      await save(obj)
      if (!form.isConnected || !box.open) return
      if (it.id) viewItem(items.find((x) => x.id === it.id))
      else {
        box.close()
        toast('Сохранено')
      }
    } catch (err) {
      toast(err.message)
    } finally {
      submit.disabled = false
    }
  }
  if (it.id)
    $('[data-a=delete]').onclick = async () => {
      if (confirm('Удалить запись?')) {
        await save(it, true)
        box.close()
      }
    }
}
