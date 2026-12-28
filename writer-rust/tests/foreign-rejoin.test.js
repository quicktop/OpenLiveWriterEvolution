// 自訂外框段落被水平線分成兩半後，刪掉水平線可以再合併；不同的外框仍然不能合併。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})

const {closeHistory}=await import('@tiptap/pm/history')
const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {visualExtensions}=await import('../toolbar.js')
const {tableExtensions}=await import('../article-tools.js')
const {tableAdvancedExtensions}=await import('../table-advanced.js')
const {layoutExtensions}=await import('../layout-blocks.js')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {prepareTable,legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions((zh,en)=>en)]

const codes={Enter:13,Backspace:8,Delete:46}
function open(t,html){
 const session=prepare(html,extensions,{prepareTable})
 const editor=new Editor({extensions,content:session.content})
 t.after(()=>editor.destroy())
 let refused=0
 editor.on('olwProtected',()=>refused++)
 const save=()=>serialize(session,editor.state.doc)
 const caret=(text,offset)=>{
  let at=null
  editor.state.doc.descendants((n,p)=>{if(at===null&&n.isText&&n.text.includes(text))at=p+n.text.indexOf(text)})
  assert.ok(at!==null,text)
  editor.commands.setTextSelection(at+offset)
 }
 // One character stands for typing; the names above are keys.
 const press=(...keys)=>{
  for(const key of keys){
   if(!codes[key]){editor.view.dispatch(editor.state.tr.insertText(key));continue}
   const event=new dom.window.KeyboardEvent('keydown',{key,keyCode:codes[key],bubbles:true,cancelable:true})
   editor.view.dom.dispatchEvent(event)
  }
 }
 return {editor,save,caret,press,refused:()=>refused}
}
const count=(text,part)=>text.split(part).length-1
const block=(name,body,attrs='')=>`<!-- wp:${name}${attrs} -->${body}<!-- /wp:${name} -->`
const native=(text,attrs='',tag='')=>`<!-- wp:paragraph${attrs} -->\n<p${tag}>${text}</p>\n<!-- /wp:paragraph -->`
const GAP='\n\n'


const P=text=>`<p id="once" class="c">${text}</p>`
const lead=native('before')+GAP,tail=GAP+native('after')
const rules=page=>{let n=0;page.editor.state.doc.descendants(node=>{if(node.type.name==='horizontalRule')n++});return n}
function insertRule(page,text,offset){
 page.caret(text,offset)
 assert.ok(page.editor.commands.setHorizontalRule())
}
/** Backspace at the start of a block until the rule above it is gone. */
function removeRule(page,text){
 const before=rules(page)
 page.caret(text,0)
 page.press('Backspace')
 if(rules(page)===before)page.press('Backspace')
 assert.equal(rules(page),before-1)
}
function undoRedo(page,source,result){
 while(page.editor.commands.undo());
 assert.equal(page.save(),source)
 while(page.editor.commands.redo());
 assert.equal(page.save(),result)
}

for(const [name,attrs] of [['html',''],['freeform',''],['acme/card',' {"anchor":"once","metadata":{"name":"A"}}']]){
 const wrap=body=>block(name,body,attrs)
 const source=lead+wrap(P('target'))+tail

 for(const [key,text,offset] of [['Backspace','get',0],['Delete','tar',3]])
  test(`${name}: ${key} joins the halves again after the rule is deleted`,t=>{
   const page=open(t,source)
   insertRule(page,'target',3)
   const split=page.save()
   for(const part of ['<!-- wp:'+name,'id="once"'])assert.equal(count(split,part),1,split)
   assert.equal(open(t,split).save(),split)
   removeRule(page,'get')
   page.caret(text,offset)
   page.press(key)
   assert.equal(page.refused(),0)
   assert.equal(page.save(),source)
   undoRedo(page,source,source)
   // The joined block is still the wrapped one.
   page.caret('target',6)
   page.press('x')
   const edited=lead+wrap(P('targetx'))+tail
   assert.equal(page.save(),edited)
   assert.equal(open(t,edited).save(),edited)
   undoRedo(page,source,edited)
  })
 test(name+': each undo and redo step around the join keeps one wrapper and one anchor',t=>{
  const page=open(t,source),{editor}=page
  const states=[page.save()]
  const record=()=>states.push(page.save())
  // closeHistory keeps the three edits apart, as a pause between them does.
  const apart=()=>editor.view.dispatch(closeHistory(editor.state.tr))
  insertRule(page,'target',3);record();apart()
  removeRule(page,'get');record();apart()
  page.caret('get',0);page.press('Backspace');record()
  assert.equal(states.at(-1),source)
  for(const state of states)for(const part of ['<!-- wp:'+name,'id="once"'])assert.equal(count(state,part),1,state)
  for(const expected of states.slice(0,-1).reverse()){assert.ok(editor.commands.undo());assert.equal(page.save(),expected)}
  assert.equal(editor.commands.undo(),false)
  for(const expected of states.slice(1)){assert.ok(editor.commands.redo());assert.equal(page.save(),expected)}
 })
 test(name+': the halves can be joined after saving and reopening',t=>{
  const first=open(t,source)
  insertRule(first,'target',3)
  const split=first.save(),page=open(t,split)
  removeRule(page,'get')
  page.caret('get',0)
  page.press('Backspace')
  assert.equal(page.refused(),0)
  assert.equal(page.save(),source)
  undoRedo(page,split,source)
 })
 test(name+': three parts join in any order',t=>{
  for(const order of [['rg','et'],['et','rg']]){
   const page=open(t,source)
   insertRule(page,'target',4)
   insertRule(page,'targ',2)
   for(const text of order){
    removeRule(page,text)
    page.caret(text,0)
    page.press('Backspace')
   }
   assert.equal(page.refused(),0)
   assert.equal(page.save(),source)
   undoRedo(page,source,source)
  }
 })
}

test('a different wrapper is refused, also when its delimiter is the same',t=>{
 for(const [one,two] of [
  [block('acme/card',P('target'),' {"id":1}'),block('html','<p>second</p>')],
  [block('html','<p>target</p>'),block('html','<p>second</p>')]
 ]){
  const page=open(t,one+GAP+two)
  insertRule(page,'target',3)
  const before=page.save()
  page.caret('second',0)
  page.press('Backspace')
  assert.equal(page.refused(),1)
  page.caret('get',3)
  page.press('Delete')
  assert.equal(page.refused(),2)
  assert.equal(page.save(),before)
 }
})
for(const paragraph of [P('target'),'<p>target</p>'])
test('a half with its own anchor cannot be joined into '+paragraph,t=>{
 const page=open(t,block('html',paragraph))
 insertRule(page,'target',3)
 removeRule(page,'get')
 page.caret('get',0)
 assert.ok(page.editor.commands.updateAttributes('paragraph',{id:'other'}))
 const before=page.save()
 page.press('Backspace')
 assert.equal(page.refused(),1)
 assert.equal(page.save(),before)
})
