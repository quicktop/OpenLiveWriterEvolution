import {protectedTarget} from './existing-images.js'
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {NodeSelection, Selection, TextSelection} from '@tiptap/pm/state'
import {closeHistory} from '@tiptap/pm/history'
import {Fragment, Slice} from '@tiptap/pm/model'
import {dropPoint} from '@tiptap/pm/transform'
import {LINK_EVENT, strings} from './toolbar.js'
import {TABLE_PRESETS, TABLE_PROPERTIES_EVENT, applyTablePreset, distributeColumns, setCellAlign, setVerticalAlign} from './article-tools.js'
import {dropIndicator, pastThreshold} from './toolbar-resize.js'
import {canConvertTextToTable, convertTextToTable, convertTableToText, tableRectangle} from './table-clipboard.js'
import {blockTransaction, distributeRowHeights, enclosingNode, isContextBlock, isTable,
 tableClipboardAction, wholeTableSelection} from './context-actions.js'
import './EditorContext.css'
import {openHyperlink, webLink} from './hyperlinks.js'

// Labels that toolbar.js does not provide: [zh, en].
const labels = {
 selectTable: ['選取整個表格', 'Select whole table'],
 cutTable: ['剪下', 'Cut'],
 copyTable: ['複製', 'Copy'],
 pasteTable: ['貼上', 'Paste'],
 distributeRows: ['平均分配列高', 'Distribute row heights'],
 alignCells: ['儲存格對齊', 'Cell alignment'],
 alignLeft: ['靠左', 'Align left'],
 alignCenter: ['水平置中', 'Center horizontally'],
 alignRight: ['靠右', 'Align right'],
 alignJustify: ['左右對齊', 'Justify'],
 alignTop: ['靠上', 'Align top'],
 alignMiddle: ['垂直置中', 'Center vertically'],
 alignBottom: ['靠下', 'Align bottom'],
 editHtml: ['編輯HTML…', 'Edit HTML…'],
 editBlockHtml: ['編輯區塊HTML…', 'Edit block HTML…'],
 duplicate: ['複製區塊', 'Duplicate block'],
 moveUp: ['上移區塊', 'Move block up'],
 moveDown: ['下移區塊', 'Move block down'],
 deleteBlock: ['刪除區塊', 'Delete block'],
 unwrap: ['移除DIV外框', 'Unwrap DIV'],
 blockProps: ['區塊屬性…', 'Block properties…'],
 imageCrop: ['裁切', 'Crop'],
 imageWatermark: ['浮水印', 'Watermark'],
 imageCopyUrl: ['複製圖片網址','Copy image URL'],
 imageFolder: ['開啟本機圖片所在資料夾','Show local image in folder'],
 imageSaveAs: ['另存圖片', 'Save image as'],
 imageRestore: ['還原原圖', 'Restore original'],
 imageDetails: ['圖片屬性', 'Image properties'],
 textToTable: ['文字轉表格','Text to table'],
 tableToText: ['表格轉純文字','Table to plain text'],
 openLink: ['開啟超連結', 'Open hyperlink'],
 editLink: ['編輯連結', 'Edit link'],
 headerColumn: ['標題欄', 'Header column'],
 distribute: ['平均分配欄寬', 'Distribute columns'],
 tableStyle: ['表格樣式', 'Table style'],
 cellProps: ['儲存格屬性…', 'Cell properties…'],
 tableProps: ['表格屬性…', 'Table properties…'],
}
const SEP = {sep: true}
const imageActions = [
 {id:'editImage',command:'image'},
 {id:'imageCrop',command:'image',imageAction:'crop'},
 {id:'imageWatermark',command:'image',imageAction:'watermark'},
 {id:'imageCopyUrl',command:'image',imageAction:'copyUrl'},
 {id:'imageFolder',command:'image',imageAction:'folder'},
 {id:'imageSaveAs',command:'image',imageAction:'saveAs'},
 {id:'imageRestore',command:'image',imageAction:'restore'},
 {id:'imageDetails',command:'image',imageAction:'details'},
]
const textActions = [
 {id: 'bold', command: 'toggleBold'}, {id: 'italic', command: 'toggleItalic'},
 {id: 'underline', command: 'toggleUnderline'}, {id: 'clear', command: 'unsetAllMarks'},
 {id: 'link', command: LINK_EVENT},
]
const properties = section => editor => editor.emit(TABLE_PROPERTIES_EVENT, {section})
const editHtml = (editor, pos) => editor.emit('olwEditHtml', {pos})
const tableActions = [
 {id: 'selectTable', action: (editor, {table}) => selectTable(editor.view, table.pos)},
 ...['cut', 'copy', 'paste'].map(id => ({
  id: id + 'Table', clipboard: id, can: (_, menu) => id === 'paste' || !menu.selection.empty,
 })),
 SEP,
 {id: 'rowBefore', command: 'addRowBefore'}, {id: 'rowAfter', command: 'addRowAfter'}, {id: 'deleteRow', command: 'deleteRow'},
 SEP,
 {id: 'colBefore', command: 'addColumnBefore'}, {id: 'colAfter', command: 'addColumnAfter'}, {id: 'deleteCol', command: 'deleteColumn'},
 SEP,
 {id: 'merge', command: 'mergeCells', can: editor => !!editor.can().mergeCells?.()},
 {id: 'split', command: 'splitCell', can: editor => !!editor.can().splitCell?.()},
 {id: 'headerRow', command: 'toggleHeaderRow'}, {id: 'headerColumn', command: 'toggleHeaderColumn'},
 SEP,
 {id: 'distribute', action: editor => distributeColumns(editor)},
 {id: 'distributeRows', action: distributeRowHeights, can: (editor, {selection}) => {
  const rect = tableRectangle({doc: editor.state.doc, selection})
  return !!rect && rect.bottom - rect.top > 1
 }},
 {id: 'alignCells', submenu: [
  ...[['Left', 'left'], ['Center', 'center'], ['Right', 'right'], ['Justify', 'justify']]
   .map(([id, value]) => ({id: 'align' + id, action: editor => setCellAlign(editor, value)})),
  ...[['Top', 'top'], ['Middle', 'middle'], ['Bottom', 'bottom']]
   .map(([id, value]) => ({id: 'align' + id, action: editor => setVerticalAlign(editor, value)})),
 ]},
 {id: 'tableStyle', submenu: TABLE_PRESETS.map(p => ({id: 'preset-' + p.id, preset: p, action: editor => applyTablePreset(editor, p.id)}))},
 {id: 'cellProps', action: properties('cells'), keepSelection: true},
 {id: 'tableProps', action: properties('table'), keepSelection: true},
 SEP,
 {id: 'editHtml', action: (editor, {table}) => editHtml(editor, table.pos)},
 {id: 'tableToText', action: convertTableToText},
 {id: 'deleteTable', command: 'deleteTable'},
]

