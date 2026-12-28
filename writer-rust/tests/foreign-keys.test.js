// 自訂外框（Custom HTML、freeform、外掛區塊）內外的基本按鍵：送出真正的 keydown，不直接呼叫指令。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})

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

/** Keys lead to expected, which reopens unchanged; undoing everything gives the source back. */
function check(t,source,[text,offset],keys,expected){
 const page=open(t,source)
 assert.equal(page.save(),source)
 page.caret(text,offset)
 page.press(...keys)
 assert.equal(page.save(),expected)
 assert.equal(page.refused(),0)
 assert.equal(open(t,expected).save(),expected)
 const {editor}=page
 while(editor.commands.undo());
 assert.equal(page.save(),source)
 while(editor.commands.redo());
 assert.equal(page.save(),expected)
}
function refuse(t,source,[text,offset],keys){
 const page=open(t,source)
 page.caret(text,offset)
 page.press(...keys)
 assert.equal(page.save(),source)
 assert.equal(page.refused(),1)
}

for(const [name,attrs] of [['html',''],['freeform',''],['acme/card',' {"anchor":"once","metadata":{"name":"A"}}']]){
 const wrap=body=>block(name,body,attrs)
 const lead=native('before')+GAP,tail=GAP+native('after')
 const P=text=>`<p id="once" class="c">${text}</p>`

 test(name+': Enter in the middle keeps the wrapper and the anchor on the first half',t=>
  check(t,lead+wrap(P('target'))+tail,['target',3],['Enter'],lead+wrap(P('tar'))+GAP+native('get','',' class="c"')+tail))
 test(name+': Enter at the end starts a paragraph outside the wrapper',t=>
  check(t,lead+wrap('<p>target</p>')+tail,['target',6],['Enter','x'],lead+wrap('<p>target</p>')+GAP+native('x')+tail))
 test(name+': Enter at the start leaves the wrapper with its text',t=>{
  const page=open(t,lead+wrap(P('target'))+tail)
  page.caret('target',0)
  page.press('Enter')
  const result=page.save()
  assert.ok(result.includes(wrap(P('target'))),result)
  assert.equal(count(result,'<!-- wp:'+name),1)
  assert.equal(count(result,'id="once"'),1)
  while(page.editor.commands.undo());
  assert.equal(page.save(),lead+wrap(P('target'))+tail)
 })
 test(name+': Enter then Backspace gives the source back',t=>{
  const source=lead+wrap(P('target'))+tail,page=open(t,source)
  page.caret('target',3)
  page.press('Enter','Backspace')
  assert.equal(page.save(),source)
 })
 for(const [key,text,offset] of [['Backspace','after',0],['Delete','target',6]])
  test(`${name}: ${key} joins the next paragraph into the wrapper`,t=>
   check(t,lead+wrap(P('target'))+tail,[text,offset],[key],lead+wrap(P('targetafter'))))
 for(const [key,text,offset] of [['Backspace','target',0],['Delete','before',6]])
  test(`${name}: ${key} joins the previous paragraph into the wrapper`,t=>
   check(t,native('zero')+GAP+lead+wrap(P('target'))+tail,[text,offset],[key],native('zero')+GAP+wrap(P('beforetarget'))+tail))

 test(name+': two Enters leave a list',t=>
  check(t,lead+wrap('<ul id="once"><li>one</li><li>target</li></ul>')+tail,['target',6],['Enter','Enter','x'],
   lead+wrap('<ul id="once"><li>one</li><li>target</li></ul>')+GAP+native('x')+tail))
 test(name+': two Enters leave a quote',t=>
  check(t,lead+wrap('<blockquote id="once"><p>target</p></blockquote>')+tail,['target',6],['Enter','Enter','x'],
   lead+wrap('<blockquote id="once"><p>target</p></blockquote>')+GAP+native('x')+tail))
 for(const [label,body] of [
  ['list','<ul id="once"><li>target</li><li>last</li></ul>'],
  ['quote','<blockquote id="once"><p>target</p><p>last</p></blockquote>']
 ])test(`${name}: leaving a ${label} in the middle keeps one wrapper and one anchor`,t=>{
  const source=lead+wrap(body)+tail,page=open(t,source)
  page.caret('target',6)
  page.press('Enter','Enter',...(label==='quote'?['Enter']:[]),'x')
  const result=page.save()
  assert.equal(page.refused(),0)
  assert.equal(count(result,'<!-- wp:'+name),1)
  assert.equal(count(result,'id="once"'),1)
  assert.ok(result.includes(wrap(body.replace(/<(li|p)>last<\/\1>/,''))),result)
  assert.ok(result.includes('last')&&result.includes(native('x')),result)
  assert.equal(open(t,result).save(),result)
  while(page.editor.commands.undo());
  assert.equal(page.save(),source)
 })
}

test('two wrappers are never joined, and the editor says so',t=>{
 const source=block('acme/card','<p>target</p>',' {"id":1}')+GAP+block('html','<p>second</p>')
 refuse(t,source,['second',0],['Backspace'])
 refuse(t,source,['target',6],['Delete'])
})
test('a neighbour with its own anchor or name is not swallowed',t=>{
 for(const next of [native('second',' {"anchor":"b"}',' id="b"'),native('second',' {"metadata":{"name":"B"}}')])
  refuse(t,block('html','<p>target</p>')+GAP+next,['second',0],['Backspace'])
})
test('taking a filled item out of a wrapped list is still refused, with a notice',t=>{
 const source=block('html','<ul><li>one</li><li>target</li><li>last</li></ul>')
 for(const text of ['one','target'])refuse(t,source,[text,0],['Backspace'])
})
test('Enter over a selection across the wrapper edge keeps both identities',t=>{
 for(const [source,from,to,expected] of [
  [native('before')+GAP+block('html','<p id="once">target</p>'),['before',3],['target',3],native('bef')+GAP+block('html','<p id="once">get</p>')],
  [block('html','<p id="once">target</p>')+GAP+native('after'),['target',3],['after',2],block('html','<p id="once">tar</p>')+GAP+native('ter')]
 ]){
  const page=open(t,source)
  page.caret(...to);const end=page.editor.state.selection.from
  page.caret(...from)
  page.editor.commands.setTextSelection({from:page.editor.state.selection.from,to:end})
  page.press('Enter')
  assert.equal(page.save(),expected)
  assert.equal(page.refused(),0)
 }
})
