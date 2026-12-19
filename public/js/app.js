const root = document.documentElement
root.dataset.theme = localStorage.getItem('theme') === 'light' ? 'light' : 'green'
const dark = () => root.dataset.theme === 'green'
const $ = (s) => document.querySelector(s),
  box = $('dialog')
const icon = (name) => '<i data-lucide="' + name + '"></i>'
const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const categories = [
  'Фильмы и сериалы',
  'Аниме',
  'Игры',
  'Музыка',
  'Книги',
  'Манга',
  'Товары',
  'Софт',
  'Ссылки',
  'Полезное'
]
const menu = [
  'Главная',
  'Входящие',
  'Избранное',
  'Вся полка',
  'Полезное',
  ...categories.slice(0, -1),
  'Статистика',
  'Настройки'
]
const icons = [
  'house',
  'inbox',
  'heart',
  'library-big',
  'lightbulb',
  'clapperboard',
  'sparkles',
  'gamepad-2',
  'headphones',
  'book-open',
  'book-marked',
  'shopping-bag',
  'blocks',
  'link',
  'chart-no-axes-column',
  'settings'
]
const states = ['В планах', 'В процессе', 'Готово', 'Входящие', 'На хранении']
const seeds = [
  ['Дюна: Часть вторая', 0, '2024', 'Пол Атрейдес присоединяется к фременам на Арракисе.'],
  ['Elden Ring', 2, '2022', 'Путешествие по Междуземью.'],
  ['Ходячий замок', 1, '2004', 'Софи оказывается в волшебном замке Хаула.'],
  ['Random Access Memories', 3, 'Daft Punk', 'Четвёртый студийный альбом Daft Punk.'],
  [
    'LocalSend',
    9,
    'localsend/localsend',
    'Передаёт файлы между устройствами в локальной сети без облака.',
    'Для обмена между телефоном и ПК.'
  ],
  [
    'Immich',
    9,
    'immich-app/immich',
    'Хранит фотографии и видео на своём сервере и делает резервные копии с телефона.'
  ],
  ['Obsidian', 7, '', 'Заметки в Markdown.'],
  ['Мастер и Маргарита', 4, 'Михаил Булгаков', ''],
  ['Blame!', 5, 'Цутому Нихэй', ''],
  ['Mechanical keyboard', 6, '', ''],
  ['MDN', 8, '', 'Документация для веб-разработчиков.']
].map(([title, c, meta, desc, note], i) => ({
  title,
  category: categories[c],
  desc,
  note,
  id: 100 - i,
  meta,
  art: [0, 2, 1, 3][i],
  fav: [0, 2, 4].includes(i),
  state: i >= 9 ? states[3] : states[i % 3],
  url: c === 9 ? 'https://github.com/' + meta : ''
}))
let page = 0,
  query = '',
  data = {},
  items = [],
  demo = false,
  timer
const refresh = () => lucide.createIcons({ attrs: { 'stroke-width': 1.8 } })
function toast(t) {
  const out = box.open ? $('#feedback') : $('#toast')
  out.textContent = t
  clearTimeout(timer)
  timer = setTimeout(() => (out.textContent = ''), 4000)
}
async function api(path, payload = {}, onDraft) {
  const r = await fetch('/' + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: onDraft ? 'application/x-ndjson' : 'application/json'
    },
    signal:
      path === 'analyze' ? AbortSignal.timeout(payload.shot || payload.shotId ? 115000 : 68000) : undefined,
    body: JSON.stringify(payload)
  })
  if (onDraft && r.headers.get('content-type')?.includes('application/x-ndjson')) {
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
    let pending = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      pending += value
      const lines = pending.split('\n')
      pending = lines.pop()
      for (const line of lines) if (line) onDraft(JSON.parse(line).draft)
    }
    if (!pending) throw Error('Соединение прервалось')
    const result = JSON.parse(pending)
    if (result.error) throw Error(result.error)
    return result
  }
  if (!r.headers.get('content-type')?.includes('application/json'))
    throw Error('Сервер не ответил. Повтори через минуту.')
  const v = await r.json()
  if (!r.ok) throw Error(v.error)
  return v
}
function modal(html) {
  box.innerHTML =
    '<button class="close" aria-label="Закрыть" data-a="close" aria-label="Закрыть">' +
    icon('x') +
    '</button>' +
    html +
    '<div id="feedback" class="error" role="status"></div>'
  refresh()
  if (!box.open) box.showModal()
  box.scrollTop = 0
}
const btn = (a, i, t = '', cls = '') =>
  `<button type="button" class="${cls}" data-a="${a}" aria-label="${esc(t || a)}">${icon(i)}${t}</button>`
function auth(register = data.setup || !!location.hash.slice(1)) {
  modal(`<h2>${register ? (data.setup ? 'Создать аккаунт владельца' : 'По приглашению') : 'Вход в shellF'}</h2>
 <p>${register ? (data.setup ? 'После регистрации вход для новых пользователей будет только по твоим приглашениям.' : 'Введи данные для нового аккаунта.') : 'Используй свой логин и пароль.'}</p>
 <form id="auth"><label>Логин<input name="name" required minlength="2" autocomplete="username"></label>
 <label>Пароль<input name="pass" type="password" required minlength="10" placeholder="От 10 символов" autocomplete="${register ? 'new' : 'current'}-password"></label>
 ${register && !data.setup ? '<label>Код приглашения<input name="code" required value="' + esc(location.hash.slice(1)) + '"></label>' : ''}
 <p class="error"></p><button class="primary">${register ? 'Зарегистрироваться' : 'Войти'}</button>
 ${data.setup ? '' : btn(register ? 'login' : 'register', 'user-round', register ? 'Уже есть аккаунт' : 'Есть приглашение')}</form>`)
  $('#auth').onsubmit = async (e) => {
    e.preventDefault()
    try {
      await api(register ? 'register' : 'login', Object.fromEntries(new FormData(e.target)))
      history.replaceState(null, '', '/')
      box.close()
      page = 0
      query = ''
      await load()
      await openShare()
    } catch (err) {
      $('.error').textContent = err.message
    }
  }
}
async function load() {
  data = await api('state')
  demo = !data.user
  items = demo ? JSON.parse(localStorage.getItem('preview') || 'null') || seeds : data.items
  if (!demo)
    for (const it of items.filter((x) => x.catalog && x.cover && x.category === categories[0]).slice(0, 20)) {
      if (!posters.has(it.cover))
        void rememberPoster({
          title: it.title,
          category: it.category,
          meta: it.meta,
          preview: it.cover,
          url: it.url,
          catalog: it.catalog,
          desc: it.desc,
          status: it.title
        })
    }
  if (demo)
    for (const it of items) {
      if (it.art != null && it.cover === undefined) {
        const entry = demoCovers[[0, 2, 1, 3].indexOf(it.art)]
        if (entry) {
          it.cover = entry.src
          it.provider = entry.provider
        }
      }
      if (it.url?.startsWith('https://github.com/') && it.cover === undefined) {
        const repoPath = it.url.slice(19).split('/').slice(0, 2).join('/')
        it.cover = 'https://opengraph.githubassets.com/1/' + repoPath
        it.provider = 'GitHub · превью'
      }
    }
  draw()
}