const canOpen = editor => editor && !editor.isDestroyed && editor.isEditable && !editor.view.composing
const containsPosition = (selection, pos) => selection.ranges.some(
 ({$from, $to}) => $from.pos <= pos && pos <= $to.pos,
)

function nodeAtElement(view, element, matches) {
 // Prefer the DOM-backed node position over hit-testing an inline edge of the image.
 for (let el = element; el && el !== view.dom; el = el.parentElement) {
  const parent = el.parentNode
  const pos = view.posAtDOM(parent, [...parent.childNodes].indexOf(el))
  const node = view.state.doc.nodeAt(pos)
  if (matches(node) && (view.nodeDOM(pos) === el || node.type.name === 'image')) return {node, pos}
 }
 return null
}

function menuTarget(view, event, keyboard) {
 const {selection, doc} = view.state
 if (keyboard) return {selection, link: selection.$head.marks().find(mark => mark.type.name === 'link')?.attrs.href}
 const target = event.target?.closest?.('*')
 if (!target || !view.dom.contains(target)) return null
 const anchor = target.closest('a[href]')
 const link = anchor?.getAttribute('href')
 const protectedImage=protectedTarget(view,target)
 if(protectedImage)return {selection:NodeSelection.create(doc,protectedImage.pos),protectedImage,link}
 const image = target.closest('img')
 if (image) {
  const targetImage = nodeAtElement(view, image, node => node?.type.name === 'image')
  if (targetImage) return {selection: NodeSelection.create(doc, targetImage.pos), link}
 }
 const block = nodeAtElement(view, target, isContextBlock)
 if (block?.node.type.name === 'olwRaw') return {selection: NodeSelection.create(doc, block.pos), block}
 const hit = view.posAtCoords({left: event.clientX, top: event.clientY})
 const pos = hit?.pos ?? view.posAtDOM(target, 0)
 if (anchor) {
  const from = view.posAtDOM(anchor, 0)
  const to = view.posAtDOM(anchor, anchor.childNodes.length)
  if (to > from) return {selection: TextSelection.create(doc, from, to), link, block}
 }
 return {
  selection: containsPosition(selection, pos) ? selection : Selection.near(doc.resolve(pos)),
  link: false, block,
 }
}

