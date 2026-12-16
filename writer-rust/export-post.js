import {parseFragment, serialize} from 'parse5'
import Turndown from 'turndown'
import {htmlToMarkdown} from './source-tools.js'

const attachment = /^\/?(attachments\/[a-f0-9]{64}\.(?:png|jpg|webp|gif|avif))$/
const raster = /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[a-z0-9+/]+=*$/i
export const PRINT_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'span',
 'br', 'hr', 'b', 'i', 'strong', 'em', 's', 'u', 'mark', 'small', 'sup', 'sub',
 'pre', 'code', 'blockquote', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'img',
 'figure', 'figcaption', 'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']

export function escapeHtml(text) {
 return String(text ?? '').replace(/[&<>"']/g, char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
 })[char])
}

export async function prepareArticle(html, readAttachment, print = false) {
 const tree = parseFragment(String(html ?? ''))
 const files = new Map()
 let bytes = 0
 async function walk(node) {
  for (const attr of node.attrs ?? []) {
   if (attr.name !== 'src' && attr.name !== 'href') continue
   const path = attachment.exec(attr.value)?.[1]
   if (path && (!print || node.tagName === 'img' && attr.name === 'src')) {
    if (!files.has(path)) {
     const data = await readAttachment(path)
     if (!raster.test(data)) throw Error('attachment')
     bytes += data.length
     if (bytes > 96 * 1024 * 1024) throw Error('size')
     files.set(path, data)
    }
    attr.value = print ? files.get(path) : path
   } else if (print && !raster.test(attr.value)) {
    attr.value = ''
   }
  }
  if (print && node.attrs) {
   node.attrs = node.attrs.filter(({name, value}) =>
    name === 'src' ? node.tagName === 'img' && raster.test(value)
     : ['alt', 'colspan', 'rowspan', 'start'].includes(name))
  }
  for (const child of node.childNodes ?? []) await walk(child)
  if (node.content) await walk(node.content)
 }
 await walk(tree)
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
