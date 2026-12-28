import test from 'node:test'
import assert from 'node:assert/strict'
import * as autosave from '../autosave.js'
import { readFileSync } from 'node:fs'

const key = autosave.RECOVERY_PREFIX + 'editor.1'
const beat = autosave.ALIVE_PREFIX + 'editor'
const v1 = { key, owner: 'editor', session: 1, id: 'draft', revision: 1, title: '', html: 'one', at: 1 }
const v2 = { ...v1, html: 'two', at: 2 }
const tick = () => new Promise(resolve => setImmediate(resolve))
function fixture() {
  const local = new Map([[key, JSON.stringify(v1)]])
  const large = new Map()
  const storage = {
    get length() { return local.size },
    key: i => [...local.keys()][i],
    getItem: k => local.get(k) ?? null,
    setItem: (k, value) => local.set(k, value),
    removeItem: k => local.delete(k),
  }
  const overflow = {
    list: async () => [...large.values()],
    get: async k => large.get(k),
    put: async e => large.set(e.key, e),
    remove: async k => large.delete(k),
  }
  const open = options => autosave.createJournal({ storage, overflow, now: () => 50000, owner: 'viewer', ...options })
  return { local, large, storage, overflow, open }
}

test('failed list cannot offer a stale local checkpoint, next scan retries', async () => {
  const { open, large, overflow } = fixture()
  large.set(key, v2)
  const viewer = open(), list = overflow.list
  overflow.list = async () => { throw Error('busy') }
  assert.deepEqual(await viewer.scan(), [])
  overflow.list = list
  assert.deepEqual(await viewer.scan(), [v2])
})

for (const failed of [key, beat]) {
  test('failed IndexedDB read preserves both stores and permits retry: ' + failed, async () => {
    const { open, large, local, overflow } = fixture()
    if (failed === key) large.set(key, v2)
    else large.set(beat, { key: beat, at: 50000 })
    const viewer = open(), get = overflow.get
    overflow.get = async k => { if (k === failed) throw Error('busy'); return get(k) }
    const offered = await viewer.peek(key)
    const dropped = await viewer.drop(key, v1)
    assert.equal(large.has(failed), true)
    assert.equal(local.has(key), true)
    assert.equal(dropped, false)
    assert.equal(offered, null)
    overflow.get = get
    assert.equal(await viewer.drop(key, v1), false)
    large.delete(beat)
    const latest = failed === key ? v2 : v1
    assert.deepEqual(await viewer.peek(key), latest)
    assert.equal(await viewer.drop(key, latest), true)
  })
}

test('local-only recovery works and a failed local heartbeat read blocks dismissal', async () => {
  const { open, storage } = fixture()
  const viewer = open({ overflow: null }), get = storage.getItem
  storage.getItem = k => { if (k === beat) throw Error('busy'); return get(k) }
  assert.equal(await viewer.drop(key, v1), false)
  storage.getItem = get
  assert.deepEqual(await viewer.scan(), [v1])
  assert.equal(await viewer.drop(key, v1), true)
})

test('local snapshot read errors defer recovery, absent local storage supports overflow alone', async () => {
  const { open, storage, large, local } = fixture()
  local.set(key, JSON.stringify(v2))
  large.set(key, v1)
  const viewer = open(), get = storage.getItem
  storage.getItem = k => { if (k === key) throw Error('busy'); return get(k) }
  assert.deepEqual(await viewer.scan(), [])
  assert.equal(await viewer.drop(key, v1), false)
  storage.getItem = get
  assert.deepEqual(await viewer.peek(key), v2)
  const overflowOnly = open({ storage: null })
  assert.deepEqual(await overflowOnly.scan(), [v1])
  assert.equal(await overflowOnly.drop(key, v1), true)
})

test('a suspended owner can hold a lock granted after its checkpoint', async () => {
  const { open } = fixture()
  let grant, held = []
  const locks = {
    request: (name, callback) => new Promise(resolve => {
      grant = () => { held = [{ name }]; resolve(callback(held[0])) }
    }),
    query: async () => ({ held }),
  }
  const editor = open({ owner: 'editor', locks, now: () => 1 }), viewer = open({ locks })
  editor.beat()
  await editor.write(1, v1)
  grant()
  assert.deepEqual(await viewer.scan(), [])
  assert.equal(await viewer.drop(key, v1), false)
  editor.end()
})

test('after rollback a successful local beat retires the old overflow heartbeat', async () => {
  const { open, storage, large } = fixture()
  let time = 100000
  const editor = open({ owner: 'editor', now: () => time })
  const set = storage.setItem
  storage.setItem = () => { throw Error('quota') }
  editor.beat()
  storage.setItem = set
  time = 1000
  editor.beat()
  await tick()
  assert.equal(large.has(beat), false)
  assert.deepEqual(await open().scan(), [v1])
})

test('transient load_draft failure keeps recovery pending, explicit missing allows a copy', async () => {
  const { storage, local } = fixture()
  // Exercise the real hook without mounting React or running its browser effects.
  const source = readFileSync(new URL('../Autosave.jsx', import.meta.url), 'utf8')
  const hooks = { ...autosave, storage: () => storage, navigator: {}, window: {},
    useRef: current => ({ current }), useState: value => [value, () => {}],
    useCallback: f => f, useEffect() {}, useLayoutEffect() {} }
  const body = source.slice(source.indexOf('function useAutosave('), source.indexOf('const time = (ms'))
  const useAutosave = Function(...Object.keys(hooks), 'return ' + body)(...Object.values(hooks))
  const loaded = []
  let error = 'busy'
  const auto = useAutosave({ draft: { title: '', html: '' }, load: d => loaded.push(d),
    invoke: async () => { throw Error(error) } })
  try {
    await auto.recover(v1)
    assert.equal(local.has(key), true)
    assert.deepEqual(loaded, [])
    error = 'missing'
    await auto.recover(v1)
    assert.equal(loaded[0].id, '')
    assert.equal(loaded[0].html, v1.html)
  } finally { auto.controller.dispose() }
})

for (const html of ['<!-- wp:latest-posts /-->', '<!-- wp:plugin/block {"x":">"} /-->', '<svg><path d="M0 1"/></svg>']) {
  test('content-only draft survives: ' + html, () => {
    assert.equal(autosave.isBlank({ html }), false)
    assert.equal(autosave.isBlank({ html: '<p>&nbsp;<br></p>' }), true)
    assert.equal(autosave.isBlank({ html: '<!-- wp:paragraph --><p></p><!-- /wp:paragraph -->' }), true)
  })
}
