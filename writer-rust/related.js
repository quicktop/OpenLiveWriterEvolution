import DOMPurify from 'dompurify'
import {remoteRows, textOf} from './article-center.js'
import {escapeHtml} from './export-post.js'

export const SNIPPET_KEY = 'writer.related.snippets.v1'
export const SNIPPET_LIMIT = 100
export const SNIPPET_BODY_LIMIT = 20_000
const cachedPosts = new Map()

export function sitePostUrl(site, id) {
 if (!Number.isSafeInteger(id) || id <= 0) return ''
 try {
  const url = new URL(site)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return ''
  url.search = ''
  url.hash = ''
  url.searchParams.set('p', id)
  return url.href
 } catch { return '' }
}

const cacheKey = account => JSON.stringify([account?.id, account?.settings?.site])
export function rememberRelatedPosts(account, posts) {
 const rows = remoteRows(posts).filter(post => post.status === 'publish')
 cachedPosts.delete(cacheKey(account))
 cachedPosts.set(cacheKey(account), rows)
 if (cachedPosts.size > 8) cachedPosts.delete(cachedPosts.keys().next().value)
 return rows
}
export const cachedRelatedPosts = account => cachedPosts.get(cacheKey(account))

const segmenter = new Intl.Segmenter(undefined, {granularity:'word'})
function words(html) {
 const text = textOf(String(html ?? '').slice(0, 24_000)).normalize('NFKC').toLowerCase()
 const terms = new Set()
 for (const {segment, isWordLike} of segmenter.segment(text)) {
  if (isWordLike && (segment.length > 1 || /\p{Script=Han}/u.test(segment))) terms.add(segment)
  if (terms.size >= 400) break
 }
 return terms
}
const overlap = (a, b) => Array.from(a).reduce((sum, term) => sum + Number(b.has(term)), 0)

export function rankRelated(posts, draft, currentPost, limit = 30) {
 const title = words(draft?.title)
 const content = words(draft?.html)
 return posts.filter(post => post.status === 'publish' && post.id !== currentPost).map(post => {
  const name = words(post.title)
  const topics = words([...post.categories, ...post.tags].join(' '))
  const body = words(post.html)
  const score = 10 * overlap(name, title) + 6 * overlap(topics, title)
   + 3 * overlap(name, content) + 2 * overlap(topics, content)
   + 2 * overlap(title, body) + overlap(content, body) / Math.sqrt(body.size || 1)
  return {...post, score}
 }).sort((a, b) => b.score - a.score || b.updated.localeCompare(a.updated) || b.id - a.id).slice(0, limit)
}

export function relatedLinkHtml(url, title) {
 return `<a href="${escapeHtml(url)}">${escapeHtml(textOf(title) || url)}</a>`
}

function validate(entries) {
 if (!Array.isArray(entries) || entries.length > SNIPPET_LIMIT) throw Error('snippets')
 const slots = new Set()
 return entries.map(entry => {
  const {name, body, format, slot} = entry ?? {}
  if (typeof name !== 'string' || !name.trim() || name.length > 100 ||
      typeof body !== 'string' || !body.trim() || body.length > SNIPPET_BODY_LIMIT ||
      !['html', 'text'].includes(format) || !Number.isInteger(slot) || slot < 0 || slot > 9 ||
      slot && slots.has(slot)) throw Error('snippet')
  if (slot) slots.add(slot)
  return {name:name.trim(), body, format, slot}
 })
}

export function loadSnippets(storage) {
 return validate(JSON.parse(storage.getItem(SNIPPET_KEY) ?? '[]'))
}

export function saveSnippets(storage, entries) {
 const clean = validate(entries)
 storage.setItem(SNIPPET_KEY, JSON.stringify(clean))
 return clean
}

export function snippetHtml(entry, sanitize = (html, options) => DOMPurify.sanitize(html, options)) {
 if (entry.format === 'text') return `<p>${escapeHtml(entry.body).replace(/\r\n?|\n/g, '<br>')}</p>`
 return sanitize(entry.body, {
  USE_PROFILES:{html:true},
  FORBID_TAGS:['style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select'],
  FORBID_ATTR:['style', 'srcset'],
  ALLOW_DATA_ATTR:false
 }).trim()
}

export function handleSnippetShortcut(event, insert, storage) {
 if (event.defaultPrevented || event.isComposing || !event.ctrlKey || !event.altKey ||
     event.shiftKey || event.metaKey || event.getModifierState?.('AltGraph')) return false
 const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code)?.[1] ?? event.key
 if (!/^[1-9]$/.test(digit)) return false
 let html
 try {
  const entry = loadSnippets(storage ?? window.localStorage).find(item => item.slot === Number(digit))
  if (entry) html = snippetHtml(entry)
 } catch { return false }
 if (!html) return false
 event.preventDefault()
 if (!event.repeat) insert(html)
 return true
}
