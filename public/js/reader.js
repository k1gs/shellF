function filmURL(s) {
  return /^(?:https?:\/\/)?(?:(?:www|m)\.)?kinopoisk\.ru\/(film|series)\/\d{1,10}(?=[/?#]|$)/i.test(s.trim())
}
function localProduct(lines) {
  const words = lines.filter((l) => l.confidence >= 55).map((l) => l.text.trim())
  const text = words.join('\n')
  if (!/ozon|wildberries|в корзину|рассрочк|постоплата|больше о цене/i.test(text)) return
  const prices = lines
    .filter((l) => l.confidence >= 65)
    .map((l) => ({
      size: l.bbox.y1 - l.bbox.y0,
      match: l.text
        .trim()
        .match(
          /^(\d{1,3}(?:[ \u00a0]\d{3})*|\d{1,8})([.,]\d{1,2})?\s*(₸|₽|руб\.?|KZT|тг|¥|\$|€|[TТ])(?=\s|$)/i
        )
    }))
    .filter((p) => p.match)
    .sort((a, b) => b.size - a.size)
  const m = prices[0]?.match
  const inferred = m && /^[TТ]$/i.test(m[3])
  const price =
    m && (!inferred || /цен|корзин|рассроч/i.test(text))
      ? m[1] + (m[2] || '') + ' ' + (inferred ? '₸' : m[3])
      : ''
  const names = words.filter(
    (w) =>
      /^[a-zа-яё][a-zа-яё0-9-]{2,30}$/i.test(w) &&
      !/цены|рассроч|избранное|главная|каталог|корзин|скидк|доставк|постоплат|ozon|wildberries|новинка/i.test(
        w
      )
  )
  const brand =
    names.find((w) => names.filter((n) => n === w).length >= 2 && /^[A-ZА-ЯЁ]/.test(w)) ||
    names.find((w) => /^[A-Z][a-z]{3,}/.test(w)) ||
    ''
  const volume = text.match(/\d+(?:[.,]\d+)?\s*(?:мл|кг|ml|г)(?=\s|$)/i)?.[0]
  const kind = /кариес|зубн.{1,5}паст|toothpaste/i.test(text) ? 'Зубная паста' : ''
  const title = [kind, brand].filter(Boolean).join(' ') || 'Товар'
  return { title, category: 'Товары', price, text: [title, volume].filter(Boolean).join(', '), inferred }
}
let ocrLoaded
async function readShot(src) {
  if (!ocrLoaded)
    ocrLoaded = new Promise((resolve, reject) => {
      const tag = document.createElement('script')
      tag.src = '/ocr/tesseract.js'
      tag.onload = resolve
      tag.onerror = reject
      document.head.append(tag)
    })
  await ocrLoaded
  const img = new Image()
  img.src = src
  await img.decode()
  const canvas = document.createElement('canvas')
  const ratio = Math.min(4, 1920 / Math.max(img.width, img.height))
  canvas.width = Math.round(img.width * ratio)
  canvas.height = Math.round(img.height * ratio)
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
  const worker = await Tesseract.createWorker(['rus', 'eng'], 1, {
    workerBlobURL: false,
    workerPath: '/ocr/worker.js',
    corePath: '/ocr/core.wasm.js',
    langPath: '/ocr',
    errorHandler: () => {}
  })
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '11' })
    const { data } = await worker.recognize(ratio === 1 ? src : canvas, {}, { blocks: true, text: true })
    const product = localProduct((data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines)))
    if (product) return product
    const lines = (data.blocks || [])
      .flatMap((b) => b.paragraphs.flatMap((p) => p.lines))
      .filter((l) => l.confidence >= 55 && /[a-zа-яё]{3}/i.test(l.text))
    const candidates = lines
      .filter((l) => l.text.length <= 80 && (l.text.trim().length > 3 || l.confidence >= 90))
      .sort((a, b) => b.bbox.y1 - b.bbox.y0 - (a.bbox.y1 - a.bbox.y0))
    return {
      title: candidates[0]?.text.trim() || '',
      text: lines.length > 1 ? lines.map((l) => l.text.trim()).join('\n') : ''
    }
  } finally {
    await worker.terminate()
  }
}
const posters = new Map()
async function signature(src) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = src
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 12
  canvas.height = 16
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, 12, 16)
  return ctx.getImageData(0, 0, 12, 16).data
}
async function rememberPoster(movie) {
  if (!movie.preview) return
  const account = data.user?.id
  try {
    const pixels = await signature(movie.preview)
    if (posters.size >= 60) posters.delete(posters.keys().next().value)
    posters.set(movie.preview, { account, pixels, movie })
  } catch {}
}
async function similarPoster(src) {
  if (!posters.size) return
  const pixels = await signature(src)
  let best = 0.78,
    match
  for (const entry of posters.values()) {
    if (entry.account !== data.user?.id) continue
    const score = posterSimilarity(pixels, entry.pixels)
    if (score > best) {
      best = score
      match = entry.movie
    }
  }
  return match
}
function posterSimilarity(a, b) {
  let x = 0,
    y = 0,
    xx = 0,
    yy = 0,
    xy = 0,
    delta = 0
  const n = a.length / 4
  for (let i = 0; i < a.length; i += 4) {
    const u = (a[i] + 2 * a[i + 1] + a[i + 2]) / 4
    const v = (b[i] + 2 * b[i + 1] + b[i + 2]) / 4
    x += u
    y += v
    xx += u * u
    yy += v * v
    xy += u * v
    for (let j = i; j < i + 3; j++) delta += Math.abs(a[j] - b[j])
  }
  const vx = xx - (x * x) / n,
    vy = yy - (y * y) / n
  if (delta / (n * 3) > 35 || Math.min(vx, vy) < n * 100) return 0
  return (xy - (x * y) / n) / Math.sqrt(vx * vy)
}
