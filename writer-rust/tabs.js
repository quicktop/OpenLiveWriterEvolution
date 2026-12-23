export const TAB_SESSION_KEY = 'writer.tabSession.v1'
const CLOSED_LIMIT = 20
const DETACH_DISTANCE = 24

export function outsideTabStrip(x, y, bounds) {
  return x < bounds.left - DETACH_DISTANCE || x > bounds.right + DETACH_DISTANCE ||
    y < bounds.top - DETACH_DISTANCE || y > bounds.bottom + DETACH_DISTANCE
}

function entry(key, draft, pinned) {
  return { key, id: draft.id, title: draft.title, ...(pinned ? { pinned: true } : {}) }
}

function savedEntries(tabs) {
  const seen = new Set()
  return (Array.isArray(tabs) ? tabs : []).flatMap(tab => {
    if (typeof tab?.id !== 'string' || !tab.id || seen.has(tab.id)) return []
    seen.add(tab.id)
    return [entry(undefined, { id: tab.id, title: typeof tab.title === 'string' ? tab.title : '' }, tab.pinned === true)]
  }).map(({ key, ...tab }) => tab)
}

export function readTabSession(storage) {
  try {
    const value = JSON.parse(storage?.getItem(TAB_SESSION_KEY))
    if (value?.version === 1) {
      return { items: savedEntries(value.items), closed: savedEntries(value.closed).slice(0, CLOSED_LIMIT), activeId: value.activeId }
    }
  } catch {}
  return { items: [], closed: [], activeId: null }
}

export function writeTabSession(storage, state) {
  try {
    storage?.setItem(TAB_SESSION_KEY, JSON.stringify({
      version: 1,
      items: savedEntries(state.items),
      closed: savedEntries(state.closed),
      activeId: state.items.find(tab => tab.key === state.activeKey)?.id || null
    }))
  } catch {}
}

function cursorKey(id) {
  return 'writer.draftCursor.v1.' + id
}

export function readDraftCursor(storage, id) {
  try {
    const cursor = JSON.parse(storage?.getItem(cursorKey(id)))
    return Number.isSafeInteger(cursor?.from) && Number.isSafeInteger(cursor?.to)
      && cursor.from >= 0 && cursor.from <= cursor.to ? cursor : null
  } catch { return null }
}

export function writeDraftCursor(storage, id, selection) {
  if (!id || !selection) return
  const { from, to } = selection
  try { storage?.setItem(cursorKey(id), JSON.stringify({ from, to })) } catch {}
}

export function restoreDraftCursor(editor, cursor) {
  if (!cursor) return
  const max = editor.state.doc.content.size
  editor.commands.setTextSelection({ from: Math.min(max, cursor.from), to: Math.min(max, cursor.to) })
}

function pinnedFirst(items) {
  return [...items].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
}

export function initialTabs(draft, previous) {
  const saved = (previous?.items ?? []).map((tab, index) => ({ ...tab, key: index + 2 }))
  const existing = saved.find(tab => tab.id === draft.id)
  const first = entry(existing?.key ?? 1, draft, existing?.pinned)
  const items = existing ? saved.map(tab => tab === existing ? first : tab) : [...saved, first]
  return { activeKey: first.key, nextKey: saved.length + 2, items: pinnedFirst(items), closed: previous?.closed ?? [] }
}

export function activateDraft(state, draft, key, closingKey, pinned) {
  const activeKey = key ?? state.items.find(tab => draft.id && tab.id === draft.id)?.key ?? state.nextKey
  const items = state.items
    .filter(tab => tab.key !== closingKey && (tab.key === activeKey || !draft.id || tab.id !== draft.id))
    .map(tab => {
      if (tab.key === activeKey) return entry(activeKey, draft, tab.pinned)
      if (tab.key === state.activeKey && !tab.id) return { ...tab, title: '' }
      return tab
    })
  if (!items.some(tab => tab.key === activeKey)) items.push(entry(activeKey, draft, pinned))
  return { ...state, activeKey, nextKey: Math.max(state.nextKey, activeKey + 1), items: pinnedFirst(items),
    closed: state.closed.filter(tab => tab.id !== draft.id) }
}

