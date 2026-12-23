import https from 'node:https'
// Keep product-page fallback tests offline.
https.get = () => {
  throw Error('Offline test')
}
import assert from 'node:assert/strict'
const fake = 'sk-or-v1-' + 'x'.repeat(64)
const fakeGemini = 'AIzaSy' + 'x'.repeat(33)
const realFetch = globalThis.fetch
globalThis.fetch = async (url, options) => {
  if (url === 'https://t.me/dvachannel/195203?embed=1') {
    if (process.env.LIVE_TG === '1') return realFetch(url, options)
    return new Response(
      '<div data-post="dvachannel/195203"><div class="tgme_widget_message_text">Проверочный пост<br/>Текст для проверки предпросмотра.</div></div>'
    )
  }
  assert.equal(options.redirect, 'error')
  if (url.startsWith('https://generativelanguage.googleapis.com/')) {
    if (options.headers['x-goog-api-key'] !== fakeGemini) return new Response(null, { status: 401 })
    if (url.includes('/v1beta/models?'))
      return Response.json({ models: [{ name: 'models/gemini-2.5-flash' }] })
    const body = JSON.parse(options.body)
    const parts = body.contents[0].parts
    return Response.json({
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              {
                text: JSON.stringify({
                  title: parts.length > 1 ? 'Image' : 'Text',
                  category: 'Софт',
                  desc: 'Тест'
                })
              }
            ]
          }
        }
      ]
    })
  }
  if (options.headers.Authorization !== 'Bearer ' + fake) return new Response(null, { status: 401 })
  if (url === 'https://openrouter.ai/api/v1/key')
    return Response.json({ data: { label: fake, free_model_daily_requests: { remaining: 41 } } })
  assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
  const { messages, model } = JSON.parse(options.body)
  assert.equal(model, 'openrouter/free')
  assert(!JSON.stringify(messages).includes('98765/555'))
  const input = messages[1].content
  if (typeof input === 'string' && /Проверочный пост|xQc/i.test(input))
    await new Promise((resolve) => setTimeout(resolve, 1500))
  if (Array.isArray(input)) assert.match(input[1].image_url.url, /^data:image\/jpeg;base64,/)
  return Response.json({
    choices: [
      {
        message: {
          content: JSON.stringify({
            title: Array.isArray(input) ? 'Image' : 'Text',
            category: 'Софт',
            desc: 'Тест'
          })
        }
      }
    ]
  })
}
