import {parseFragment} from 'parse5'
import {isAttachment, splitImages} from './parts.js'
import {check as checkOptions} from './publish-options.js'

const token = /\{\{\s*[\p{L}\p{N}_][\p{L}\p{N}_. -]*\s*\}\}/u
const control = /\p{Cc}/u
const imageLimit = 12 * 1024 * 1024

function webUrl(value) {
 try {
  const url = new URL(value)
  return /^https?:$/.test(url.protocol) && !!url.hostname && !url.username && !url.password
 } catch {
  return false
 }
}

function validImage(src) {
 if (typeof src !== 'string') return false
 const comma = src.indexOf(',')
 const type = src.slice(0, comma).toLowerCase()
 const data = src.slice(comma + 1)
 if (comma < 0 || !data.length || data.length > imageLimit * 4 / 3 ||
     data.length % 4 || /[^a-z0-9+/=]/i.test(data) || data.slice(0, -2).includes('=')) return false
 try {
  const tail = data.slice(-4)
  if (btoa(atob(tail)) !== tail) return false
  const bytes = atob(data.slice(0, 344))
  switch (type) {
   case 'data:image/png;base64': return bytes.startsWith('\x89PNG\r\n\x1a\n')
   case 'data:image/jpeg;base64': return bytes.startsWith('\xff\xd8\xff')
   case 'data:image/gif;base64': return /^GIF8[79]a/.test(bytes)
   case 'data:image/webp;base64': return bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP'
   case 'data:image/avif;base64': {
    const brand = offset => /^(avif|avis)$/.test(bytes.slice(offset, offset + 4))
    const size = new DataView(Uint8Array.from(bytes.slice(0, 4), c => c.charCodeAt(0)).buffer)
    if (bytes.slice(4, 8) !== 'ftyp') return false
    const end = Math.min(bytes.length, Math.min(256, Math.max(16, size.getUint32(0))))
    if (brand(8)) return true
    for (let offset = 16; offset < end; offset += 4) if (brand(offset)) return true
    return false
   }
   default: return false
  }
 } catch {
  return false
 }
}

/**
 * Inspect the exact publish snapshot. readAttachment is a local-only reader
 * that resolves to the attachment data URL and rejects missing/corrupt files.
 */
