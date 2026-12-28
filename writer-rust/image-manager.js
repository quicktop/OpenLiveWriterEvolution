import {parseFragment} from 'parse5'
import {isAttachment} from './parts.js'
import {attachmentUrl, srcsetCandidates} from './image-export.js'

const children = node => node.childNodes ?? []
const attribute = (node, name) => node.attrs?.find(attr => attr.name === name)?.value ?? ''
const location = node => node.sourceCodeLocation
const isSpace = node => node.nodeName === '#text' && !node.value.trim()
const text = node => node.value ?? children(node).map(text).join('')
const hasImage = node => children(node).some(child => child.tagName === 'img' || hasImage(child))
const escapeText = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const escapeAttr = value => escapeText(value).replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const htmlNamespace = 'http://www.w3.org/1999/xhtml'
const blockParents = new Set(['#document-fragment', 'article', 'aside', 'blockquote', 'div', 'section', 'main', 'li'])

function significant(node) {
  return children(node).filter(child => !isSpace(child))
}

function imageBlock(node) {
  if (node.tagName === 'img') return node
  if (!['figure', 'p', 'a'].includes(node.tagName) || !location(node)?.endTag) return null
  const [first, ...rest] = significant(node)
  if (rest.length && !(node.tagName === 'figure' && rest.length === 1 && rest[0].tagName === 'figcaption' && location(rest[0])?.endTag)) return null
  // Captioning a standalone paragraph preserves it inside the new figure.
  if (node.tagName === 'figure' && first?.tagName === 'p') return imageBlock(first)
  return first?.tagName === 'img' ? first : first?.tagName === 'a' ? imageBlock(first) : null
}

export function scanImages(html) {
  const rows = []
  function visit(node) {
    if (node.tagName === 'img' && node.namespaceURI === htmlNamespace && location(node)) {
      let block = node
      while (imageBlock(block.parentNode) === node) block = block.parentNode
      const parent = block.parentNode
      const figure = block.tagName === 'figure' ? block : null
      const caption = figure && children(figure).find(child => child.tagName === 'figcaption')
      const movable = blockParents.has(parent.nodeName) && (block.tagName !== 'a' || imageBlock(block) === node)
      // Rewriting a caption that holds another picture would remove that picture.
      const captionImage = Boolean(caption && hasImage(caption))
      const raw = attribute(node, 'src')
      const src = attachmentUrl.exec(raw)?.[1] ?? raw
      rows.push({
        id: location(node).startOffset, node, block, parent, movable, figure, caption,
        canCaption: Boolean(figure || movable) && !captionImage,
        captionImage, richCaption: Boolean(caption && children(caption).some(child => child.tagName)),
        canReplace: Boolean(!node.attrs?.some(attr=>attr.name === 'srcset') && node.parentNode?.tagName !== 'picture'),
        canWatermark: Boolean(!attribute(node, 'srcset') && node.parentNode?.tagName !== 'picture' &&
          (isAttachment(src) || /^data:image\/(?:png|jpeg|webp|gif|avif);base64,/i.test(src))),
        src, alt: attribute(node, 'alt'), title: attribute(node, 'title'),
        captionText: caption ? text(caption) : '',
      })
    }
    children(node).forEach(visit)
  }
  visit(parseFragment(html, {sourceCodeLocationInfo: true}))
  return rows.sort((a, b) => a.id - b.id)
}

export function attachmentReferences(html, rows = []) {
  const references = new Set(rows.map(row => row.src).filter(isAttachment))
  function add(url) {
    const path = attachmentUrl.exec(url)?.[1]
    if (path) references.add(path)
  }
  function visit(node) {
    for (const {name, value} of node.attrs ?? []) {
      if (['src', 'href', 'poster', 'data-src'].includes(name)) add(value)
      if (name === 'srcset' || name === 'data-srcset') {
        for (const {url} of srcsetCandidates(value)) add(url)
      }
    }
    children(node).forEach(visit)
  }
  if (html.includes('attachments') || html.includes('&#')) visit(parseFragment(html))
  return [...references]
}

