import { covers } from '../src/sources/covers.mjs'
const data = await Promise.all(
  [
    ['Дюна: Часть вторая', 'Фильмы и сериалы'],
    ['Elden Ring', 'Игры'],
    ['Ходячий замок (аниме)', 'Аниме'],
    ['Daft Punk Random Access Memories', 'Музыка']
  ].map(async ([title, category]) => {
    const list = await covers({ title, category })
    console.log(
      title,
      list.map((x) => x.name),
      list[0]?.src
    )
    if (!list.length) return null
    const r = await fetch(list[0].src, { method: 'HEAD', signal: AbortSignal.timeout(8000) })
    console.log(title, r.status, r.headers.get('Content-Type'))
    return list[0]
  })
)
if (data.every(Boolean))
  (await import('node:fs')).writeFileSync(
    new URL('../public/js/demo.js', import.meta.url),
    'const demoCovers=' + JSON.stringify(data, null, 2)
  )