export async function checkPreflight({draft, options, seo, readAttachment}) {
 const issues = []
 const block = (code, index) => issues.push({severity:'blocking', code, index})
 const warn = (code, index) => issues.push({severity:'warning', code, index})
 const title = draft?.title ?? ''
 const html = draft?.html ?? ''
 if (!title.trim()) warn('missingTitle')
 if (token.test(title) || token.test(options?.excerpt || '') || token.test(options?.slug || '') ||
     ['title', 'description', 'focus', 'canonical'].some(key => token.test(seo?.[key] || ''))) warn('metadataToken')
 if (options) {
  const {slug, featured, ...fields} = options
  if (slug != null && (typeof slug !== 'string' || [...slug].length > 200 || /[/?#]/.test(slug) || control.test(slug))) block('slug')
  else if (/\s/.test(slug?.trim() || '')) warn('slugSpace')
  try {
   checkOptions(Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null)))
   if (featured != null && (!Number.isSafeInteger(featured) || featured < 0)) block('metadata')
  } catch {
   block('metadata')
  }
 }
 if (seo) {
  const active = ['yoast', 'rankmath'].includes(seo.plugin)
  if (![undefined, '', 'none', 'yoast', 'rankmath'].includes(seo.plugin) ||
      ![undefined, '', 'posts', 'pages'].includes(seo.kind) ||
      (seo.noindex != null && typeof seo.noindex !== 'boolean')) block('seo')
  if (active) {
   for (const [key, max] of Object.entries({title:300, description:1000, focus:200, canonical:2048})) {
    const raw = seo[key] === undefined ? '' : seo[key]
    const value = typeof raw === 'string' ? raw.trim() : ''
    if (typeof raw !== 'string' || control.test(value) || [...value].length > max ||
        (key === 'canonical' && value && !webUrl(value))) block(`seo_${key}`)
   }
   if (seo.noindex === true) warn('noindex')
  }
 }

 const errors = new Set()
 const doc = parseFragment(html, {onParseError: error => errors.add(error.code)})
 if (errors.size) warn('html')
 const localImages = new Map()
 const ids = new Set()
 const anchors = []
 let image = 0, link = 0, heading = 1, h1 = 0
 let hasContent = false, hasToken = false, skippedHeading = false

 function visit(node, literal = false) {
  const tag = node.tagName || ''
  const attr = name => node.attrs?.find(a => a.name === name)?.value
  const id = attr('id') || (tag === 'a' && attr('name'))
  if (id) ids.add(id)
  if (['script', 'style'].includes(tag)) return
  literal ||= ['pre', 'code', 'textarea'].includes(tag)
  if (node.nodeName === '#text' && node.value.trim()) hasContent = true
  if (!literal && (node.nodeName === '#text' && token.test(node.value) ||
     node.attrs?.some(a => ['src', 'href', 'alt', 'title'].includes(a.name) && token.test(a.value)))) hasToken = true
  if (/^h[1-6]$/.test(tag)) {
   const level = Number(tag[1])
   if (level === 1) h1++
   if (level > heading + 1) skippedHeading = true
   heading = level
  }
  if (['img', 'video', 'audio', 'iframe', 'hr', 'svg', 'table', 'embed', 'object'].includes(tag)) hasContent = true
  if (tag === 'img') {
   image++
   if (attr('alt') === undefined) warn('alt', image)
   const src = attr('src') || ''
   if (!src.trim() && attr('srcset')?.trim()) {
    warn('imageSrcset', image)
   } else if (isAttachment(src)) {
    if (!localImages.has(src)) localImages.set(src, image)
   } else if (/^data:/i.test(src)) {
    if (!validImage(src)) block('imageData', image)
   } else if (!src.trim() || /^(?:\.?\.?\/)?attachments[\\/]|^(?:blob|file):|^[a-z]:[\\/]|^\\/i.test(src.trim()) ||
     (/^[a-z][\w+.-]*:/i.test(src.trim().replace(/[\t\r\n]/g, '')) && !webUrl(src))) block('imageSource', image)
   else if (!/^https?:/i.test(src.trim()) && !src.trim().startsWith('//')) warn('imageRelative', image)
  }
  if (tag === 'a' && attr('href') !== undefined) {
   link++
   const href = attr('href').trim()
   const normalized = href.replace(/[\t\r\n]/g, '')
   if (/^(?:javascript|vbscript|data):/i.test(normalized)) block('linkUnsafe', link)
   else if (!href || /^(?:file|blob):|^(?:\.{1,2}\/|\/)?attachments\//i.test(normalized) ||
      (/^https?:/i.test(normalized) && !webUrl(normalized))) warn('link', link)
   else if (href.startsWith('#') && href.length > 1) anchors.push([href.slice(1), link])
  }
  for (const child of node.childNodes || []) visit(child, literal)
  if (node.content) visit(node.content, literal)
 }
 visit(doc)
 if (!hasContent) warn('emptyBody')
 if (hasToken) warn('bodyToken')
 if (skippedHeading) warn('headingOrder')
 if (h1 > 1) warn('headingCount')
 for (const [fragment, index] of anchors) {
  // Same order as a browser: drop the text directive, try the literal id, then the decoded one, then "top".
  const name = fragment.split(':~:')[0]
  let id = name
  try { id = decodeURIComponent(name) } catch { /* Compare the literal fragment. */ }
  if (name && !ids.has(name) && !ids.has(id) && id.toLowerCase() !== 'top') warn('anchor', index)
 }
 try {
  // Also verify that the publisher can recover each source's original HTML range.
  splitImages(html)
 } catch {
  if (!issues.some(issue => issue.code === 'imageSource' || issue.code === 'imageData')) block('imageMarkup')
 }
 for (const [src, index] of localImages) {
  if (!readAttachment) {
   block('attachmentUnchecked', index)
   continue
  }
  try {
   if (!validImage(await readAttachment(src))) block('attachment', index)
  } catch {
   block('attachment', index)
  }
 }
 return issues
}
