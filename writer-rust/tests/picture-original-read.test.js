// get_original contract (src/store.rs): `null` = nothing stored; every failure rejects.
import test from 'node:test'
import assert from 'node:assert/strict'
import {hybridOriginals, memoryBackend, originalStore, ORIGINAL_UNAVAILABLE} from '../picture-tools.js'

const FIRST = 'data:image/png;base64,QQ==', EDIT = 'data:image/png;base64,Qg==', OUT = 'data:image/png;base64,Qw=='
const recipe = {version:1}
const unavailable = {message:ORIGINAL_UNAVAILABLE}

/** Native double: first original wins, like the SQLite store; `errors` are thrown by the next reads. */
function setup(entries = [], errors = []) {
 const db = new Map(entries), writes = [], backend = memoryBackend()
 const store = hybridOriginals(async (cmd, {src, original}) => {
  if (cmd === 'get_original') {
   if (errors.length) throw errors.shift()
   return db.get(src) ?? null
  }
  assert.equal(cmd, 'keep_original')
  writes.push({src, original})
  if (db.has(src)) return false
  db.set(src, original)
  return true
 }, originalStore(backend))
 return {store, db, writes, backend, errors}
}

for (const saved of [undefined, recipe]) {
 test(`a failed first read writes nothing and a retry keeps the first original (${saved ? 'with' : 'without'} recipe)`, async () => {
  const {store, writes, backend} = setup([[EDIT, FIRST]], ['database is locked'])
  await assert.rejects(store.remember(OUT, EDIT, saved), unavailable)
  assert.deepEqual(writes, [])
  assert.deepEqual(await backend.all(), [])
  assert.equal(store.native, true)
  await store.remember(OUT, EDIT, saved)
  assert.deepEqual(writes, [{src:OUT, original:FIRST}])
  assert.equal(await store.find(OUT), FIRST)
 })
}

test('every native read failure is reported, not taken for a missing original', async () => {
 for (const error of ['disk', 'missing', 'invalid', 'missing image blob', 'database is locked', new Error('ipc')]) {
  const {store} = setup([], [error])
  await assert.rejects(store.find(EDIT), e => e.message === ORIGINAL_UNAVAILABLE && e.cause === error)
  assert.equal(await store.find(EDIT), null, 'the next read works again')
 }
})

test('null means no original: the source itself becomes the original', async () => {
 const {store, writes} = setup()
 assert.equal(await store.find(EDIT), null)
 await store.remember(OUT, EDIT)
 assert.deepEqual(writes, [{src:OUT, original:EDIT}])
})

test('null still reaches originals saved locally by earlier builds', async () => {
 const {store, backend, writes} = setup()
 await originalStore(backend).remember(EDIT, FIRST)
 await store.remember(OUT, EDIT)
 assert.deepEqual(writes, [{src:OUT, original:FIRST}])
})

test('a failed local fallback read also stops the write', async () => {
 const writes = []
 let broken = true
 const local = originalStore(memoryBackend())
 const store = hybridOriginals(async (cmd, args) => {
  if (cmd === 'keep_original') writes.push(args)
  return null
 }, {...local, find:async src => {if (broken) throw new Error('indexedDB'); return local.find(src)}})
 await assert.rejects(store.remember(OUT, EDIT), unavailable)
 assert.deepEqual(writes, [])
 broken = false
 await store.remember(OUT, EDIT)
 assert.deepEqual(writes, [{src:OUT, original:EDIT}])
})

test('sources that can never be stored are simply without an original', async () => {
 const {store} = setup([], ['invalid', 'disk'])
 assert.equal(await store.find('https://example.test/a.png'), null)
 await assert.rejects(store.find('https://example.test/a.png'), unavailable)
})
