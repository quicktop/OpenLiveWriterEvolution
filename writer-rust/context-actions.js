import {Fragment, Slice} from '@tiptap/pm/model'
import {NodeSelection, Selection} from '@tiptap/pm/state'
import {closeHistory} from '@tiptap/pm/history'
import {CellSelection, TableMap, deleteCellSelection} from '@tiptap/pm/tables'
import {ROW_MIN, ROW_MAX, setRowHeight} from './article-tools.js'
import {tableRectangle, tableText} from './table-clipboard.js'

export const isTable = node => node?.type.spec.tableRole === 'table'
export const isContextBlock = node => ['olwDiv', 'olwRaw'].includes(node?.type.name)

export function enclosingNode(selection, matches) {
 if (matches(selection.node)) return {node: selection.node, pos: selection.from}
 const point = selection.$head
 for (let depth = point.depth; depth > 0; depth--) {
  const node = point.node(depth)
  if (matches(node)) return {node, pos: point.before(depth)}
 }
 return null
}

export function wholeTableSelection(doc, pos) {
 const table = doc.nodeAt(pos)
 if (!isTable(table)) return null
 const {map} = TableMap.get(table)
 if (!map[0] || !map.at(-1)) return null
 return CellSelection.create(doc, pos + 1 + map[0], pos + 1 + map.at(-1))
}

export function distributeRowHeights(editor) {
 const rect = tableRectangle(editor.state)
 if (!rect || rect.bottom - rect.top < 2) return false
 const heights = []
 rect.table.forEach((row, offset, index) => {
  if (index >= rect.top && index < rect.bottom) {
   heights.push(editor.view.nodeDOM(rect.tableStart + offset)?.getBoundingClientRect().height)
  }
 })
 if (heights.some(height => !Number.isFinite(height) || height <= 0)) return false
 const mean = Math.round(heights.reduce((total, height) => total + height, 0) / heights.length)
 return setRowHeight(editor, Math.max(ROW_MIN, Math.min(ROW_MAX, mean)))
}

function withoutFidelityKeys(node) {
 if (node.isText) return node
 const children = []
 node.forEach(child => children.push(withoutFidelityKeys(child)))
 const attrs = {...node.attrs}
 delete attrs.olwKey
 return node.type.create(attrs, children, node.marks)
}

export function blockTransaction(state, pos, action) {
 const node = state.doc.nodeAt(pos)
 if (!isContextBlock(node)) return null
 const $pos = state.doc.resolve(pos)
 const {parent, nodeBefore} = $pos
 const at = $pos.index()
 const end = pos + node.nodeSize
 let from = pos, to = end, first = at, last = at + 1, selected = pos
 let content = Fragment.empty
 switch (action) {
  case 'duplicate':
   from = end
   first = last
   selected = end
   content = Fragment.from(withoutFidelityKeys(node))
   break
  case 'moveUp':
   if (!nodeBefore) return null
   from -= nodeBefore.nodeSize
   first--
   selected = from
   content = Fragment.fromArray([node, nodeBefore])
   break
  case 'moveDown': {
   const next = parent.maybeChild(last)
   if (!next) return null
   to += next.nodeSize
   last++
   selected += next.nodeSize
   content = Fragment.fromArray([next, node])
   break
  }
  case 'unwrap':
   if (node.type.name !== 'olwDiv') return null
   content = node.content
   break
  case 'deleteBlock':
   if (!parent.canReplace(first, last)) {
    const filler = parent.contentMatchAt(first).fillBefore(parent.content.cut($pos.parentOffset + node.nodeSize), true)
    if (!filler?.size) return null
    content = filler
   }
   break
  default: return null
 }
 if (!parent.canReplace(first, last, content)) return null
 const tr = state.tr.replaceWith(from, to, content)
 const point = tr.doc.resolve(selected)
 const selection = action !== 'unwrap' && action !== 'deleteBlock' && point.nodeAfter && NodeSelection.isSelectable(point.nodeAfter)
  ? NodeSelection.create(tr.doc, selected) : Selection.near(point)
 return closeHistory(tr.setSelection(selection).scrollIntoView())
}

export async function tableClipboardAction(view, action) {
 const state = view.state
 const {selection} = state
 const win = view.dom.ownerDocument.defaultView
 const clipboard = win.navigator.clipboard
 const current = () => !view.isDestroyed && view.editable && !view.composing &&
  view.state.doc === state.doc && view.state.selection.eq(selection)
 if (action === 'paste') {
  let html = '', plain = ''
  if (clipboard.read && win.DataTransfer && win.ClipboardEvent) {
   const items = await clipboard.read()
   const item = items.find(entry => entry.types.includes('text/html') || entry.types.includes('text/plain'))
   if (item?.types.includes('text/html')) html = await (await item.getType('text/html')).text()
   if (item?.types.includes('text/plain')) plain = await (await item.getType('text/plain')).text()
  } else plain = await clipboard.readText()
  if (!current() || (!html && !plain)) return false
  if (!win.DataTransfer || !win.ClipboardEvent) return view.pasteText(plain)
  const data = new win.DataTransfer()
  if (html) data.setData('text/html', html)
  if (plain) data.setData('text/plain', plain)
  const event = new win.ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true})
  view.dispatchEvent(event)
  return event.defaultPrevented
 }

 if (selection.empty) return false
 const cells = selection instanceof CellSelection
 const whole = cells && selection.isRowSelection() && selection.isColSelection()
 const rect = cells && tableRectangle(state)
 const slice = whole && rect ? new Slice(Fragment.from(rect.table), 0, 0) : selection.content()
 const {dom, text} = view.serializeForClipboard(slice)
 const plain = rect ? tableText(rect) : text
 if (clipboard.write && win.ClipboardItem) {
  await clipboard.write([new win.ClipboardItem({
   'text/html': new win.Blob([dom.innerHTML], {type: 'text/html'}),
   'text/plain': new win.Blob([plain], {type: 'text/plain'}),
  })])
 } else await clipboard.writeText(plain)
 if (action === 'cut' && current()) {
  const dispatch = tr => view.dispatch(closeHistory(tr.setMeta('uiEvent', 'cut').scrollIntoView()))
  if (whole && rect) dispatch(view.state.tr.delete(rect.tableStart - 1, rect.tableStart - 1 + rect.table.nodeSize))
  else if (cells) deleteCellSelection(view.state, dispatch)
  else dispatch(view.state.tr.deleteSelection())
 }
 return true
}