function selectTable(view, pos) {
 const selection = wholeTableSelection(view.state.doc, pos)
 if (!selection) return false
 view.dispatch(view.state.tr.setSelection(selection))
 view.focus()
 return true
}

function blockActions(block, inTable) {
 const div = block.node.type.name === 'olwDiv'
 const mutations = ['duplicate', 'moveUp', 'moveDown', ...(div ? ['unwrap'] : []), 'deleteBlock']
 return [
  {id: inTable ? 'editBlockHtml' : 'editHtml', action: editor => editHtml(editor, block.pos)},
  ...(div ? [{id: 'blockProps', action: editor => {
   const {view} = editor
   view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, block.pos)))
   editor.emit('olwBlockProperties', {})
  }}] : []),
  ...mutations.map(id => ({
   id, can: editor => !!blockTransaction(editor.state, block.pos, id),
   action: editor => {
    const tr = blockTransaction(editor.state, block.pos, id)
    if (tr) editor.view.dispatch(tr)
   },
  })),
 ]
}

function actionsFor({selection, link, protectedImage, table, block}, editImage) {
 const open = webLink(link) ? [{id:'openLink', can:()=>true}] : []
 if(protectedImage&&editImage)return [...open, ...imageActions]
 if (selection.node?.type.name === 'image') {
  return [...open, ...(editImage ? [...imageActions, SEP] : []), {id: 'removeImage', command: 'deleteSelection'}]
 }
 return [
  ...open,
  ...(link ? [{id: 'editLink', command: LINK_EVENT}, {id: 'unlink', command: 'unsetLink'}] : []),
  ...(link && (table || block) ? [SEP] : []),
  ...(table ? tableActions : []),
  ...(block ? [...(table ? [SEP] : []), ...blockActions(block, !!table)] : []),
  ...(!table && !block && !link ? [...textActions, ...(!selection.empty ? [{id:'textToTable',action:convertTextToTable,can:editor=>canConvertTextToTable(editor.state)}] : [])] : []),
 ]
}

const special = command => command === 'image' || command === LINK_EVENT
const enabled = (editor, item, menu) => item.submenu ? true
 : item.can ? item.can(editor, menu)
 : item.action ? true
 : typeof editor.commands[item.command] === 'function' || special(item.command)

