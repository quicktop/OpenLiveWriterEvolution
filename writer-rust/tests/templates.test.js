import assert from 'node:assert/strict'
import test from 'node:test'
import {exportTemplates, importTemplates, loadTemplates, renderTemplate, saveTemplates,
 starterTemplates, templateVariables, TEMPLATE_FILE_LIMIT} from '../templates.js'

test('all six starter templates are localized and render valid article fragments', () => {
 const english = starterTemplates((_, en) => en)
 const chinese = starterTemplates(zh => zh)
 assert.deepEqual(english.map(item => item.name),
  ['Software review', 'Tutorial', 'Service overview', 'Download', 'AI tool review', 'Unboxing'])
 assert.equal(chinese.length, 6)
 assert.match(chinese[0].html, /功能與系統需求/)
 for (const template of [...english, ...chinese]) {
  const [subject, summary] = templateVariables(template)
  assert.equal(summary, 'summary')
  assert.match(renderTemplate(template, {[subject]: 'Writer'}), /^<h2>Writer<\/h2>/)
 }
})

test('variable rendering escapes markup, replaces once and ignores inherited properties', () => {
 const template = {name: 'Review', html: '<p>{{ title }} {{title}} {{constructor}} {{summary}}</p>'}
 assert.deepEqual(templateVariables(template), ['title', 'constructor', 'summary'])
 assert.equal(renderTemplate(template, {title: '<img src=x>&{{summary}}', summary: 'Done'}),
  '<p>&lt;img src=x&gt;&amp;{{summary}} &lt;img src=x&gt;&amp;{{summary}}  Done</p>')
})

test('import rejects active content, attributes, invalid variables and oversized files', () => {
 for (const html of [
  '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<p onclick="x">Text</p>',
  '<p title="{{name}}">Text</p>', '<svg><p>Text</p></svg>', '<template><p>Text</p></template>',
  '<a href="javascript:alert(1)">Text</a>', '<p>{{bad-name}}</p>',
 ]) {
  assert.throws(() => importTemplates(JSON.stringify({version: 1, templates: [{name: 'Test', html}]})), html)
 }
 assert.throws(() => importTemplates(JSON.stringify({version: 2, templates: []})), /version/)
 assert.throws(() => importTemplates('測'.repeat(TEMPLATE_FILE_LIMIT / 2)), /large/)
})

test('export and persistent storage round trip with failed updates leaving saved data intact', () => {
 const data = new Map()
 const storage = {getItem: key => data.get(key) ?? null, setItem: (key, json) => data.set(key, json)}
 const entries = [{name: '自訂', html: '<p>{{內容}}</p>'}]
 assert.deepEqual(loadTemplates(storage), [])
 assert.throws(() => saveTemplates(storage, entries), /variable/)
 entries[0].html = '<p>{{content}}</p>'
 assert.deepEqual(importTemplates(exportTemplates(entries)), entries)
 assert.deepEqual(saveTemplates(storage, entries), entries)
 assert.throws(() => saveTemplates(storage, [...entries, {name: 'Broken', html: '<iframe></iframe>'}]))
 assert.deepEqual(loadTemplates(storage), entries)
})
