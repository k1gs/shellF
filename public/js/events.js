async function save(obj, del = false) {
  if (demo) {
    const previous = items
    if (del) items = items.filter((x) => x.id !== obj.id)
    else if (obj.id) items = items.map((x) => (x.id === obj.id ? obj : x))
    else items = [{ ...obj, id: Date.now() }, ...items]
    try {
      localStorage.setItem('preview', JSON.stringify(items))
    } catch {
      items = previous
      throw Error('Память демо заполнена. Войди в аккаунт для сохранения.')
    }
    draw()
  } else {
    await api(del ? 'delete' : 'save', obj)
    await load()
  }
}
document.onclick = async (e) => {
  const target = e.target.closest('[data-a]')
  if (!target) {
    if (!e.target.closest('aside')) document.body.classList.remove('open')
    return
  }
  const [a, id, extra] = target.dataset.a.split(':'),
    it = items.find((x) => x.id === +id)
  try {
    switch (a) {
      case 'theme':
        root.dataset.theme = dark() ? 'light' : 'green'
        localStorage.setItem('theme', root.dataset.theme)
        draw()
        break
      case 'menu':
        document.body.classList.toggle('open')
        break
      case 'nav':
        page = +id
        query = ''
        stateFilter = ''
        sortMode = 'newest'
        document.body.classList.remove('open')
        draw()
        scrollTo(0, 0)
        break
      case 'sfilter':
        stateFilter = id || ''
        render()
        break
      case 'view':
        viewMode = id === 'list' ? 'list' : 'grid'
        localStorage.setItem('view', viewMode)
        render()
        break
      case 'setstate':
        if (it && extra && it.state !== extra) {
          await save({ ...it, state: extra })
          viewItem(items.find((x) => x.id === it.id))
          toast('Статус: ' + extra)
        }
        break
      case 'shareitem':
        if (it && !demo) {
          const { path } = await api('share-link', { id: it.id })
          const url = location.origin + path
          if (navigator.share) {
            try {
              await navigator.share({ title: it.title, url })
              break
            } catch (e) {
              if (e?.name === 'AbortError') break
            }
          }
          await navigator.clipboard.writeText(url)
          toast('Временная ссылка скопирована (7 дней)')
        }
        break
      case 'tag':
        box.close()
        query = '#' + id
        draw()
        scrollTo(0, 0)
        break
      case 'item':
        viewItem(it)
        break
      case 'edit':
        edit(it)
        break
      case 'note':
        edit(it)
        $('#editor').elements.note.focus()
        break
      case 'random':
        viewItem(items[Math.floor(Math.random() * items.length)])
        break
      case 'add':
        edit()
        break
      case 'fav':
        await save({ ...it, fav: !it.fav })
        break
      case 'auth':
        auth()
        break
      case 'login':
        auth(false)
        break
      case 'register':
        auth(true)
        break
      case 'logout':
        await api('logout')
        page = 0
        query = ''
        await load()
        break
      case 'reset':
        if (confirm('Заменить все демозаписи примерами?')) {
          localStorage.removeItem('preview')
          await load()
        }
        break
      case 'close':
        box.close()
        break
      case 'invite': {
        const { code } = await api('invite')
        modal(
          '<h2>Приглашение</h2><p>Одно использование в течение суток</p><input readonly value="' +
            esc(location.origin + '/#' + code) +
            '">' +
            btn('copy', 'copy', 'Скопировать ссылку')
        )
        break
      }
      case 'copy':
        await navigator.clipboard.writeText($('dialog input').value)
        toast('Ссылка скопирована')
        break
    }
  } catch (err) {
    toast(err.message)
  }
}
document.onkeydown = (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !box.open) {
    e.preventDefault()
    $('.search input').focus()
  }
  if (e.key === 'Enter' && e.target.matches('article')) e.target.click()
  if (e.key === 'Escape') document.body.classList.remove('open')
}
load()
  .then(() => {
    if (location.hash.startsWith('#share')) return openShare()
    if (demo && location.hash) auth(true)
  })
  .catch((e) => toast(e.message))