export function syncDraft(state, draft, sameSession = false) {
  const active = state.items.find(tab => tab.key === state.activeKey)
  if (active.id === draft.id && active.title === draft.title) return state
  const known = state.items.find(tab => draft.id && draft.id === tab.id)
  const key = sameSession ? active.key : known?.key ?? (active.id ? undefined : active.key)
  return activateDraft(state, draft, key)
}

export function closeTarget(state, key) {
  const index = state.items.findIndex(tab => tab.key === key)
  return state.items[index + 1] ?? state.items[index - 1]
}

function rememberClosed(state, key) {
  const tab = state.items.find(item => item.key === key)
  if (!tab?.id) return state
  return { ...state, closed: [tab, ...state.closed.filter(item => item.id !== tab.id)].slice(0, CLOSED_LIMIT) }
}

function removeTabs(state, keys, remember = true) {
  if (remember) {
    for (const key of keys) state = rememberClosed(state, key)
  }
  return { ...state, items: state.items.filter(tab => !keys.includes(tab.key)) }
}

export function createTabActions({ read, update, options, report }) {
  let request = 0
  let guarding = false

  async function navigate(target, closingKeys = []) {
    if (guarding || options().composing?.()) return
    const token = ++request
    const from = read().activeKey
    const current = () => token === request && read().activeKey === from
    report('')

    try {
      // Load before allowing a discard so a failed read leaves the editor untouched.
      const draft = target?.id
        ? await options().invoke('load_draft', { id: target.id })
        : options().blank()
      if (!current() || options().composing?.()) return
      guarding = true
      await options().guard(() => {
        if (!current() || options().composing?.()) return
        const saved = options().getCurrent?.()
        // React can batch the save result with the subsequent editor load.
        const state = saved?.id ? syncDraft(read(), saved, true) : read()
        if (target?.key && !state.items.some(tab => tab.key === target.key)) return
        options().rememberCursor?.(state.items.find(tab => tab.key === from)?.id)
        options().open(draft)
        const closed = removeTabs(state, closingKeys)
        update(activateDraft(closed, draft, target?.key, undefined, target?.pinned))
      })
    } catch (error) {
      if (current()) report(String(error))
    } finally {
      if (token === request) guarding = false
    }
  }

  function canDetach(key) {
    const state = read()
    const tab = state.items.find(item => item.key === key)
    const { detach, dirty, controller } = options() ?? {}
    return !!(detach && tab && (tab.id || (key === state.activeKey && controller && (dirty || controller.dirty))))
  }

  async function flushActive(token, key, controller) {
    const current = () => token === request && read().activeKey === key &&
      controller.session === session && options().controller === controller
    const session = controller.session
    if (options().composing?.() || controller.status?.()?.paused) {
      report('save-blocked')
      return null
    }
    const status = await controller.flush()
    if (!current()) return null
    if (status?.paused || status?.conflict || controller.dirty || status?.state === 'error') {
      report(status?.error || 'save-blocked')
      return null
    }
    const saved = controller.latest
    if (saved?.id) update(syncDraft(read(), saved, true))
    return true
  }

  return {
    canDetach,
    async saveAll() {
      const { controller } = options()
      if (guarding || !controller) return false
      const token = ++request
      guarding = true
      report('')
      try {
        // Inactive tabs already saved or discarded their changes on leaving.
        return !!await flushActive(token, read().activeKey, controller)
      } catch (error) {
        if (token === request) report(String(error))
        return false
      } finally {
        guarding = false
      }
    },
    async detachTab(key) {
      if (guarding || !canDetach(key)) return false
      const token = ++request
      const initial = read()
      const active = key === initial.activeKey
      const { detach, controller, blank, invoke, open } = options()
      const session = controller?.session
      const current = () => token === request && read().activeKey === initial.activeKey &&
        controller?.session === session && read().items.some(item => item.key === key)
      guarding = true
      report('')
      try {
        if (active && (!controller ? options().dirty : !await flushActive(token, key, controller))) return false
        const state = read()
        const id = state.items.find(tab => tab.key === key)?.id
        if (!current() || !id) return false
        const revision = controller?.latest?.revision
        const target = active ? closeTarget(state, key) : null
        const next = active ? (target?.id ? await invoke('load_draft', { id: target.id }) : blank()) : null
        const canLeave = () => {
          if (!current()) return false
          if (!active) return true
          if (options().composing?.()) return false
          if (!controller) return !options().dirty
          const status = controller.status?.()
          // 進行中的儲存可能寫入已被改回的舊內容。An in-flight save may still store text since reverted.
          return !controller.dirty && !status?.saving && !status?.paused && !status?.conflict &&
            id === controller.latest?.id && revision === controller.latest?.revision
        }
        if (!canLeave()) return false
        if (await detach(id) === false) {
          if (current()) report('detach-failed')
          return false
        }
        if (!canLeave() || (target && !read().items.some(tab => tab.key === target.key))) {
          if (current()) report('detached-kept')
          return false
        }
        if (active) {
          options().rememberCursor?.(id)
          open(next)
          update(activateDraft(read(), next, target?.key, key, target?.pinned))
        } else update(removeTabs(read(), [key], false))
        return true
      } catch (error) {
        if (current()) report(String(error))
        return false
      } finally {
        guarding = false
      }
    },
    async restore(activeId, stillPristine) {
      const state = read()
      const target = state.items.find(tab => tab.id === activeId)
      if (!target || target.key === state.activeKey || request || !stillPristine()) return
      const token = request
      const current = () => token === request && read().activeKey === state.activeKey && stillPristine()
      try {
        const draft = await options().invoke('load_draft', { id: target.id })
        if (!current()) return
        await options().guard(() => {
          if (!current()) return
          options().open(draft)
          update(activateDraft(read(), draft, target.key, state.activeKey))
        })
      } catch (error) {
        if (current()) report(String(error))
      }
    },
    newPost: () => navigate(),
    reopen(id) {
      const target = read().closed.find(tab => id == null || tab.id === id)
      if (target) {
        const { key, ...draft } = target
        return navigate(draft)
      }
    },
    pin(key) {
      const state = read()
      const tab = state.items.find(item => item.key === key)
      if (!tab) return
      const items = state.items.map(item => item === tab ? entry(key, tab, !tab.pinned) : item)
      update({ ...state, items: pinnedFirst(items) })
    },
    move(key, targetKey, after = false) {
      const state = read()
      const source = state.items.find(tab => tab.key === key)
      const target = state.items.find(tab => tab.key === targetKey)
      if (!source || !target || source === target || !!source.pinned !== !!target.pinned) return
      const items = state.items.filter(tab => tab !== source)
      items.splice(items.indexOf(target) + Number(after), 0, source)
      update({ ...state, items })
    },
    select(draft) {
      const state = read()
      const existing = state.items.find(tab => draft.id && tab.id === draft.id)
      if (existing?.key !== state.activeKey) return navigate(existing ?? draft)
    },
    selectTab(key) {
      const state = read()
      const target = state.items.find(tab => tab.key === key)
      if (target && key !== state.activeKey) return navigate(target)
    },
    close(key) {
      if (guarding) return
      const state = read()
      if (!state.items.some(tab => tab.key === key)) return
      if (key === state.activeKey) return navigate(closeTarget(state, key), [key])
      // Inactive tabs have already passed the leave guard.
      request++
      update(removeTabs(state, [key]))
    },
    closeOthers(key) {
      if (guarding) return
      const state = read()
      const keep = state.items.find(tab => tab.key === key)
      if (!keep) return
      const keys = state.items.filter(tab => tab.key !== key && !tab.pinned).map(tab => tab.key)
      if (!keys.length) return
      if (keys.includes(state.activeKey)) return navigate(keep, keys)
      request++
      report('')
      update(removeTabs(state, keys))
    }
  }
}
