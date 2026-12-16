import test from 'node:test'
import assert from 'node:assert/strict'
import {Schema} from '@tiptap/pm/model'
import {EditorState, NodeSelection, TextSelection} from '@tiptap/pm/state'
import {history, undo} from '@tiptap/pm/history'
import {
  applyCustomBlockCss, blockStyleValue, cleanBlockIdentifier, editBlockStyle,
  hasLayoutBlock, layoutBlock, updateLayoutBlock,
} from '../block-properties.js'

const schema = new Schema({
  nodes: {
    doc: {content: 'block+'},
    paragraph: {group: 'block', content: 'text*'},
    olwDiv: {group: 'block', content: 'block+', attrs: {
      style: {default: null}, class: {default: null}, id: {default: null},
    }},
    text: {},
  },
})
const paragraph = text => schema.node('paragraph', null, schema.text(text))
const div = (id, content) => schema.node('olwDiv', {id}, content)

function fixture() {
  const doc = schema.node('doc', null, [
    div('outer', [div('inner', [paragraph('abc')]), paragraph('def')]),
    paragraph('outside'),
  ])
  const editor = {isEditable: true, state: EditorState.create({
    doc, plugins: [history()], selection: TextSelection.create(doc, 3),
  })}
  editor.view = {dispatch(tr) { editor.state = editor.state.apply(tr) }}
  return editor
}

test('finds the nearest enclosing block or an explicit node selection', () => {
  const editor = fixture()
  const {doc} = editor.state
  assert.equal(layoutBlock(editor).attrs.id, 'inner')

  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, 3, 10)))
  assert.equal(layoutBlock(editor).attrs.id, 'outer')

  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(doc, 1)))
  assert.equal(layoutBlock(editor).attrs.id, 'inner')

  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, doc.content.size - 1)))
  assert.equal(hasLayoutBlock(editor), false)
  assert.equal(hasLayoutBlock(null), false)
})

test('block edits preserve children and other attrs and undo individually', () => {
  const editor = fixture()
  const initial = layoutBlock(editor)
  const content = editor.state.doc.textContent
  assert.equal(updateLayoutBlock(editor, initial, {style: 'color: red;'}), true)
  assert.equal(updateLayoutBlock(editor, initial, {id: 'stale'}), false)
  assert.equal(updateLayoutBlock(editor, layoutBlock(editor), {class: 'summary'}), true)
  assert.equal(editor.state.doc.textContent, content)
  assert.equal(layoutBlock(editor).attrs.id, 'inner')
  assert.equal(editor.state.selection.from, 3)
  assert.equal(undo(editor.state, editor.view.dispatch), true)
  assert.equal(layoutBlock(editor).attrs.class, null)
  assert.equal(layoutBlock(editor).attrs.style, 'color: red;')
  assert.equal(undo(editor.state, editor.view.dispatch), true)
  assert.equal(layoutBlock(editor).attrs.style, null)
})

test('style edits retain unrelated raw declarations, comments and quoted semicolons', () => {
  const original = 'background: url("data:image/png;base64,abc"); /* keep */ COLOR: red !important; color: blue; padding: 1px;'
  assert.equal(blockStyleValue(original, 'color'), 'red !important')
  const edited = editBlockStyle(original, 'color', 'green')
  assert.ok(edited.includes('background: url("data:image/png;base64,abc");'))
  assert.ok(edited.includes('/* keep */'))
  assert.ok(edited.includes('padding: 1px;'))
  assert.equal(blockStyleValue(edited, 'color'), 'green')
  assert.equal(blockStyleValue(editBlockStyle(edited, 'color', ''), 'color'), '')
  assert.equal(applyCustomBlockCss('display: grid;', 'grid-template-columns: repeat(2, 1fr); gap: 8px'),
    'display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px;')
})

test('rejects unsafe declarations atomically and validates identifiers', () => {
  for (const input of [
    'color: red; position: fixed', 'background: url(https://example.com/x)',
    'background: u\\72l(https://example.com/x)', 'color: var(--unchecked)',
    'color: red; } body { color: blue', 'display: none', '--payload: red',
  ]) assert.equal(applyCustomBlockCss('color: blue;', input), null, input)

  assert.equal(editBlockStyle('', 'color', 'red; width: 100%'), null)
  assert.equal(editBlockStyle('', 'color', 'invalid', () => false), null)
  assert.equal(cleanBlockIdentifier('class', ' summary  摘要 '), 'summary 摘要')
  assert.equal(cleanBlockIdentifier('id', 'two words'), null)
  assert.equal(cleanBlockIdentifier('id', 'a" onclick="x'), null)
})

test('node-selected blocks stay selected after an attribute edit', () => {
  const editor = fixture()
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 1)))
  assert.equal(updateLayoutBlock(editor, layoutBlock(editor), {style: 'display: grid;'}), true)
  assert.equal(layoutBlock(editor)?.attrs.id, 'inner')
  assert.equal(editor.state.selection instanceof NodeSelection, true)
})