// Where a picture dragged to (x, y) would land: {pos, box} or null for "no move".
function dropTarget(view, drag, x, y) {
 const dom = view.dom
 const win = dom.ownerDocument.defaultView
 const host = dom.getBoundingClientRect()
 const viewport = {width: win.innerWidth, height: win.innerHeight}
 const clip = {
  left: 0, right: viewport.width, top: 0, bottom: viewport.height
 }
 for (let el = dom.parentElement; el && el !== dom.ownerDocument.body; el = el.parentElement) {
  const style = win.getComputedStyle(el)
  const bounds = el.getBoundingClientRect()
  if (/auto|scroll|hidden|clip/.test(style.overflowX || style.overflow) && bounds.right > bounds.left) {
   clip.left = Math.max(clip.left, bounds.left)
   clip.right = Math.min(clip.right, bounds.right)
  }
  if (/auto|scroll|hidden|clip/.test(style.overflowY || style.overflow) && bounds.bottom > bounds.top) {
   clip.top = Math.max(clip.top, bounds.top)
   clip.bottom = Math.min(clip.bottom, bounds.bottom)
  }
 }
 if (x < clip.left || x > clip.right || y < clip.top || y > clip.bottom) return null
 if (host.right > host.left && (x < host.left || x > host.right)) return null
 if (host.bottom > host.top && (y < host.top || y > host.bottom)) return null
 const hit = view.posAtCoords({left: x, top: y})
 if (!hit) return null
 const {node, from} = drag
 let pos = null
 try { pos = dropPoint(view.state.doc, hit.pos, new Slice(Fragment.from(node), 0, 0)) } catch { pos = null }
 if (pos == null || (pos >= from && pos <= from + node.nodeSize)) return null
 let at = null
 try { at = view.coordsAtPos(pos) } catch { at = null }
 const box = dropIndicator(at, {inline: node.isInline, host: host.right > host.left ? host : null, view: viewport, clip})
 return box ? {pos, box} : null
}

// Moves the picture node itself, so every attribute (including relative attachment paths) is kept.
function movePicture(view, drag, pos) {
 const {from, node} = drag
 if (view.state.doc !== drag.doc || view.state.doc.nodeAt(from) !== node) return false
 const tr = closeHistory(view.state.tr).delete(from, from + node.nodeSize)
 const at = tr.mapping.map(pos)
 tr.insert(at, node)
 if (tr.doc.nodeAt(at) !== node) return false
 tr.setSelection(NodeSelection.create(tr.doc, at)).setMeta('uiEvent', 'drop').scrollIntoView()
 view.dispatch(tr)
 view.focus()
 return true
}

