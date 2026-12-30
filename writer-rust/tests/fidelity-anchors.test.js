// 跨區塊選取後刪除、輸入、貼上：留下的文字不得無聲脫離自訂外框、metadata 或錨點。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})

const {Editor}=await import('@tiptap/react')
const {TextSelection}=await import('@tiptap/pm/state')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {visualExtensions}=await import('../toolbar.js')
const {tableExtensions}=await import('../article-tools.js')
const {tableAdvancedExtensions}=await import('../table-advanced.js')
const {layoutExtensions}=await import('../layout-blocks.js')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {prepareTable,legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions((zh,en)=>en)]

function open(t,html){
 const session=prepare(html,extensions,{prepareTable})
 const editor=new Editor({extensions,content:session.content})
 t.after(()=>editor.destroy())
 let refused=0
 editor.on('olwProtected',()=>refused++)
 return {editor,save:()=>serialize(session,editor.state.doc),refused:()=>refused}
}
function at(editor,[text,offset]){
 let pos=null
 editor.state.doc.descendants((n,p)=>{if(pos===null&&n.isText&&n.text.includes(text))pos=p+n.text.indexOf(text)})
 assert.ok(pos!==null,text)
 return pos+offset
}
/** backward: the caret is at the start of the selection, as after dragging upwards. */
function select(editor,from,to,backward){
 const {doc,tr}=editor.state,ends=[at(editor,from),at(editor,to)]
 if(backward)ends.reverse()
 editor.view.dispatch(tr.setSelection(TextSelection.create(doc,...ends)))
}
const event=(editor,type,key,code)=>editor.view.dom.dispatchEvent(new dom.window.KeyboardEvent(type,{key,keyCode:code,charCode:type==='keypress'?code:0,bubbles:true,cancelable:true}))
// Inside one paragraph the browser itself inserts the character, which jsdom does not do.
const type=editor=>editor.state.selection.$from.sameParent(editor.state.selection.$to)?editor.view.dispatch(editor.state.tr.insertText('x')):event(editor,'keypress','x',120)
const paste=html=>editor=>editor.view.pasteHTML(html,new dom.window.Event('paste'))
const EDITS={
 Backspace:editor=>event(editor,'keydown','Backspace',8),
 Delete:editor=>event(editor,'keydown','Delete',46),
 typing:type,
 'pasting text':paste('x'),
 'pasting two paragraphs':paste('<p>x</p><p>y</p>')
}
const block=(name,body,attrs='')=>`<!-- wp:${name}${attrs} -->${body}<!-- /wp:${name} -->`
const plain=text=>block('paragraph',`\n<p>${text}</p>\n`)
const GAP='\n\n'
const OWNED={
 'Custom HTML':text=>block('html',`<p>${text}</p>`),
 freeform:text=>block('freeform',`<p>${text}</p>`),
 'plugin block':text=>block('acme/card',`<p id="card">${text}</p>`,' {"anchor":"card","metadata":{"name":"A"}}'),
 'anchored paragraph':text=>block('paragraph',`\n<p id="here">${text}</p>\n`,' {"anchor":"here"}'),
 'anchored heading':text=>block('heading',`\n<h2 id="part">${text}</h2>\n`),
 'named paragraph':text=>block('paragraph',`\n<p>${text}</p>\n`,' {"metadata":{"name":"B"}}'),
 'plain HTML with an id':text=>`<p id="old">${text}</p>`
}
const FIRST={plain,wrapped:text=>block('html',`<p id="first">${text}</p>`)}
const history=(page,source,edited)=>{
 for(let i=0;i<2;i++){
  while(page.editor.commands.undo());
  assert.equal(page.save(),source)
  while(page.editor.commands.redo());
  assert.equal(page.save(),edited)
 }
}

