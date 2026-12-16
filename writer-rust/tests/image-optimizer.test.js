import assert from 'node:assert/strict'
import test from 'node:test'
import {encodeWithinTarget, normalizeOptimization, optimizeClipboard, selectImageFormat} from '../image-optimizer.js'
import {dataUrlBytes, hybridOriginals, memoryBackend, originalStore, pictureRecipe, publishAttrs} from '../picture-tools.js'

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j/qkAAAAASUVORK5CYII='
const fixture = (bytes, format = 'png') => 'data:image/' + format + ';base64,' + Buffer.alloc(bytes).toString('base64')

test('automatic format preserves transparent and flat graphics and compresses photos', () => {
 const photo = Uint8ClampedArray.from(Array.from({length: 256}, (_, n) => [n, n * 41 % 256, n * 23 % 256, 255]).flat())
 assert.equal(selectImageFormat(photo), 'webp')
 photo[photo.length - 1] = 240
 assert.equal(selectImageFormat(photo), 'png')
 assert.equal(selectImageFormat(new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255])), 'png')
})

test('clipboard optimizer passes through a fitting PNG and redraws when asked to strip EXIF', async t => {
 const savedImage = globalThis.Image
 const savedDocument = globalThis.document
 t.after(() => {
  globalThis.Image = savedImage
  globalThis.document = savedDocument
 })
 globalThis.Image = class {
  width = 1
  height = 1
  set src(value) { assert.equal(value, png); queueMicrotask(() => this.onload()) }
 }
 const encoded = fixture(42)
 let reencodes = 0
 globalThis.document = {createElement: () => ({
  getContext: () => ({
   drawImage() {},
   getImageData: () => ({data: new Uint8ClampedArray([0, 0, 0, 0])})
  }),
  toDataURL(type) { assert.equal(type, 'image/png'); reencodes++; return encoded }
 })}
 assert.equal(await optimizeClipboard(png, {format:'auto', targetKB:1}), png)
 assert.equal(await optimizeClipboard(png, {format:'auto', stripExif:true}), encoded)
 assert.equal(reencodes, 1)
 assert.equal(await optimizeClipboard('data:image/gif;base64,R0lG'), 'data:image/gif;base64,R0lG')
 assert.deepEqual(normalizeOptimization({format:'gif', quality:-2, width:0, targetKB:-1}),
  {format:'auto', quality:1, width:8192, targetKB:0, stripExif:false})
})

test('target search preserves dimensions when quality alone fits', async () => {
 const trials = []
 const out = await encodeWithinTarget((width, quality) => {
  trials.push({width, quality})
  return fixture(quality * 20, 'webp')
 }, {format:'webp', width:640, quality:90, targetKB:1})
 assert.ok(dataUrlBytes(out) > 900 && dataUrlBytes(out) <= 1024)
 assert.ok(trials.length <= 7 && trials.every(trial => trial.width === 640))
})

test('lossless target reduces width within the bound and returns the smallest attempted output', async () => {
 const trials = []
 const out = await encodeWithinTarget((width, quality) => {
  trials.push({width, quality})
  return fixture(1200 + width * 4)
 }, {format:'png', width:640, quality:90, targetKB:1})
 assert.equal(trials.length, 4)
 assert.equal(dataUrlBytes(out), 1200 + trials.at(-1).width * 4)
 assert.ok(trials.every((trial, i) => trial.quality === 90 && (!i || trial.width < trials[i - 1].width)))
})

test('a recipe reopens from the exact source across store instances and stays local', async () => {
 const backend = memoryBackend()
 const store = hybridOriginals(null, originalStore(backend))
 const previous = fixture(41)
 const result = fixture(31, 'webp')
 await store.remember(previous, png)
 const recipe = pictureRecipe({format:'auto', width:320, targetKB:5, mark:'©', logo:true},
  {angle:1, flipY:true, annotations:[{id:'label', type:'text', text:'Notes', x1:.3, y1:.5}]}, png)
 await store.remember(result, previous, recipe)
 const reopened = hybridOriginals(null, originalStore(backend))
 assert.equal(await reopened.find(result), png)
 const record = await reopened.findRecipe(result)
 assert.equal(record.source, previous)
 assert.equal(record.recipe.settings.mark, '©')
 assert.equal(record.recipe.logoSrc, png)
 assert.equal(record.recipe.annotations[0].text, 'Notes')
 assert.deepEqual(publishAttrs({src:result, ...record}), {src:result})
})
