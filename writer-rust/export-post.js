import {parseFragment, serialize} from 'parse5'
import Turndown from 'turndown'
import {htmlToMarkdown} from './source-tools.js'
import {attachmentUrl as attachment} from './image-export.js'

const raster = /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[a-z0-9+/]+=*$/i
export const PRINT_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'span',
 'br', 'hr', 'b', 'i', 'strong', 'em', 's', 'u', 'mark', 'small', 'sup', 'sub',
 'pre', 'code', 'blockquote', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'img',
 'figure', 'figcaption', 'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']

// Names the pictures that stopped an export: alt text when present, else the short file name.
export function missingList(missing) {
 const shown = missing.slice(0, 3).map(({path, label}) => {
  const file = path.slice(12, 20) + '…' + path.slice(path.lastIndexOf('.'))
  return label ? `${Array.from(label).slice(0, 40).join('')} (${file})` : file
 })
 return shown.join(', ') + (missing.length > shown.length ? ', …' : '')
}

export function escapeHtml(text) {
 return String(text ?? '').replace(/[&<>"']/g, char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
 })[char])
}

// URLs may contain commas (data:), so split candidates the way browsers do.
function srcsetCandidates(value) {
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

export async function prepareArticle(html, readAttachment, print = false) {
 const tree = parseFragment(String(html ?? ''))
 const files = new Map()
 const missing = new Map()
 let bytes = 0
 // Returns the relative (or, when printing, embedded) form of a local attachment URL.
 async function local(value, label) {
  const match = attachment.exec(value)
  if (!match) return value
  const [, path, suffix = ''] = match
  if (!files.has(path) && !missing.has(path)) {
   let data
   try { data = await readAttachment(path) } catch {}
   if (!raster.test(data)) {
    missing.set(path, label)
    return path
   }
   bytes += data.length
   if (bytes > 96 * 1024 * 1024) throw Error('size')
   files.set(path, data)
  }
  return print ? files.get(path) ?? path : path + suffix
 }
 function responsiveUrl(node) {
  const get = name => node.attrs.find(attr => attr.name === name)?.value
  return srcsetCandidates(get('srcset') || get('data-srcset') || '')
   .filter(({url}) => !print || attachment.test(url) || raster.test(url))
   .sort((a, b) => b.size - a.size)[0]?.url
 }
 // An image that only has a responsive list would vanish from Markdown and print output.
 function fallbackSource(node, pictureUrl) {
  const get = name => node.attrs.find(attr => attr.name === name)
  const src = get('src')
  const value = src?.value.trim()
  if (value && (!print || attachment.test(value) || raster.test(value))) return
  const lazy = get('data-src')?.value
  const fallback = responsiveUrl(node) || (attachment.test(lazy) && lazy) || pictureUrl
  if (!fallback) return
  if (src) src.value = fallback
  else node.attrs.push({name:'src', value:fallback})
 }
 async function walk(node, pictureUrl) {
  if (node.tagName === 'img') fallbackSource(node, pictureUrl)
  const label = node.attrs?.find(attr => attr.name === 'alt')?.value.trim() ?? ''
  // Printing only materializes image sources; everything else is stripped below.
  if (print && node.attrs) {
   node.attrs = node.attrs.filter(({name}) =>
    name === 'src' ? node.tagName === 'img' : ['alt', 'colspan', 'rowspan', 'start'].includes(name))
  }
  for (const attr of node.attrs ?? []) {
   if (['src', 'href', 'poster', 'data-src'].includes(attr.name)) {
    attr.value = await local(attr.value, label)
   } else if (attr.name === 'srcset' || attr.name === 'data-srcset') {
    let result = '', copied = 0
    for (const {url, start, end} of srcsetCandidates(attr.value)) {
     result += attr.value.slice(copied, start) + await local(url, label)
     copied = end
    }
    attr.value = result + attr.value.slice(copied)
   }
  }
  if (print && node.attrs) {
   node.attrs = node.attrs.filter(({name, value}) => name !== 'src' || raster.test(value))
  }
  // Capture the first usable source before print removes responsive attributes.
  let source
  for (const child of node.childNodes ?? []) {
   if (node.tagName === 'picture' && child.tagName === 'source') source ||= responsiveUrl(child)
   await walk(child, source)
  }
  if (node.content) await walk(node.content)
 }
 await walk(tree)
 if (missing.size) {
  throw Object.assign(Error('attachment'),
   {missing:Array.from(missing, ([path, label]) => ({path, label}))})
 }
 return {html:serialize(tree), files}
}

export function exportName(title) {
 const name = Array.from(String(title ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim())
  .slice(0, 80).join('').replace(/^[. ]+|[. ]+$/g, '')
 return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name) ? '_' + name : name || 'post'
}

export function formatArticle(format, title, html, lang) {
 const heading = title ? `<h1>${escapeHtml(title)}</h1>\n` : ''
 if (format === 'md') return htmlToMarkdown(heading + html, Turndown) + '\n'
 return `<!doctype html>\n<html lang="${lang === 'en' ? 'en' : 'zh-Hant'}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>\n${heading}${html}\n</body></html>\n`
}

const encoder = new TextEncoder()
const crcTable = Uint32Array.from({length:256}, (_, byte) => {
 for (let bit = 0; bit < 8; bit++) byte = (byte >>> 1) ^ (byte & 1 ? 0xedb88320 : 0)
 return byte
})

// Store already-compressed images verbatim. Entries use UTF-8 ZIP filenames.
export function articleArchive(name, content, files) {
 const parts = [], directory = []
 let offset = 0, directorySize = 0
 const entries = [[name, encoder.encode(content)]]
 for (const [path, data] of files) {
  entries.push([path, Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), char => char.charCodeAt(0))])
 }
 for (const [path, bytes] of entries) {
  const filename = encoder.encode(path)
  let crc = 0xffffffff
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]
  const header = new DataView(new ArrayBuffer(30))
  header.setUint32(0, 0x04034b50, true)
  header.setUint16(4, 20, true)
  header.setUint16(6, 0x800, true)
  header.setUint16(12, 33, true)
  header.setUint32(14, ~crc, true)
  header.setUint32(18, bytes.length, true)
  header.setUint32(22, bytes.length, true)
  header.setUint16(26, filename.length, true)
  parts.push(header.buffer, filename, bytes)
  const record = new Uint8Array(46)
  record.set(new Uint8Array(header.buffer, 4), 6)
  const view = new DataView(record.buffer)
  view.setUint32(0, 0x02014b50, true)
  view.setUint16(4, 20, true)
  view.setUint32(42, offset, true)
  directory.push(record, filename)
  directorySize += record.length + filename.length
  offset += 30 + filename.length + bytes.length
 }
 const end = new DataView(new ArrayBuffer(22))
 end.setUint32(0, 0x06054b50, true)
 end.setUint16(8, entries.length, true)
 end.setUint16(10, entries.length, true)
 end.setUint32(12, directorySize, true)
 end.setUint32(16, offset, true)
 return new Blob([...parts, ...directory, end.buffer], {type:'application/zip'})
}
