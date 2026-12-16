import test from 'node:test'
import assert from 'node:assert/strict'
import { createAutosave, createJournal, planRecovery, isBlank, same, RECOVERY_PREFIX, ALIVE_PREFIX } from '../autosave.js'

// 模擬 store.rs 的 revision 語意 / Fake backend with store.rs revision semantics.
function backend() {
  const db = new Map(), hist = new Map()
  let n = 0, clock = 1000
  const api = {
    calls: [], gate: null,
    async save(d) {
      api.calls.push(structuredClone(d))
      if (api.gate) await api.gate
      if (api.fail) { const f = api.fail; api.fail = null; throw f }
      let id = d.id
      if (!id && d.revision === 0) id = 'id-' + (++n)
      const cur = db.get(id)
      if ((cur?.revision || 0) !== d.revision) throw 'conflict'
      const r = { ...d, id, revision: d.revision + 1, updated: ++clock }
      db.set(id, r); hist.set(id, [r, ...(hist.get(id) || [])])
      return structuredClone(r)
    },
    async latestOf(id) { return structuredClone(hist.get(id)?.[0]) },
    db, hist,
  }
  return api
}
function timers() {
  let t = 0, seq = 0
  const q = new Map()
  return {
    now: () => t,
    set: (f, ms) => { const id = ++seq; q.set(id, { f, at: t + ms }); return id },
    clear: id => q.delete(id),
    async advance(ms) {
      const end = t + ms
      for (;;) {
        const next = [...q.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        q.delete(next[0]); t = next[1].at; next[1].f()
        await settle()
      }
      t = end
      await settle()
    },
  }
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
function memory() {
  const m = new Map()
  return {
    get length() { return m.size }, key: i => [...m.keys()][i] ?? null,
    getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), map: m,
  }
}
function setup(extra = {}) {
  const b = backend(), tm = timers(), applied = [], saved = []
  const ctl = createAutosave({
    save: d => b.save(d), latestOf: id => b.latestOf(id), timers: tm, now: tm.now, delay: 1000, maxWait: 5000,
    onApply: r => applied.push(r), onSaved: r => saved.push(r), ...extra,
  })
  return { b, tm, ctl, applied, saved }
}
const blank = () => ({ id: '', revision: 0, updated: 0, title: '', html: '' })

test('debounced autosave creates a draft once, blank drafts are never saved', async () => {
  const { b, tm, ctl } = setup()
  ctl.open(blank())
  ctl.edit({ ...blank(), html: '<p></p>' })
  await tm.advance(5000)
  assert.equal(b.calls.length, 0)
  ctl.edit({ ...blank(), title: 'T' })
  ctl.edit({ ...blank(), title: 'Ti' })
  await tm.advance(999)
  assert.equal(b.calls.length, 0)
  await tm.advance(1)
  assert.equal(b.calls.length, 1)
  assert.equal(ctl.latest.revision, 1)
  assert.equal(ctl.dirty, false)
  assert.equal(ctl.status().state, 'saved')
})

test('continuous typing still saves within maxWait', async () => {
  const { b, tm, ctl } = setup()
  ctl.open(blank())
  for (let i = 1; i <= 12; i++) { ctl.edit({ ...blank(), title: 'x'.repeat(i) }); await tm.advance(500) }
  assert.ok(b.calls.length >= 1)
})

test('input typed during a save is kept and saved next, with the new revision', async () => {
  const { b, tm, ctl, applied } = setup()
  ctl.open(blank())
  ctl.edit({ ...blank(), title: 'A', html: '1' })
  let release; b.gate = new Promise(r => { release = r })
  await tm.advance(1000)
  assert.equal(ctl.status().saving, true)
  // React state still has the old revision while typing — controller must keep its own id/revision
  ctl.edit({ ...blank(), title: 'A', html: '12' })
  b.gate = null; release()
  await settle()
  assert.equal(applied.length, 1)
  assert.equal(ctl.latest.html, '12', 'typed text must survive the save result')
  assert.equal(ctl.dirty, true)
  ctl.edit({ ...blank(), title: 'A', html: '12' }) // a stale render (revision 0) must not regress revision
  await tm.advance(1000)
  assert.equal(b.calls.length, 2)
  assert.equal(b.calls[1].revision, 1)
  assert.equal(b.calls[1].id, 'id-1')
  assert.equal(b.db.get('id-1').html, '12')
  assert.equal(ctl.dirty, false)
})

test('manual flush while a save is in flight waits and saves the latest content', async () => {
  const { b, tm, ctl } = setup()
  ctl.open(blank())
  ctl.edit({ ...blank(), title: 'A' })
  let release; b.gate = new Promise(r => { release = r })
  const first = ctl.flush()
  ctl.edit({ ...blank(), title: 'AB' })
  const second = ctl.flush()
  b.gate = null; release()
  await Promise.all([first, second])
  assert.equal(b.db.get('id-1').title, 'AB')
  assert.equal(b.calls.length, 2)
  await tm.advance(10000)
  assert.equal(b.calls.length, 2)
})

test('a save finishing after switching drafts is not applied to the new draft', async () => {
  const { b, tm, ctl, applied, saved } = setup()
  const other = await b.save({ ...blank(), title: 'Other', html: 'o' })
  b.calls.length = 0
  ctl.open(blank())
  ctl.edit({ ...blank(), title: 'First' })
  let release; b.gate = new Promise(r => { release = r })
  await tm.advance(1000)
  ctl.open(other) // user switched while saving
  b.gate = null; release()
  await settle()
  assert.equal(applied.length, 0, 'old session result must not be merged')
  assert.equal(saved.length, 1, 'library still learns about the saved draft')
  assert.equal(ctl.latest.id, other.id)
  assert.equal(ctl.latest.revision, other.revision)
  assert.equal(ctl.dirty, false)
})

test('conflict stops autosave and never overwrites newer content automatically', async () => {
  const { b, tm, ctl } = setup()
  const d = await b.save({ ...blank(), title: 'v1', html: 'x' })
  ctl.open(d)
  await b.save({ ...d, title: 'other window' }) // revision 2 elsewhere
  ctl.edit({ ...d, title: 'mine' })
  await tm.advance(1000)
  assert.equal(ctl.status().state, 'conflict')
  const n = b.calls.length
  ctl.edit({ ...d, title: 'mine 2' })
  await tm.advance(60000)
  assert.equal(b.calls.length, n, 'no retries while in conflict')
  assert.equal(b.db.get(d.id).title, 'other window')
})

test('conflict resolutions: save copy, or explicit overwrite', async () => {
  const { b, tm, ctl } = setup()
  const d = await b.save({ ...blank(), title: 'v1', html: 'x' })
  ctl.open(d)
  await b.save({ ...d, title: 'theirs' })
  ctl.edit({ ...d, title: 'mine' })
  await tm.advance(1000)
  await ctl.saveCopy()
  assert.notEqual(ctl.latest.id, d.id)
  assert.equal(b.db.get(ctl.latest.id).title, 'mine')
  assert.equal(b.db.get(d.id).title, 'theirs')
  assert.equal(ctl.status().conflict, null)

  const e = await b.save({ ...blank(), title: 'e1', html: 'y' })
  ctl.open(e)
  await b.save({ ...e, title: 'theirs' })
  ctl.edit({ ...e, title: 'mine' })
  await tm.advance(1000)
  assert.equal(ctl.status().state, 'conflict')
  await ctl.overwrite()
  assert.equal(b.db.get(e.id).title, 'mine')
  assert.equal(b.db.get(e.id).revision, 3)
  assert.equal(b.hist.get(e.id)[1].title, 'theirs', 'the overwritten version remains in history')
})

test('other window save: adopt silently when clean, pause when dirty', async () => {
  const stale = []
  const { b, tm, ctl } = setup({ onStale: n => stale.push(n) })
  const d = await b.save({ ...blank(), title: 'v1', html: 'x' })
  ctl.open(d)
  const newer = await b.save({ ...d, title: 'v2' })
  await ctl.remote({ id: d.id, revision: newer.revision, owner: 'someone' })
  assert.equal(stale.length, 1)
  assert.equal(stale[0].title, 'v2')
  await ctl.remote({ id: d.id, revision: newer.revision, owner: ctl.owner })
  assert.equal(stale.length, 1, 'own broadcasts are ignored')

  ctl.open(newer)
  ctl.edit({ ...newer, title: 'mine' })
  const newest = await b.save({ ...newer, title: 'v3' })
  await ctl.remote({ id: d.id, revision: newest.revision, owner: 'someone' })
  assert.equal(ctl.status().conflict.kind, 'remote')
  await tm.advance(10000)
  assert.equal(b.db.get(d.id).title, 'v3')
})

test('errors retry with back-off and typing does not spam retries', async () => {
  const { b, tm, ctl } = setup({ retry: [3000, 10000] })
  ctl.open(blank())
  ctl.edit({ ...blank(), title: 'A' })
  b.fail = 'disk full'
  await tm.advance(1000)
  assert.equal(ctl.status().state, 'error')
  assert.equal(b.calls.length, 1)
  ctl.edit({ ...blank(), title: 'AB' })
  await tm.advance(2000)
  assert.equal(b.calls.length, 1)
  await tm.advance(1000)
  assert.equal(b.calls.length, 2)
  assert.equal(b.db.get('id-1').title, 'AB')
  assert.equal(ctl.status().state, 'saved')
})

test('pause (publishing) holds autosave until resumed', async () => {
  const { b, tm, ctl } = setup()
  ctl.open(blank())
  ctl.pause(true)
  ctl.edit({ ...blank(), title: 'A' })
  await tm.advance(20000)
  assert.equal(b.calls.length, 0)
  ctl.pause(false)
  await tm.advance(1000)
  assert.equal(b.calls.length, 1)
})

test('journal keeps unsaved content, clears after save, and only orphans are recoverable', async () => {
  const storage = memory()
  let now = 100000
  const journal = createJournal({ storage, owner: 'w1', now: () => now })
  const { b, tm, ctl } = setup({ journal, journalDelay: 100, save: async d => { if (setup.block) throw 'offline'; return b2.save(d) } })
  const b2 = backend()
  journal.beat()
  ctl.open(blank())
  setup.block = true
  ctl.edit({ ...blank(), title: 'Crash', html: '<p>unsaved</p>' })
  await tm.advance(150)
  const keys = [...storage.map.keys()].filter(k => k.startsWith(RECOVERY_PREFIX))
  assert.equal(keys.length, 1)

  const other = createJournal({ storage, owner: 'w2', now: () => now })
  assert.equal(other.orphans().length, 0, 'live window entries are not offered')
  now += 20000
  const found = other.orphans()
  assert.equal(found.length, 1)
  assert.equal(found[0].title, 'Crash')
  assert.ok(other.take(found[0].key))
  assert.equal(other.take(found[0].key), null, 'cannot be recovered twice')

  // clean exit removes heartbeat, so leftovers are offered at next start
  journal.end()
  assert.equal(storage.getItem(ALIVE_PREFIX + 'w1'), null)
  setup.block = false
  ctl.edit({ ...blank(), title: 'Crash 2' })
  await tm.advance(150)
  assert.equal([...storage.map.keys()].filter(k => k.startsWith(RECOVERY_PREFIX)).length, 1)
  await tm.advance(60000)
  assert.equal(ctl.dirty, false)
  assert.equal([...storage.map.keys()].filter(k => k.startsWith(RECOVERY_PREFIX)).length, 0, 'saved content clears its journal')
  delete setup.block
})

test('journal survives storage quota errors', () => {
  const j = createJournal({ storage: { length: 0, key: () => null, getItem: () => null, setItem() { throw new Error('QuotaExceededError') }, removeItem() {} } })
  assert.equal(j.write(1, { title: 'a', html: 'b' }), false)
  assert.deepEqual(j.orphans(), [])
})

test('planRecovery never overwrites a newer version', () => {
  const entry = { id: 'a', revision: 2, title: 'mine', html: 'm' }
  assert.equal(planRecovery(entry, { id: 'a', revision: 2, title: 't', html: 'h' }).kind, 'apply')
  const apply = planRecovery(entry, { id: 'a', revision: 2, title: 't', html: 'h', updated: 5 })
  assert.deepEqual(apply.draft, { id: 'a', revision: 2, title: 'mine', html: 'm', updated: 5 })
  const copy = planRecovery(entry, { id: 'a', revision: 3, title: 't', html: 'h' })
  assert.equal(copy.kind, 'copy')
  assert.equal(copy.draft.id, '')
  assert.equal(copy.draft.revision, 0)
  assert.equal(planRecovery(entry, undefined).kind, 'copy', 'deleted elsewhere → new copy')
  assert.equal(planRecovery(entry, { id: 'a', revision: 9, title: 'mine', html: 'm' }).kind, 'same')
  assert.equal(planRecovery({ id: '', revision: 0, title: 'n', html: '' }).kind, 'new')
})

test('helpers', () => {
  assert.ok(isBlank({ id: '', title: ' ', html: '<p>&nbsp;</p><p></p>' }))
  assert.ok(!isBlank({ id: '', title: '', html: '<p><img src="data:image/png;base64,AA"></p>' }))
  assert.ok(!isBlank({ id: 'x', title: '', html: '' }))
  assert.ok(same({ title: 'a', html: 'b', revision: 1 }, { title: 'a', html: 'b', revision: 2 }))
})
