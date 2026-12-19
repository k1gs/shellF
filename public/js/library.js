const filter = (i) =>
  items.filter((it) =>
    i === 1 ? it.state === states[3] : i === 2 ? it.fav : i <= 3 || it.category === menu[i]
  )
let stateFilter = '',
  sortMode = 'newest',
  viewMode = localStorage.getItem('view') === 'list' ? 'list' : 'grid'
function parsePrice(text) {
  const m = String(text || '')
    .replace(/[\s\u00a0\u202f]/g, '')
    .match(/\d+(?:[.,]\d+)?/)
  return m ? Number(m[0].replace(',', '.')) : NaN
}
function priceCurrency(text) {
  return String(text || '')
    .replace(/[\d\s.,\u00a0\u202f]+/g, '')
    .trim()
}
function wishlistTotals(list) {
  const sums = new Map()
  for (const it of list) {
    if (it.category !== 'Товары' || it.state !== 'В планах' || !it.price) continue
    const val = parsePrice(it.price)
    if (Number.isNaN(val)) continue
    const cur = priceCurrency(it.price) || '—'
    sums.set(cur, (sums.get(cur) || 0) + val)
  }
  return [...sums.entries()].map(([cur, sum]) =>
    cur === '—'
      ? Math.round(sum).toLocaleString('ru-RU')
      : Math.round(sum).toLocaleString('ru-RU') + ' ' + cur
  )
}
function applyView(list) {
  const filtered = stateFilter && page !== 1 ? list.filter((it) => it.state === stateFilter) : [...list]
  if (sortMode === 'oldest') return filtered.reverse()
  if (sortMode === 'title') return filtered.sort((a, b) => a.title.localeCompare(b.title, 'ru'))
  if (sortMode === 'price-asc' || sortMode === 'price-desc') {
    const dir = sortMode === 'price-asc' ? 1 : -1
    return filtered.sort((a, b) => {
      const pa = parsePrice(a.price),
        pb = parsePrice(b.price)
      if (Number.isNaN(pa) && Number.isNaN(pb)) return 0
      if (Number.isNaN(pa)) return 1
      if (Number.isNaN(pb)) return -1
      return (pa - pb) * dir
    })
  }
  return filtered
}
function listControls() {
  const isShop = menu[page] === 'Товары'
  const pills =
    page === 1
      ? ''
      : '<div class="stateFilters">' +
        ['', ...states]
          .map(
            (s) =>
              `<button type="button" class="${stateFilter === s ? 'active' : ''}" data-a="sfilter:${esc(s)}">${esc(s || 'Все')}</button>`
          )
          .join('') +
        '</div>'
  const opts = [
    ['newest', 'Сначала новые'],
    ['oldest', 'Сначала старые'],
    ['title', 'По названию'],
    ...(isShop
      ? [
          ['price-asc', 'Дешевле сначала'],
          ['price-desc', 'Дороже сначала']
        ]
      : [])
  ]
  return `<div class="listControls">${pills}<div class="sortGroup"><select id="sortSelect" aria-label="Сортировка">${opts
    .map(([v, label]) => `<option value="${v}"${sortMode === v ? ' selected' : ''}>${label}</option>`)
    .join(
      ''
    )}</select><div class="viewSwitch" role="group" aria-label="Вид списка"><button type="button" class="${viewMode === 'grid' ? 'active' : ''}" data-a="view:grid" aria-label="Сетка" title="Сетка">${icon('layout-grid')}</button><button type="button" class="${viewMode === 'list' ? 'active' : ''}" data-a="view:list" aria-label="Список" title="Список">${icon('list')}</button></div></div></div>`
}
const count = (n, forms) =>
  n + ' ' + forms[n % 100 >= 11 && n % 100 <= 14 ? 2 : n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2]
