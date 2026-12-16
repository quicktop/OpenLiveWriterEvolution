import test from 'node:test'
import assert from 'node:assert/strict'
import { createTabActions, initialTabs, outsideTabStrip, readDraftCursor, readTabSession, restoreDraftCursor, syncDraft, TAB_SESSION_KEY, writeDraftCursor, writeTabSession } from '../tabs.js'

const draft = (id = '', title = '', revision = 0) => ({ id, title, revision, html: '' })

function harness(start = draft(), overrides = {}, previous) {
  let state = initialTabs(start, previous)
  const opened = []
  const errors = []
  const events = []
  const actions = createTabActions({
    read: () => state,
    update: next => { state = next },
    report: error => errors.push(error),
    options: () => ({
      blank: draft,
      invoke: async (command, args) => {
        events.push([command, args])
        return draft(args.id, 'Latest title', 9)
      },
      guard: async action => { events.push('guard'); return action() },
      open: next => opened.push(next),
      ...overrides
    })
  })
  return {
    actions, opened, errors, events,
    get state() { return state },
    sync(next) { state = syncDraft(state, next) }
  }
}

test('new unsaved tabs have distinct keys and autosave preserves the active key', async () => {
  const h = harness()
  await h.actions.newPost()
  h.sync(draft('saved', 'New post'))
  assert.deepEqual(h.state.items, [
    { key: 1, id: '', title: '' },
    { key: 2, id: 'saved', title: 'New post' }
  ])
  assert.equal(h.state.activeKey, 2)
  await h.actions.select(draft('saved', 'Stale title'))
  assert.equal(h.opened.length, 1)
})

test('switching loads the latest stored revision and reuses an open tab', async () => {
  const h = harness(draft('first'))
  await h.actions.select(draft('second', 'Stale title', 1))
  await h.actions.select(draft('first'))
  assert.deepEqual(h.events, [
    ['load_draft', { id: 'second' }], 'guard',
    ['load_draft', { id: 'first' }], 'guard'
  ])
  assert.equal(h.state.activeKey, 1)
  assert.equal(h.state.items.length, 2)
  assert.deepEqual(h.opened.at(-1), draft('first', 'Latest title', 9))
})

test('captures the saved ID even when the following open hides the intermediate render', async () => {
  const h = harness(draft(), { getCurrent: () => draft('assigned', 'Saved during leave') })
  await h.actions.newPost()
  assert.equal(h.state.items[0].id, 'assigned')
  assert.equal(h.state.items[0].key, 1)
  assert.equal(h.state.activeKey, 2)
})

test('a declined leave keeps the current tab open until the guard actually runs its callback', async () => {
  let proceed
  const h = harness(draft('first'), { guard: callback => { proceed = callback } })
  await h.actions.close(1)
  assert.equal(h.state.items[0].id, 'first')
  assert.deepEqual(h.opened, [])
  proceed()
  assert.deepEqual(h.opened, [draft()])
  assert.deepEqual(h.state.items, [{ key: 2, id: '', title: '' }])
})

test('closing the active tab selects its neighbor and closing an inactive tab keeps the editor open', async () => {
  const h = harness(draft('first'))
  await h.actions.select(draft('second'))
  await h.actions.select(draft('third'))
  await h.actions.selectTab(2)
  await h.actions.close(2)
  assert.equal(h.opened.at(-1).id, 'third')
  assert.equal(h.state.activeKey, 3)
  const guards = h.events.filter(event => event === 'guard').length
  h.actions.close(1)
  assert.deepEqual(h.state.items.map(tab => tab.id), ['third'])
  assert.equal(h.events.filter(event => event === 'guard').length, guards)
})

test('a failed target load preserves the active tab and never asks to discard', async () => {
  const h = harness(draft('first'), { invoke: async () => { throw new Error('missing') } })
  await h.actions.select(draft('missing'))
  assert.equal(h.state.activeKey, 1)
  assert.deepEqual(h.opened, [])
  assert.deepEqual(h.events, [])
  assert.match(h.errors.at(-1), /missing/)
})

test('a slow older selection cannot replace a newer one', async () => {
  let finishFirst
  const h = harness(draft('initial'), {
    invoke: async (_, { id }) => id === 'slow'
      ? new Promise(resolve => { finishFirst = resolve })
      : draft(id)
  })
  const slow = h.actions.select(draft('slow'))
  await h.actions.select(draft('fast'))
  finishFirst(draft('slow'))
  await slow
  assert.deepEqual(h.opened, [draft('fast')])
})

const fixtureStorage = () => {
  const data = new Map()
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }
}

