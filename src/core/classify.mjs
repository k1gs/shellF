export function tagsOf(value) {
  const list = Array.isArray(value)
    ? value.filter((x) => typeof x === 'string')
    : typeof value === 'string'
      ? value.split(/[\s,;]+/)
      : []
  const tags = list.map((s) =>
    s.normalize('NFKC').toLowerCase().replace(/^#+/, '').trim().replace(/\s+/g, '-')
  )
  return [...new Set(tags.filter((s) => /^[\p{L}\d][\p{L}\d_+-]{0,31}$/u.test(s)))].slice(0, 12)
}
const topics = [
  ['домены', /домен|domain\s+(?:name|registration)/i],
  [
    'халява',
    /дарит|в подарок|бесплатн.{0,20}(?:домен|кредит|месяц|год|подписк|доступ)|free (?:domain|trial|credit)|раздач/i
  ],
  ['промокоды', /промо.?код|купон|promo code/i],
  ['инструкции', /инструкци|пошагов|руководств|tutorial|гайд/i],
  ['vps', /\bvps\b/i],
  ['selfhosted', /self[- ]?host|на сво[её]м сервере/i],
  ['android', /\bandroid\b/i],
  ['linux', /\blinux\b/i],
  ['docker', /\bdocker\b/i],
  ['конструкторы', /конструктор (?:детский|из деталей)|\blego\b/i],
  ['фантастика', /фантастик|sci-fi/i],
  ['комедия', /комеди/i],
  ['приключения', /приключени/i],
  ['фэнтези', /фэнтези|фентези|fantasy/i],
  ['драма', /драм[аыу]|драматическ/i],
  ['триллер', /триллер|thriller/i],
  ['история', /историческ/i],
  ['космос', /космическ|космос/i],
  ['нейросети', /нейросет|языковая модель|\bllm\b/i],
  ['перевод', /переводчик|машинн.{1,5}перевод/i],
  ['vr', /\b(?:vr|mr)\b|виртуальн.{1,5}реальност/i],
  ['смартфоны', /смартфон|smartphone/i],
  ['симулятор', /симулятор/i],
  ['визуальная-новелла', /визуальн.{1,5}новелл/i],
  ['сладости', /пастила|шоколад|конфеты/i]
]
const categories = [
  'Аниме',
  'Манга',
  'Фильмы и сериалы',
  'Книги',
  'Музыка',
  'Товары',
  'Игры',
  'Софт',
  'Полезное',
  'Ссылки'
]
function infer(card, text, repo) {
  const current = categories.includes(card.category) ? card.category : 'Ссылки'
  const url = card.url || ''
  const pick = (category, reason) => ({ category, reason })
  if (/^https?:\/\/store\.steampowered\.com\/app\/\d+/i.test(url))
    return pick(card.provider === 'Steam' && current === 'Софт' ? 'Софт' : 'Игры', 'Карточка Steam')
  if (/^https?:\/\/(?:www\.)?kinopoisk\.ru\/(?:film|series)\//i.test(url))
    return pick('Фильмы и сериалы', 'Карточка Кинопоиска')
  if (/^https?:\/\/(?:www\.)?(?:ozon\.(?:ru|kz|by)\/product|wildberries\.(?:ru|kz|by)\/catalog)\//i.test(url))
    return pick('Товары', 'Карточка товара')
  const guide =
    /^(?:как\s|гайд|инструкция|подборка|руководство|tutorial|список ресурсов)|пошагов[а-яё]* (?:инструкци|руководств)|подборка (?:сервисов|утилит|программ)|(?:^|\s)(?:гайд по|инструкция по|руководство по|как настроить)/i.test(
      text
    )
  const offer =
    /промо.?код|скидк[аиу]|купон|бонус.{0,18}(?:регистрац|покупк)|в подарок|дарит|раздач[аи]|бесплатн.{0,30}(домен|регистрац|кредит|хостинг)|free (domain|credit)|регистрац.{0,15}домен/i.test(
      text
    )
  if ((guide || offer) && ['Полезное', 'Ссылки', 'Софт'].includes(current))
    return pick('Полезное', guide ? 'Инструкция или подборка' : 'Бонус, акция или промокод')
  if (!['Ссылки', 'Полезное', 'Софт'].includes(current)) return pick(current, 'Тип материала')
  if (/(?:онлайн[- ](?:сервис|конвертер|редактор)|сервис для|без установки)/i.test(text) && !repo)
    return pick('Полезное', 'Онлайн-инструмент')
  if (
    repo ||
    /утилит[ауы]|приложение для|программа для|open.source (?:tool|app)|командной строки/i.test(text)
  )
    return pick('Софт', repo ? 'Репозиторий проекта' : 'Приложение или утилита')
  for (const [category, re] of [
    ['Манга', /^(?:манга|манхва|маньхуа)\s/i],
    ['Аниме', /^(?:аниме[: ]|аниме-сериал)/i],
    ['Фильмы и сериалы', /^(?:фильм|сериал|кинофильм)[: ]/i],
    ['Игры', /^(?:видеоигра|игра)[: ]/i],
    ['Книги', /^(?:книга|роман|аудиокнига)[: ]/i],
    ['Музыка', /^(?:альбом|песня|трек)[: ]/i]
  ])
    if (re.test(text)) return pick(category, 'Тип из текста')
  return pick(current, current === 'Ссылки' ? 'Нет точных признаков другой коллекции' : 'По содержанию')
}
export function classify(card, legacy = false) {
  if (!card || (legacy && Array.isArray(card.tags))) return card
  const text = [card.title, card.desc, card.postText]
    .filter(Boolean)
    .join(' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .trim()
  const repo = /^https?:\/\/github\.com\/[\w.-]+\/[\w.-]+/i.test(card.repository || card.url || '')
  const { category, reason } = infer(card, text, repo)
  const hints = topics.filter(([, pattern]) => pattern.test(text)).map(([tag]) => tag)
  if (repo) hints.push('github')
  if (category === 'Игры' && /store\.steampowered\.com/.test(card.url || card.catalog || ''))
    hints.push('steam')
  const tags = tagsOf([...tagsOf(card.tags).slice(0, 3), ...hints, ...tagsOf(card.tags)])
    .filter((t) => !categories.some((c) => c.toLowerCase() === t))
    .slice(0, 6)
  return { ...card, category, tags, reason }
}
