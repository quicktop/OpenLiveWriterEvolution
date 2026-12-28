// A damaged original (proven by the store) versus a temporary read failure. Synthetic data only:
// invoke is stubbed, no Tauri, no network. 原圖永久損壞與暫時性錯誤的提示及後續操作。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {hybridOriginals,memoryBackend,originalStore,originalError,ORIGINAL_UNAVAILABLE,ORIGINAL_DAMAGED,LIBRARY_DAMAGED} from '../picture-tools.js'

const dom=new JSDOM('<!doctype html>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','localStorage','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
const ctx2d=()=>new Proxy({},{get(t,k){return k in t?t[k]:()=>{}},set(t,k,v){t[k]=v;return true}})
W.HTMLCanvasElement.prototype.getContext=function(){return this._ctx||(this._ctx=ctx2d())}
W.HTMLCanvasElement.prototype.toDataURL=()=>'data:image/png;base64,TUFTSw=='
W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
W.HTMLDialogElement.prototype.close=function(){this.open=false}
g.Image=class{set src(v){this._src=v;setTimeout(()=>{this.width=1600;this.height=1200;this.onload?.()},0)}get src(){return this._src}}
let handler
const calls=[]
g.__invoke=async(cmd,args)=>{calls.push([cmd,args]);return handler(cmd,args)}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-picture-damaged-'))
await build({
 stdin:{contents:`export {Picture} from './Picture.jsx'
export {PictureBatch} from './PictureBatch.jsx'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-stub',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri',namespace:'stub'}))
  b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const invoke=(...a)=>globalThis.__invoke(...a)',loader:'js'}))
 }}]
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const FIRST='data:image/png;base64,QQ==',EDIT='data:image/png;base64,Qg==',OUT='data:image/webp;base64,Qw=='
const en=(_,e)=>e,zh=z=>z
const tick=()=>new Promise(r=>setTimeout(r,10))
const kept=()=>calls.filter(c=>c[0]==='keep_original').map(c=>c[1])
/** Backend double: reading EDIT fails with `error()`, everything else has no original. */
const backend=error=>{calls.length=0;localStorage.clear();handler=async(cmd,args)=>{
 if(cmd==='get_original'){const e=args.src===EDIT&&error();if(e)throw e;return null}
 return cmd==='process_picture'?OUT:cmd==='keep_original'?true:null
}}
async function mount(el){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 await M.act(async()=>{r.render(el)});await M.act(tick)
 return {host,unmount:async()=>{await M.act(()=>r.unmount());host.remove()}}
}
const picture=(props={})=>mount(M.React.createElement(M.Picture,{t:en,target:{src:EDIT,alt:''},close(){},apply(){},...props}))
const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(text))
const click=async b=>{await M.act(async()=>{b.click()});await M.act(tick)}
async function confirming(answer,fn){
 const asked=[],previous=window.confirm
 window.confirm=m=>{asked.push(m);return answer}
 try{await fn()}finally{window.confirm=previous}
 return asked
}
const setWidth=(host,v)=>M.act(async()=>{
 const el=host.querySelector('input[type=number][max="8192"]')
 Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set.call(el,v)
 el.dispatchEvent(new W.Event('input',{bubbles:true}))
})

function store(error,local=originalStore(memoryBackend())){
 const writes=[]
 return {writes,local,store:hybridOriginals(async(cmd,args)=>{
  if(cmd==='get_original'){if(args.src===EDIT)throw error;return null}
  writes.push(args);return true
 },local)}
}

test('only the exact backend codes count as damage',async()=>{
 for(const [error,code] of [[ORIGINAL_DAMAGED,ORIGINAL_DAMAGED],[new Error(ORIGINAL_DAMAGED),ORIGINAL_DAMAGED],[LIBRARY_DAMAGED,LIBRARY_DAMAGED],
  ['disk',ORIGINAL_UNAVAILABLE],['database is locked',ORIGINAL_UNAVAILABLE],['not damaged-original yet',ORIGINAL_UNAVAILABLE]]){
  const s=store(error)
  await assert.rejects(s.store.find(EDIT),e=>e.message===code&&e.cause===error)
  await assert.rejects(s.store.remember(OUT,EDIT),{message:code})
  assert.deepEqual(s.writes,[])
 }
 assert.equal(originalError(new Error('decode')),'')
})

test('accepting damage never hides a temporary or database failure',async()=>{
 for(const error of ['disk','database is locked',LIBRARY_DAMAGED]){
  const s=store(error)
  await assert.rejects(s.store.remember(OUT,EDIT,undefined,{acceptDamaged:true}))
  assert.deepEqual(s.writes,[])
 }
})

test('accepted damage keeps the current picture, or an earlier local copy when there is one',async()=>{
 const s=store(ORIGINAL_DAMAGED)
 await s.store.remember(OUT,EDIT,undefined,{acceptDamaged:true})
 assert.deepEqual(s.writes,[{src:OUT,original:EDIT}])
 const c=store(ORIGINAL_DAMAGED)
 await c.local.remember(EDIT,FIRST)
 await assert.rejects(c.store.find(EDIT),{message:ORIGINAL_DAMAGED})
 await c.store.remember(OUT,EDIT,undefined,{acceptDamaged:true})
 assert.deepEqual(c.writes,[{src:OUT,original:FIRST}])
})

test('a damaged original is explained and continues only after confirmation',async()=>{
 backend(()=>ORIGINAL_DAMAGED)
 const applied=[]
 const {host,unmount}=await picture({apply:a=>{applied.push(a)}})
 assert.match(host.textContent,/original is damaged and retrying will not fix it/)
 assert.doesNotMatch(host.textContent,/Try again shortly/)
 assert.ok(button(host,'Apply to post').disabled)
 const declined=await confirming(false,()=>click(button(host,'Continue with current picture')))
 assert.equal(declined.length,1)
 assert.match(declined[0],/not deleted or overwritten/)
 assert.ok(button(host,'Apply to post').disabled)
 await confirming(true,()=>click(button(host,'Continue with current picture')))
 assert.doesNotMatch(host.textContent,/is damaged/)
 assert.equal(button(host,'Continue with current picture'),undefined)
 assert.deepEqual(kept(),[])
 await setWidth(host,'800')
 await click(button(host,'Apply to post'))
 assert.equal(applied.length,1)
 assert.equal(applied[0].src,OUT)
 assert.deepEqual(kept(),[{src:OUT,original:EDIT}])
 await unmount()
 // The confirmation belongs to that dialog only.
 const again=await picture()
 assert.match(again.host.textContent,/original is damaged/)
 await again.unmount()
})

test('damage found while applying keeps the edits and applies after confirmation',async()=>{
 let damaged=false
 backend(()=>damaged&&ORIGINAL_DAMAGED)
 const applied=[]
 const {host,unmount}=await picture({apply:a=>{applied.push(a)}})
 await setWidth(host,'800')
 damaged=true
 await click(button(host,'Apply to post'))
 assert.deepEqual([applied,kept()],[[],[]])
 await confirming(true,()=>click(button(host,'Continue with current picture')))
 assert.equal(host.querySelector('input[type=number][max="8192"]').value,'800')
 await click(button(host,'Apply to post'))
 assert.equal(applied.length,1)
 await unmount()
})

test('temporary and database failures offer no way past the original',async()=>{
 for(const [error,text] of [['database is locked',/Try again shortly/],[LIBRARY_DAMAGED,/Backups and restore/]]){
  backend(()=>error)
  const {host,unmount}=await picture()
  assert.match(host.textContent,text)
  assert.equal(button(host,'Continue with current picture'),undefined)
  assert.ok(button(host,'Apply to post').disabled)
  await unmount()
 }
 backend(()=>ORIGINAL_DAMAGED)
 const {host,unmount}=await picture({t:zh})
 assert.match(host.textContent,/原圖資料已損壞，重試無法修復/)
 assert.doesNotMatch(host.textContent,/稍後再試/)
 assert.ok(button(host,'以目前圖片繼續'))
 await unmount()
})

test('PictureBatch explains a damaged original and inserts nothing',async()=>{
 backend(()=>ORIGINAL_DAMAGED)
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert(){assert.fail('must not insert')}}))
 const input=host.querySelector('input[type=file]')
 Object.defineProperty(input,'files',{configurable:true,value:[new W.File([Buffer.from('B')],'a.png',{type:'image/png'})]})
 const Reader=g.FileReader;g.FileReader=W.FileReader
 try{
  await M.act(async()=>{input.dispatchEvent(new W.Event('change',{bubbles:true}))})
  for(let i=0;i<20&&!host.querySelector('.batch-list li');i++)await M.act(tick)
 }finally{g.FileReader=Reader}
 await click(host.querySelector('button.primary'))
 assert.match(host.querySelector('.batch-error')?.textContent||'',/is damaged and retrying will not fix it/)
 assert.deepEqual(kept(),[])
 await unmount()
})
