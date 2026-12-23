import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import createDOMPurify from 'dompurify'
import {articleArchive, exportName, formatArticle, missingList, prepareArticle} from '../export-post.js'
import {cachedRelatedPosts, handleSnippetShortcut, loadSnippets, rankRelated, relatedLinkHtml,
 rememberRelatedPosts, saveSnippets, sitePostUrl, snippetHtml} from '../related.js'

const path = `attachments/${'d'.repeat(64)}.png`
const png = 'data:image/png;base64,iVBORw0KGgo='

test('export resolves deduplicated local images and keeps relative links in the article', async () => {
 const read = []
 const {html, files} = await prepareArticle(`<img src="/${path}"><a href="${path}">original</a>`, src => {
  read.push(src)
  return png
 })
 assert.deepEqual(read, [path])
 assert.equal(files.get(path), png)
 assert.match(html, new RegExp(`src="${path}"`))
 assert.match(formatArticle('md', 'A title', html, 'en'), /^# A title\n\n!\[\]\(attachments\//)
 assert.match(formatArticle('html', '<title>', html, 'zh-Hant'), /<h1>&lt;title&gt;<\/h1>/)
 assert.equal(exportName('CON.html'), '_CON.html')
 await assert.rejects(prepareArticle(`<img src="${path}">`, async () => { throw Error('missing') }), /attachment/)
})

const other = `attachments/${'e'.repeat(64)}.jpg`

test('local lazy images keep URL suffixes without reading the same attachment twice', async () => {
 const source = `<a href="/${path}#original"><img data-src="./${path}?v=2"></a>`
 const reads = []
 const {html} = await prepareArticle(source, key => { reads.push(key); return png })
 assert.deepEqual(reads, [path])
 assert.equal(html, `<a href="${path}#original"><img data-src="${path}?v=2" src="${path}?v=2"></a>`)
 const print = await prepareArticle(source, () => png, true)
 assert.ok(print.html.includes(`src="${png}"`))
 const remote = await prepareArticle('<img data-src="https://example.org/photo.png">', () => png)
 assert.equal(remote.html, '<img data-src="https://example.org/photo.png">')
})

test('export packages every responsive and poster attachment with relative paths', async () => {
 const read = []
 const {html, files} = await prepareArticle(
  `<picture><source srcset="/${other} 2x, ./${path} 1x"><img src="/${path}" data-src="/${other}"></picture>` +
  `<img srcset="https://x.test/a,b.png 1x,/${other} 2x"><video poster="/${path}"></video>`,
  src => { read.push(src); return png })
 assert.deepEqual([...files.keys()].sort(), [path, other])
 assert.equal(read.length, 2)
 assert.equal(html,
  `<picture><source srcset="${other} 2x, ${path} 1x"><img src="${path}" data-src="${other}"></picture>` +
  `<img srcset="https://x.test/a,b.png 1x,${other} 2x" src="${other}"><video poster="${path}"></video>`)
})

test('images with only a responsive list survive Markdown and print export', async () => {
 const source = `<a href="/${path}"><img alt="封面 圖" srcset="${path} 1x, /${other} 2x"></a>`
 const md = await prepareArticle(source, () => png)
 assert.equal(formatArticle('md', '', md.html, 'en'), `[![封面 圖](${other})](${path})\n`)
 const print = await prepareArticle(source + `<img src="https://x.test/r.png" srcset="data:image/png;base64,iVBORw0KGgo= 2x">`, () => png, true)
 assert.equal(print.html, `<a><img alt="封面 圖" src="${png}"></a><img src="${png}">`)
 assert.deepEqual([...print.files.keys()], [other])
})

test('a failed export names every missing picture once', async () => {
 const error = await prepareArticle(
  `<img src="${path}" alt="封面"><img src="/${path}"><img srcset="${other} 1x">`,
  async () => { throw 'disk' }).then(() => assert.fail(), error => error)
 assert.deepEqual(error.missing, [{path, label:'封面'}, {path:other, label:''}])
 assert.equal(missingList(error.missing), '封面 (dddddddd….png), eeeeeeee….jpg')
})

test('print preparation only materializes local and inline raster image sources', async () => {
 const {html} = await prepareArticle(
  `<figure style="background:url(https://x.test)"><img srcset="https://x.test/a" src="${path}" onerror="alert(1)"><img src="https://x.test" alt="remote"><img src="data:image/svg+xml,test"></figure>`,
  () => png, true)
 assert.equal(html, `<figure><img src="${png}"><img alt="remote"><img></figure>`)
})

test('archive contains the article and unchanged attachment bytes with valid offsets', async () => {
 const blob = articleArchive('文章.html', 'test', new Map([[path, png]]))
 const bytes = Buffer.from(await blob.arrayBuffer())
 let start = 0
 for (const [name, expected, crc] of [
  ['文章.html', Buffer.from('test'), 0xd87f7e0c], [path, Buffer.from('iVBORw0KGgo=', 'base64'), 0x7a0709a4]
 ]) {
  assert.equal(bytes.readUInt32LE(start), 0x04034b50)
  const length = bytes.readUInt16LE(start + 26)
  assert.equal(bytes.subarray(start + 30, start + 30 + length).toString(), name)
  assert.deepEqual(bytes.subarray(start + 30 + length, start + 30 + length + expected.length), expected)
  assert.equal(bytes.readUInt32LE(start + 14), crc)
  start += 30 + length + expected.length
 }
 assert.equal(bytes.readUInt32LE(start), 0x02014b50)
 const end = bytes.length - 22
 assert.equal(bytes.readUInt16LE(end + 10), 2)
 assert.equal(bytes.readUInt32LE(end + 16), start)
})

test('related posts are ranked by relevance and cache is scoped to the account site', () => {
 const account = {id:'site', settings:{site:'https://example.test/blog/'}}
 const rows = rememberRelatedPosts(account, [
  {id:1, title:'攝影技巧', status:'publish'},
  {id:2, title:'園藝技巧', status:'publish'},
  {id:3, title:'攝影技巧', status:'publish'},
  {id:4, title:'攝影技巧', status:'private'}
 ])
 assert.deepEqual(rankRelated(rows, {title:'攝影技巧'}, 3).map(post => post.id), [1, 2])
 assert.equal(cachedRelatedPosts(account), rows)
 assert.equal(cachedRelatedPosts({...account, settings:{site:'https://other.test/'}}), undefined)
 assert.equal(sitePostUrl(account.settings.site, 1), 'https://example.test/blog/?p=1')
 assert.equal(sitePostUrl('javascript:alert(1)', 1), '')
 assert.equal(relatedLinkHtml('https://x.test/?p=1&q=2', 'A & B'), '<a href="https://x.test/?p=1&amp;q=2">A &amp; B</a>')
})

test('snippets persist unique shortcuts and sanitize or escape content on insertion', () => {
 const window = new JSDOM('', {url:'https://writer.test'}).window
 try {
  const entry = {name:'Example', body:'<b>Hello</b>\nWorld', format:'text', slot:3}
  saveSnippets(window.localStorage, [entry])
  assert.deepEqual(loadSnippets(window.localStorage), [entry])
  assert.throws(() => saveSnippets(window.localStorage, [entry, entry]))
  const values = []
  const event = {ctrlKey:true, altKey:true, code:'Digit3', key:'3',
   preventDefault() {this.defaultPrevented = true}}
  assert.equal(handleSnippetShortcut(event, html => values.push(html), window.localStorage), true)
  assert.equal(event.defaultPrevented, true)
  assert.deepEqual(values, ['<p>&lt;b&gt;Hello&lt;/b&gt;<br>World</p>'])
  const sanitizer = createDOMPurify(window)
  assert.equal(snippetHtml({format:'html', body:'<b onclick="a()">Ok</b><script>a()</script>'},
   sanitizer.sanitize), '<b>Ok</b>')
 } finally { window.close() }
})
