if ('serviceWorker' in navigator && window.isSecureContext)
  navigator.serviceWorker.register('/sw.js').catch(() => toast('Не удалось подключить «Поделиться»'))

let pendingShare = location.hash.startsWith('#share=') ? location.hash.slice(7) : ''
async function openShare() {
  if (location.hash === '#share-error') {
    history.replaceState(null, '', '/')
    return toast('Поделись одной ссылкой или картинкой до 12 МБ')
  }
  if (!pendingShare) return
  if (demo) {
    auth(data.setup)
    return
  }
  const id = pendingShare
  pendingShare = ''
  history.replaceState(null, '', '/')
  const time = id.split('-')[0]
  const cache = await caches.open('shellf-share')
  const key = '/pending/' + id + '?t=' + time
  const response = await cache.match(key)
  if (!response || Date.now() - Number(time) > 600000) {
    await cache.delete(key)
    return toast('Время ожидания истекло. Поделись ещё раз')
  }
  const body = await response.formData()
  await cache.delete(key)
  const field = (name) => (typeof body.get(name) === 'string' ? body.get(name).trim() : '')
  const incoming = [field('text'), field('url')].filter(Boolean)
  const privateShare = incoming.some((value) => /(?:t\.me|telegram\.me)\/(?:c\/|joinchat\/|\+)/i.test(value))
  const text = privateShare
    ? incoming.filter((part, i) => !i || !incoming[0].includes(part)).join('\n')
    : field('url') || field('text') || field('title')
  const url = text.match(/https?:\/\/[^\s<>"«»]+/i)?.[0]?.replace(/[.,!;)]+$/, '')
  const file = body.get('image')
  if (!text && !file?.size) return toast('Не удалось прочитать отправленный материал')
  edit()
  const form = $('#editor')
  form.elements.source.value = (privateShare ? text : url || text).slice(0, 16000)
  if (file?.size) await form.shot.attach(file, true)
  else if (!/sk-or-/i.test(text)) await form.querySelector('[data-a=parse]').onclick()
}

let installRequest
function updateInstall() {
  const panel = document.querySelector('#installPanel')
  if (!panel) return
  const standalone = matchMedia('(display-mode: standalone)').matches
  const hint = standalone
    ? 'Открой «Поделиться» в браузере или выбери внешнюю отправку в Telegram. В списке приложений выбери shellF.'
    : !window.isSecureContext
      ? 'Для установки открой shellF по HTTPS.'
      : 'Открой shellF в Chrome на Android. В меню ⋮ выбери «Добавить на главный экран» → «Установить». Обычный ярлык не принимает файлы.'
  panel.innerHTML =
    '<h3>Поделиться в shellF</h3><p>' +
    hint +
    '</p><p>Одна ссылка или один скриншот до 12 МБ. При подключённом ИИ разбор начнётся автоматически.</p>'
  if (installRequest && !standalone) {
    const button = document.createElement('button')
    button.className = 'primary'
    button.textContent = 'Установить shellF'
    button.onclick = async () => {
      const request = installRequest
      installRequest = null
      try {
        await request.prompt()
        await request.userChoice
      } finally {
        updateInstall()
      }
    }
    panel.append(button)
  }
}
window.addEventListener('beforeinstallprompt', (event) => {
  installRequest = event
  updateInstall()
})
window.addEventListener('appinstalled', () => {
  installRequest = null
  updateInstall()
})
