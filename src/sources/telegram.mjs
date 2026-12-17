import { parseDocument, DomUtils } from 'htmlparser2'
import { safeCover } from './covers.mjs'

export function telegramLink(source) {
  const m = source.match(
    /(?:^|[\s(<])(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([a-z][\w]{2,31})\/([1-9]\d{0,12})(?=[?#\s)>.,!]|\/?$)/i
  )
  if (!m) return null
  return m[1] + '/' + m[2]
}
function byClass(root, name) {
  return DomUtils.findOne((e) => e.attribs.class?.split(/\s+/).includes(name), root.children)
}
function content(node) {
  if (node.type === 'text') return node.data
  if (node.name === 'br') return '\n'
  if (node.name === 'img') return node.attribs.alt || ''
  if (['script', 'style'].includes(node.name)) return ''
  return (node.children || []).map(content).join('')
}
export function parseTelegram(html, id) {
  const doc = parseDocument(html)
  const root = DomUtils.findOne(
    (e) => e.attribs['data-post']?.toLowerCase() === id.toLowerCase(),
    doc.children
  )
  if (!root) return null
  const message = byClass(root, 'tgme_widget_message_text')
  const media =
    byClass(root, 'tgme_widget_message_photo_wrap') || byClass(root, 'tgme_widget_message_video_thumb')
  const preview = safeCover(media?.attribs.style?.match(/url\(['"]?(https:\/\/[^'")\s]+)/)?.[1])
  const text = message
    ? content(message)
        .replace(/\u00a0/g, ' ')
        .trim()
        .slice(0, 12000)
    : ''
  if (!text && !preview) return null
  const links = message
    ? DomUtils.findAll((e) => e.name === 'a', message.children).map((e) => e.attribs.href || '')
    : []
  const repo = [...links, ...text.split(/\s+/)]
    .map((link) => link.match(/^https?:\/\/github\.com\/([\w-]+\/[\w.-]+)(?:[/?#]|$)/i)?.[1])
    .find(Boolean)
    ?.replace(/\.git$/i, '')
  const first = text.split('\n')[0].trim()
  const slug = repo?.split('/')[1]
  const title =
    slug && first.toLowerCase().includes(slug.toLowerCase())
      ? first.slice(
          first.toLowerCase().indexOf(slug.toLowerCase()),
          first.toLowerCase().indexOf(slug.toLowerCase()) + slug.length
        )
      : slug || first || 'Telegram · ' + id
  const body = text.slice(first.length).trim() || text
  const paragraph = body.split(/\n\s*\n/)[0]
  const short = paragraph.length >= 80 ? paragraph : body
  const excerpt = short.length <= 550 ? short : short.slice(0, 547).replace(/\s+\S*$/, '') + '…'
  return { url: 'https://t.me/' + id, title: title.slice(0, 160), text, desc: excerpt, preview, repo }
}
export async function telegramPost(source, request = fetch) {
  const id = telegramLink(source)
  if (!id) return null
  const response = await request('https://t.me/' + id + '?embed=1', {
    redirect: 'error',
    signal: AbortSignal.timeout(9000)
  })
  if (!response.ok) throw Error('Telegram')
  const parts = []
  let size = 0
  for await (const bytes of response.body) {
    size += bytes.length
    if (size > 524288) throw Error('Telegram size')
    parts.push(bytes)
  }
  return parseTelegram(Buffer.concat(parts).toString(), id)
}
