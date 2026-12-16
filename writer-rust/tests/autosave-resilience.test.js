import test from 'node:test'
import assert from 'node:assert/strict'
import { createAutosave, createJournal, RECOVERY_PREFIX } from '../autosave.js'

const draft = (title = '', html = '') => ({ id: '', revision: 0, updated: 0, title, html })
const gate = () => {
  let release
  const promise = new Promise(resolve => { release = resolve })
  return { promise, release }
}
const manualTimers = { set: () => 1, clear: () => {} }

function stores() {
  const local = new Map(), large = new Map()
  const storage = {
    get length() { return local.size },
    key: i => [...local.keys()][i],
    getItem: key => local.get(key) ?? null,
    setItem(key, value) {
      if (value.length > 1024) throw Error('quota')
      local.set(key, value)
    },
    removeItem: key => local.delete(key),
  }
  const overflow = {
    get: async key => large.get(key),
    list: async () => [...large.values()],
    put: async entry => large.set(entry.key, structuredClone(entry)),
    remove: async key => large.delete(key),
  }
  return { storage, overflow, local, large }
}

test('large recovery entries survive quota, retain the previous checkpoint on failure and respect a live owner', async () => {
  const backing = stores()
  const { overflow } = backing
  const write = overflow.put
  const editor = createJournal({ ...backing, owner: 'editor', now: () => 0 })
  const viewer = createJournal({ ...backing, owner: 'viewer', now: () => 5 })
  const large = draft('large', '<p>' + 'a'.repeat(2_000_000) + '</p>')
  const key = RECOVERY_PREFIX + 'editor.1'
  assert.equal(editor.write(1, draft('previous')), true)
  overflow.put = async () => { throw Error('storage unavailable') }
  assert.equal(await editor.write(1, large), false)
  assert.equal((await viewer.peek(key)).title, 'previous')
  overflow.put = write
  editor.beat()
  assert.equal(await editor.write(1, large), true)
  assert.deepEqual(await viewer.scan(), [])
  editor.end()
  assert.deepEqual((await viewer.scan()).map(e => e.title), ['large'])
  assert.equal((await viewer.peek(key)).html, large.html)
  assert.equal((await viewer.peek(key)).html, large.html, 'peek preserves the durable entry')
  assert.equal(await viewer.drop(key), true)
  assert.deepEqual(await viewer.scan(), [])
})

test('queued overflow commits cannot recreate an entry after it is cleared', async () => {
  const backing = stores()
  const commit = gate()
  const put = backing.overflow.put
  backing.overflow.put = async entry => { await commit.promise; await put(entry) }
  const journal = createJournal(backing)
  const first = journal.write(1, draft('large', 'x'.repeat(2048)))
  const second = journal.write(1, draft('small'))
  const clear = journal.clear(1)
  commit.release()
  await Promise.all([first, second, clear])
  assert.equal(backing.local.size, 0)
  assert.equal(backing.large.size, 0)
})

test('checkpoint failures notify while dirty, and a later checkpoint repairs the status', async () => {
  let allowed = false
  const status = []
  const ctl = createAutosave({
    timers: manualTimers,
    journal: { write: async () => allowed, clear() {} },
    onStatus: value => status.push(value),
  })
  ctl.open(draft())
  ctl.edit(draft('typing'))
  assert.equal(await ctl.checkpoint(), false)
  assert.equal(status.at(-1).journalOk, false)
  allowed = true
  assert.equal(await ctl.checkpoint(), true)
  assert.equal(status.at(-1).journalOk, true)
})

test('a queued flush cannot save a replacement editor session', async () => {
  const commit = gate()
  const calls = []
  const ctl = createAutosave({
    timers: manualTimers,
    save: async value => {
      calls.push(value.title)
      await commit.promise
      return { ...value, id: 'saved', revision: 1 }
    },
  })
  ctl.open(draft())
  ctl.edit(draft('first'))
  const saving = ctl.flush()
  const queued = ctl.flush()
  ctl.open(draft())
  ctl.edit(draft('replacement'))
  commit.release()
  await Promise.all([saving, queued])
  assert.deepEqual(calls, ['first'])
  assert.equal(ctl.dirty, true)
})

test('an older remote read cannot replace a revision already adopted', async () => {
  const original = { ...draft('original'), id: 'draft', revision: 1 }
  const older = gate()
  const newer = gate()
  const reads = [older, newer]
  const adopted = []
  const ctl = createAutosave({
    latestOf: () => reads.shift().promise,
    onStale: value => { adopted.push(value.revision); ctl.open(value) },
  })
  ctl.open(original)
  const slow = ctl.remote({ id: original.id, revision: 2, owner: 'other' })
  const fast = ctl.remote({ id: original.id, revision: 3, owner: 'other' })
  newer.release({ ...original, revision: 3 })
  await fast
  older.release({ ...original, revision: 2 })
  await slow
  assert.deepEqual(adopted, [3])
})

test('a newer remote revision keeps edits paused when an earlier save completes', async () => {
  const original = { ...draft('original'), id: 'draft', revision: 1 }
  const commit = gate()
  const calls = []
  const ctl = createAutosave({
    timers: manualTimers,
    save: value => { calls.push(value); return commit.promise },
  })
  ctl.open(original)
  ctl.edit({ ...original, title: 'saving' })
  const saving = ctl.flush()
  ctl.edit({ ...original, title: 'still typing' })
  await ctl.remote({ id: original.id, revision: 4, owner: 'other' })
  await ctl.remote({ id: original.id, revision: 3, owner: 'other' })
  commit.release({ ...original, title: 'saving', revision: 2 })
  await saving
  await ctl.flush()
  assert.equal(calls.length, 1)
  assert.equal(ctl.latest.title, 'still typing')
  assert.equal(ctl.status().conflict.revision, 4)
})

test('overwrite copies an explicitly missing draft and preserves edits on other load failures', async () => {
  const original = { ...draft('original'), id: 'draft', revision: 1 }
  let problem = 'disk'
  const calls = []
  const ctl = createAutosave({
    timers: manualTimers,
    latestOf: async () => { throw problem },
    save: async value => {
      calls.push(value)
      return { ...value, id: 'copy', revision: 1 }
    },
  })
  ctl.open(original)
  ctl.edit({ ...original, title: 'local edits' })
  await ctl.remote({ id: original.id, revision: 2, owner: 'other' })
  await ctl.overwrite()
  assert.equal(calls.length, 0)
  assert.equal(ctl.dirty, true)
  assert.equal(ctl.status().error, 'disk')
  problem = 'missing'
  await ctl.overwrite()
  assert.equal(calls[0].id, '')
  assert.equal(calls[0].title, 'local edits')
})
