import test from 'node:test'
import assert from 'node:assert/strict'
import { createJournal, planRecovery, ALIVE_PREFIX, RECOVERY_PREFIX } from '../autosave.js'

const draft = { id: '', revision: 0, title: '未存新稿', html: '<p>文字</p>' }
const key = RECOVERY_PREFIX + 'editor.1'

// A process crash releases its locks without running pagehide or journal.end().
function windows(quota = false) {
  const local = new Map(), large = new Map(), held = new Map()
  let time = 100_000
  const storage = {
    get length() { return local.size },
    key: i => [...local.keys()][i],
    getItem: k => local.get(k) ?? null,
    setItem(k, v) {
      if (quota) throw Error('quota')
      local.set(k, v)
    },
    removeItem: k => local.delete(k),
  }
  const overflow = {
    put: async e => large.set(e.key, structuredClone(e)),
    list: async () => [...large.values()],
    get: async k => large.get(k),
    remove: async k => large.delete(k),
  }
  const locks = {
    async request(name, callback) {
      assert.ok(!held.has(name))
      held.set(name, { name })
      try { await callback(held.get(name)) } finally { held.delete(name) }
    },
    async query() { return { held: [...held.values()] } },
  }
  const open = (owner, manager = locks) => createJournal({ storage, overflow, owner, locks: manager, now: () => time })
  return { open, locks, large, setTime: t => { time = t }, crash: () => held.clear() }
}

for (const quota of [false, true]) {
  test(`rollback after a crash preserves a new draft (${quota ? 'overflow' : 'local'})`, async () => {
    const w = windows(quota)
    const editor = w.open('editor'), viewer = w.open('viewer')
    editor.beat()
    await Promise.resolve()
    await editor.write(1, draft)
    w.setTime(1000)
    assert.deepEqual(await viewer.scan(), [])
    assert.equal(await viewer.peek(key), null)
    w.crash()
    const found = await viewer.scan()
    assert.equal(found.length, 1)
    assert.deepEqual(await viewer.peek(key), found[0])
    assert.equal(planRecovery(found[0]).kind, 'new')
    assert.equal(found[0].html, draft.html)
    assert.deepEqual(await editor.scan(), [])
  })
}

test('slight skew and a fresh second heartbeat both veto early recovery', async () => {
  const w = windows()
  const editor = w.open('editor'), viewer = w.open('viewer')
  editor.beat()
  await editor.write(1, draft)
  w.crash()
  for (const t of [99_999, 85_000, 114_999]) {
    w.setTime(t)
    assert.deepEqual(await viewer.scan(), [])
    assert.equal(await viewer.drop(key), false)
  }
  w.setTime(1000)
  const heartbeat = ALIVE_PREFIX + 'editor'
  w.large.set(heartbeat, { key: heartbeat, at: 999 })
  assert.deepEqual(await viewer.scan(), [])
  assert.equal(await viewer.peek(key), null)
  w.setTime(16_000)
  assert.equal((await viewer.peek(key)).title, draft.title)
})

test('legacy snapshots, denied locks and unavailable queries retain future heartbeat protection', async () => {
  for (const manager of [null, { request: async () => { throw Error('denied') }, query: async () => ({ held: [] }) }]) {
    const w = windows()
    const editor = w.open('editor', manager), viewer = w.open('viewer')
    editor.beat()
    await editor.write(1, draft)
    w.setTime(1000)
    assert.deepEqual(await viewer.scan(), [])
    assert.equal(await viewer.drop(key), false)
    w.setTime(115_000)
    assert.equal((await viewer.peek(key)).html, draft.html)
  }
  const w = windows()
  const editor = w.open('editor')
  editor.beat()
  await editor.write(1, draft)
  w.crash()
  w.setTime(1000)
  w.locks.query = async () => { throw Error('unavailable') }
  for (const viewer of [w.open('viewer'), w.open('old', null)]) {
    assert.deepEqual(await viewer.scan(), [])
    assert.equal(await viewer.drop(key), false)
  }
})

test('a suspended owner retains protection and explicit end releases it', async () => {
  const w = windows()
  const editor = w.open('editor'), viewer = w.open('viewer')
  editor.beat()
  await editor.write(1, draft)
  w.setTime(200_000)
  assert.deepEqual(viewer.orphans(), [])
  assert.equal(viewer.take(key), null)
  assert.deepEqual(await viewer.scan(), [])
  assert.equal(await viewer.drop(key), false)
  editor.end()
  assert.equal((await viewer.peek(key)).title, draft.title)
})

test('a checkpoint written before the lock grant cannot use the rollback exception', async () => {
  const w = windows()
  let grant
  const editor = w.open('editor', {
    query: w.locks.query,
    request: (name, callback) => new Promise(resolve => {
      grant = () => resolve(w.locks.request(name, callback))
    }),
  })
  editor.beat()
  await editor.write(1, draft)
  grant()
  w.setTime(1000)
  w.crash()
  assert.deepEqual(await w.open('viewer').scan(), [])
})

test('a stale action cannot recover or dismiss a resumed owner or a replacement checkpoint', async () => {
  const w = windows()
  const editor = w.open('editor'), viewer = w.open('viewer')
  editor.beat()
  await editor.write(1, draft)
  w.crash()
  w.setTime(1000)
  const [offered] = await viewer.scan()
  assert.ok(offered)
  const resumed = w.open('editor')
  resumed.beat()
  w.setTime(-100_000)
  assert.equal(await viewer.peek(key, offered), null)
  assert.equal(await viewer.drop(key, offered), false)
  await resumed.write(1, { ...draft, title: '更新' })
  resumed.end()
  assert.equal(await viewer.peek(key, offered), null)
  assert.equal(await viewer.drop(key, offered), false)
  const replacement = await viewer.peek(key)
  assert.equal(replacement.title, '更新')
  assert.equal(await viewer.drop(key, replacement), true)
  assert.equal(await viewer.peek(key), null)
})
