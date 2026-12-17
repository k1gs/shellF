function connectBot() {
  const panel = $('#botPanel')
  if (!panel) return
  const info = data.bot || {}
  panel.innerHTML =
    '<h3>Telegram ' +
    (info.name ? '@' + esc(info.name) : '') +
    '</h3>' +
    '<p>Только для владельца. Перешли боту пост, ссылку или фото. Если включён OpenRouter, он получит текст и фото для разбора. В библиотеку попадёт только подтверждённая карточка.</p>' +
    (info.name
      ? '<p>' +
        (info.linked
          ? 'Аккаунт привязан. Команда /help покажет подсказки.'
          : 'Открой одноразовую ссылку и нажми «Запустить». Ссылка действует 10 минут, не пересылай её.') +
        '</p>' +
        (info.linked
          ? ''
          : '<button type="button" data-bot="pair" class="soft">Новая ссылка для привязки</button>') +
        '<button type="button" data-bot="remove">Отключить и удалить токен</button>'
      : '<p>Создай отдельного бота у <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a> командой /newbot. Токен хранится зашифрованным на сервере.</p><form autocomplete="off"><input type="password" required maxlength="120" aria-label="Токен Telegram" placeholder="Токен BotFather"><button class="primary">Подключить бота</button></form>') +
    '<p role="status"></p>'
  const status = panel.querySelector('[role=status]')
  status.textContent = info.issue || ''
  if (info.link && !info.linked) {
    const a = document.createElement('a')
    a.textContent = 'Привязать мой Telegram ↗'
    a.href = info.link
    a.target = '_blank'
    a.rel = 'noreferrer'
    status.append(a)
  }
  async function configure(action, token) {
    if (!window.isSecureContext) {
      status.textContent = 'Нужен HTTPS или localhost'
      return
    }
    panel.querySelectorAll('button').forEach((b) => (b.disabled = true))
    status.textContent = 'Обновляю подключение…'
    try {
      const info = await api('bot', { action, token })
      if (!panel.isConnected) return
      data.bot = info
      connectBot()
    } catch (e) {
      status.textContent = e.message
      panel.querySelectorAll('button').forEach((b) => (b.disabled = false))
    }
  }
  panel.querySelectorAll('[data-bot]').forEach((b) => (b.onclick = () => configure(b.dataset.bot)))
  const form = panel.querySelector('form')
  if (form)
    form.onsubmit = (e) => {
      e.preventDefault()
      const field = form.querySelector('input'),
        value = field.value.trim()
      field.value = ''
      configure('set', value)
    }
}
