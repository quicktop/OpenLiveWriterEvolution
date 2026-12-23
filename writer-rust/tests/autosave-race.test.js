// 可控延遲的競態測試（僅合成資料）。Controlled-latency race tests, synthetic data only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createAutosave, createJournal, RECOVERY_PREFIX } from '../autosave.js'
import { createTabActions, initialTabs } from '../tabs.js'

const draft = (title = '', id = '', revision = 0) => ({ id, revision, updated: 0, title, html: '' })
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

// 每個 save 都停住，由測試決定何時成功或失敗。Every save waits until the test resolves or rejects it.
function setup(extra = {}) {
  const saves = [], timers = new Map(), applied = []
  let seq = 0
  const ctl = createAutosave({
    save: value => new Promise((resolve, reject) => saves.push({
      value,
      ok: () => resolve({ ...value, id: value.id || 'new-' + saves.length, revision: value.revision + 1 }),
      fail: () => reject('disk'),
    })),
    timers: { set: f => { timers.set(++seq, f); return seq }, clear: id => timers.delete(id) },
    now: () => 0,
    onApply: result => applied.push(result),
    ...extra,
  })
  const tick = async () => {
    const due = [...timers.values()]
    timers.clear()
    due.forEach(f => f())
    await settle()
  }
  return { ctl, saves, tick, applied }
}

test('舊文章儲存延遲時，新文章的輸入仍會自動儲存 / a slow older save does not strand newer edits', async () => {
  const { ctl, saves, tick, applied } = setup()
  ctl.open(draft('A', 'a', 1))
  ctl.edit(draft('A 變更'))
  const old = ctl.flush()
  await settle()
  ctl.open(draft('B', 'b', 1))
  ctl.edit(draft('B 變更'))
  saves[0].ok()
  await old
  assert.equal(applied.length, 0)
  assert.equal(ctl.status().state, 'pending')
  await tick()
  assert.equal(saves.length, 2)
  assert.equal(saves[1].value.id, 'b')
  assert.equal(saves[1].value.title, 'B 變更')
})

test('舊文章儲存失敗時，新文章仍會排程 / a failed older save also leaves newer edits scheduled', async () => {
  const { ctl, saves, tick } = setup()
  ctl.open(draft('A', 'a', 1))
  ctl.edit(draft('changed A'))
  const old = ctl.flush()
  await settle()
  ctl.open(draft('B', 'b', 1))
  ctl.edit(draft('changed B'))
  await tick() // debounce fires while A is still in flight
  saves[0].fail()
  await old
  await settle()
  await tick()
  assert.equal(saves.length, 2)
  assert.equal(saves[1].value.id, 'b')
})

test('舊儲存不會讓乾淨的新文章誤判衝突 / an older save does not fake a conflict on a clean draft', async () => {
  const adopted = []
  const { ctl, saves } = setup({ latestOf: async () => draft('B2', 'b', 2), onStale: d => adopted.push(d) })
  ctl.open(draft('A', 'a', 1))
  ctl.edit(draft('changed A'))
  const old = ctl.flush()
  await settle()
  ctl.open(draft('B', 'b', 1))
  await ctl.remote({ id: 'b', revision: 2, owner: 'other' })
  assert.equal(ctl.status().conflict, null)
  assert.equal(adopted.length, 1)
  saves[0].ok()
  await old
})

test('切換後才成功的儲存會清除自己的復原紀錄 / a late success clears its own recovery entry', async () => {
  const local = new Map()
  const journal = createJournal({
    owner: 'w',
    storage: {
      get length() { return local.size }, key: i => [...local.keys()][i],
      getItem: k => local.get(k) ?? null, setItem: (k, v) => local.set(k, v), removeItem: k => local.delete(k),
    },
  })
  const { ctl, saves } = setup({ journal })
  ctl.open(draft('A', 'a', 1))
  ctl.edit(draft('changed A'))
  const old = ctl.flush()
  await settle()
  ctl.open(draft('B', 'b', 1))
  assert.ok(local.has(RECOVERY_PREFIX + 'w.1'), 'kept while unconfirmed')
  saves[0].ok()
  await old
  assert.equal(local.has(RECOVERY_PREFIX + 'w.1'), false)
})

test('失敗後復原成已儲存內容，不再顯示重試中 / reverting after a failure clears the retry status', async () => {
  const { ctl, saves } = setup()
  ctl.open(draft('original', 'a', 1))
  ctl.edit(draft('changed'))
  const saving = ctl.flush()
  await settle()
  saves[0].fail()
  await saving
  assert.equal(ctl.status().state, 'error')
  ctl.edit(draft('original'))
  assert.equal(ctl.status().state, 'idle')
  assert.equal(ctl.status().failures, 0)

  ctl.edit(draft('changed again'))
  const again = ctl.flush()
  await settle()
  ctl.edit(draft('original')) // reverted while the doomed save is in flight
  saves[1].fail()
  await again
  assert.equal(ctl.status().state, 'idle')
})

test('離開前儲存期間繼續輸入，會再存一次而非要求捨棄 / typing during the leave save is saved, not discarded', async () => {
  const { ctl, saves } = setup()
  ctl.open(draft('A', 'a', 1))
  ctl.edit(draft('first'))
  const leaving = ctl.settle()
  await settle()
  ctl.edit(draft('second'))
  saves[0].ok()
  await settle()
  assert.equal(saves.length, 2)
  assert.equal(saves[1].value.revision, 2)
  saves[1].ok()
  await leaving
  assert.equal(ctl.dirty, false)
})

test('settle 遇失敗即停止，且重試次數有上限 / settle stops on failure and is bounded', async () => {
  const failed = setup()
  failed.ctl.open(draft('A', 'a', 1))
  failed.ctl.edit(draft('changed'))
  const one = failed.ctl.settle()
  await settle()
  failed.saves[0].fail()
  await one
  assert.equal(failed.saves.length, 1)
  assert.equal(failed.ctl.dirty, true)

  const busy = setup()
  busy.ctl.open(draft('A', 'a', 1))
  busy.ctl.edit(draft('0'))
  const many = busy.ctl.settle()
  for (let i = 0; i < 3; i++) {
    await settle()
    busy.ctl.edit(draft(String(i + 1)))
    busy.saves[i].ok()
  }
  await many
  assert.equal(busy.saves.length, 3)
  assert.equal(busy.ctl.dirty, true)
})

test('復原輸入的儲存仍在途中時，移至新視窗保留原分頁 / detach keeps the tab while a reverted edit is still saving', async () => {
  const { ctl, saves } = setup()
  let state = initialTabs(draft('A', 'a', 1)), release, save
  const opened = [], errors = []
  ctl.open(draft('A', 'a', 1))
  const actions = createTabActions({
    read: () => state, update: next => { state = next }, report: e => errors.push(e),
    options: () => ({
      controller: ctl, blank: () => draft(), open: d => opened.push(d),
      detach: () => new Promise(resolve => { release = resolve }),
    }),
  })
  const detaching = actions.detachTab(1)
  await settle()
  ctl.edit(draft('temporary'))
  save = ctl.flush()
  await settle()
  ctl.edit(draft('A'))
  release(true)
  assert.equal(await detaching, false)
  assert.deepEqual(opened, [])
  assert.equal(errors.at(-1), 'detached-kept')
  saves[0].ok()
  await save
  assert.equal(ctl.dirty, true, 'the revert is still pending and will be saved')
})
