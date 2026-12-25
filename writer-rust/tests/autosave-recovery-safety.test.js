// Autosave / crash-recovery safety: rapid switching, failed writes, restore
// after an abnormal exit. Synthetic in-memory data only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createAutosave, createJournal, planRecovery, RECOVERY_PREFIX, ALIVE_PREFIX } from '../autosave.js'

const draft = (title = '', html = '', id = '', revision = 0) => ({ id, revision, updated: 0, title, html })
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }

function memory() {
  const m = new Map()
  return {
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.has(k) ? m.get(k) : null,
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
    map: m,
  }
}

function backend() {
  const db = new Map(), hist = new Map()
  let n = 0, clock = 1000
  const api = {
    calls: [],
    hold: null,
    fail: null,
    async save(d) {
      api.calls.push(structuredClone(d))
      if (api.hold) await api.hold
      if (api.fail) { const error = api.fail; api.fail = null; throw error }
      let id = d.id
      if (!id && d.revision === 0) id = 'id-' + (++n)
      const cur = db.get(id)
      if ((cur?.revision || 0) !== d.revision) throw 'conflict'
      const r = { ...d, id, revision: d.revision + 1, updated: ++clock }
      db.set(id, r)
      hist.set(id, [r, ...(hist.get(id) || [])])
      return structuredClone(r)
    },
    async latestOf(id) { return structuredClone(hist.get(id)?.[0]) },
    db,
  }
  return api
}

function setup(extra = {}) {
  const b = extra.backend || backend()
  const applied = [], saved = []
  const ctl = createAutosave({
    save: d => b.save(d),
    latestOf: id => b.latestOf(id),
    timers: { set: () => 1, clear() {} },
    now: () => 0,
    onApply: r => applied.push(structuredClone(r)),
    onSaved: r => saved.push(structuredClone(r)),
    ...extra,
    backend: undefined,
  })
  return { b, ctl, applied, saved }
}

test('rapid switching never applies a late save to the draft now on screen', async () => {
  const { b, ctl, applied } = setup()
  const first = await b.save(draft('A', '<p>a</p>'))
  const second = await b.save(draft('B', '<p>b</p>'))
  const third = await b.save(draft('C', '<p>c</p>'))
  b.calls.length = 0

  ctl.open(first)
  ctl.edit({ ...first, title: 'A changed' })
  let release
  b.hold = new Promise(resolve => { release = resolve })
  const saving = ctl.flush()
  await settle()

  ctl.open(second)
  ctl.edit({ ...second, html: '<p>b2</p>' })
  ctl.open(third)
  ctl.edit({ ...third, title: 'C changed' })
  b.hold = null
  release()
  await saving
  await settle()

  assert.equal(applied.length, 0, 'late result of A must not merge into C')
  assert.equal(ctl.latest.id, third.id)
  assert.equal(ctl.latest.title, 'C changed')
  assert.equal(ctl.latest.html, third.html)
  assert.equal(b.db.get(first.id).title, 'A changed')
  assert.equal(b.db.get(second.id).html, '<p>b</p>', 'B was never flushed')
  assert.equal(b.db.get(third.id).title, 'C')
})

test('switching away without a flush keeps the previous unsaved draft in the journal', async () => {
  const storage = memory()
  const journal = createJournal({ storage, owner: 'live', now: () => 10 })
  const { ctl } = setup({ journal })
  journal.beat()
  ctl.open(draft())
  ctl.edit(draft('未存的舊頁', '<p>keep me</p>'))
  await ctl.checkpoint()
  ctl.open(draft('新頁', '<p>new</p>', 'b', 1))
  const keys = [...storage.map.keys()].filter(k => k.startsWith(RECOVERY_PREFIX))
  assert.equal(keys.length, 1)
  const kept = JSON.parse(storage.getItem(keys[0]))
  assert.equal(kept.title, '未存的舊頁')
  assert.equal(kept.html, '<p>keep me</p>')
  assert.equal(ctl.latest.title, '新頁')
})

