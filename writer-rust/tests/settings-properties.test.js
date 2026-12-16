import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{
 pretendToBeVisual:true,url:'http://localhost/'
})
for(const name of ['window','document','navigator','HTMLElement','Element','Node','DOMParser','MutationObserver',
 'Event','MouseEvent','getComputedStyle','localStorage','requestAnimationFrame','cancelAnimationFrame']){
 Object.defineProperty(globalThis,name,{value:dom.window[name],configurable:true})
}
globalThis.IS_REACT_ACT_ENVIRONMENT=true
const channels=[]
const NativeChannel=globalThis.MessageChannel
globalThis.MessageChannel=class extends NativeChannel{
 constructor(){super();channels.push(this)}
}
const calls=[]
window.__TAURI_INTERNALS__={invoke:async(name,args)=>{
 calls.push([name,args])
 if(name==='attachment_folder')return 'test-attachments'
 if(name==='accounts')return []
 if(name==='settings_file')return null
 throw new Error('Unexpected test command '+name)
}}

const dir=mkdtempSync(join(tmpdir(),'olw-settings-properties-'))
test.after(()=>{
 rmSync(dir,{recursive:true,force:true})
 for(const c of channels){c.port1.close();c.port2.close()}
 dom.window.close()
})
const output=join(dir,'bundle.mjs')
await build({
 stdin:{contents:`
 export {Preferences} from './Preferences.jsx'
 export {Properties} from './Properties.jsx'
 export {fidelityExtensions} from './fidelity.js'
 export {visualExtensions} from './toolbar.js'
 export {tableExtensions} from './article-tools.js'
 export {preferencesKey} from './preferences.js'
 export {Editor} from '@tiptap/core'
 export {default as StarterKit} from '@tiptap/starter-kit'
 export {default as Image} from '@tiptap/extension-image'
 export {createElement,act} from 'react'
 export {createRoot} from 'react-dom/client'
 `,resolveDir:fileURLToPath(new URL('../',import.meta.url)),loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:output,loader:{'.css':'empty','.md':'text'},
 define:{'process.env.NODE_ENV':'"development"'}
})
const M=await import(pathToFileURL(output))
const host=document.querySelector('#root')
const valueSetter=(el,value)=>Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
async function setValue(el,value){
 await M.act(()=>{
  valueSetter(el,value)
  el.dispatchEvent(new Event(el.tagName==='INPUT'?'input':'change',{bubbles:true}))
 })
}
const title=()=>host.querySelector('h2')?.textContent

test('settings search matches either language and retains unsaved values between pages',async()=>{
 const root=M.createRoot(host)
 localStorage.setItem('lang','en')
 localStorage.setItem(M.preferencesKey,JSON.stringify({delay:3000,quality:87}))
 try{
  await M.act(()=>root.render(M.createElement(M.Preferences)))
  const search=host.querySelector('input[type=search]')
  assert.equal(title(),'Pictures')
  assert.equal(host.querySelectorAll('nav [role=group]').length,5)
  await setValue(search,'更新紀錄')
  assert.equal(title(),'About')
  const filter=host.querySelector('.release-notes input')
  await setValue(filter,'α43')
  assert.equal(host.querySelectorAll('.release-notes details').length,1)
  assert.match(host.querySelector('.release-notes details').textContent,/recovery wizard/)
  await setValue(search,'原始碼自動換行')
  assert.equal(title(),'HTML source')
  const wrap=host.querySelector('.pref-page input[type=checkbox]')
  const original=wrap.checked
  await M.act(()=>wrap.click())
  await setValue(search,'ＡＵＴＯＳＡＶＥ seconds')
  assert.equal(title(),'Save & backup')
  assert.equal(host.querySelector('.pref-page input').value,'3000')
  await setValue(search,'source')
  assert.equal(host.querySelector('.pref-page input[type=checkbox]').checked,!original)
  await setValue(search,'missing-match')
  assert.match(host.querySelector('[role=status]').textContent,/No settings/)
  await M.act(()=>[...host.querySelectorAll('.pref-foot button')].find(b=>b.textContent==='Apply').click())
  const saved=JSON.parse(localStorage.getItem(M.preferencesKey))
  assert.equal(saved.wrap,!original)
  assert.equal(saved.quality,87)
  assert.equal(saved.delay,3000)
  assert.ok(calls.some(([name])=>name==='settings_file'))
 }finally{await M.act(()=>root.unmount());localStorage.clear()}
})

test('properties follows the selection and updates persisted paragraph and picture styles',async()=>{
 const editor=new M.Editor({
  element:document.createElement('div'),
  extensions:[M.StarterKit,M.Image,...M.visualExtensions,...M.tableExtensions,...M.fidelityExtensions()],
  content:'<p style="color: red">First</p><img src="attachments/test.png" style="width: 150px; border: 1px solid"><p>Last</p>'
 })
 const root=M.createRoot(host)
 const edited=[]
 let closed=false
 try{
  await M.act(()=>root.render(M.createElement(M.Properties,{
   editor,t:(_,e)=>e,close:()=>{closed=true},editImage:img=>edited.push(img)
  })))
  const paragraphSelects=host.querySelectorAll('select')
  assert.equal(paragraphSelects.length,2)
  await setValue(paragraphSelects[0],'justify')
  await setValue(paragraphSelects[1],'1.5')
  assert.match(editor.getHTML(),/<p style="[^"]*color: red[^"]*line-height: 1.5/)
  assert.match(editor.getHTML(),/text-align: justify/)
  const pos=editor.state.doc.firstChild.nodeSize
  await M.act(()=>editor.commands.setNodeSelection(pos))
  assert.equal(host.querySelector('h3').textContent,'Picture')
  await setValue(host.querySelector('select'),'right')
  assert.match(editor.state.doc.nodeAt(pos).attrs.style,/float: none/)
  await M.act(()=>host.querySelector('input[type=checkbox]').click())
  assert.match(editor.state.doc.nodeAt(pos).attrs.style,/float: right/)
  await setValue(host.querySelector('select'),'center')
  assert.equal(host.querySelector('input[type=checkbox]').checked,false)
  const style=editor.state.doc.nodeAt(pos).attrs.style
  assert.match(style,/width: 150px; border: 1px solid/)
  assert.match(style,/margin-left: auto; margin-right: auto/)
  await M.act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Edit picture…').click())
  assert.equal(edited[0].pos,pos)
  assert.equal(edited[0].src,'attachments/test.png')
  await M.act(()=>editor.chain().setTextSelection(pos+2).insertTable({rows:2,cols:2}).run())
  assert.ok(host.querySelector('.properties-panel .tt-bar'))
  await M.act(()=>host.querySelector('.properties-heading button').click())
  assert.equal(closed,true)
 }finally{await M.act(()=>root.unmount());editor.destroy()}
})
