import test from 'node:test'
import assert from 'node:assert/strict'
import {checkPreflight} from '../preflight.js'

const png = 'data:image/png;base64,iVBORw0KGgo='
const path = `attachments/${'a'.repeat(64)}.png`
const broken = `attachments/${'b'.repeat(64)}.png`
const check = (html, props) => checkPreflight({draft:{title:'Article', html}, ...props})
const codes = issues => issues.map(issue => issue.code)

test('healthy HTML and optional payloads pass without network or filesystem calls', async () => {
 const html = '<h2 id="標題">Heading</h2><a href="#%E6%A8%99%E9%A1%8C">Jump</a>' +
  '<a href="https://example.invalid">External</a><img src="https://example.invalid/p.png" alt="">' +
  '<pre><code>{{literal_example}}</code></pre>'
 const issues = await check(html, {
  options:{slug:'文章', categories:[1, 'Writing'], featured:0},
  seo:{plugin:'yoast', canonical:'https://example.invalid/article'},
  readAttachment:() => assert.fail('Unexpected attachment read'),
 })
 assert.deepEqual(issues, [])
})

test('deduplicates canonical reads, reports missing files and never passes raw paths to the reader', async () => {
 const reads = []
 const html = [path, path, broken, 'attachments/../secret.png', 'file:///tmp/image.png']
  .map(src => `<img src="${src}" alt="Example">`).join('')
 const issues = await check(html, {readAttachment:async src => {
  reads.push(src)
  if (src === broken) throw Error('disk')
  return png
 }})
 assert.deepEqual(reads, [path, broken])
 assert.deepEqual(issues, [
  {severity:'blocking', code:'imageSource', index:4},
  {severity:'blocking', code:'imageSource', index:5},
  {severity:'blocking', code:'attachment', index:3},
 ])
 assert.deepEqual(codes(await check(`<img src="${path}" alt="">`)), ['attachmentUnchecked'])
 assert.deepEqual(codes(await check(`<img src="${path}" alt="">`, {readAttachment:async () => 'invalid'})), ['attachment'])
})

test('validates image encoding, signature, upload size and compatibility with HTML source extraction', async () => {
 assert.deepEqual(await check(`<img src="${png}" alt="">`), [])
 for (const src of [
  png.replace('image/png', 'image/gif'),
  png.replace('Ggo=', 'Ggp='),
  png.slice(0, -1),
  'data:image/svg+xml;base64,YWJj',
  `data:image/png;base64,${'A'.repeat(16 * 1024 * 1024 + 4)}`,
 ]) assert.deepEqual(codes(await check(`<img src="${src}" alt="">`)), ['imageData'])
 assert.deepEqual(codes(await check(`<img src="${png.replace(':', '&#58;')}" alt="">`)), ['imageMarkup'])
})

test('reports editorial warnings and blocks executable links, including character references', async () => {
 const html = '<h1>One</h1><h1>Two</h1><h3>{{product}}</h3>' +
  '<img src="uploads/x.png"><a href="#missing">Jump</a><a href="java&#9;script:alert(1)">Bad</a>' +
  '<p title="a" title="b">Markup</p>'
 const issues = await check(html)
 assert.deepEqual(new Set(codes(issues)), new Set([
  'html', 'alt', 'imageRelative', 'linkUnsafe', 'bodyToken', 'headingOrder', 'headingCount', 'anchor',
 ]))
 assert.deepEqual(codes(issues.filter(issue => issue.severity === 'blocking')), ['linkUnsafe'])
 assert.deepEqual(codes(await check('', {draft:{title:'', html:''}})), ['missingTitle', 'emptyBody'])
})

test('checks advanced values and SEO with separate blocking issues and warnings', async () => {
 const issues = await check('<p>Body</p>', {
  options:{slug:'reviews/item', visibility:'password', excerpt:'{{summary}}'},
  seo:{plugin:'rankmath', canonical:'https://a:b@example.invalid/article', noindex:true},
 })
 assert.deepEqual(codes(issues.filter(issue => issue.severity === 'blocking')), ['slug', 'metadata', 'seo_canonical'])
 assert.deepEqual(codes(issues.filter(issue => issue.severity === 'warning')), ['metadataToken', 'noindex'])
 assert.deepEqual(codes(await check('<p>Body</p>', {options:{slug:'two words'}, seo:null})), ['slugSpace'])
})

test('flags sources the uploader will leave in the HTML', async () => {
 const issues = await check(`<picture><img alt="" srcset="https://example.invalid/a.png 1x"></picture><a href="${path}">Local</a>`)
 assert.deepEqual(codes(issues), ['imageSrcset', 'link'])
 assert.ok(issues.every(issue => issue.severity === 'warning'))
})