test('a failed write keeps the newest typed text and retries that text, not the stale snapshot', async () => {
  const { b, ctl } = setup()
  ctl.open(draft())
  ctl.edit(draft('第一稿', '<p>one</p>'))
  b.fail = 'disk full'
  const first = ctl.flush()
  await settle()
  ctl.edit(draft('第二稿', '<p>two</p>'))
  await first
  assert.equal(ctl.status().state, 'error')
  assert.equal(ctl.latest.title, '第二稿')
  assert.equal(ctl.dirty, true)
  assert.equal(b.db.size, 0)

  await ctl.flush()
  assert.equal(b.calls.at(-1).title, '第二稿')
  assert.equal(b.calls.at(-1).html, '<p>two</p>')
  assert.equal([...b.db.values()][0].title, '第二稿')
  assert.equal(ctl.dirty, false)
})

test('a failed write after switching does not put the new draft into the error state', async () => {
  const { b, ctl } = setup()
  const older = await b.save(draft('A', '<p>a</p>'))
  ctl.open(older)
  ctl.edit({ ...older, title: 'A failed' })
  let release
  b.hold = new Promise(resolve => { release = resolve })
  const saving = ctl.flush()
  await settle()
  ctl.open(draft('B', '<p>b</p>', 'b', 1))
  ctl.edit(draft('B typed', '<p>b</p>', 'b', 1))
  b.hold = null
  b.fail = 'disk full'
  release()
  await saving
  await settle()
  assert.equal(ctl.latest.id, 'b')
  assert.equal(ctl.latest.title, 'B typed')
  assert.notEqual(ctl.status().state, 'error')
  assert.equal(ctl.status().conflict, null)
})

test('crash recovery never applies journal text over a newer stored revision', async () => {
  const storage = memory()
  let now = 1_000
  const crashed = createJournal({ storage, owner: 'dead', now: () => now })
  const restarted = createJournal({ storage, owner: 'fresh', now: () => now })
  crashed.beat()
  crashed.write(1, { id: 'post', revision: 2, title: '當機前未存', html: '<p>journal</p>' })
  crashed.end()
  now += 20_000

  const found = restarted.orphans()
  assert.equal(found.length, 1)
  const newest = { id: 'post', revision: 4, updated: 9, title: '異常後的新草稿', html: '<p>newer</p>' }
  const plan = planRecovery(found[0], newest)
  assert.equal(plan.kind, 'copy')
  assert.equal(plan.draft.id, '')
  assert.equal(plan.draft.title, '當機前未存')
  assert.equal(newest.title, '異常後的新草稿', 'planning must not mutate the live draft')
  assert.equal(restarted.take(found[0].key).title, '當機前未存')
})

test('crash recovery of a never-saved draft stays a new draft and does not claim another id', () => {
  const plan = planRecovery(
    { id: '', revision: 0, title: '只在日誌', html: '<p>orphan</p>' },
    { id: 'already-saved', revision: 3, title: '異常後的新草稿', html: '<p>kept</p>' },
  )
  assert.equal(plan.kind, 'new')
  assert.equal(plan.draft.id, '')
  assert.equal(plan.base, null)
})

test('a live window heartbeat hides crash leftovers until it goes stale', () => {
  const storage = memory()
  let now = 50_000
  const live = createJournal({ storage, owner: 'live', now: () => now, stale: 15_000 })
  const other = createJournal({ storage, owner: 'other', now: () => now, stale: 15_000 })
  live.beat()
  live.write(1, { id: 'x', revision: 1, title: '仍在編輯', html: '<p>live</p>' })
  assert.deepEqual(other.orphans(), [])
  now += 15_000
  assert.equal(other.orphans()[0].title, '仍在編輯')
  assert.equal(storage.getItem(ALIVE_PREFIX + 'live'), '50000')
})

test('recovering the same revision reopens unsaved edits without changing the stored snapshot', () => {
  const stored = { id: 'post', revision: 2, updated: 8, title: '已存', html: '<p>saved</p>' }
  const plan = planRecovery({ id: 'post', revision: 2, title: '未存修改', html: '<p>dirty</p>' }, stored)
  assert.equal(plan.kind, 'apply')
  assert.equal(plan.draft.id, 'post')
  assert.equal(plan.draft.revision, 2)
  assert.equal(plan.draft.title, '未存修改')
  assert.equal(stored.title, '已存')
})
