import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  createTabActions, initialTabs, outsideTabStrip, readDraftCursor, readTabSession, restoreDraftCursor,
  syncDraft, writeDraftCursor, writeTabSession
} from './tabs.js'
import { isBlank } from './autosave.js'
import { Pin, Ellipsis, X } from 'lucide-react'
import './Tabs.css'

function localStore() {
  try { return globalThis.localStorage } catch { return undefined }
}

export function useTabs({ draft, guard, open, blank, invoke, dirty, controller, editor, detach, persistSession = true }) {
  const [previous] = useState(() => readTabSession(persistSession ? localStore() : undefined))
  const [state, setState] = useState(() => initialTabs(draft, previous))
  const [restoring, setRestoring] = useState(!!previous.activeId)
  const [error, setError] = useState('')
  const model = useRef(state)
  const options = useRef({ detach, dirty, controller })
  const session = useRef(controller?.session)
  const startup = useRef({ draft, session: controller?.session })
  const editorOwners = useRef(new WeakMap())
  const binding = useRef(null)
  const [actions] = useState(() => createTabActions({
    read: () => model.current,
    update,
    options: () => options.current,
    report: setError
  }))

  function update(next) {
    if (model.current === next) return
    model.current = next
    setState(next)
  }

  useLayoutEffect(() => {
    options.current = {
      guard, open, blank, invoke, draft, dirty, controller, detach,
      composing: () => !!(editor && !editor.isDestroyed && editor.view.composing),
      getCurrent: () => controller?.latest,
      rememberCursor: id => {
        const current = binding.current
        if (current?.key === model.current.activeKey && !current.editor.isDestroyed) {
          writeDraftCursor(localStore(), id, current.editor.state.selection)
        }
      }
    }
    const currentSession = controller?.session
    update(syncDraft(model.current, draft, currentSession != null && session.current === currentSession))
    session.current = currentSession
  }, [draft, dirty, guard, open, blank, invoke, controller, editor, detach])

  useEffect(() => {
    let live = true
    if (previous.activeId) {
      actions.restore(previous.activeId, () => {
        const current = options.current
        return live && !startup.current.draft.id && isBlank(startup.current.draft) &&
          !current.dirty && !current.controller?.dirty &&
          current.draft === startup.current.draft && current.controller?.session === startup.current.session
      }).finally(() => { if (live) setRestoring(false) })
    }
    return () => { live = false }
  }, [actions, previous])

  useLayoutEffect(() => {
    if (persistSession && !restoring) writeTabSession(localStore(), state)
  }, [persistSession, restoring, state])

  const active = state.items.find(tab => tab.key === state.activeKey)
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || model.current.activeKey !== active.key) return
    const owner = editorOwners.current.get(editor)
    // The parent publishes the new editor after remounting it for the new draft.
    if (owner != null && owner !== active.key) return
    editorOwners.current.set(editor, active.key)
    binding.current = { editor, key: active.key }
    if (active.id) {
      if (owner == null) restoreDraftCursor(editor, readDraftCursor(localStore(), active.id))
      else writeDraftCursor(localStore(), active.id, editor.state.selection)
    }
    const remember = () => writeDraftCursor(localStore(), active.id, editor.state.selection)
    editor.on('selectionUpdate', remember)
    return () => {
      editor.off('selectionUpdate', remember)
      binding.current = null
    }
  }, [editor, active.id, active.key])

  return { ...actions, items: state.items, closed: state.closed, activeKey: state.activeKey, dirty,
    canSaveAll: !!controller, error }
}

function TabActionsMenu({ menu, id, close, actions, t }) {
  const box = useRef(null)
  useLayoutEffect(() => {
    const el = box.current
    el.style.left = Math.max(4, Math.min(menu.x, window.innerWidth - el.offsetWidth - 4)) + 'px'
    el.style.top = Math.max(4, Math.min(menu.y, window.innerHeight - el.offsetHeight - 4)) + 'px'
    const first = el.querySelector('button:not(:disabled)') ?? el
    first.focus()
  }, [menu])
  useEffect(() => {
    const outside = event => {
      if (!box.current?.contains(event.target) && !menu.anchor.contains(event.target)) close()
    }
    const dismiss = () => close()
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('resize', dismiss)
    }
  }, [close, menu])
  return createPortal(<div id={id} className="draft-tabs-menu" ref={box} role="menu" tabIndex={-1}
    aria-label={t('分頁操作', 'Tab actions')} onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        if (event.key === 'Escape') event.preventDefault()
        close(true)
        return
      }
      const buttons = [...box.current.querySelectorAll('button:not(:disabled)')]
      if (!buttons.length) return
      const index = buttons.indexOf(event.target)
      const next = { Home: 0, End: buttons.length - 1, ArrowDown: (index + 1) % buttons.length,
        ArrowUp: index > 0 ? index - 1 : buttons.length - 1 }[event.key]
      if (next == null) return
      event.preventDefault()
      buttons[next]?.focus()
    }}>
    {actions.map(([label, enabled, run]) => <button type="button" role="menuitem" tabIndex={-1} key={label}
      disabled={!enabled} onClick={() => { close(true); run() }}>{label}</button>)}
  </div>, document.body)
}