function syncDock() {
  for (const b of document.querySelectorAll('#dock [data-a^="nav:"]')) {
    if (!query && b.dataset.a === 'nav:' + page) b.setAttribute('aria-current', 'page')
    else b.removeAttribute('aria-current')
  }
}
function draw() {
  const nav = (i) =>
    `<button data-a="nav:${i}" class="${page === i ? 'active' : ''}">${icon(icons[i])}${menu[i]}${i >= 1 && i <= 13 ? '<small>' + filter(i).length + '</small>' : ''}</button>`
  $('aside').innerHTML =
    `<button class="logo" data-a="nav:0"><span class="wordmark">shell<span>F</span></span></button>
 <nav>${[0, 1, 2, 3].map(nav).join('')}<h5>Коллекции</h5>${menu
   .slice(4, 14)
   .map((_, i) => nav(i + 4))
   .join('')}</nav>
 <footer>${nav(14)}${nav(15)}</footer>`
  $('header').innerHTML =
    btn('menu', 'menu', '', 'mobile') +
    `<div class="search">${icon('search')}<input type="search" placeholder="Поиск по полке или #тег" aria-label="Поиск по полке" value="${esc(query)}"><kbd>Ctrl K</kbd></div>` +
    btn('theme', dark() ? 'sun' : 'moon', '', 'switch') +
    btn('add', 'plus', 'Добавить', 'primary') +
    `<button class="avatar" title="${demo ? 'Демо · Войти' : esc(data.user.name)}" data-a="${demo ? 'auth' : 'nav:15'}">${demo ? 'Демо' : esc(data.user.name.slice(0, 2).toUpperCase())}</button>`
  $('.mobile').setAttribute('aria-label', 'Меню')
  $('#dock').innerHTML = [0, 1, -1, 2, 3]
    .map((i) =>
      i === -1
        ? '<button class="primary" data-a="add" aria-label="Добавить">' + icon('plus') + '</button>'
        : '<button data-a="nav:' +
          i +
          '" ' +
          (page === i && !query ? 'aria-current="page"' : '') +
          '>' +
          icon(icons[i]) +
          ['Главная', 'Входящие', 'Избранное', 'Полка'][i] +
          '</button>'
    )
    .join('')
  $('.switch').title = dark() ? 'Светлая тема' : 'Тёмно-зелёная тема'
  $('.switch').setAttribute('aria-label', $('.switch').title)
  $('.search input').oninput = (e) => {
    query = e.target.value
    render()
    syncDock()
  }
  render()
}
const picture = (src, alt = '', fallback = '') =>
  '<img data-fallback="' +
  esc(fallback) +
  '" loading="lazy" referrerpolicy="no-referrer" src="' +
  esc(src) +
  '" alt="' +
  esc(alt) +
  '">'
document.addEventListener(
  'error',
  (e) => {
    if (e.target.tagName === 'IMG') {
      if (e.target.dataset.fallback) {
        e.target.src = e.target.dataset.fallback
        delete e.target.dataset.fallback
        return
      }
      e.target.hidden = true
      e.target.parentElement.classList.add('missing')
    }
  },
  true
)
function tagRow(tags = []) {
  return tags.length
    ? '<div class="tags">' +
        tags
          .map((tag) => '<button type="button" data-a="tag:' + esc(tag) + '">#' + esc(tag) + '</button>')
          .join('') +
        '</div>'
    : ''
}
function popular(list) {
  const counts = new Map()
  for (const item of list) for (const tag of item.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1)
  return tagRow([...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a)).slice(0, 10))
}
function card(it) {
  const c = menu.indexOf(it.category),
    useful = c === 4,
    backup = it.shot || (it.attached ? '/shot/' + it.id : ''),
    art = it.cover || backup
  return `<article class="${useful ? 'tool' : ''}" data-a="item:${it.id}" tabindex="0" role="button">
 <div class="art">${art ? picture(art, '', it.cover ? backup : '') + picture(art, it.title, it.cover ? backup : '') : ''}${icon(useful && it.url?.includes('github.com/') ? 'git-fork' : icons[c] || 'bookmark')}</div>
 <div class="info"><strong>${esc(it.title)}</strong>${
   useful
     ? '<p>' + esc(it.desc || it.note || it.url) + '</p>'
     : '<small>' +
       icon(icons[c] || 'bookmark') +
       esc(it.price || it.category) +
       (it.meta ? ' <em>·</em> ' + esc(it.meta) : '') +
       '</small>'
 }</div>
 ${btn('fav:' + it.id, 'heart', '', 'heart ' + (it.fav ? 'liked' : ''))}</article>`
}
const grid = (list, asList = false) =>
  list.length
    ? '<div class="grid' + (asList ? ' list' : '') + '">' + list.map(card).join('') + '</div>'
    : '<p class="empty">Здесь пока пусто</p>'
const heading = (title, i) =>
  '<div class="row"><h2>' + title + '</h2>' + btn('nav:' + i, 'arrow-right', 'Все', 'more') + '</div>'
