// Shared by the classic browser scripts and the Node bot.
globalThis.searchShelf = function searchShelf(items, query) {
  const norm = (value) =>
    String(value || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
  const terms = norm(query).trim().split(/\s+/).filter(Boolean)
  if (!terms.length) return items
  const scored = []
  for (const it of items) {
    const title = norm(it.title)
    const tags = (it.tags || []).map(norm)
    const hay = norm(
      [
        title,
        it.desc,
        it.note,
        it.category,
        it.price,
        it.source,
        it.url,
        it.productUrl,
        it.repository,
        it.catalog,
        it.postText,
        ...tags
      ].join(' ')
    )
    let score = 0
    const ok = terms.every((term) => {
      if (term.startsWith('#')) return term.length > 1 && tags.some((tag) => tag.startsWith(term.slice(1)))
      const stem =
        term.length >= 5 && /^[а-я]+$/.test(term) ? term.slice(0, term.length >= 7 ? -2 : -1) : term
      if (!hay.includes(stem)) return false
      score += title.includes(term) ? 4 : title.includes(stem) ? 3 : hay.includes(term) ? 2 : 1
      return true
    })
    if (ok) scored.push({ it, score })
  }
  return scored.sort((a, b) => b.score - a.score).map((row) => row.it)
}
