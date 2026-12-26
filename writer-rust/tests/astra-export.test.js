import test from 'node:test'
import assert from 'node:assert/strict'
import {articleArchive, exportName, formatArticle, prepareArticle} from '../export-post.js'
import {canExportImage, exportLocalImage} from '../image-export.js'

const a = `attachments/${'a'.repeat(64)}.png`
const b = `attachments/${'b'.repeat(64)}.png`
const png = 'data:image/png;base64,YQ=='
const suffix = '?name=台北 夜景#圖 一'

test('spaces in local URL suffixes survive relative HTML and Markdown export and print embeds the bytes', async () => {
 const source = `<a href="/${a}${suffix}"><img alt="夜景" src="./${a}${suffix}"></a>`
 const reads = []
 const read = path => { reads.push(path); return png }
 const {html} = await prepareArticle(source, read)
 assert.deepEqual(reads, [a])
 assert.equal(html, `<a href="${a}${suffix}"><img alt="夜景" src="${a}${suffix}"></a>`)
 assert.equal(formatArticle('md', '', html), `[![夜景](<${a}${suffix}>)](<${a}${suffix}>)\n`)
 assert.equal((await prepareArticle(source, read, true)).html, `<a><img alt="夜景" src="${png}"></a>`)
})

test('picture sources supply missing Markdown images and local print alternatives only within their picture', async () => {
 const sources = `<source srcset="https://example.test/a,b.png 3x"><source srcset="/${a} 1x, ./${b} 2x">`
 const picture = `<picture>${sources}<img alt="山"></picture><img alt="外">`
 const print = await prepareArticle(picture.replace('alt="山"', 'src="https://example.test/img" alt="山"'), () => png, true)
 assert.deepEqual([...print.files.keys()], [b])
 assert.equal(print.html, `<picture><source><source><img src="${png}" alt="山"></picture><img alt="外">`)
 const {html} = await prepareArticle(`<picture><source srcset="/${b} 2x"><img alt="山"></picture>`, () => png)
 assert.equal(formatArticle('md', '', html), `![山](${b})\n`)
})

test('named image export passes only the canonical local path to the backend', async () => {
 const calls = []
 const directory = '測試 目錄'
 const src = `./${a}${suffix}`
 assert.ok(canExportImage(src))
 await exportLocalImage((...args) => calls.push(args), {src, directory, name:'封面 圖.png'})
 assert.deepEqual(calls, [['export_named_attachment', {src:a, directory, name:'封面-圖'}]])
 for (const url of [`../${a}`, `//${a}`, `https://example.test/${a}`, `${a}.bak`, 'attachments/封面 圖.png'])
  assert.equal(canExportImage(url), false)
})

test('same alt text keeps distinct ZIP entries, captions, remote URLs and literal path examples', async () => {
 const remote = `https://example.test/${a}?next=/${b}#圖`
 const caption = `<figcaption>示意 <code>/${a}</code></figcaption>`
 const draft = Object.freeze({title:'旅行 紀錄', html:
  `<figure><img alt="同名" src="/${a}" srcset="${remote} 1x, ./${b} 2x">${caption}</figure>` +
  `<img alt="同名" src="/${b}"><a href="${remote}">網路</a>`})
 const reads = []
 const {html, files} = await prepareArticle(draft.html, path => {
  reads.push(path)
  return path === a ? png : 'data:image/png;base64,Yg=='
 })
 assert.deepEqual(reads, [a, b])
 assert.ok(draft.html.includes(`src="/${a}"`))
 const print = await prepareArticle(draft.html, path => files.get(path), true)
 assert.ok(print.html.includes(caption))
 assert.ok(print.html.includes(`<figure><img alt="同名" src="${png}">`))
 assert.ok(!print.html.includes('https://'))
 for (const format of ['html', 'md']) {
  const content = formatArticle(format, draft.title, html, 'zh-Hant')
  assert.ok(content.includes(caption))
  assert.ok(content.includes(`srcset="${remote} 1x, ${b} 2x"`))
  assert.ok(content.includes(format === 'md' ? `[網路](${remote})` : `href="${remote}"`))
  const name = `${exportName(draft.title)}.${format}`
  const data = Buffer.from(await articleArchive(name, content, files).arrayBuffer())
  let offset = 0
  for (const [filename, value] of [[name, content], [a, 'a'], [b, 'b']]) {
   const start = offset + 30
   const end = start + data.readUInt16LE(offset + 26)
   assert.equal(data.toString('utf8', start, end), filename)
   offset = end + data.readUInt32LE(offset + 18)
   assert.equal(data.toString('utf8', end, offset), value)
  }
 }
})
