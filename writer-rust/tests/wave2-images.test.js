import test from 'node:test'
import assert from 'node:assert/strict'
import {hybridOriginals, memoryBackend, originalStore} from '../picture-tools.js'
import {prepareArticle} from '../export-post.js'
import {attachmentReferences, editImages, repairImageSource, scanImages} from '../image-manager.js'

const path = 'attachments/' + 'a'.repeat(64) + '.avif'
const recipe = {version:1}

test('recipe storage cannot mask a failed native save, and retry keeps the earliest original', async () => {
 const writes = []
 const store = hybridOriginals(async (cmd, args) => {
  if (cmd === 'get_original') return args.src === 'edit' ? 'first' : null
  assert.equal(cmd, 'keep_original')
  writes.push(args)
  if (writes.length === 1) throw Error('disk full')
 }, originalStore(memoryBackend()))
 await assert.rejects(store.remember('output', 'edit', recipe), /disk full/)
 assert.equal(store.native, true)
 await store.remember('output', 'edit', recipe)
 assert.deepEqual(writes, Array(2).fill({src:'output', original:'first'}))
 assert.deepEqual(await store.findRecipe('output'), {source:'edit', recipe})
})

test('old builds without keep_original still save the recipe and original locally', async () => {
 const store = hybridOriginals(async cmd => {
  if (cmd === 'get_original') return null
  throw Error('Command keep_original not found')
 }, originalStore(memoryBackend()))
 await store.remember('output', 'first', recipe)
 assert.equal(await store.find('output'), 'first')
 assert.deepEqual(await store.findRecipe('output'), {source:'first', recipe})
})

test('print trims raster URLs without accepting unsafe sources or fetching remote images', async () => {
 for (const format of ['png','jpeg','webp','gif','avif']) {
  const data = `data:image/${format};base64,QUJD`
  const source = `<img src=" \t${data}\n " onerror="alert(1)"><img src=" data:image/svg+xml;base64,QUJD "><img src=" https://example.test/a ">`
  assert.equal((await prepareArticle(source, assert.fail, true)).html, `<img src="${data}"><img><img>`)
 }
})

test('manager uses one local key for inventory and repairs, preserving document URLs on alt edits', () => {
 const urls = [`./${path}`, `/${path}`, `${path}?v=1`, ` ./${path}?v=2#photo `]
 const html = urls.map(src => `<img src="${src}" alt="old">`).join('')
 const rows = scanImages(html)
 assert.deepEqual(attachmentReferences(html, rows), [path])
 const remote = 'https://example.test/photo'
 for (const row of rows) {
  assert.equal(row.src, path)
  assert.ok(row.canWatermark)
  assert.equal(repairImageSource(row, {missing:[]}, [{local:path, remote}]), null)
  assert.equal(repairImageSource(row, {missing:[path]}, [{local:path, remote}]), remote)
 }
 assert.equal(editImages(html, rows, new Map(rows.map(row => [row.id, {alt:'new'}]))), html.replaceAll('old','new'))
 for (const src of [`../${path}`, `https://example.test/${path}`, `${path}.exe`]) {
  assert.equal(scanImages(`<img src="${src}">`)[0].src, src)
  assert.deepEqual(attachmentReferences(`<img src="${src}">`), [])
 }
})

test('inventory includes local links and responsive candidates, ignoring remote paths and text', () => {
 const other = path.replace('.avif', '.webp')
 const html = `<a href="/${path}?v=1">attachments/${'b'.repeat(64)}.png</a>
  <source srcset="https://example.test/${path}.jpg 1x, ./${other} 2x">`
 assert.deepEqual(attachmentReferences(html), [path, other])
})
