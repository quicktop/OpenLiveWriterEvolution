// Picture dialog while the image, the original lookup or the saved recipe is still loading.
// No Tauri, no network: invoke is stubbed, and every image decodes only when the test says so.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {normalizePreset,pictureRecipe} from '../picture-tools.js'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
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

let images=[],calls=[]
g.Image=class{set src(v){this._src=v;images.push(this)}get src(){return this._src}}
g.__invoke=async(cmd,args)=>{
 calls.push([cmd,args])
 return cmd==='process_picture'?'data:image/webp;base64,T1VU':null
}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-picture-load-'))
await build({
 stdin:{contents:`export {Picture,originalStore} from './Picture.jsx'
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

const A='data:image/png;base64,QUFB',B='data:image/png;base64,QkJC',EDITED='data:image/webp;base64,RURJVA=='
const en=(_,e)=>e
const tick=()=>new Promise(r=>setTimeout(r,5))
async function open(target,props={}){
 images=[];calls=[];localStorage.clear()
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 const show=async target=>{await M.act(async()=>{r.render(M.React.createElement(M.Picture,{t:en,close(){},apply(){},...props,target}))});await M.act(tick)}
 await show(target)
 return {host,show,close:async()=>{await M.act(()=>r.unmount());host.remove()}}
}
/** Wait for a decode request, then finish it with the given size (or fail it). */
async function decode(src,size){
 for(let i=0;i<100&&!images.some(x=>x.src===src);i++)await M.act(tick)
 const list=images.filter(x=>x.src===src)
 assert.ok(list.length,'image was requested')
 images=images.filter(x=>x.src!==src)
 await M.act(async()=>{for(const i of list)if(size){[i.width,i.height]=size;i.onload()}else i.onerror()})
 await M.act(tick)
}
const field=(host,text)=>[...host.querySelectorAll('label')].find(l=>l.textContent.startsWith(text)).querySelector('input,select')
const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(text))
const type=(input,value)=>M.act(async()=>{
 Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set.call(input,value)
 input.dispatchEvent(new W.Event('input',{bubbles:true}))
})
const SETTINGS=['Max output width','Format','Target size','Watermark text','Opacity','Border & shadow','Brightness','Contrast','Free image rotation']
const locked=(host,expected,when)=>{
 for(const name of SETTINGS)assert.equal(field(host,name).matches(':disabled'),expected,name+' '+when)
 for(const name of ['Flip H','Flip V','90°','FX'])assert.equal(button(host,name).matches(':disabled'),expected,name+' '+when)
}
const Effects=()=>M.React.createElement('button',null,'FX')

test('settings stay locked until the picture has loaded, then keep a typed width',async()=>{
 const {host,close}=await open({src:A,alt:''},{Effects})
 locked(host,true,'while loading')
 assert.ok(button(host,'Apply to post').disabled)
 assert.match(host.textContent,/Loading picture/)
 await type(field(host,'Alt text'),'typed early')
 await decode(A,[640,320])
 locked(host,false,'after loading')
 assert.equal(field(host,'Max output width').value,'640')
 assert.equal(field(host,'Alt text').value,'typed early')
 await type(field(host,'Max output width'),'320')
 await M.act(tick)
 assert.equal(field(host,'Max output width').value,'320')
 assert.match(host.textContent,/320×160/)
 await M.act(async()=>button(host,'Apply to post').click());await M.act(tick)
 assert.equal(calls.find(c=>c[0]==='process_picture')[1].request.width,320)
 await close()
})

test('a saved recipe is restored before the settings unlock',async()=>{
 const recipe=pictureRecipe(normalizePreset({width:500,format:'webp',quality:70,mark:'© old'}),{brightness:12},'')
 await M.originalStore().remember(EDITED,B,recipe)
 const {host,close}=await open({src:EDITED,alt:''},{Effects})
 locked(host,true,'while the recipe loads')
 await decode(B,[640,320])
 locked(host,false,'after the recipe')
 assert.deepEqual(['Max output width','Watermark text','Brightness'].map(n=>field(host,n).value),['500','© old','12'])
 await type(field(host,'Max output width'),'320');await M.act(tick)
 assert.equal(field(host,'Max output width').value,'320')
 await close()
})

test('switching pictures starts over and ignores the late load of the previous one',async()=>{
 const {host,show,close}=await open({src:A,alt:'first'},{Effects})
 await show({src:B,alt:'second'})
 locked(host,true,'for the new picture')
 assert.equal(field(host,'Alt text').value,'second')
 await decode(A,[900,300])
 locked(host,true,'after the stale load')
 await decode(B,[640,320])
 assert.equal(field(host,'Max output width').value,'640')
 await type(field(host,'Max output width'),'320')
 // An equal target from a parent re-render is the same picture.
 await show({src:B,alt:'second'})
 assert.equal(field(host,'Max output width').value,'320')
 // Another picture never inherits the edits of a loaded one.
 await show({src:A,alt:'first'})
 locked(host,true,'after switching back')
 await decode(A,[900,300])
 assert.equal(field(host,'Max output width').value,'900')
 await close()
})

test('a failed load keeps the settings locked and the next picture recovers',async()=>{
 const {host,show,close}=await open({src:A,alt:''},{Effects})
 await decode(A,null)
 assert.match(host.textContent,/Cannot process.*\(decode\)/)
 locked(host,true,'after an error')
 assert.ok(button(host,'Apply to post').disabled)
 assert.ok(!button(host,'Cancel').disabled)
 await show({src:B,alt:''})
 assert.doesNotMatch(host.textContent,/Cannot process/)
 await decode(B,[640,320])
 locked(host,false,'after recovering')
 await close()
})

test('the watermark action focuses its field once unlocked, unless the user is typing',async()=>{
 const first=await open({src:A,alt:'',action:'watermark'})
 await decode(A,[640,320])
 assert.equal(document.activeElement,field(first.host,'Watermark text'))
 await first.close()
 const second=await open({src:A,alt:'',action:'watermark'})
 field(second.host,'Alt text').focus()
 await decode(A,[640,320])
 assert.equal(document.activeElement,field(second.host,'Alt text'))
 await second.close()
})
