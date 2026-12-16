import assert from 'node:assert/strict'
import {test} from 'node:test'
import {defaultShortcuts, loadShortcuts, matchShortcut, saveShortcuts, shortcutChord, writingStats} from '../writing.js'

test('outline follows H1–H6 in document order, including empty and duplicate headings', () => {
 const html = '<h1>One &amp; Two</h1><h6><em>Repeat</em></h6><h2><img alt="photo"></h2><h2>Repeat</h2><template><h3>Skipped</h3></template>'
 assert.deepEqual(writingStats(html).outline, [
  {index: 0, level: 1, text: 'One & Two'},
  {index: 1, level: 6, text: 'Repeat'},
  {index: 2, level: 2, text: ''},
  {index: 3, level: 2, text: 'Repeat'},
 ])
})

test('statistics keep block boundaries, join inline text, and count graphemes', () => {
 const html = '<p>ma<strong>rk</strong></p><p>up<br>go 👩‍💻</p><script>skip()</script><style>p {color: red}</style>'
 assert.deepEqual(writingStats(html), {outline: [], wordCount: 3, characterCount: 9, readingMinutes: 1})
 assert.deepEqual(writingStats('<p>&nbsp;</p><!-- blank -->'), {outline: [], wordCount: 0, characterCount: 0, readingMinutes: 0})
})

test('reading time combines Han characters and other words', () => {
 const stats = writingStats('<p>' + '中文'.repeat(150) + '</p><p>hello world</p>')
 assert.equal(stats.characterCount, 310)
 assert.ok(stats.wordCount > 2)
 assert.equal(stats.readingMinutes, 2)
})

const event = (key, flags = {}) => ({key, ctrlKey: true, metaKey: false, ...flags})

test('shortcut capture accepts one primary modifier and ignores editing keys and IME', () => {
 assert.equal(shortcutChord(event('s')), 'Mod+S')
 assert.equal(shortcutChord(event('k', {ctrlKey: false, metaKey: true, shiftKey: true})), 'Mod+Shift+K')
 for (const input of [event('c'), event('s', {ctrlKey: false}), event('s', {metaKey: true}),
  event('s', {isComposing: true}), event('s', {keyCode: 229}), event('s', {getModifierState: () => true})]) {
  assert.equal(shortcutChord(input), undefined)
 }
})

test('shortcut changes are read by the global matcher, including explicit unassignment', t => {
 const entries = new Map()
 const store = {getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value)}
 const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
 Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: store})
 t.after(() => {
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
  else delete globalThis.localStorage
 })
 assert.equal(matchShortcut(event('s')), 'save')
 assert.equal(saveShortcuts({save: '', preflight: 'Mod+Shift+K'}), true)
 assert.equal(matchShortcut(event('s')), undefined)
 assert.equal(matchShortcut(event('k', {shiftKey: true})), 'preflight')
 assert.equal(matchShortcut(event('k', {shiftKey: true, repeat: true})), undefined)
 assert.equal(matchShortcut(event('k', {shiftKey: true, defaultPrevented: true})), undefined)
 assert.equal(saveShortcuts(defaultShortcuts()), true)
 assert.equal(matchShortcut(event('s')), 'save')
})

test('storage validation ignores unknown, invalid, and duplicate assignments', () => {
 const store = {getItem: () => '{"save":"Mod+S","publish":"Mod+S","center":"Mod+C","unknown":"Mod+Q"}'}
 assert.deepEqual(loadShortcuts(store), {save: 'Mod+S', publish: ''})
 assert.deepEqual(loadShortcuts({getItem: () => 'invalid'}), {save: 'Mod+S'})
 assert.equal(saveShortcuts({}, {setItem() {throw new Error('unavailable')}}), false)
})
