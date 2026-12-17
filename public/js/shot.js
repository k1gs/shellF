async function compressShot(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 12582912)
    throw Error('Выбери PNG, JPEG или WebP до 12 МБ')
  const bmp = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 1920 / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bmp.width * scale))
    canvas.height = Math.max(1, Math.round(bmp.height * scale))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.88, 0.73, 0.57, 0.4]) {
      const result = canvas.toDataURL('image/jpeg', quality)
      if (result.startsWith('data:image/jpeg;') && result.length < 1398000) return result
    }
    throw Error('Слишком большое изображение. Обрежь скриншот.')
  } finally {
    bmp.close()
  }
}
function shotEditor(form, it) {
  let change,
    version = 0
  const preview = form.querySelector('.shotPreview'),
    input = form.querySelector('#file')
  const initial = it.shot || (it.attached ? '/shot/' + it.id : '')
  const current = () => (change === undefined ? initial : change)
  const render = () => {
    const src = current()
    preview.innerHTML = src
      ? '<a href="' +
        esc(src) +
        '" target="_blank" rel="noopener">' +
        picture(src, 'Скриншот') +
        '</a>' +
        btn('detach', 'x', 'Убрать')
      : ''
    if (src) {
      preview.querySelector('button').onclick = () => {
        version++
        change = null
        form.classList.remove('loadingShot')
        render()
        form.resetShot()
      }
      preview.querySelector('a').onclick = (e) => {
        e.preventDefault()
        preview.classList.toggle('zoom')
      }
    }
  }
  const attach = async (file, pasted = false) => {
    const run = ++version
    form.resetShot()
    form.classList.add('loadingShot')
    try {
      const value = await compressShot(file)
      if (run === version) {
        change = value
        render()
        if (pasted && box.open && form.isConnected) form.autoShot()
      }
    } catch (e) {
      toast(e.name === 'Error' ? e.message : 'Не удалось прочитать изображение')
    } finally {
      if (run === version) form.classList.remove('loadingShot')
    }
  }
  input.onchange = () => {
    if (input.files[0]) attach(input.files[0])
    input.value = ''
  }
  form.querySelector('[data-a=attach]').onclick = () => input.click()
  render()
  return { attach, current, change: () => change, version: () => version }
}
document.addEventListener('paste', (e) => {
  if (e.target.closest('#routerKey,input[type=password]')) return
  if (/\d{6,}:[\w-]{30,}/.test(e.clipboardData.getData('text/plain'))) {
    e.preventDefault()
    toast('Вставь токен в Настройки → Telegram')
    return
  }
  if (/sk-or-(?:v1-)?[\w.-]{12,}/.test(e.clipboardData.getData('text/plain'))) {
    e.preventDefault()
    toast('Вставь ключ в Настройки → OpenRouter')
    return
  }
  const file = e.clipboardData.files[0]
  if (box.open && !$('#editor')) return
  if (file?.type.startsWith('image/')) {
    e.preventDefault()
    if (!box.open) edit()
    const form = $('#editor')
    const url = e.clipboardData.getData('text/uri-list') || e.clipboardData.getData('text/plain')
    if (filmURL(url) && !form.elements.source.value) {
      form.elements.source.value = url.trim()
      form.autoFilm()
    }
    form.shot.attach(file, true)
  } else if (!box.open && !e.target.closest('input,textarea,[contenteditable]')) {
    const text = e.clipboardData.getData('text/plain').trim()
    if (text) {
      e.preventDefault()
      edit()
      $('#editor').elements.source.value = text
      $('#editor').elements.source.focus()
      $('#editor').autoFilm()
    }
  }
})
document.addEventListener('dragover', (e) => {
  if (e.dataTransfer.types.includes('Files')) e.preventDefault()
})
document.addEventListener('drop', (e) => {
  const file = e.dataTransfer.files[0]
  if (!file) return
  e.preventDefault()
  if (!box.open) edit()
  $('#editor')?.shot.attach(file)
})
