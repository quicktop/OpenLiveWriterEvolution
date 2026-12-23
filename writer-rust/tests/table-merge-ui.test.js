// 跨 thead/tbody/tfoot 的合併：工具列、功能區、鍵盤快顯選單與指令一致停用，並顯示原因；全部為合成資料。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {fileURLToPath} from 'node:url'

const dom=new JSDOM('<!doctype html>',{url:'http://localhost/',pretendToBeVisual:true})
for(const key of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','DOMParser','localStorage','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:dom.window[key]})
dom.window.scrollBy=()=>{}
document.elementFromPoint=()=>null
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.Range.prototype.getBoundingClientRect=()=>({top:0,left:0,right:0,bottom:0,width:0,height:0})
dom.window.HTMLElement.prototype.getClientRects=()=>[{}]
const channels=[],NativeChannel=globalThis.MessageChannel
globalThis.MessageChannel=class{constructor(){const channel=new NativeChannel();channels.push(channel);return channel}}
globalThis.IS_REACT_ACT_ENVIRONMENT=true

const {outputFiles:[bundle]}=await build({
 stdin:{contents:`
 export {tableExtensions} from './article-tools.js'
 export {tableAdvancedExtensions} from './table-advanced.js'
 export {prepareTable,legacyTableExtensions} from './legacy-tables.js'
 export {fidelityExtensions,starterKitOptions,prepare,serialize} from './fidelity.js'
 export {Ribbon} from './Ribbon.jsx'
 export {EditorToolbar} from './EditorToolbar.jsx'
 export {EditorContext} from './EditorContext.jsx'
 export {undoDepth} from '@tiptap/pm/history'
 export {visualExtensions} from './toolbar.js'
 export {Editor} from '@tiptap/core'
 export {default as StarterKit} from '@tiptap/starter-kit'
 export {default as Image} from '@tiptap/extension-image'
 export {createElement,act} from 'react'
 export {createRoot} from 'react-dom/client'
 `,resolveDir:fileURLToPath(new URL('..',import.meta.url))},
 write:false,bundle:true,platform:'browser',format:'esm',jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'}
})
const M=await import('data:text/javascript;base64,'+Buffer.from(bundle.contents).toString('base64'))
test.after(()=>{dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const source='<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>a1</td><td>a2</td></tr><tr><td>b1</td><td>b2</td></tr></tbody><tbody><tr><td>c1</td><td>c2</td></tr></tbody><tfoot><tr><td>F1</td><td>F2</td></tr></tfoot></table><p>後</p>'
const crossing=[['H1','a1'],['a2','H1'],['b1','c1'],['c1','F2'],['H1','F2']]
function open(t){
 const extensions=[M.StarterKit.configure(M.starterKitOptions),M.Image,...M.visualExtensions,...M.tableExtensions,...M.tableAdvancedExtensions,...M.legacyTableExtensions,...M.fidelityExtensions((zh,en)=>en)]
 const session=M.prepare(source,extensions,{prepareTable:M.prepareTable})
 const host=document.createElement('div')
 document.body.append(host)
 const editor=new M.Editor({element:host,extensions,content:session.content})
 editor.view.coordsAtPos=()=>({left:10,right:10,top:10,bottom:20})
 t.after(()=>{if(!editor.isDestroyed)editor.destroy();host.remove()})
 return {editor,save:()=>M.serialize(session,editor.state.doc)}
}
function select(editor,a,b){
 const pos=text=>{let at;editor.state.doc.descendants((n,p)=>{if(n.isText&&n.text===text)at=p-2});return at}
 editor.commands.setCellSelection({anchorCell:pos(a),headCell:pos(b)})
}
async function mount(t,component,props){
 const host=document.createElement('div')
 document.body.append(host)
 const root=M.createRoot(host)
 await M.act(async()=>root.render(M.createElement(component,{t:(zh,en)=>en,...props})))
 t.after(async()=>{await M.act(async()=>root.unmount());host.remove()})
 return host
}
const act=f=>M.act(async()=>{f()})

test('指令、can() 與鏈式預檢：跨區段一律為否且文件不變，同區段可合併',t=>{
 const {editor,save}=open(t),steps=M.undoDepth(editor.state)
 for(const [a,b] of crossing){
  select(editor,a,b)
  for(const command of ['mergeCells','mergeOrSplit']){
   assert.equal(editor.can()[command](),false,a+b)
   assert.equal(editor.can().chain()[command]().run(),false)
   assert.equal(editor.commands[command](),false)
  }
  assert.equal(save(),source)
  assert.equal(M.undoDepth(editor.state),steps)
 }
 for(const [a,b] of [['H1','H2'],['a1','b1'],['c1','c2'],['F1','F2']]){
  select(editor,a,b)
  assert.equal(editor.can().mergeCells(),true)
  assert.equal(editor.commands.mergeCells(),true)
  assert.notEqual(save(),source)
  editor.commands.undo()
  assert.equal(save(),source)
 }
})

test('完整工具列與功能區的合併按鈕隨選取範圍停用與啟用',async t=>{
 for(const [component,props,find] of [
  [M.EditorToolbar,{compact:false},h=>h.querySelector('.etb-ctx button[aria-label^="Merge"]')],
  [M.Ribbon,{mode:0},h=>[...h.querySelectorAll('button')].find(b=>/^Merge/.test(b.getAttribute('aria-label')||b.textContent))]
 ]){
  const {editor,save}=open(t)
  await act(()=>select(editor,'a1','b1'))
  const host=await mount(t,component,{editor,...props})
  await act(()=>{const tab=[...host.querySelectorAll('[role=tab]')].find(b=>/^Table Layout/.test(b.textContent));tab?.click()})
  const off=b=>b.disabled||b.getAttribute('aria-disabled')==='true'
  assert.ok(find(host),'找得到合併按鈕')
  assert.equal(off(find(host)),false)
  for(const [a,b] of crossing){
   await act(()=>select(editor,a,b))
   assert.equal(off(find(host)),true,a+b)
   await act(()=>find(host).click())
   assert.equal(save(),source)
  }
  await act(()=>select(editor,'a1','b1'))
  assert.equal(off(find(host)),false)
  await act(()=>find(host).click())
  assert.match(save(),/<td rowspan="2">/)
 }
})

test('Shift+F10 與選單鍵開啟的選單同樣停用合併，方向鍵不會停在該項',async t=>{
 const {editor,save}=open(t)
 await mount(t,M.EditorContext,{editor})
 const menu=async init=>{
  await act(()=>editor.view.dom.dispatchEvent(new window.KeyboardEvent('keydown',{bubbles:true,cancelable:true,...init})))
  return document.querySelector('.olw-editor-context')
 }
 for(const init of [{key:'F10',shiftKey:true},{key:'ContextMenu'}]){
  await act(()=>select(editor,'H1','a1'))
  const box=await menu(init)
  assert.equal(box.querySelector('[data-action=merge]').disabled,true)
  for(let i=0;i<40;i++){
   await act(()=>document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true})))
   assert.notEqual(document.activeElement.dataset.action,'merge')
  }
  await act(()=>document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
  assert.equal(save(),source)
 }
 await act(()=>select(editor,'a1','b1'))
 assert.equal((await menu({key:'F10',shiftKey:true})).querySelector('[data-action=merge]').disabled,false)
})

test('跨區段選取時以 role=status 說明原因，離開或銷毀後清除，並依語言顯示',t=>{
 const {editor}=open(t)
 const hint=()=>document.querySelector('.olw-table-hint')
 assert.equal(hint().getAttribute('role'),'status')
 assert.equal(hint().textContent,'')
 select(editor,'H1','a1')
 assert.match(hint().textContent,/無法合併/)
 assert.ok(hint().classList.contains('is-visible'))
 select(editor,'a1','b1')
 assert.equal(hint().textContent,'')
 assert.ok(!hint().classList.contains('is-visible'))
 localStorage.setItem('lang','en')
 t.after(()=>localStorage.removeItem('lang'))
 select(editor,'b1','c1')
 assert.match(hint().textContent,/cannot be merged/)
 editor.destroy()
 assert.equal(hint(),null)
})
