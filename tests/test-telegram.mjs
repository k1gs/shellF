import assert from 'node:assert/strict'
import { telegramLink, parseTelegram, telegramPost } from '../src/sources/telegram.mjs'
const id = 'channel/123'
assert.equal(telegramLink('https://t.me/s/channel/123?single'), id)
assert.equal(telegramLink('t.me/channel/123'), id)
for (const address of [
  'https://t.me/c/1234/1',
  'https://t.me/+abcdef',
  'https://t.me.fake/channel/123',
  'https://example.org/t.me/channel/123'
])
  assert.equal(telegramLink(address), null)
const html =
  '<div data-post="channel/123"><div class="tgme_widget_message_video_thumb" style="background-image:url(https://cdn4.telesco.pe/file/example)"></div><div class="tgme_widget_message_text js-message_text"><b>Проект Cool-App</b><br/><br/>Текст &amp; <a href="https://github.com/dev/cool-app">ссылка</a></div></div>'
assert.equal(parseTelegram(html, 'channel/124'), null)
const sample = await telegramPost('https://t.me/channel/123?utm=test', async (url, opts) => {
  assert.equal(url, 'https://t.me/channel/123?embed=1')
  assert.equal(opts.redirect, 'error')
  return new Response(html)
})
assert.equal(sample.title, 'Cool-App')
assert.equal(sample.desc, 'Текст & ссылка')
assert.equal(sample.repo, 'dev/cool-app')
assert.equal(sample.preview, 'https://cdn4.telesco.pe/file/example')
console.log('PASS Telegram parsing, links, private posts, HTML entities, media')