test('pinning establishes a stable group and moving keeps the active tab', async () => {
  const h = harness(draft('a'))
  await h.actions.select(draft('b'))
  await h.actions.select(draft('c'))
  h.actions.pin(2)
  h.actions.move(3, 1)
  h.actions.move(1, 2)
  assert.deepEqual(h.state.items.map(tab => tab.id), ['b', 'c', 'a'])
  assert.equal(h.state.activeKey, 3)
  h.actions.pin(2)
  h.actions.move(2, 1, true)
  assert.deepEqual(h.state.items.map(tab => tab.id), ['c', 'a', 'b'])
})

test('closing and reopening a saved pinned tab loads the latest version', async () => {
  const h = harness(draft('a'))
  h.actions.pin(1)
  await h.actions.select(draft('b'))
  h.actions.close(1)
  assert.equal(h.state.closed[0].id, 'a')
  await h.actions.reopen('a')
  assert.deepEqual(h.opened.at(-1), draft('a', 'Latest title', 9))
  assert.equal(h.state.items[0].pinned, true)
  assert.deepEqual(h.state.closed, [])
})

test('failed reopening leaves the current and recently closed tabs intact', async () => {
  const h = harness(draft('a'), { invoke: async () => { throw new Error('deleted') } })
  await h.actions.newPost()
  h.actions.close(1)
  await h.actions.reopen()
  assert.equal(h.state.activeKey, 2)
  assert.equal(h.state.closed[0].id, 'a')
  assert.match(h.errors.at(-1), /deleted/)
})

test('closing the active tab records the ID assigned by the save guard', async () => {
  const h = harness(draft(), { getCurrent: () => draft('assigned', 'Saved during close') })
  await h.actions.close(1)
  assert.equal(h.state.closed[0].id, 'assigned')
})

test('session storage retains saved tab metadata, order and active ID without draft bodies', () => {
  const storage = fixtureStorage()
  let state = initialTabs(draft('one', 'One'))
  state = syncDraft(state, { ...draft('two', 'Two'), html: 'private draft content' })
  writeTabSession(storage, state)
  assert.deepEqual(readTabSession(storage), {
    items: [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }],
    closed: [],
    activeId: 'two'
  })
  assert.doesNotMatch(storage.getItem(TAB_SESSION_KEY), /private draft content/)
  writeTabSession(storage, initialTabs(draft('', 'Unsaved')))
  assert.deepEqual(readTabSession(storage), { items: [], closed: [], activeId: null })
  storage.setItem(TAB_SESSION_KEY, '{corrupt')
  assert.deepEqual(readTabSession(storage), { items: [], closed: [], activeId: null })
})

const previous = {
  items: [{ id: 'first', title: 'First', pinned: true }, { id: 'active', title: 'Old title' }],
  closed: [{ id: 'closed', title: 'Closed' }],
  activeId: 'active'
}

test('startup restores the saved active tab through the normal guard', async () => {
  const h = harness(draft(), {}, previous)
  await h.actions.restore(previous.activeId, () => true)
  assert.deepEqual(h.events, [['load_draft', { id: 'active' }], 'guard'])
  assert.deepEqual(h.state.items.map(tab => tab.id), ['first', 'active'])
  assert.equal(h.state.items[0].pinned, true)
  assert.equal(h.state.activeKey, 3)
  assert.deepEqual(h.state.closed, previous.closed)
})

test('startup leaves a recovered or edited draft alone when a saved load resolves later', async () => {
  let finish
  let pristine = true
  const h = harness(draft(), {
    invoke: () => new Promise(resolve => { finish = resolve })
  }, previous)
  const pending = h.actions.restore(previous.activeId, () => pristine)
  pristine = false
  h.sync(draft('', 'Recovered work'))
  finish(draft('active'))
  await pending
  assert.equal(h.state.items.find(tab => tab.key === h.state.activeKey).title, 'Recovered work')
  assert.deepEqual(h.opened, [])
  assert.deepEqual(h.events, [])
})

test('a user selection supersedes launch restoration', async () => {
  let finish
  const h = harness(draft(), {
    invoke: (_, { id }) => id === 'active' ? new Promise(resolve => { finish = resolve }) : draft(id)
  }, previous)
  const pending = h.actions.restore(previous.activeId, () => true)
  await h.actions.selectTab(2)
  finish(draft('active'))
  await pending
  assert.deepEqual(h.opened, [draft('first')])
})

test('a missing launch draft keeps the editor and other workspace tabs available', async () => {
  const h = harness(draft(), { invoke: async () => { throw new Error('missing') } }, previous)
  await h.actions.restore(previous.activeId, () => true)
  assert.equal(h.state.activeKey, 1)
  assert.ok(h.state.items.some(tab => tab.id === 'first'))
  assert.deepEqual(h.opened, [])
  assert.match(h.errors.at(-1), /missing/)
})

