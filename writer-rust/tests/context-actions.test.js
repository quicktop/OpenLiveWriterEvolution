import test from 'node:test'
import assert from 'node:assert/strict'
import {Schema} from '@tiptap/pm/model'
import {EditorState, NodeSelection, TextSelection} from '@tiptap/pm/state'
import {tableNodes, tableEditing} from '@tiptap/pm/tables'
import {blockTransaction, distributeRowHeights, enclosingNode, isContextBlock, isTable,
 tableClipboardAction, wholeTableSelection} from '../context-actions.js'

const tables = tableNodes({tableGroup: 'block', cellContent: 'block+'})
tables.table_row.attrs = {style: {default: null}}
const schema = new Schema({nodes: {
 doc: {content: 'block+'},
 paragraph: {content: 'text*', group: 'block'},
 text: {},
 olwDiv: {content: 'block+', group: 'block', attrs: {olwKey: {default: null}, class: {default: null}}},
 olwRaw: {atom: true, group: 'block', attrs: {olwKey: {default: null}, source: {default: ''}}},
 ...tables,
}})
const p = text => schema.node('paragraph', null, text ? schema.text(text) : null)
const raw = schema.node('olwRaw', {source: '<aside>x</aside>', olwKey: 'raw-key'})
const div = schema.node('olwDiv', {class: 'grid', olwKey: 'div-key'}, [p('a'), raw])
const stateFor = (...nodes) => EditorState.create({doc: schema.node('doc', null, nodes)})

test('duplicate uses new fidelity identities and move keeps the original nodes', () => {
 const state = stateFor(p('before'), div, p('after'))
 const pos = state.doc.firstChild.nodeSize
 const duplicate = blockTransaction(state, pos, 'duplicate')
 assert.equal(duplicate.doc.child(2).attrs.class, 'grid')
 assert.equal(duplicate.doc.child(2).attrs.olwKey, null)
 assert.equal(duplicate.doc.child(2).lastChild.attrs.olwKey, null)
 assert.equal(duplicate.doc.child(2).lastChild.attrs.source, raw.attrs.source)
 assert.equal(duplicate.selection.from, pos + div.nodeSize)
 const down = blockTransaction(state, pos, 'moveDown')
 assert.equal(down.doc.lastChild, div)
 const up = blockTransaction(state, pos, 'moveUp')
 assert.equal(up.doc.firstChild, div)
 assert.equal(blockTransaction(stateFor(div), 0, 'moveUp'), null)
 assert.equal(blockTransaction(stateFor(div), 0, 'moveDown'), null)
})

test('unwrap keeps children and delete keeps a required parent valid', () => {
 const state = stateFor(div)
 const unwrap = blockTransaction(state, 0, 'unwrap')
 assert.equal(unwrap.doc.firstChild, div.firstChild)
 assert.equal(unwrap.doc.lastChild, raw)
 assert.equal(blockTransaction(stateFor(raw), 0, 'unwrap'), null)
 const deleted = blockTransaction(stateFor(raw), 0, 'deleteBlock')
 assert.equal(deleted.doc.childCount, 1)
 assert.equal(deleted.doc.firstChild.type.name, 'paragraph')
 assert.equal(enclosingNode(NodeSelection.create(state.doc, 0), isContextBlock).pos, 0)
 assert.equal(enclosingNode(TextSelection.create(state.doc, 2), isContextBlock).pos, 0)
})

const cell = (text, attrs = null) => schema.node('table_cell', attrs, p(text))
const row = (...cells) => schema.node('table_row', null, cells)
const table = schema.node('table', null, [row(cell('a', {rowspan: 2}), cell('b')), row(cell('c'))])

test('select whole table works with merged cells and retains a cell selection through table editing', () => {
 const doc = stateFor(table).doc
 const state = EditorState.create({doc, plugins: [tableEditing()]})
 const selection = wholeTableSelection(doc, 0)
 assert.ok(selection.isRowSelection() && selection.isColSelection())
 assert.equal(enclosingNode(selection, isTable).pos, 0)
 assert.ok(state.apply(state.tr.setSelection(selection)).selection.eq(selection))
 assert.equal(wholeTableSelection(doc, 1), null)
})

test('distribute row heights averages measured rows in one transaction', () => {
 const state = stateFor(table)
 const editor = {state: state.apply(state.tr.setSelection(wholeTableSelection(state.doc, 0))), isEditable: true}
 editor.view = {
  nodeDOM: pos => ({getBoundingClientRect: () => ({height: pos === 1 ? 30 : 50})}),
  dispatch: tr => { editor.state = editor.state.apply(tr) },
 }
 assert.ok(distributeRowHeights(editor))
 editor.state.doc.firstChild.forEach(row => assert.equal(row.attrs.style, 'height: 40px'))
})

test('cut only deletes a whole table once clipboard write succeeds and the selection is current', async () => {
 const initial = stateFor(table, p('after'))
 const view = {
  state: initial.apply(initial.tr.setSelection(wholeTableSelection(initial.doc, 0))),
  editable: true,
  serializeForClipboard: slice => {
   assert.equal(slice.openStart, 0)
   return {dom: {innerHTML: '<table></table>'}}
  },
  dispatch(tr) { this.state = this.state.apply(tr) },
 }
 const clipboard = {writeText: async () => { throw new Error('denied') }}
 view.dom = {ownerDocument: {defaultView: {navigator: {clipboard}}}}
 await assert.rejects(tableClipboardAction(view, 'cut'), /denied/)
 assert.equal(view.state.doc.firstChild, table)
 const selected = view.state
 clipboard.writeText = async () => { view.state = initial }
 await tableClipboardAction(view, 'cut')
 assert.equal(view.state.doc.firstChild, table)
 view.state = selected
 clipboard.writeText = async text => assert.match(text, /a\tb/)
 await tableClipboardAction(view, 'cut')
 assert.equal(view.state.doc.firstChild.textContent, 'after')
})

test('rich paste preserves both clipboard formats and skips stale targets', async () => {
 const state = stateFor(table, p('after'))
 const types = ['text/html', 'text/plain']
 const values = {'text/html': '<table><tr><td>x</td></tr></table>', 'text/plain': 'x\ty'}
 let dispatched = 0
 const view = {
  state,
  editable: true,
  dispatchEvent(event) {
   dispatched++
   for (const type of types) assert.equal(event.clipboardData.getData(type), values[type])
   event.defaultPrevented = true
  },
 }
 const clipboard = {read: async () => [{types, getType: async type => new Blob([values[type]])}]}
 view.dom = {ownerDocument: {defaultView: {
  navigator: {clipboard},
  DataTransfer: class {
   values = new Map()
   setData(type, value) { this.values.set(type, value) }
   getData(type) { return this.values.get(type) }
  },
  ClipboardEvent: class {
   constructor(type, options) { this.type = type; Object.assign(this, options) }
  },
 }}}
 assert.equal(await tableClipboardAction(view, 'paste'), true)
 clipboard.read = async () => {
  view.state = stateFor(p('different document'))
  return [{types, getType: async type => new Blob([values[type]])}]
 }
 assert.equal(await tableClipboardAction(view, 'paste'), false)
 assert.equal(dispatched, 1)
})
