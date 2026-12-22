function routerPanel() {
  const isGemini = data.aiProvider === 'gemini' || data.aiProvider === 'vertex'
  const providerTitle =
    data.aiProvider === 'vertex'
      ? 'Vertex AI Express (Gemini)'
      : isGemini
        ? 'Google AI Studio (Gemini)'
        : data.ai
          ? 'OpenRouter'
          : 'ИИ (Gemini / OpenRouter)'
  const modelLine = data.aiModel
    ? 'Модель <b>' + esc(data.aiModel) + '</b> · доступ только владельцу'
    : isGemini
      ? 'По умолчанию <b>gemini-2.5-flash</b> → <b>gemini-2.5-flash-lite</b> · доступ только владельцу'
      : data.ai
        ? 'Модель <b>openrouter/free</b> · доступ только владельцу'
        : 'Поддерживаются <b>Google AI / Vertex</b> (<code>AIza…</code>, <code>AQ.…</code>) и <b>OpenRouter</b> (<code>sk-or-…</code>) · доступ только владельцу'
  const presets = isGemini
    ? [
        'gemini-3.5-flash-lite',
        'gemini-3.1-flash-lite',
        'gemini-2.5-flash-lite',
        'gemini-2.5-flash',
        'gemini-3.8-flash',
        'gemini-3.6-flash'
      ]
    : ['openrouter/free']
  return `<div class="routerPanel">
 <h3>${providerTitle} <small>${data.unreadable ? 'Не удалось прочитать ключ. Введи его заново' : data.ai ? (data.saved ? 'Ключ сохранён' : 'Ключ из окружения') : 'Не подключён'}</small></h3>
 <p>${modelLine}</p>
 <form id="routerForm" autocomplete="off" method="dialog">
 <label for="routerKey">${data.ai ? 'Заменить ключ' : 'API-ключ'}</label>
 <input id="routerKey" type="password" autocomplete="off" spellcheck="false" autocapitalize="none" required maxlength="512" placeholder="AQ.… / AIza… / sk-or-v1-…">
 <p>Ключ сохраняется на сервере в зашифрованном виде. Вставленные картинки автоматически отправляются выбранному провайдеру. Личные заметки остаются в shellF.</p>
 <div class="actions"><button class="primary">Проверить и сохранить</button>
 ${data.ai ? btn('checkKey', 'refresh-cw', 'Проверить') : ''}
 ${data.saved || data.unreadable ? btn('removeKey', 'trash-2', 'Удалить ключ') : ''}</div>
 </form>
 <form id="modelForm" autocomplete="off" method="dialog">
 <label for="routerModel">Модель (необязательно · пусто = авто)</label>
 <input id="routerModel" list="modelPresets" autocomplete="off" spellcheck="false" autocapitalize="none" maxlength="120" value="${esc(data.aiModel || '')}" placeholder="${isGemini ? 'Например: gemini-3.5-flash-lite' : 'openrouter/free'}">
 <datalist id="modelPresets">${presets.map((m) => '<option value="' + esc(m) + '"></option>').join('')}</datalist>
 <div class="actions">${btn('saveModel', 'sliders-horizontal', 'Сохранить модель', 'soft')}</div>
 </form><div id="routerStatus" role="status"></div>
 ${data.ai ? '<hr><p>Тест отправит два примера про LocalSend и Obsidian. До 4 запросов с учётом повторов. Библиотека не используется.</p>' + btn('testRouter', 'flask-conical', 'Проверить пост и скриншот', 'soft') + '<div id="examples" aria-live="polite"></div>' : ''}
 </div>`
}
function connectRouter() {
  const form = $('#routerForm')
  if (!form) return
  const panel = form.closest('.routerPanel'),
    field = $('#routerKey'),
    feedback = $('#routerStatus')
  const lock = (value) => panel.querySelectorAll('button,input').forEach((el) => (el.disabled = value))
  const configure = async (action) => {
    if (!window.isSecureContext) {
      feedback.textContent = 'Для ключа нужен HTTPS или localhost'
      return
    }
    const payload = action === 'set' ? { action, key: field.value.trim() } : { action }
    field.value = ''
    lock(true)
    feedback.textContent = action === 'remove' ? 'Отключаю…' : 'Проверяю ключ…'
    try {
      const result = await api('router', payload)
      await load()
      const status = $('#routerStatus')
      if (status)
        status.textContent =
          action === 'remove'
            ? result.configured
              ? 'Сохранённый ключ удалён. Активен ключ из окружения.'
              : 'Ключ удалён с сервера.'
            : (action === 'check' ? 'Ключ действует' : 'Ключ сохранён') +
              (result.remaining != null
                ? ' · Осталось бесплатных запросов на сегодня: ' + result.remaining
                : '')
    } catch (e) {
      feedback.textContent = e.message
    } finally {
      lock(false)
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault()
    configure('set')
  }
  const check = panel.querySelector('[data-a=checkKey]'),
    remove = panel.querySelector('[data-a=removeKey]'),
    saveModel = panel.querySelector('[data-a=saveModel]'),
    modelForm = panel.querySelector('#modelForm'),
    modelField = panel.querySelector('#routerModel'),
    test = panel.querySelector('[data-a=testRouter]')
  if (check) check.onclick = () => configure('check')
  if (remove) remove.onclick = () => configure('remove')
  const applyModel = async () => {
    lock(true)
    feedback.textContent = 'Сохраняю модель…'
    try {
      const res = await api('router', { action: 'model', model: modelField.value.trim() })
      await load()
      const status = $('#routerStatus')
      if (status) status.textContent = res.model ? 'Выбрана модель: ' + res.model : 'Включён автовыбор модели'
    } catch (e) {
      feedback.textContent = e.message
    } finally {
      lock(false)
    }
  }
  if (saveModel) saveModel.onclick = applyModel
  if (modelForm)
    modelForm.onsubmit = (e) => {
      e.preventDefault()
      applyModel()
    }
  if (test)
    test.onclick = async () => {
      const output = $('#examples')
      output.replaceChildren()
      lock(true)
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 800
        canvas.height = 300
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#101421'
        ctx.fillRect(0, 0, 800, 300)
        ctx.fillStyle = '#baa3ff'
        ctx.font = 'bold 52px sans-serif'
        ctx.fillText('Obsidian', 42, 95)
        ctx.fillStyle = 'white'
        ctx.font = '30px sans-serif'
        ctx.fillText('Заметки в Markdown и связи между ними.', 42, 167)
        ctx.fillText('Храните файлы на своём устройстве.', 42, 222)
        const samples = [
          [
            'Пост',
            {
              source:
                'Нашёл утилиту LocalSend. Можно перекидывать файлы с телефона на ПК через локальную сеть без облака и регистрации.'
            }
          ],
          ['Скриншот', { shot: canvas.toDataURL('image/jpeg', 0.9) }]
        ]
        for (const [name, payload] of samples) {
          if (!panel.isConnected) break
          const row = document.createElement('p')
          output.append(row)
          row.textContent = name + ' · Обработка…'
          try {
            const r = await api('analyze', { ...payload, ai: true })
            const success = /^Описание от (?:OpenRouter|Gemini)/.test(r.status)
            row.textContent = [name, r.status, ...(success ? [r.title, r.category, r.desc] : [])]
              .filter(Boolean)
              .join(' · ')
            for (const d of r.diagnostics || []) {
              const line = document.createElement('small')
              line.style.display = 'block'
              line.textContent = [
                '№' + d.attempt,
                d.model,
                d.http && 'HTTP ' + d.http,
                d.finish,
                d.issue,
                d.tokens != null && d.tokens + ' ток.',
                d.reasoning != null && d.reasoning + ' на рассуждение',
                (d.ms / 1000).toFixed(1) + ' с'
              ]
                .filter(Boolean)
                .join(' · ')
              row.append(line)
            }
          } catch (e) {
            row.textContent = name + ' · ' + e.message
          }
        }
      } finally {
        lock(false)
      }
    }
}
