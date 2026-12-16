import assert from 'node:assert/strict'
import test from 'node:test'
import { parseFragment } from 'parse5'
import { blockTemplateHtml, blockTemplates } from '../block-templates.js'

function elements(html) {
  function flatten(node) {
    return (node.childNodes ?? []).flatMap(child => [child, ...flatten(child)])
  }
  return flatten(parseFragment(html)).filter(node => node.tagName)
}

test('all six templates generate inline-styled div blocks with bilingual defaults', () => {
  assert.deepEqual(blockTemplates.map(template => template.id),
    ['tip', 'warning', 'pros-cons', 'two-columns', 'download', 'summary'])
  for (const { id, label, fields, defaults } of blockTemplates) {
    assert.ok(label.every(Boolean))
    for (const language of [0, 1]) {
      const values = Object.fromEntries(fields.map(([key], index) => [key, defaults[index][language]]))
      if (id === 'download') values.url = 'https://example.test/file.zip'
      const nodes = elements(blockTemplateHtml(id, values))
      assert.equal(nodes[0].tagName, 'div')
      assert.ok(nodes[0].attrs.some(attr => attr.name === 'style'))
      assert.ok(nodes.some(node => node.tagName === 'p'))
    }
  }
})

test('column blocks keep separate paragraphs and accept translated headings', () => {
  for (const id of ['pros-cons', 'two-columns']) {
    const html = blockTemplateHtml(id, { left: '一', right: '二' }, { headings: ['左', '右'] })
    assert.match(html, /display:grid/)
    assert.equal(elements(html).filter(node => node.tagName === 'div').length, 4)
    assert.match(html, /<strong>左<\/strong>/)
    assert.match(html, /<strong>右<\/strong>/)
  }
})

test('template content renders as literal text and preserves paragraph line breaks', () => {
  const html = blockTemplateHtml('summary', {
    title: '<img src=x onerror=alert(1)>',
    body: 'A & B\r\n<script>\'quoted\'</script>',
  })
  const nodes = elements(html)
  assert.deepEqual(nodes.map(node => node.tagName), ['div', 'p', 'strong', 'p', 'br'])
  assert.equal(nodes[2].childNodes[0].value, '<img src=x onerror=alert(1)>')
  assert.equal(nodes[3].childNodes[2].value, "<script>'quoted'</script>")
})

test('download links accept HTTP(S) and serialize safely while previews remain inert', () => {
  const values = { url: 'https://example.test/file?a=1&b="2"', linkText: '<Download>' }
  const link = elements(blockTemplateHtml('download', values)).find(node => node.tagName === 'a')
  assert.equal(link.attrs.find(attr => attr.name === 'href').value, 'https://example.test/file?a=1&b=%222%22')
  assert.equal(link.childNodes[0].value, '<Download>')
  assert.ok(blockTemplateHtml('download', { ...values, url: 'http://example.test/file' }))
  assert.equal(blockTemplateHtml('download', { ...values, linkText: ' ' }), null)
  assert.ok(elements(blockTemplateHtml('download', values, { preview: true })).every(node => node.tagName !== 'a'))
})

test('download insertion rejects absent, malformed and unsafe destinations', () => {
  for (const url of ['', '//example.test/file', 'file:///secret', 'data:text/html,test',
    'java\tscript:alert(1)', 'https://', 'https:///example.test', 'https://user:pass@example.test']) {
    assert.equal(blockTemplateHtml('download', { url, linkText: 'Download' }), null, url)
  }
  assert.equal(blockTemplateHtml('unknown', {}), null)
})
