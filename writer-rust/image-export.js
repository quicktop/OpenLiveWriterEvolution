import {isAttachment} from './parts.js'

const imageData = /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[a-z0-9+/]+=*$/i
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])$/i
export const DEFAULT_IMAGE_NAME_RULE = '{alt}'
// Keep URL suffixes for documents, but never pass them to attachment commands.
export const attachmentUrl = /^\s*(?:\.?\/)?(attachments\/[a-f0-9]{64}\.(?:png|jpg|webp|gif|avif))([?#].*?)?\s*$/
export const canExportImage = src => attachmentUrl.test(src) || imageData.test(src || '')

export function seoImageStem(value, fallback = 'image') {
 const clean = String(value ?? '').normalize('NFKC').toLowerCase()
  .replace(/\.(?:png|jpe?g|webp|gif|avif)$/i, '')
  .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-').replace(/^-+|-+$/g, '')
 const chars = []
 let length = 0
 for (const char of clean) {
  if (length + char.length > 80) break
  chars.push(char)
  length += char.length
 }
 const stem = chars.join('').replace(/-+$/, '') || (fallback ? seoImageStem(fallback, '') : 'image')
 return device.test(stem) || /^[0-9a-f]{64}$/.test(stem) ? 'image-' + stem : stem
}

export function imageNameFromRule(rule, {alt, title, article, index = 1}) {
 const tokens = {alt: alt || title || article || 'image', title, article, seq: String(index).padStart(3, '0')}
 return seoImageStem(String(rule || DEFAULT_IMAGE_NAME_RULE)
  .replace(/\{(alt|title|article|seq)\}/g, (_, token) => tokens[token] ? seoImageStem(tokens[token]) : ''), tokens.alt)
}

export async function exportLocalImage(invoke, {src, directory, name}) {
 if (!canExportImage(src)) throw Error('image')
 directory = directory.trim()
 if (!directory) throw Error('invalid-directory')
 name = seoImageStem(name)
 const attachment = attachmentUrl.exec(src)?.[1] ?? await invoke('save_attachment', {src})
 if (!isAttachment(attachment)) throw Error('image')
 return invoke('export_named_attachment', {src: attachment, directory, name})
}

// URLs may contain commas (data:), so split candidates the way browsers do.
export function srcsetCandidates(value) {
 const list = []
 const pattern = /[\s,]*(\S+)/y
 let match
 while ((match = pattern.exec(value))) {
  const url = match[1].replace(/,+$/, '')
  const start = match.index + match[0].length - match[1].length
  let size = 1
  if (url === match[1]) {
   const comma = value.indexOf(',', pattern.lastIndex)
   const next = comma < 0 ? value.length : comma
   size = parseFloat(value.slice(pattern.lastIndex, next)) || 1
   pattern.lastIndex = next
  }
  if (url) list.push({url, start, end:start + url.length, size})
 }
 return list
}