export function DraftTabs({ tabs, t }) {
  const menuId = React.useId()
  const strip = useRef(null)
  const dragging = useRef(null)
  const suppressClick = useRef(false)
  const [drop, setDrop] = useState({})
  const [menu, setMenu] = useState(null)
  const [showClosed, setShowClosed] = useState(false)
  React.useLayoutEffect(()=>{
    const nav=strip.current
    const reveal=()=>{
      const item=nav?.querySelector('[aria-current=true]')?.parentElement
      if(!item)return
      const box=item.getBoundingClientRect(), area=nav.getBoundingClientRect()
      if(box.left<area.left||box.width>area.width)nav.scrollLeft+=box.left-area.left
      else if(box.right>area.right)nav.scrollLeft+=box.right-area.right
    }
    reveal()
    if(!nav||typeof ResizeObserver==='undefined')return
    const observer=new ResizeObserver(reveal)
    observer.observe(nav)
    return ()=>observer.disconnect()
  },[tabs.activeKey,tabs.items.length])
  useEffect(()=>{
    if(!showClosed)return
    const outside=e=>{if(!e.target.closest?.('.draft-tabs-actions,.draft-tabs-closed'))setShowClosed(false)}
    const escape=e=>{if(e.key==='Escape')setShowClosed(false)}
    document.addEventListener('pointerdown',outside)
    document.addEventListener('keydown',escape)
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)}
  },[showClosed])
  const titleOf = tab => tab.title || t('未命名文章', 'Untitled post')

  function locateDrop(event, drag) {
    const { clientX: x, clientY: y } = event
    const nav = strip.current
    if (tabs.canDetach(drag.key) && outsideTabStrip(x, y, nav.getBoundingClientRect())) return { detach: true }
    const element = nav.ownerDocument.elementFromPoint(x, y)?.closest('.draft-tabs-item')
    const target = tabs.items.find(tab => String(tab.key) === element?.dataset.tabKey)
    if (!element || !nav.contains(element) || !target || target.key === drag.key || !!target.pinned !== drag.pinned) return {}
    const bounds = element.getBoundingClientRect()
    return { key: target.key, after: x >= bounds.left + bounds.width / 2 }
  }

  function endDrag() {
    const drag = dragging.current
    if (!drag) return
    dragging.current = null
    if (drag.button.hasPointerCapture?.(drag.pointerId)) drag.button.releasePointerCapture(drag.pointerId)
    setDrop({})
  }

  useEffect(() => {
    const cancel = event => {
      if (event.type === 'blur' || event.key === 'Escape') {
        if (dragging.current?.moving && event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
        }
        endDrag()
      }
    }
    window.addEventListener('keydown', cancel, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', cancel, true)
      window.removeEventListener('blur', cancel)
    }
  }, [])

  function openMenu(event, key) {
    event.preventDefault()
    if (dragging.current) return
    const anchor = event.currentTarget
    const { left, bottom } = anchor.getBoundingClientRect()
    const pointer = event.type === 'contextmenu' && (event.clientX || event.clientY)
    setShowClosed(false)
    setMenu({ key, anchor, x: pointer ? event.clientX : left, y: pointer ? event.clientY : bottom })
  }

  function closeMenu(restoreFocus) {
    setMenu(null)
    if (restoreFocus && menu?.anchor.isConnected) menu.anchor.focus()
  }

  const menuKey = tabs.items.find(tab => tab.key === menu?.key)?.key
  const messages = {
    'save-blocked': t('目前無法完成儲存。', 'The current draft could not be saved.'),
    'detach-failed': t('無法開啟新視窗。', 'Could not open a new window.'),
    'detached-kept': t('新視窗已開啟。原分頁保留以保存進行中的編輯。', 'The new window opened. The original tab is still open with your latest edits.')
  }

  return <div className="draft-tabs" data-detaching={drop.detach || undefined}>
    <nav ref={strip} className="draft-tabs-list" aria-label={t('已開啟的文章', 'Open posts')}>
      {tabs.items.map((tab, index) => {
        const active = tabs.activeKey === tab.key
        const title = titleOf(tab)
        return <div className="draft-tabs-item" role="group" aria-label={title} key={tab.key} data-tab-key={tab.key}
          data-drop={drop.key === tab.key ? (drop.after ? 'after' : 'before') : undefined}>
          <button type="button" className="draft-tabs-select" aria-current={active ? 'true' : undefined}
            title={title} onClick={event => {
              if (!event.detail || !suppressClick.current) tabs.selectTab(tab.key)
              suppressClick.current = false
            }}
            onContextMenu={event => openMenu(event, tab.key)}
            onPointerDown={event => {
              if (event.button !== 0 || event.pointerType === 'touch' || dragging.current) return
              suppressClick.current = false
              const button = event.currentTarget
              button.setPointerCapture?.(event.pointerId)
              dragging.current = { key: tab.key, pinned: !!tab.pinned, button, pointerId: event.pointerId,
                x: event.clientX, y: event.clientY, moving: false }
            }}
            onPointerMove={event => {
              const drag = dragging.current
              if (!drag || drag.pointerId !== event.pointerId) return
              if (!drag.moving && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return
              drag.moving = true
              suppressClick.current = true
              setDrop(locateDrop(event, drag))
            }}
            onPointerUp={event => {
              const drag = dragging.current
              if (!drag || drag.pointerId !== event.pointerId) return
              const target = drag.moving ? locateDrop(event, drag) : {}
              endDrag()
              if (target.detach) tabs.detachTab(drag.key)
              else if (target.key != null) tabs.move(drag.key, target.key, target.after)
            }}
            onPointerCancel={endDrag} onLostPointerCapture={endDrag}
            onKeyDown={event => {
              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                openMenu(event, tab.key)
                return
              }
              if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
              event.preventDefault()
              const after = event.key === 'ArrowRight'
              const target = tabs.items[index + (after ? 1 : -1)]
              if (target) tabs.move(tab.key, target.key, after)
            }}>
            {active && tabs.dirty && <span title={t('尚未儲存', 'Unsaved')}>●</span>}
            {title}
          </button>
          <button type="button" className="draft-tabs-pin" aria-pressed={!!tab.pinned}
            aria-label={t('釘選 ', 'Pin ') + title} title={tab.pinned ? t('取消釘選', 'Unpin') : t('釘選', 'Pin')}
            onClick={() => tabs.pin(tab.key)}><Pin size={14} aria-hidden="true"/></button>
          <button type="button" className="draft-tabs-more" aria-label={t('分頁操作 ', 'Tab actions for ') + title}
            aria-haspopup="menu" aria-expanded={menuKey === tab.key} aria-controls={menuKey === tab.key ? menuId : undefined}
            onClick={event => menuKey === tab.key ? closeMenu(true) : openMenu(event, tab.key)} title={t('分頁操作', 'Tab actions')}><Ellipsis size={16} aria-hidden="true"/></button>
          <button type="button" aria-label={t('關閉 ', 'Close ') + title} onClick={() => tabs.close(tab.key)} title={t('關閉', 'Close')}><X size={15} aria-hidden="true"/></button>
        </div>
      })}
    </nav>
    <div className="draft-tabs-actions">
      <button type="button" aria-label={t('新增文章', 'New post')} onClick={tabs.newPost}>+</button>
      <button type="button" aria-expanded={showClosed && !!tabs.closed.length} disabled={!tabs.closed.length}
        onClick={() => setShowClosed(!showClosed)}>{t('最近關閉', 'Recently closed')}</button>
    </div>
    {drop.detach && <div className="draft-tabs-detach-guide" aria-hidden="true">
      {t('放開以移至新視窗', 'Release to move to a new window')}
    </div>}
    {menuKey != null && <TabActionsMenu menu={menu} id={menuId} close={closeMenu} t={t} actions={[
      [t('移至新視窗', 'Move to new window'), tabs.canDetach(menuKey), () => tabs.detachTab(menuKey)],
      [t('關閉其他分頁', 'Close Others'), tabs.items.some(tab => tab.key !== menuKey && !tab.pinned), () => tabs.closeOthers(menuKey)],
      [t('全部儲存', 'Save All'), tabs.canSaveAll, tabs.saveAll]
    ]}/>}
    {showClosed && !!tabs.closed.length && <ul className="draft-tabs-closed">
      {tabs.closed.map(tab => <li key={tab.id}><button type="button" onClick={() => {
        setShowClosed(false)
        tabs.reopen(tab.id)
      }}>{titleOf(tab)}</button></li>)}
    </ul>}
    {tabs.error && <div role="alert">{messages[tabs.error] ??
      <>{t('分頁操作失敗', 'Tab action failed')} · {tabs.error}</>}</div>}
  </div>
}