function editsFor(row, patch, html) {
  const edits = []
  const image = location(row.node)
  const additions = []
  for (const name of ['src', 'alt', 'title']) {
    if (patch[name] === undefined || patch[name] === row[name] && (name === 'src' || image.attrs?.[name])) continue
    const encoded = escapeAttr(patch[name])
    const loc = image.attrs?.[name]
    if (!loc) {
      additions.push(` ${name}="${encoded}"`)
      continue
    }
    const raw = html.slice(loc.startOffset, loc.endOffset)
    const assignment = /^(\S+?)(\s*=\s*)(["']?)/.exec(raw)
    const start = loc.startOffset + (assignment?.[0].length ?? raw.length)
    const quote = assignment?.[3]
    edits.push([start, loc.endOffset - (quote ? 1 : 0), quote ? encoded : `${assignment ? '' : '='}"${encoded}"`])
  }
  if (additions.length) {
    // The source may spell the tag differently, e.g. <image> is parsed as img.
    const at = image.startOffset + /^<[^\s/>]+/.exec(html.slice(image.startOffset, image.endOffset))[0].length
    edits.push([at, at, additions.join('')])
  }
  if (row.canCaption && patch.caption !== undefined && patch.caption !== row.captionText) {
    const value = escapeText(patch.caption)
    const tag = `<figcaption>${value}</figcaption>`
    if (row.caption) {
      const loc = location(row.caption)
      edits.push([loc.startTag.endOffset, loc.endTag.startOffset, value])
    } else if (row.figure) {
      const at = location(row.figure).endTag.startOffset
      edits.push([at, at, tag])
    } else {
      const {startOffset, endOffset} = location(row.block)
      // At a shared offset insert the next opening first, so the previous
      // caption and closing tag are then prepended to it.
      edits.push([startOffset, startOffset, '<figure>', 1], [endOffset, endOffset, `${tag}</figure>`])
    }
  }
  return edits
}

function splice(html, edits) {
  return edits.sort((a, b) => b[0] - a[0] || b[1] - a[1] || (b[3] ?? 0) - (a[3] ?? 0)).reduce(
    (result, [start, end, value]) => result.slice(0, start) + value + result.slice(end), html)
}

export function editImages(html, rows, patches) {
  return splice(html, rows.flatMap(row => editsFor(row, patches.get(row.id) ?? {}, html)))
}

export async function replacementPatches(rows, files, read, save, maxBytes) {
  if (!rows.length || rows.some(row=>!row.canReplace) ||
      (files.length !== 1 && files.length !== rows.length) ||
      files.some(file=>!file.size || file.size > maxBytes)) {
    throw Error('replacement')
  }
  const sources = []
  for (const file of files) {
    const src = await save(await read(file))
    if (!isAttachment(src)) throw Error('attachment')
    sources.push(src)
  }
  return new Map(rows.map((row, index)=>[row.id, {src:sources.length === 1 ? sources[0] : sources[index]}]))
}

export function canGroupImages(html, rows) {
  if (rows.length < 2 || !rows.every(row => row.movable && row.parent === rows[0].parent)) return false
  return rows.slice(1).every((row, index) => {
    const end = location(rows[index].block).endOffset
    const start = location(row.block).startOffset
    return end <= start && !html.slice(end, start).trim()
  })
}

export function arrangeImages(html, rows, gallery = false) {
  const ordered = [...rows].sort((a, b) => a.id - b.id)
  if (!canGroupImages(html, ordered)) return html
  const spans = ordered.map(row => location(row.block))
  const pieces = new Map(ordered.map((row, i) => [row.id, html.slice(spans[i].startOffset, spans[i].endOffset)]))
  const content = rows.map((row, i) => {
    const gap = i ? html.slice(spans[i - 1].endOffset, spans[i].startOffset) : ''
    return gap + pieces.get(row.id)
  }).join('')
  return splice(html, [[spans[0].startOffset, spans.at(-1).endOffset,
    gallery ? `<div class="olw-image-gallery" style="display:flex;flex-wrap:wrap;gap:1rem">${content}</div>` : content]])
}

export async function storeWatermarks(rows, transform, save) {
  const results = await transform(rows.map(({src, alt}) => ({src, alt})))
  const patches = new Map()
  let failed = 0
  for (const [index, row] of rows.entries()) {
    const result = results[index]
    if (!result || result.error) {
      failed++
    } else if (row.src !== result.src) {
      try {
        const src = await save(result.src)
        if (!isAttachment(src)) throw Error('attachment')
        patches.set(row.id, {src})
      } catch {
        failed++
      }
    }
  }
  return {patches, failed}
}

/** Only accept a unique, exact-byte association for a simple image source. */
export function repairImageSource(row, inventory, associations) {
  if (!row.canReplace || !inventory) return null
  if (isAttachment(row.src)) {
    if (!inventory.missing.includes(row.src)) return null
    const urls = new Set(associations.filter(pair=>pair.local === row.src).map(pair=>pair.remote))
    return urls.size === 1 ? [...urls][0] : null
  }
  const sources = new Set(associations.filter(pair=>pair.remote === row.src &&
    Object.hasOwn(inventory.files,pair.local)).map(pair=>pair.local))
  return sources.size === 1 ? [...sources][0] : null
}