// Mount one instance per visual editor. Reuse the toolbar's LINK_EVENT form and
// pass the existing picture editor callback to receive { ...imageAttrs, pos }.
// "Cell/Table properties…" emit TABLE_PROPERTIES_EVENT ({section}) for the panel that hosts
// TableTools; onTableProperties(section) is also called when given.
export function EditorContext({editor, t, editImage, onTableProperties}) {
 const [menu, setMenu] = useState(null)
 const [open, setOpen] = useState(null)
 const [clipboardError, setClipboardError] = useState(false)
 const [drop, setDrop] = useState(null)
 const box = useRef(null)
 const label = id => t(...(labels[id] || strings[id] || [id, id]))

 useEffect(() => {
  if (!editor || editor.isDestroyed) return
  const {view} = editor
  const dom = view.dom
  const win = dom.ownerDocument.defaultView || window
  const openMenu = (event, keyboard, tablePos = null) => {
   if (!canOpen(editor) || event.isComposing || event.keyCode === 229) return
   const full = tablePos == null ? null : wholeTableSelection(view.state.doc, tablePos)
   const target = full ? {selection: full} : menuTarget(view, event, keyboard)
   if (!target) return
   const coords = keyboard ? view.coordsAtPos(target.selection.head) : null
   event.preventDefault()
   setOpen(null)
   setClipboardError(false)
   const table = enclosingNode(target.selection, isTable)
   const block = keyboard || full ? enclosingNode(target.selection, isContextBlock) : target.block
   if (isTable(target.selection.node)) target.selection = wholeTableSelection(view.state.doc, table.pos) ?? target.selection
   setMenu({...target, table, block, editor, x: coords?.left ?? event.clientX,
    y: coords?.bottom ?? event.clientY, original: view.state.selection, doc: view.state.doc})
  }
  const context = event => {
   // ProseMirror's own contextmenu handler ends the composition in the bubble phase.
   if (view.composing) {
    event.stopImmediatePropagation()
    return
   }
   openMenu(event, false)
  }
  const key = event => {
   if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(event, true)
  }
  const close = () => setMenu(null)
  const handle = dom.ownerDocument.createElement('button')
  let handlePos = null
  handle.type = 'button'
  handle.className = 'olw-table-select'
  handle.textContent = '▦'
  handle.title = label('selectTable')
  handle.setAttribute('aria-label', handle.title)
  handle.hidden = true
  dom.ownerDocument.body.append(handle)
  handle.addEventListener('mousedown', event => event.preventDefault())
  handle.addEventListener('click', () => {
   if (handlePos != null && canOpen(editor)) selectTable(view, handlePos)
  })
  handle.addEventListener('contextmenu', event => {
   if (handlePos != null) openMenu(event, false, handlePos)
  })
  const observer = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => placeHandle()) : null
  let observed = null
  function placeHandle() {
   const table = canOpen(editor) && enclosingNode(view.state.selection, isTable)
   const node = table && view.nodeDOM(table.pos)
   const element = node?.matches?.('table') ? node : node?.querySelector?.('table')
   if (element !== observed) {
    observer?.disconnect()
    if (element) observer?.observe(element)
    observed = element
   }
   const bounds = element?.getBoundingClientRect()
   const x = bounds?.left - 9, y = Math.max(bounds?.top - 19, (dom.closest('.paper')?.getBoundingClientRect().top ?? 0)+1)
   const visible = bounds?.width && x >= 0 && y >= 0 && x < win.innerWidth - 18 && y < win.innerHeight - 18 &&
    element.contains(dom.ownerDocument.elementFromPoint?.(bounds.left + 1, bounds.top + 1))
   handle.hidden = !visible
   handlePos = visible ? table.pos : null
   if (!visible) return
   handle.style.left = x + 'px'
   handle.style.top = y + 'px'
  }
  const transaction = ({transaction}) => {
   if (transaction.docChanged || transaction.selectionSet || !canOpen(editor)) close()
   if (transaction.docChanged || !canOpen(editor)) endDrag()
  }

  // ---- picture drag move: pointer based, with a live drop indicator ----
  let drag = null
  const endDrag = () => {
   if (!drag) return
   win.removeEventListener('mousemove', move, true)
   win.removeEventListener('mouseup', up, true)
   win.removeEventListener('keydown', escape, true)
   win.removeEventListener('blur', endDrag)
   win.removeEventListener('scroll', refreshDrop, true)
   dom.classList.remove('olw-moving-picture')
   drag = null
   setDrop(null)
  }
  const refreshDrop = () => {
   if (!drag?.moving) return
   const {x, y} = drag.pointer
   setDrop(dropTarget(view, drag, x, y)?.box || null)
  }
  const move = event => {
   if (!drag) return
   if (!event.buttons) { endDrag(); return }
   if (!drag.moving) {
    if (!pastThreshold(event.clientX - drag.x, event.clientY - drag.y)) return
    if (!canOpen(editor) || view.state.doc !== drag.doc) { endDrag(); return }
    drag.moving = true
    dom.classList.add('olw-moving-picture')
    setMenu(null)
   }
   event.preventDefault()
   drag.pointer = {x: event.clientX, y: event.clientY}
   refreshDrop()
  }
  const up = event => {
   if (!drag) return
   const d = drag
   if (d.moving) {
    event.preventDefault?.()
    const target = dropTarget(view, d, event.clientX, event.clientY)
    endDrag()
    if (target && canOpen(editor)) movePicture(view, d, target.pos)
    return
   }
   endDrag()
  }
  const escape = event => {
   if (event.key === 'Escape' && drag?.moving) {
    event.preventDefault()
    event.stopPropagation()
    endDrag()
   }
  }
  const down = event => {
   if (drag || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !canOpen(editor)) return
   const img = event.target?.closest?.('img')
   if (!img || !dom.contains(img)) return
   const image = nodeAtElement(view, img, node => node?.type.name === 'image')
   if (!image) return
   drag = {from: image.pos, node: image.node, doc: view.state.doc, x: event.clientX, y: event.clientY, moving: false}
   win.addEventListener('mousemove', move, true)
   win.addEventListener('mouseup', up, true)
   win.addEventListener('keydown', escape, true)
   win.addEventListener('blur', endDrag)
   win.addEventListener('scroll', refreshDrop, true)
  }
  // The browser's own image drag would drop a copy with a resolved (absolute or data:) source.
  const nativeDrag = event => {
   if (!view.editable || !event.target?.closest?.('img')) return
   event.preventDefault()
   event.stopPropagation()
  }

  dom.addEventListener('contextmenu', context, true)
  dom.addEventListener('keydown', key)
  dom.addEventListener('compositionstart', close)
  dom.addEventListener('compositionstart', endDrag)
  dom.addEventListener('mousedown', down)
  dom.addEventListener('dragstart', nativeDrag, true)
  win.addEventListener('resize', placeHandle)
  win.addEventListener('scroll', placeHandle, true)
  editor.on('update', placeHandle)
  editor.on('selectionUpdate', placeHandle)
  dom.addEventListener('compositionstart', placeHandle)
  dom.addEventListener('compositionend', placeHandle)
  placeHandle()
  editor.on('transaction', transaction)
  const removeHandle = () => { observer?.disconnect(); handle.remove() }
  editor.on('destroy', removeHandle)
  editor.on('destroy', close)
  editor.on('destroy', endDrag)
  return () => {
   endDrag()
   win.removeEventListener('resize', placeHandle)
   win.removeEventListener('scroll', placeHandle, true)
   editor.off('update', placeHandle)
   editor.off('selectionUpdate', placeHandle)
   dom.removeEventListener('compositionstart', placeHandle)
   dom.removeEventListener('compositionend', placeHandle)
   removeHandle()
   editor.off('destroy', removeHandle)
   dom.removeEventListener('contextmenu', context, true)
   dom.removeEventListener('keydown', key)
   dom.removeEventListener('compositionstart', close)
   dom.removeEventListener('compositionstart', endDrag)
   dom.removeEventListener('mousedown', down)
   dom.removeEventListener('dragstart', nativeDrag, true)
   editor.off('transaction', transaction)
   editor.off('destroy', close)
   editor.off('destroy', endDrag)
  }
 }, [editor, t])

 const active = menu?.editor === editor && !!menu
 useLayoutEffect(() => {
  if (!active || !box.current) return
  box.current.querySelector('[role=menuitem]:not(:disabled)')?.focus()
 }, [active, menu])
 useLayoutEffect(() => {
  if (!active || !box.current) return
  const el = box.current
  el.style.left = Math.max(4, Math.min(menu.x, window.innerWidth - el.offsetWidth - 4)) + 'px'
  el.style.top = Math.max(4, Math.min(menu.y, window.innerHeight - el.offsetHeight - 4)) + 'px'
 }, [active, menu, open])

 useEffect(() => {
  if (!active) return
  const outside = event => { if (!(event.target instanceof window.Node) || !box.current?.contains(event.target)) setMenu(null) }
  const close = () => setMenu(null)
  document.addEventListener('pointerdown', outside)
  document.addEventListener('focusin', outside)
  window.addEventListener('resize', close)
  window.addEventListener('scroll', outside, true)
  return () => {
   document.removeEventListener('pointerdown', outside)
   document.removeEventListener('focusin', outside)
   window.removeEventListener('resize', close)
   window.removeEventListener('scroll', outside, true)
  }
 }, [active])

 const indicator = drop && createPortal(<div className={'olw-drop-indicator' + (drop.inline ? ' is-inline' : ' is-block')}
  aria-hidden="true" data-right={drop.left > window.innerWidth / 2 || undefined}
  style={{left: drop.left, top: drop.top, width: drop.width, height: drop.height}}>
  <span>{t('移動圖片到這裡', 'Move picture here')}</span>
 </div>, document.body)
 const error = clipboardError && createPortal(<div className="olw-ec-clipboard-error" role="status"
  onClick={() => setClipboardError(false)}>
  {t('無法存取剪貼簿，請使用鍵盤快捷鍵。', 'Clipboard access failed. Use the keyboard shortcut.')}
 </div>, document.body)
 if (!active) return <>{indicator}{error}</>

 const items = actionsFor(menu, editImage)
 const run = item => {
  if (item.submenu) { setOpen(value => value === item.id ? null : item.id); return }
  setMenu(null)
  if (!canOpen(editor) || editor.state.doc !== menu.doc || !editor.state.selection.eq(menu.original)) return
  if (item.id === 'openLink') return openHyperlink(menu.link, t)
  const select = ({tr}) => {
   if (!tr.selection.eq(menu.selection)) tr.setSelection(menu.selection)
   return true
  }
  const {command} = item
  if (item.clipboard) {
   editor.chain().command(select).focus().run()
   tableClipboardAction(editor.view, item.clipboard).catch(() => setClipboardError(true))
   return
  }
  if (item.action) {
   editor.chain().command(select).command(({tr}) => { closeHistory(tr); return true }).focus().run()
   item.action(editor, menu)
   if (item.keepSelection) onTableProperties?.(item.id === 'cellProps' ? 'cells' : 'table')
   return
  }
  if (special(command)) {
   editor.chain().command(select).focus().run()
   if (command === 'image') {
    const target = menu.protectedImage || {...menu.selection.node.attrs, pos: menu.selection.from}
    editImage(item.imageAction ? {...target, action:item.imageAction} : target)
   }
   else editor.emit(LINK_EVENT, {})
   return
  }
  editor.chain().command(select).command(({tr}) => { closeHistory(tr); return true })
   .focus()[command]().run()
 }
 const onKeyDown = event => {
  if (event.nativeEvent.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape' || event.key === 'Tab') {
   setMenu(null)
   if (canOpen(editor)) editor.view.focus()
   if (event.key === 'Escape') event.preventDefault()
   event.stopPropagation()
   return
  }
  const toggle = event.target?.getAttribute?.('aria-haspopup') === 'true'
  if (toggle && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
   event.preventDefault()
   setOpen(event.key === 'ArrowRight' ? event.target.dataset.action : null)
   return
  }
  const buttons = [...box.current.querySelectorAll('[role=menuitem]:not(:disabled)')]
  const i = buttons.indexOf(event.target)
  const next = {ArrowDown: (i + 1) % buttons.length, ArrowUp: (i - 1 + buttons.length) % buttons.length,
   Home: 0, End: buttons.length - 1}[event.key]
  if (next === undefined) return
  event.preventDefault()
  buttons[next]?.focus()
 }
 const button = item => <button key={item.id} type="button" role="menuitem" tabIndex={-1} data-action={item.id}
  className={item.preset ? 'olw-ec-preset' : undefined}
  disabled={!enabled(editor, item, menu)} onClick={() => run(item)}>
  {item.preset ? <><span className={'olw-ec-swatch olw-ec-swatch-' + item.preset.id} aria-hidden="true"
   style={{'--ec-head': item.preset.header || 'transparent', '--ec-stripe': item.preset.stripes || 'transparent',
    '--ec-line': item.preset.border?.color || '#c9d3d1'}}/>{t(item.preset.zh, item.preset.en)}</> : label(item.id)}
 </button>
 return <>
  {indicator}
  {createPortal(<div className="olw-editor-context" ref={box} role="menu"
   aria-label={t('編輯器快顯選單', 'Editor context menu')} onKeyDown={onKeyDown}>
   {items.map((item, i) => {
    if (item.sep) return <div key={'sep' + i} role="separator" className="olw-ec-sep"/>
    if (!item.submenu) return button(item)
    return <React.Fragment key={item.id}>
     <button type="button" role="menuitem" tabIndex={-1} data-action={item.id} aria-haspopup="true" aria-expanded={open === item.id}
      className="olw-ec-toggle" onClick={() => run(item)}>
      <span>{label(item.id)}</span><span className="olw-ec-chevron" aria-hidden="true">{open === item.id ? '▾' : '▸'}</span>
     </button>
     {open === item.id && <div role="group" aria-label={label(item.id)} className="olw-ec-sub">{item.submenu.map(button)}</div>}
    </React.Fragment>
   })}
  </div>, document.body)}
 </>
}
