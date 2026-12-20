import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const rootDir = fileURLToPath(new URL('..', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'shellf-pwa-'))
const server = spawn(
  process.execPath,
  [
    '--import',
    pathToFileURL(join(rootDir, 'tests', 'mock-router.mjs')).href,
    join(rootDir, 'src', 'server.mjs')
  ],
  {
    env: { ...process.env, PORT: '4197', HOST: '127.0.0.1', DATA_DIR: dir, OPENROUTER_API_KEY: '' }
  }
)
let browser
try {
  await once(server.stdout, 'data')
  const launch = process.env.BROWSER_EXECUTABLE
    ? { executablePath: process.env.BROWSER_EXECUTABLE, headless: true }
    : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true }
  browser = await chromium.launch(launch)
  const page = await browser.newPage({ viewport: { width: 390, height: 820 } })
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => console.log(e.message))
  await page.goto('http://127.0.0.1:4197/')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await page.reload()
  async function checkMobile() {
    const issues = await page.evaluate(() => {
      const scope = document.querySelector('dialog[open]') || document.body
      const small = [...scope.querySelectorAll('button,input,select,textarea')]
        .filter((el) => {
          const r = el.getBoundingClientRect()
          return r.height && r.width && (r.height < 47 || r.width < 47)
        })
        .map((el) => [el.dataset.a || el.name, el.offsetWidth, el.offsetHeight])
      if (scope.scrollWidth > innerWidth + 1) small.push(['overflow', scope.scrollWidth, innerWidth])
      return small
    })
    assert.deepEqual(issues, [])
  }
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 740 })
    await checkMobile()
    await page.click('#dock [data-a=add]')
    await checkMobile()
    await page.click('dialog .close')
    await page.click('#dock [data-a="nav:3"]')
    await page.locator('article').first().click()
    await checkMobile()
    await page.click('[data-a^="edit:"]')
    await checkMobile()
    await page.click('dialog .close')
  }
  console.log('PASS mobile tap targets and width')
  await page.click('header .mobile')
  await page.click('aside [data-a="nav:15"]')
  await page.waitForSelector('#installPanel h3')
  await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt')))
  await page.waitForSelector('#installPanel button')
  const share = async (file) => {
    await page.evaluate(async (file) => {
      const f = document.createElement('form')
      f.method = 'post'
      f.action = '/share'
      f.enctype = 'multipart/form-data'
      const input = document.createElement('input')
      if (file === 'telegram') {
        input.name = 'url'
        input.value = 'https://t.me/c/98765/555'
        const caption = document.createElement('input')
        caption.name = 'text'
        caption.value = 'Бонус на домен'
        f.append(caption)
      } else if (file) {
        input.type = 'file'
        input.name = 'image'
        const files = new DataTransfer()
        files.items.add(new File([await (await fetch('/192.png')).blob()], 'shot.png', { type: 'image/png' }))
        input.files = files.files
      } else {
        input.name = 'text'
        input.value = 'Check https://example.org/example'
      }
      f.append(input)
      document.body.append(f)
      f.submit()
    }, file)
  }
  await share(false)
  await page.fill('#auth [name=name]', 'tester')
  await page.fill('#auth [name=pass]', crypto.randomUUID())
  await page.click('#auth button.primary')
  await page.waitForSelector('#editor')
  assert.equal(await page.inputValue('[name=source]'), 'https://example.org/example')
  console.log('PASS shared URL after login')
  await page.request.post('http://127.0.0.1:4197/router', { data: { key: 'sk-or-v1-' + 'x'.repeat(64) } })
  await page.goto('http://127.0.0.1:4197/')
  await page.click('#dock [data-a=add]')
  await page.fill('[name=source]', 'https://t.me/dvachannel/195203')
  await page.click('[data-a=parse]')
  await page.waitForFunction(
    () => document.querySelector('[name=title]').value && document.querySelector('[data-a=parse]').disabled,
    null,
    { timeout: 14000 }
  )
  await page.fill('[name=title]', 'Моя правка')
  await page.waitForFunction(() => !document.querySelector('[data-a=parse]').disabled)
  assert.equal(await page.inputValue('[name=title]'), 'Моя правка')
  assert.equal(await page.inputValue('[name=desc]'), 'Тест')
  console.log('PASS Telegram draft before AI and preserved edits')
  await page.click('dialog .close')
  await page.click('header .mobile')
  await page.click('aside [data-a="nav:15"]')
  await page.waitForSelector('#botPanel input[type=password]')
  await page.click('[data-a=checkKey]')
  await page.waitForFunction(() =>
    document.querySelector('#routerStatus').textContent.includes('Ключ действует')
  )
  console.log('PASS Telegram settings and independent OpenRouter controls')
  await share('telegram')
  await page.waitForFunction(() => document.querySelector('[name=title]')?.value === 'Text')
  assert.equal(await page.inputValue('[name=source]'), 'Бонус на домен\nhttps://t.me/c/98765/555')
  console.log('PASS Android share text plus private Telegram URL')
  await share(true)
  await page.waitForSelector('.shotPreview img')
  await page.waitForFunction(() => document.querySelector('#editor [name=title]')?.value === 'Image')
  await page.click('[data-a=crop]')
  await page.waitForSelector('.cropPanel')
  await checkMobile()
  await page.click('[data-ratio="1"]')
  await page.click('[data-crop=apply]')
  await page.waitForSelector('.cropPanel', { state: 'hidden' })
  assert.equal(await page.inputValue('#editor [name=title]'), 'Image')
  console.log('PASS mobile screenshot crop without resetting parsed fields')
  await page.fill('#editor [name=tags]', '#ДОМЕНЫ #халява #домены')
  await page.click('#editor button.primary')
  await page.waitForSelector('#editor', { state: 'hidden' })
  await page.reload()
  await page.click('article')
  await page.click('[data-a="tag:домены"]')
  assert.equal(await page.inputValue('.search input'), '#домены')
  assert.equal(await page.locator('article').count(), 1)
  await page.fill('.search input', '#домены #халява')
  assert.equal(await page.locator('article').count(), 1)
  await page.fill('.search input', 'халява image')
  assert.equal(await page.locator('article').count(), 1)
  await page.fill('.search input', '#домены #тест')
  assert.equal(await page.locator('article').count(), 0)
  console.log('PASS mobile tag save, reload, click and combined search')
  console.log('PASS shared PNG and automatic analysis')
  await page.route('https://shikimori.io/system/**', async (route) => {
    await route.fulfill({
      contentType: 'image/png',
      body: await (await page.request.get('http://127.0.0.1:4197/192.png')).body()
    })
  })
  await page.route('**/analyze', (route) =>
    route.fulfill({
      json: {
        title: 'Манга с постером',
        category: 'Манга',
        desc: 'Завязка истории.',
        tags: ['драма'],
        meta: '1989',
        catalog: 'https://shikimori.io/mangas/2',
        preview: 'https://shikimori.io/system/mangas/original/2.jpg',
        provider: 'Shikimori',
        status: 'Из каталога'
      }
    })
  )
  await page.click('#dock [data-a=add]')
  await page.fill('[name=source]', 'https://shikimori.io/mangas/2')
  await page.click('[data-a=parse]')
  await page.waitForFunction(() => document.querySelector('[name=title]').value === 'Манга с постером')
  await page.click('#editor button.primary')
  await page.waitForSelector('#editor', { state: 'hidden' })
  await page.reload()
  const card = page.locator('article').filter({ hasText: 'Манга с постером' }).first()
  await card.click()
  await page.waitForSelector('.readerMedia img')
  assert.match(await page.innerText('.readerBody'), /1989/)
  assert.match(await page.innerText('.readerBody'), /Завязка/)
  assert.equal(await page.locator('.readerLinks a').count(), 1)
  await page.click('.stateBar button:has-text("На хранении")')
  await page.waitForSelector('.stateBar button.active:has-text("На хранении")')
  await page.click('.stateBar button:has-text("Готово")')
  await page.waitForSelector('.stateBar button.active:has-text("Готово")')
  await page.click('dialog .close')
  await page.click('#dock [data-a="nav:3"]')
  await page.click('[data-a="sfilter:Готово"]')
  assert.equal(await page.locator('article').count(), 1)
  await page.selectOption('#sortSelect', 'title')
  assert.equal(await page.locator('article').count(), 1)
  console.log('PASS catalog cover, description, year, quick status change, filter and sort')
} finally {
  await browser?.close()
  const done = once(server, 'exit')
  server.kill()
  await done
  rmSync(dir, { recursive: true, force: true })
}