function render() {
  const n = items.length,
    k = new Set(items.map((it) => it.category)).size
  let html
  if (query.trim()) {
    const q = query.toLowerCase().trim()
    html =
      '<h2>Результаты поиска</h2>' +
      grid(
        items.filter((it) =>
          q.startsWith('#')
            ? q.split(/\s+/).every((t) => it.tags?.includes(t.replace(/^#/, '')))
            : [
                it.title,
                it.desc,
                it.note,
                it.category,
                it.source,
                it.url,
                it.repository,
                it.postText,
                ...(it.tags || [])
              ]
                .join(' ')
                .toLowerCase()
                .includes(q)
        )
      )
  } else if (!page) {
    const inbox = filter(1).length,
      inProgress = items.filter((x) => x.state === 'В процессе')
    html = `<div class="hero"><h1><span class="wordmark">shell<span>F</span></span><span class="libraryTitle">Моя библиотека</span></h1><p>${count(n, ['запись', 'записи', 'записей'])} &nbsp; · &nbsp; ${count(k, ['коллекция', 'коллекции', 'коллекций'])}</p>
  ${n ? btn('random', 'shuffle', 'Случайная запись', 'dark') : btn('add', 'plus', 'Первая запись', 'dark')}</div>
  ${inbox ? `<button type="button" class="inboxBanner" data-a="nav:1">${icon('inbox')}<span><strong>Входящие:</strong> ${count(inbox, ['неразобранная запись', 'неразобранные записи', 'неразобранных записей'])}</span>${icon('arrow-right')}</button>` : ''}
  ${!n ? '<button class="welcome" data-a="add">' + icon('clipboard-plus') + '<strong>Сохрани первую находку</strong><small>Вставь ссылку, пост или скриншот через Ctrl + V или нажми здесь</small></button>' : (inProgress.length ? '<div class="row"><h2>' + icon('play') + 'В процессе</h2></div>' + grid(inProgress.slice(0, 4)) : '') + heading('Недавно добавлено', 3) + grid(items.slice(0, 4)) + (filter(4).length ? heading(icon('lightbulb') + 'Полезное', 4) + grid(filter(4).slice(0, 2)) : '')}`
  } else if (page === 14) {
    const totals = wishlistTotals(items)
    const byCat = menu
      .slice(4, 14)
      .map((name, i) => ({ name, idx: i + 4, icon: icons[i + 4], count: filter(i + 4).length }))
      .sort((a, b) => b.count - a.count)
    const maxCat = Math.max(1, byCat[0]?.count || 1)
    const statCards = [
      ['Всего', n, 'nav:3'],
      ['Входящие', filter(1).length, 'nav:1'],
      ['В планах', items.filter((x) => x.state === 'В планах').length, 'nav:3'],
      ['В процессе', items.filter((x) => x.state === 'В процессе').length, 'nav:3'],
      ['Готово', items.filter((x) => x.state === 'Готово').length, 'nav:3'],
      ['На хранении', items.filter((x) => x.state === 'На хранении').length, 'nav:3'],
      ['Избранное', filter(2).length, 'nav:2']
    ]
    html =
      '<h2>Статистика</h2>' +
      '<div class="statGrid">' +
      statCards
        .map(
          ([label, val, action]) =>
            `<button type="button" class="statCard" data-a="${action}"><strong>${val}</strong><span>${label}</span></button>`
        )
        .join('') +
      '</div>' +
      (totals.length
        ? `<div class="wishlistBox">${icon('shopping-bag')}<div><small>Вишлист · Товары в планах</small><strong>${esc(totals.join(' · '))}</strong></div></div>`
        : '') +
      '<div class="statSection"><h3>По коллекциям</h3><div class="statBars">' +
      byCat
        .map(
          (c) =>
            `<button type="button" class="statBar" data-a="nav:${c.idx}"><span class="statName">${icon(c.icon)}${esc(c.name)}</span><span class="barTrack"><span class="barFill" style="width:${Math.round((c.count / maxCat) * 100)}%"></span></span><small>${c.count}</small></button>`
        )
        .join('') +
      '</div></div>' +
      (items.some((x) => x.tags?.length)
        ? '<div class="statSection"><h3>Популярные теги</h3>' + popular(items) + '</div>'
        : '')
  } else if (page === 15) {
    html =
      '<h2>Настройки</h2><div class="routerPanel" id="installPanel"></div>' +
      btn(
        'theme',
        dark() ? 'sun' : 'moon',
        dark() ? 'Включить светлую тему' : 'Включить тёмно-зелёную тему',
        'soft'
      ) +
      (demo
        ? '<p>Демо сохраняется только в этом браузере. В аккаунте будет отдельная чистая полка.</p>' +
          btn('auth', 'user-round', data.setup ? 'Создать аккаунт владельца' : 'Войти', 'primary') +
          btn('reset', 'refresh-cw', 'Вернуть примеры')
        : '<p>' +
          esc(data.user.name) +
          ' · ' +
          (data.user.id === 1 ? 'Владелец' : 'Пользователь') +
          '</p>' +
          (data.user.id === 1
            ? '<div id="botPanel" class="routerPanel"></div>' +
              routerPanel() +
              btn('invite', 'user-plus', 'Создать приглашение', 'primary')
            : '') +
          btn('logout', 'log-out', 'Выйти'))
  } else {
    const base = filter(page)
    const totals = menu[page] === 'Товары' ? wishlistTotals(base) : []
    html =
      '<h2>' +
      menu[page] +
      (totals.length ? '<small class="wishPill">В планах: ' + esc(totals.join(' · ')) + '</small>' : '') +
      '</h2>' +
      listControls() +
      popular(base) +
      grid(applyView(base), viewMode === 'list')
  }
  $('section').innerHTML = html
  const sortEl = $('#sortSelect')
  if (sortEl)
    sortEl.onchange = () => {
      sortMode = sortEl.value
      render()
    }
  refresh()
  connectRouter()
  connectBot()
  updateInstall()
}
function viewItem(it) {
  if (!it) return
  const shot = it.shot || (it.attached ? '/shot/' + it.id : '')
  const src = it.cover || shot
  const links = new Map()
  for (const raw of [
    it.productUrl,
    it.url,
    it.repository,
    it.catalog,
    ...((it.source || '').match(/https?:\/\/[^\s<>"]+/gi) || [])
  ]) {
    if (!raw) continue
    try {
      const url = new URL(raw)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue
      const host = url.hostname.replace(/^www\./, '')
      const label =
        raw === it.productUrl
          ? 'Товар · ' + host
          : host === 'github.com'
            ? 'GitHub'
            : host === 't.me'
              ? 'Telegram'
              : host.endsWith('.wikipedia.org')
                ? 'Википедия'
                : host === 'www.kinopoisk.ru' || host === 'kinopoisk.ru'
                  ? 'Кинопоиск'
                  : host
      links.set(
        url.href,
        '<a href="' +
          esc(url.href) +
          '" target="_blank" rel="noopener noreferrer" title="' +
          esc(url.href) +
          '">' +
          esc(label) +
          icon('arrow-up-right') +
          '</a>'
      )
    } catch {}
  }
  const original = it.postText || it.source || ''
  const showOriginal = original && ![it.title, it.desc, it.url].includes(original.trim())
  modal(`<div class="reader">
  <div class="readerHead"><span>${icon(icons[menu.indexOf(it.category)] || 'bookmark')}${esc(it.category)}</span>
  <div class="readerHeadActions">${!demo ? btn('shareitem:' + it.id, 'share-2', 'Поделиться', 'soft') : ''}${btn('edit:' + it.id, 'pencil', 'Редактировать', 'soft')}</div></div>
  ${src ? '<div class="readerMedia">' + picture(src, it.title, it.cover ? shot : '') + '</div>' : ''}
  <div class="readerBody">
   <div class="stateBar" role="group" aria-label="Статус">${states
     .map(
       (s) =>
         `<button type="button" class="${it.state === s ? 'active' : ''}" data-a="setstate:${it.id}:${esc(s)}">${esc(s)}</button>`
     )
     .join('')}</div>
   ${it.meta ? '<small>' + esc(it.meta) + '</small>' : ''}
   <h2>${esc(it.title)}</h2>${tagRow(it.tags)}
   ${links.size ? '<div class="readerLinks">' + [...links.values()].join('') + '</div>' : ''}
   ${it.price ? '<p class="price"><strong>' + esc(it.price) + '</strong> · цена на скриншоте</p>' : ''}
   ${it.desc ? '<p>' + esc(it.desc) + '</p>' : ''}
   <div class="readerNote"><strong>${icon('notebook-pen')}Моя заметка</strong>
   ${it.note ? '<p>' + esc(it.note) + '</p>' : btn('note:' + it.id, 'plus', 'Добавить заметку')}</div>
   ${showOriginal ? '<details><summary>Исходный пост</summary><p>' + esc(original) + '</p></details>' : ''}
   ${shot && it.cover ? '<details><summary>Скриншот</summary>' + picture(shot, 'Скриншот') + '</details>' : ''}
  </div></div>`)
  box.querySelector('.close').focus({ preventScroll: true })
}