for(const [first,before] of Object.entries(FIRST))for(const [name,owned] of Object.entries(OWNED)){
 const source=before('before')+GAP+owned('target')+GAP+plain('after')
 for(const [edit,run] of Object.entries(EDITS))for(const backward of [false,true])
  test(`${first} into ${name}, ${edit}${backward?', selected backwards':''}: refused with a notice`,t=>{
   const page=open(t,source)
   select(page.editor,['before',3],['target',3],backward)
   const doc=page.editor.state.doc
   run(page.editor)
   assert.ok(page.editor.state.doc.eq(doc))
   assert.equal(page.save(),source)
   assert.equal(page.refused(),1)
   assert.equal(page.editor.can().undo(),false)
  })
 test(`${first} up to the end of ${name}: the whole block goes, and history restores it`,t=>{
  const page=open(t,source)
  select(page.editor,['before',3],['target',6])
  EDITS.Backspace(page.editor)
  assert.equal(page.refused(),0)
  const edited=page.save()
  assert.equal(edited,before('bef')+GAP+plain('after'))
  history(page,source,edited)
 })
}
for(const [name,owned] of Object.entries(OWNED)){
 const source=plain('before')+GAP+owned('target')+GAP+plain('after')
 for(const [edit,run] of Object.entries(EDITS))for(const backward of [false,true])
  test(`${name} into a plain paragraph, ${edit}${backward?', selected backwards':''}: the first block keeps its identity`,t=>{
   const page=open(t,source)
   select(page.editor,['target',3],['after',2],backward)
   run(page.editor)
   assert.equal(page.refused(),0)
   const edited=page.save()
   assert.ok(edited.includes(owned(edit==='pasting two paragraphs'?'tarx':/typing|text/.test(edit)?'tarxter':'tarter')),edited)
   history(page,source,edited)
  })
 test(`${name}: editing inside it and undo after a refusal still work`,t=>{
  const page=open(t,source)
  select(page.editor,['target',2],['target',4]);EDITS.typing(page.editor)
  const edited=plain('before')+GAP+owned('taxet')+GAP+plain('after')
  assert.equal(page.save(),edited)
  select(page.editor,['before',3],['taxet',3]);EDITS.typing(page.editor)
  assert.equal(page.refused(),1)
  assert.equal(page.save(),edited)
  history(page,source,edited)
 })
 test(`${name}: selected across, from one plain paragraph to another, it can be deleted`,t=>{
  const page=open(t,source)
  select(page.editor,['before',3],['after',2]);EDITS.Delete(page.editor)
  assert.equal(page.refused(),0)
  assert.equal(page.save(),plain('befter'))
  history(page,source,plain('befter'))
 })
 test(`${name}: node selection and select all delete it`,t=>{
  const page=open(t,source),{editor}=page
  editor.commands.setNodeSelection(at(editor,['target',0])-1);EDITS.Delete(editor)
  assert.equal(page.save(),plain('before')+GAP+plain('after'))
  editor.commands.undo()
  editor.commands.selectAll();EDITS.Backspace(editor)
  assert.equal(page.save(),'')
  assert.equal(page.refused(),0)
  history(page,source,'')
 })
 test(`${name}: a triple-click selection that touches its start deletes only the paragraph before`,t=>{
  const page=open(t,source)
  select(page.editor,['before',0],['target',0]);EDITS.Delete(page.editor)
  assert.equal(page.refused(),0)
  // The block brings along the blank line that stood in front of it.
  assert.equal(page.save().trimStart(),owned('target')+GAP+plain('after'))
 })
}
test('text is not pulled out of a wrapped list, quote or code block',t=>{
 for(const body of ['<ul><li>target</li><li>last</li></ul>','<blockquote><p>target</p><p>last</p></blockquote>','<pre><code>target</code></pre>'])
  for(const run of Object.values(EDITS)){
   const source=plain('before')+GAP+block('html',body),page=open(t,source)
   select(page.editor,['before',3],['target',3]);run(page.editor)
   assert.equal(page.save(),source)
   assert.equal(page.refused(),1)
  }
})
test('text is not pulled out of a table in a custom wrapper or with an anchor',t=>{
 const table=id=>'<table'+id+'><tbody><tr><td>target</td><td>last</td></tr></tbody></table>'
 for(const owned of [block('html',table('')),table(' id="t"')])for(const run of Object.values(EDITS)){
  const source=plain('before')+GAP+owned,page=open(t,source)
  select(page.editor,['before',3],['target',3]);run(page.editor)
  assert.equal(page.save(),source)
  assert.equal(page.refused(),1)
 }
})
test('Enter over the edge of an anchored paragraph does not drop the anchor',t=>{
 const source=plain('before')+GAP+OWNED['anchored paragraph']('target'),page=open(t,source)
 select(page.editor,['before',3],['target',3]);event(page.editor,'keydown','Enter',13)
 assert.equal(page.save(),source)
 assert.equal(page.refused(),1)
})
test('plain paragraphs still merge',t=>{
 const source=plain('before')+GAP+plain('target'),page=open(t,source)
 select(page.editor,['before',3],['target',3]);EDITS.typing(page.editor)
 assert.equal(page.save(),plain('befxget'))
 assert.equal(page.refused(),0)
})

for(const name of ['anchored paragraph','plain HTML with an id','named paragraph'])
 for(const key of ['Backspace','Delete'])test(`a boundary ${key} preserves a ${name}`,t=>{
  const owned=OWNED[name]
  const source=plain('before')+GAP+owned('target'),page=open(t,source)
  const caret=key==='Backspace'?['target',0]:['before',6]
  select(page.editor,caret,caret)
  EDITS[key](page.editor)
  assert.equal(page.save(),source)
  assert.equal(page.refused(),1)
  assert.equal(page.editor.can().undo(),false)
 })

test('boundary Backspace preserves an empty paragraph used as an anchor',t=>{
 const source=plain('before')+GAP+OWNED['anchored paragraph'](''),page=open(t,source)
 const {editor}=page,{doc,tr}=editor.state
 editor.view.dispatch(tr.setSelection(TextSelection.create(doc,doc.firstChild.nodeSize+1)))
 EDITS.Backspace(editor)
 assert.equal(page.save(),source)
 assert.equal(page.refused(),1)
})

test('boundary Backspace joins into an anchored paragraph and history keeps its anchor',t=>{
 const anchored=OWNED['anchored paragraph']
 const source=anchored('before')+GAP+plain('target'),page=open(t,source)
 select(page.editor,['target',0],['target',0]);EDITS.Backspace(page.editor)
 assert.equal(page.refused(),0)
 const edited=anchored('beforetarget')
 assert.equal(page.save(),edited)
 history(page,source,edited)
})
