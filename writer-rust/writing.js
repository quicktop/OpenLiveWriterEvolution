import {parseFragment} from 'parse5'

const ignored = new Set(['script', 'style', 'template', 'noscript'])
const blocks = new Set('address article aside blockquote br dd div dl dt figcaption figure footer header hr li main nav ol p pre section table td th tr ul'.split(' '))
const headingLevel = /^h([1-6])$/
const words = new Intl.Segmenter(undefined, {granularity: 'word'})
const characters = new Intl.Segmenter(undefined, {granularity: 'grapheme'})

export function writingStats(html = '') {
 const outline = []
 const parts = []
 function visit(node) {
  if (ignored.has(node.tagName)) return
  if (node.nodeName === '#text') {
   parts.push(node.value)
   return
  }
  const heading = headingLevel.exec(node.tagName)
  const boundary = heading || blocks.has(node.tagName)
  if (boundary) parts.push(' ')
  const start = parts.length
  for (const child of node.childNodes ?? []) visit(child)
  if (heading) {
   outline.push({
    index: outline.length,
    level: Number(heading[1]),
    text: parts.slice(start).join('').replace(/\s+/gu, ' ').trim(),
   })
  }
  if (boundary) parts.push(' ')
 }
 visit(parseFragment(html ?? ''))
 const text = parts.join('').replace(/\s+/gu, ' ').trim()
 let wordCount = 0
 let otherReadingWords = 0
 let hanCharacters = 0
 for (const {segment, isWordLike} of words.segment(text)) {
  if (!isWordLike) continue
  wordCount++
  const hanCount = segment.match(/\p{Script=Han}/gu)?.length ?? 0
  hanCharacters += hanCount
  if (!hanCount) otherReadingWords++
 }
 let characterCount = 0
 for (const {segment} of characters.segment(text)) {
  if (segment !== ' ') characterCount++
 }
 return {
  outline, wordCount, characterCount,
  readingMinutes: Math.ceil(otherReadingWords / 200 + hanCharacters / 300),
 }
}

export const shortcutActions = Object.freeze([
 ['newPost', '新增文章', 'New post'],
 ['save', '儲存草稿', 'Save draft'],
 ['publish', '發布…', 'Publish…'],
 ['center', '文章中心', 'Article center'],
 ['preflight', '發布前檢查', 'Preflight'],
 ['site', '網站管理', 'Site manager'],
 ['focus', '專注模式', 'Focus mode'],
 ['sourceTools', '原始碼工具', 'Source tools'],
 ['shortcuts', '鍵盤快速鍵', 'Keyboard shortcuts'],
])

const storageKey = 'writer-rust.writing-shortcuts.v1'
const defaults = Object.freeze({save: 'Mod+S'})
const modifier = 'Mod'
const chordPattern = /^Mod\+(?:Alt\+)?(?:Shift\+)?[A-Z0-9]$/
// Keep common text-editing shortcuts available inside editors and input fields.
const reserved = new Set('A B C F I U V X Y Z'.split(' ').map(key => 'Mod+' + key))
reserved.add('Mod+Shift+Z')

function storage() {
 try { return globalThis.localStorage } catch { return undefined }
}

function normalizeBindings(overrides) {
 const bindings = {...defaults}
 for (const [action] of shortcutActions) {
  const chord = overrides?.[action]
  if (chord === '' || (typeof chord === 'string' && chordPattern.test(chord) && !reserved.has(chord))) {
   bindings[action] = chord
  }
 }
 const used = new Set()
 for (const [action] of shortcutActions) {
  const chord = bindings[action]
  if (!chord) continue
  if (used.has(chord)) bindings[action] = ''
  used.add(chord)
 }
 return bindings
}

export function loadShortcuts(store = storage()) {
 try { return normalizeBindings(JSON.parse(store?.getItem(storageKey) ?? '{}')) }
 catch { return {...defaults} }
}

export function saveShortcuts(bindings, store = storage()) {
 try {
  if (!store) return false
  store.setItem(storageKey, JSON.stringify(normalizeBindings(bindings)))
  return true
 } catch { return false }
}

export function defaultShortcuts() {
 return {...defaults}
}

export function shortcutChord(event) {
 if (event.isComposing || event.keyCode === 229 || Boolean(event.ctrlKey) === Boolean(event.metaKey)
  || event.getModifierState?.('AltGraph')) return undefined
 if (!/^[a-z0-9]$/i.test(event.key ?? '')) return undefined
 const chord = [modifier, event.altKey && 'Alt', event.shiftKey && 'Shift', event.key.toUpperCase()].filter(Boolean).join('+')
 if (!reserved.has(chord)) return chord
}

export function matchShortcut(event) {
 if (event.defaultPrevented || event.repeat) return undefined
 const chord = shortcutChord(event)
 if (!chord) return undefined
 const bindings = loadShortcuts()
 return shortcutActions.find(([action]) => bindings[action] === chord)?.[0]
}
