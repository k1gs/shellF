function encodeCanvas(canvas) {
  for (const quality of [0.88, 0.73, 0.57, 0.4]) {
    const result = canvas.toDataURL('image/jpeg', quality)
    if (result.startsWith('data:image/jpeg;') && result.length < 1398000) return result
  }
  throw Error('Слишком большое изображение. Обрежь скриншот.')
}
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
    return encodeCanvas(canvas)
  } finally {
    bmp.close()
  }
}
function detectPhotoRect(img) {
  const nw = img.naturalWidth,
    nh = img.naturalHeight
  if (!nw || !nh) return { x: 0, y: 0, w: 1, h: 1 }
  const sw = Math.min(160, nw),
    sh = Math.max(1, Math.round((nh / nw) * sw))
  const canvas = document.createElement('canvas')
  canvas.width = sw
  canvas.height = sh
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(img, 0, 0, sw, sh)
  const { data } = ctx.getImageData(0, 0, sw, sh)
  const px = (x, y) => {
    const i = (y * sw + x) * 4
    return [data[i], data[i + 1], data[i + 2]]
  }
  const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])
  // Detect uniform side bars (e.g. letterboxed screenshots)
  const bgL = px(1, Math.floor(sh * 0.5)),
    bgR = px(sw - 2, Math.floor(sh * 0.5))
  const colUniform = (x, bg) => {
    let diff = 0
    for (let y = 0; y < sh; y += 3) if (dist(px(x, y), bg) > 36) diff++
    return diff / (sh / 3) < 0.08
  }
  let left = 0,
    right = sw - 1
  while (left < sw * 0.35 && colUniform(left, bgL)) left++
  while (right > sw * 0.65 && colUniform(right, bgR)) right--
  const cw = Math.max(1, right - left + 1)
  if (nh / nw < 1.3) {
    return { x: left / sw, y: 0, w: cw / sw, h: 1 }
  }
  // Tall mobile screenshot (e.g. Ozon / Wildberries): find the main photo block
  const topBg = px(Math.floor((left + right) / 2), Math.min(sh - 1, Math.floor(sh * 0.015)))
  const botBg = px(Math.floor((left + right) / 2), Math.max(0, Math.floor(sh * 0.92)))
  const rowScore = []
  for (let y = 0; y < sh; y++) {
    let meanR = 0,
      meanG = 0,
      meanB = 0,
      n = 0,
      bgLike = 0
    for (let x = left + 2; x <= right - 2; x += 2) {
      const c = px(x, y)
      meanR += c[0]
      meanG += c[1]
      meanB += c[2]
      n++
      if (dist(c, topBg) < 42 || dist(c, botBg) < 42) bgLike++
    }
    meanR /= n || 1
    meanG /= n || 1
    meanB /= n || 1
    let spread = 0
    for (let x = left + 2; x <= right - 2; x += 2) {
      spread += dist(px(x, y), [meanR, meanG, meanB])
    }
    spread /= n || 1
    // A photo row is neither mostly status-bar/UI background nor a flat solid bar
    const content = bgLike / (n || 1) < 0.72 && spread > 16
    rowScore.push(content)
  }
  // Skip top status bar (~4%) and bottom nav bar (~12%)
  const startY = Math.floor(sh * 0.04),
    endY = Math.floor(sh * 0.88)
  let bestStart = startY,
    bestEnd = Math.min(endY, startY + cw),
    bestLen = 0
  let curStart = -1,
    gap = 0
  for (let y = startY; y <= endY; y++) {
    if (rowScore[y]) {
      if (curStart === -1) curStart = y
      gap = 0
    } else if (curStart !== -1) {
      gap++
      if (gap > Math.max(4, Math.floor(sh * 0.025))) {
        const len = y - gap - curStart
        if (len > bestLen) {
          bestLen = len
          bestStart = curStart
          bestEnd = y - gap
        }
        curStart = -1
        gap = 0
      }
    }
  }
  if (curStart !== -1) {
    const len = endY - curStart
    if (len > bestLen) {
      bestLen = len
      bestStart = curStart
      bestEnd = endY
    }
  }
  if (bestLen < cw * 0.45) {
    // Fallback to upper-middle square-ish card area
    const y0 = Math.round(sh * 0.08)
    const h0 = Math.min(sh - y0, Math.round(cw * 1.15))
    return { x: left / sw, y: y0 / sh, w: cw / sw, h: h0 / sh }
  }
  return {
    x: left / sw,
    y: bestStart / sh,
    w: cw / sw,
    h: Math.max(0.15, (bestEnd - bestStart) / sh)
  }
}
function cropImage(img, rect) {
  const sx = Math.max(0, Math.round(rect.x * img.naturalWidth))
  const sy = Math.max(0, Math.round(rect.y * img.naturalHeight))
  const sw = Math.max(16, Math.min(img.naturalWidth - sx, Math.round(rect.w * img.naturalWidth)))
  const sh = Math.max(16, Math.min(img.naturalHeight - sy, Math.round(rect.h * img.naturalHeight)))
  const scale = Math.min(1, 1920 / Math.max(sw, sh))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(sw * scale))
  canvas.height = Math.max(1, Math.round(sh * scale))
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
  return encodeCanvas(canvas)
}
function openCropper(preview, src, onApply, onCancel) {
  preview.classList.remove('zoom')
  preview.innerHTML = `<div class="cropPanel">
    <div class="cropStage">
      <img src="${esc(src)}" alt="Обрезка скриншота" draggable="false">
      <div class="cropBox" data-drag="move">
        <span class="cropHandle nw" data-drag="nw"></span>
        <span class="cropHandle ne" data-drag="ne"></span>
        <span class="cropHandle sw" data-drag="sw"></span>
        <span class="cropHandle se" data-drag="se"></span>
      </div>
    </div>
    <div class="cropTools">
      <button type="button" class="soft" data-ratio="auto">Авто</button>
      <button type="button" class="soft" data-ratio="1">1:1</button>
      <button type="button" class="soft" data-ratio="0.75">3:4</button>
      <button type="button" class="soft" data-ratio="1.333">4:3</button>
      <button type="button" class="soft" data-ratio="full">Всё</button>
    </div>
    <div class="cropActions">
      <button type="button" class="primary" data-crop="apply">Применить обрезку</button>
      <button type="button" class="soft" data-crop="cancel">Отмена</button>
    </div>
  </div>`
  const stage = preview.querySelector('.cropStage')
  const img = stage.querySelector('img')
  const cropBox = stage.querySelector('.cropBox')
  let rect = { x: 0.05, y: 0.05, w: 0.9, h: 0.9 }
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
  const sync = () => {
    cropBox.style.left = rect.x * 100 + '%'
    cropBox.style.top = rect.y * 100 + '%'
    cropBox.style.width = rect.w * 100 + '%'
    cropBox.style.height = rect.h * 100 + '%'
  }
  const applyRatio = (mode) => {
    if (mode === 'full') rect = { x: 0, y: 0, w: 1, h: 1 }
    else if (mode === 'auto') rect = detectPhotoRect(img)
    else {
      const target = Number(mode)
      const imgAspect = (img.naturalWidth || 1) / (img.naturalHeight || 1)
      let w = 0.88,
        h = (w * imgAspect) / target
      if (h > 0.88) {
        h = 0.88
        w = (h * target) / imgAspect
      }
      rect = { x: (1 - w) / 2, y: Math.min(0.15, (1 - h) / 2), w, h }
    }
    sync()
  }
  img.onload = () => {
    rect =
      img.naturalHeight > img.naturalWidth * 1.3
        ? detectPhotoRect(img)
        : { x: 0.04, y: 0.04, w: 0.92, h: 0.92 }
    sync()
  }
  if (img.complete && img.naturalWidth) img.onload()
  let drag = null
  const startDrag = (e) => {
    const mode = e.target.dataset?.drag
    if (!mode) return
    e.preventDefault()
    const bounds = stage.getBoundingClientRect()
    drag = {
      mode,
      x0: e.clientX,
      y0: e.clientY,
      bw: bounds.width || 1,
      bh: bounds.height || 1,
      start: { ...rect }
    }
    cropBox.setPointerCapture?.(e.pointerId)
  }
  const moveDrag = (e) => {
    if (!drag) return
    e.preventDefault()
    const dx = (e.clientX - drag.x0) / drag.bw
    const dy = (e.clientY - drag.y0) / drag.bh
    const s = drag.start,
      min = 0.12
    if (drag.mode === 'move') {
      rect.x = clamp(s.x + dx, 0, 1 - s.w)
      rect.y = clamp(s.y + dy, 0, 1 - s.h)
    } else {
      let x1 = s.x,
        y1 = s.y,
        x2 = s.x + s.w,
        y2 = s.y + s.h
      if (drag.mode.includes('w')) x1 = clamp(s.x + dx, 0, x2 - min)
      if (drag.mode.includes('e')) x2 = clamp(s.x + s.w + dx, x1 + min, 1)
      if (drag.mode.includes('n')) y1 = clamp(s.y + dy, 0, y2 - min)
      if (drag.mode.includes('s')) y2 = clamp(s.y + s.h + dy, y1 + min, 1)
      rect = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
    }
    sync()
  }
  const endDrag = () => {
    drag = null
  }
  cropBox.addEventListener('pointerdown', startDrag)
  cropBox.addEventListener('pointermove', moveDrag)
  cropBox.addEventListener('pointerup', endDrag)
  cropBox.addEventListener('pointercancel', endDrag)
  for (const b of preview.querySelectorAll('[data-ratio]')) {
    b.onclick = () => applyRatio(b.dataset.ratio)
  }
  preview.querySelector('[data-crop=apply]').onclick = () => {
    try {
      onApply(cropImage(img, rect))
    } catch (e) {
      toast(e.name === 'Error' ? e.message : 'Не удалось обрезать изображение')
    }
  }
  preview.querySelector('[data-crop=cancel]').onclick = onCancel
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
        '</a><div class="shotButtons">' +
        btn('crop', 'crop', 'Обрезать', 'soft') +
        btn('detach', 'x', 'Убрать') +
        '</div>'
      : ''
    if (src) {
      if (typeof refresh === 'function') refresh()
      preview.querySelector('[data-a=crop]').onclick = () => {
        openCropper(
          preview,
          src,
          (cropped) => {
            change = cropped
            render()
            toast('Скриншот обрезан')
          },
          render
        )
      }
      preview.querySelector('[data-a=detach]').onclick = () => {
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
  if (
    /sk-or-(?:v1-)?[\w.-]{12,}|AIza[\w-]{20,}|AQ\.[\w.-]{20,}/.test(e.clipboardData.getData('text/plain'))
  ) {
    e.preventDefault()
    toast('Вставь ключ в Настройки → ИИ')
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
