// Settings > Data location in jsdom with a fake Tauri IPC. Layout and colors: storage-layout-smoke.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {JSDOM} from 'jsdom'
import {fakeIpc,scenarios} from './fixtures/storage-ipc.mjs'

const dom=new JSDOM('<!doctype html><main></main>',{url:'https://localhost/'})
const {window}=dom
for(const k of ['window','document','navigator','Node','HTMLElement','Element','Event','localStorage','addEventListener'])
 Object.defineProperty(globalThis,k,{value:k==='addEventListener'?window[k].bind(window):window[k],configurable:true,writable:true})
globalThis.IS_REACT_ACT_ENVIRONMENT=true

const {outputFiles}=await build({
 stdin:{contents:`export {Storage} from './Storage.jsx'
  export {StorageStatus} from './StorageStatus.jsx'
  export {createElement, act} from 'react'
  export {createRoot} from 'react-dom/client'`,resolveDir:fileURLToPath(new URL('../',import.meta.url))},
 bundle:true,write:false,format:'esm',loader:{'.css':'empty'},
 plugins:[{name:'external',setup(b){b.onResolve({filter:/^(react|react-dom\/client)$/},a=>({path:import.meta.resolve(a.path),external:true}))}}],
})
const {Storage,StorageStatus,createElement,act,createRoot}=await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)

const t=(_,en)=>en
const button=label=>[...document.querySelectorAll('button')].find(b=>b.textContent===label)
const click=async el=>{el.focus();await act(async()=>{el.click();await new Promise(r=>setTimeout(r,0))})}
async function mount(scenario,Component=Storage){
 fakeIpc(scenarios[scenario],'en','light','preferences')
 const root=createRoot(document.querySelector('main'))
 await act(async()=>{root.render(createElement(Component,{t,reload(){}}));await new Promise(r=>setTimeout(r,0))})
 return root
}
const modes=()=>[...document.querySelectorAll('[name=storage-mode] option')].map(o=>o.value)
const unmount=root=>act(async()=>root.unmount())

test('offline storage only offers what the backend accepts',async()=>{
 for(const scenario of ['missing','swapped']){
  const root=await mount(scenario)
  assert.deepEqual(modes(),['default'],scenario)
  assert.equal(document.querySelector('input[type=checkbox]'),null,'no copy option')
  await click(button('Schedule switch…'))
  await click(button('Confirm switch'))
  assert.match(document.body.textContent,/Switch scheduled/)
  await unmount(root)
 }
 const root=await mount('readonly')
 assert.equal(button('Schedule switch…'),undefined)
 assert.match(document.body.textContent,/not writable/)
 await unmount(root)
})

test('keyboard focus follows each step and the targets are listed before confirming',async()=>{
 const root=await mount('custom')
 assert.deepEqual(modes(),['custom','portable','default'])
 await click(button('Schedule switch…'))
 assert.equal(document.activeElement,button('Back'))
 const listed=[...document.querySelectorAll('.storage-targets dd')].map(x=>x.textContent)
 assert.deepEqual(listed,Object.values(scenarios.custom.info.paths))
 await act(async()=>{document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}))})
 assert.equal(document.activeElement,button('Schedule switch…'))
 await click(button('Schedule switch…'))
 await click(button('Confirm switch'))
 assert.equal(document.activeElement,button('Cancel switch'))
 await click(button('Cancel switch'))
 assert.equal(document.activeElement,button('Schedule switch…'))
 await unmount(root)
})

test('a refused switch and a failed load stay actionable',async()=>{
 let root=await mount('rejected')
 await click(button('Schedule switch…'))
 await click(button('Confirm switch'))
 assert.match(document.querySelector('.storage-status').textContent,/Choose empty folders/)
 assert.ok(button('Confirm switch'))
 await unmount(root)
 root=await mount('failed')
 assert.ok(button('Retry'))
 await unmount(root)
})

test('the trust question keeps keyboard focus',async()=>{
 const root=await mount('swapped',StorageStatus)
 await click(button('Trust this location…'))
 assert.equal(document.activeElement,button('Cancel'))
 await click(button('Cancel'))
 assert.equal(document.activeElement,button('Trust this location…'))
 await unmount(root)
})