test('visual cursor storage is per draft and bounds restoration to current content', () => {
  const storage = fixtureStorage()
  writeDraftCursor(storage, 'one', { from: 3, to: 12 })
  writeDraftCursor(storage, 'two', { from: 5, to: 5 })
  const applied = []
  const editor = {
    state: { doc: { content: { size: 6 } } },
    commands: { setTextSelection: selection => applied.push(selection) }
  }
  restoreDraftCursor(editor, readDraftCursor(storage, 'one'))
  restoreDraftCursor(editor, readDraftCursor(storage, 'two'))
  restoreDraftCursor(editor, readDraftCursor(storage, 'unknown'))
  assert.deepEqual(applied, [{ from: 3, to: 6 }, { from: 5, to: 5 }])
})

test('Close Others respects a declined leave and preserves pinned tabs after approval', async () => {
  let proceed
  const h = harness(draft('current'), { guard: action => { proceed = action } }, previous)
  await h.actions.closeOthers(3)
  assert.deepEqual(h.state.items.map(tab => tab.id), ['first', 'active', 'current'])
  proceed()
  assert.deepEqual(h.state.items.map(tab => tab.id), ['first', 'active'])
  assert.deepEqual(h.opened.map(item => item.id), ['active'])
  assert.deepEqual(h.state.closed.map(tab => tab.id), ['current', 'closed'])
})

test('Save All uses only the active autosave controller and preserves conflicts', async () => {
  let flushes = 0
  const controller = { session: 1, dirty: true, latest: draft(), async flush() {
    flushes++
    if (flushes === 1) return { conflict: { kind: 'remote' } }
    this.latest = draft('saved', 'Saved during flush', 1)
    this.dirty = false
    return { state: 'saved' }
  } }
  const h = harness(draft(), { controller }, previous)
  assert.equal(await h.actions.saveAll(), false)
  assert.equal(h.errors.at(-1), 'save-blocked')
  assert.equal(await h.actions.saveAll(), true)
  assert.equal(h.state.items.find(tab => tab.key === h.state.activeKey).id, 'saved')
  assert.deepEqual(h.events, [])
  assert.deepEqual(h.opened, [])
})

test('detaching a dirty draft uses the saved ID and removes the source only after native success', async () => {
  const transferred = []
  const controller = { session: 1, dirty: true, latest: draft(), async flush() {
    this.latest = draft('saved', 'Saved before detach', 1)
    this.dirty = false
    return { state: 'saved' }
  } }
  const h = harness(draft(), { controller, detach: async id => {
    transferred.push(id)
    assert.ok(h.state.items.some(tab => tab.id === id))
  } })
  assert.equal(await h.actions.detachTab(1), true)
  assert.deepEqual(transferred, ['saved'])
  assert.deepEqual(h.opened, [draft()])
  assert.deepEqual(h.state.items.map(tab => tab.id), [''])
  assert.deepEqual(h.state.closed, [])
})

test('detach preserves the source after a failed native call or an edit during transfer', async () => {
  const controller = { session: 1, latest: draft('current'), dirty: false, async flush() { return {} } }
  let attempt = 0
  const h = harness(controller.latest, { controller, detach: async () => {
    if (++attempt === 1) throw new Error('window failed')
    controller.dirty = true
  } })
  assert.equal(await h.actions.detachTab(1), false)
  assert.match(h.errors.at(-1), /window failed/)
  assert.equal(await h.actions.detachTab(1), false)
  assert.equal(h.errors.at(-1), 'detached-kept')
  assert.deepEqual(h.state.items.map(tab => tab.id), ['current'])
  assert.deepEqual(h.opened, [])
})

test('detaching an inactive saved tab leaves the current draft and its guard alone', async () => {
  const detached = []
  const h = harness(draft('current'), { detach: async id => detached.push(id) }, previous)
  assert.equal(await h.actions.detachTab(3), true)
  assert.deepEqual(detached, ['active'])
  assert.deepEqual(h.state.items.map(tab => tab.id), ['first', 'current'])
  assert.deepEqual(h.opened, [])
  assert.deepEqual(h.events, [])
})

test('detachment requires a deliberate drag outside the tab strip', () => {
  const strip = { left: 10, right: 200, top: 20, bottom: 60 }
  assert.equal(outsideTabStrip(50, 64, strip), false)
  assert.equal(outsideTabStrip(50, 84, strip), false)
  assert.equal(outsideTabStrip(50, 85, strip), true)
  assert.equal(outsideTabStrip(-16, 40, strip), true)
})
