// #05 Picture UI in jsdom: autoPaste, the process_picture/keep_original wiring and the editor dialog.
// No Tauri, no network: invoke is stubbed, canvas and Image are minimal fakes.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','localStorage','requestAnimationFrame','cancelAnimationFrame']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

// Minimal canvas: every 2D call is recorded and toDataURL returns a tiny PNG.
const drawn=[]
const ctx2d=()=>new Proxy({},{get(t,k){if(k in t)return t[k];return (...a)=>{drawn.push([k,...a])}},set(t,k,v){t[k]=v;return true}})
W.HTMLCanvasElement.prototype.getContext=function(){return this._ctx||(this._ctx=ctx2d())}
W.HTMLCanvasElement.prototype.toDataURL=function(){return 'data:image/png;base64,TUFTSw=='}
W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
W.HTMLDialogElement.prototype.close=function(){this.open=false}
// Images "decode" to 1600×1200 unless the URL contains BROKEN.
g.Image=class{set src(v){this._src=v;setTimeout(()=>{if(/BROKEN/.test(v))this.onerror?.();else{this.width=1600;this.height=1200;this.onload?.()}},0)}get src(){return this._src}}

const calls=[]
let handler=async()=>null
g.__invoke=async(cmd,args)=>{calls.push([cmd,args]);return handler(cmd,args)}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-picture-test-'))
await build({
 stdin:{contents:`export * from './Picture.jsx'
export {PictureBatch} from './PictureBatch.jsx'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-stub',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri',namespace:'stub'}))
  b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const invoke=(...a)=>globalThis.__invoke(...a)',loader:'js'}))
 }}]
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const PNG='data:image/png;base64,iVBORw0KGgo='
const OUT='data:image/webp;base64,T1VU'
const en=(_,e)=>e
const reset=()=>{calls.length=0;drawn.length=0;localStorage.clear();handler=async(cmd,args)=>cmd==='process_picture'?OUT:null}
const tick=()=>new Promise(r=>setTimeout(r,5))

test('autoPaste leaves the image alone unless enabled, and for GIF, SVG and remote sources',async()=>{
 reset()
 assert.equal(await M.autoPaste(PNG),PNG)
 localStorage.setItem('olw.picture.autopaste',JSON.stringify({enabled:true,preset:'web800'}))
 for(const src of ['data:image/gif;base64,R0lGOD','data:image/svg+xml;base64,PHN2Zz4=','https://example.com/a.png'])assert.equal(await M.autoPaste(src),src)
 assert.equal(calls.length,0)
})

test('autoPaste processes with the chosen preset and keeps the original through keep_original',async()=>{
 reset()
 localStorage.setItem('olw.picture.autopaste',JSON.stringify({enabled:true,preset:'web800'}))
 assert.equal(await M.autoPaste(PNG),OUT)
 const req=calls.find(c=>c[0]==='process_picture')[1].request
 assert.deepEqual([req.src,req.width,req.format,req.quality,'mask' in req],[PNG,800,'webp',80,false])
 assert.deepEqual(calls.find(c=>c[0]==='keep_original')[1],{src:OUT,original:PNG})
})

test('autoPaste with a watermark preset sends a mask; failures fall back to the original',async()=>{
 reset()
 localStorage.setItem('olw.picture.presets',JSON.stringify([{id:'u1',name:'Mark',width:640,format:'jpeg',quality:70,mark:'© me',pos:'bc'}]))
 localStorage.setItem('olw.picture.autopaste',JSON.stringify({enabled:true,preset:'u1'}))
 await M.autoPaste(PNG)
 const req=calls.find(c=>c[0]==='process_picture')[1].request
 assert.equal(req.format,'jpeg');assert.equal(req.width,640);assert.match(req.mask,/^data:image\/png;base64,/)
 assert.ok(drawn.some(c=>c[0]==='fillText'&&c[1]==='© me'))
 handler=async cmd=>{if(cmd==='process_picture')throw new Error('too-large');return null}
 assert.equal(await M.autoPaste(PNG),PNG)
 assert.equal(await M.autoPaste('data:image/png;base64,BROKEN'),'data:image/png;base64,BROKEN')
})

test('processPicture sends flips/adjustments, bakes mosaic into a redrawn source and masks annotations',async()=>{
 reset()
 const img=await M.loadImage(PNG)
 const marks=[{type:'mosaic',x1:.1,y1:.1,x2:.3,y2:.3,color:'#000000',size:4},{type:'arrow',x1:.5,y1:.5,x2:.9,y2:.9,color:'#ff0000',size:4}]
 const res=await M.processPicture(img,PNG,{...M.defaultSettings(PNG),width:800,format:'avif',quality:60,brightness:10,contrast:-5,flipX:true,annotations:marks})
 assert.equal(res,OUT)
 const req=calls.find(c=>c[0]==='process_picture')[1].request
 assert.deepEqual([req.width,req.format,req.brightness,req.contrast,req.flipX,'flipY' in req],[800,'avif',10,-5,true,false])
 assert.equal(req.src,'data:image/png;base64,TUFTSw==','mosaic forces a redrawn source');assert.ok(req.mask)
 // The mosaic region is mirrored for flipX: output x 0.1..0.3 is source x 0.7..0.9 (of 1600px).
 assert.ok(drawn.some(c=>c[0]==='drawImage'&&c[2]===1120&&c[3]===120),'mirrored mosaic read')
 handler=async cmd=>{if(cmd==='process_picture')throw new Error('Command process_picture not found');return null}
 await assert.rejects(M.processPicture(img,PNG,{...M.defaultSettings(PNG),format:'avif'}),/avif-unavailable/)
})

async function mount(el){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 await M.act(async()=>{r.render(el)});await M.act(tick)
 return {host,unmount:()=>M.act(()=>r.unmount())}
}
const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(text))

test('Picture dialog: tools, AVIF advice, drawing an annotation and applying',async()=>{
 reset()
 const AVIF='data:image/avif;base64,QVZJRg=='
 let applied=null
 const {host,unmount}=await mount(M.React.createElement(M.Picture,{t:en,target:{src:AVIF,alt:'cat',pos:1},close(){},apply:a=>{applied=a}}))
 assert.deepEqual(calls.find(c=>c[0]==='get_original')[1],{src:AVIF})
 for(const label of ['Crop','Arrow','Rectangle','Text','Number','Mosaic'])assert.ok(button(host,label),label)
 assert.match(host.textContent,/already AVIF/)
 const formats=[...host.querySelectorAll('select option')].map(o=>o.value);assert.ok(formats.includes('avif'))
 for(const p of ['tc','ml','mr','bc'])assert.ok(formats.includes(p),p)
 await M.act(async()=>{button(host,'Crop').click()})
 assert.ok(host.querySelector('select[aria-label="Aspect ratio"]'))
 await M.act(async()=>{button(host,'Rectangle').click()})
 const canvas=host.querySelector('canvas')
 canvas.getBoundingClientRect=()=>({left:0,top:0,width:400,height:300,right:400,bottom:300})
 const fire=(type,x,y)=>canvas.dispatchEvent(new W.MouseEvent(type,{bubbles:true,clientX:x,clientY:y}))
 await M.act(async()=>{fire('pointerdown',40,30)});await M.act(async()=>{fire('pointermove',200,150)});await M.act(async()=>{fire('pointerup',200,150)})
 assert.equal(button(host,'Undo').disabled,false,'annotation added')
 await M.act(async()=>{button(host,'Apply to post').click()});await M.act(tick)
 const req=calls.find(c=>c[0]==='process_picture')[1].request
 assert.ok(req.mask,'annotation rendered into the mask');assert.equal(req.src,'data:image/png;base64,TUFTSw==','AVIF source redrawn to PNG')
 assert.ok(drawn.some(c=>c[0]==='strokeRect'))
 assert.deepEqual(applied,{src:OUT,alt:'cat'})
 assert.deepEqual(calls.find(c=>c[0]==='keep_original')[1],{src:OUT,original:AVIF})
 await unmount()
})

test('Picture restores a kept original from the native store',async()=>{
 reset()
 handler=async(cmd,args)=>cmd==='get_original'&&args.src===PNG?'data:image/png;base64,T1JJRw==':null
 let applied=null
 const {host,unmount}=await mount(M.React.createElement(M.Picture,{t:en,target:{src:PNG,alt:''},close(){},apply:a=>{applied=a}}))
 const previous=window.confirm
 try{
  window.confirm=()=>false
  await M.act(async()=>{button(host,'Restore original').click()})
  assert.equal(applied,null)
  window.confirm=()=>true
  await M.act(async()=>{button(host,'Restore original').click()})
 }finally{window.confirm=previous}
 assert.deepEqual(applied,{src:'data:image/png;base64,T1JJRw=='})
 await unmount()
})

test('Picture reports an unreadable original on open and recovers when reopened',async()=>{
 reset()
 let busy=true
 handler=async cmd=>{if(cmd==='get_original'&&busy)throw 'database is locked';return cmd==='process_picture'?OUT:null}
 const open=()=>mount(M.React.createElement(M.Picture,{t:en,target:{src:PNG,alt:''},close(){},apply(){assert.fail('must not apply')}}))
 let view=await open()
 assert.match(view.host.textContent,/Could not read the retained original/)
 assert.equal(button(view.host,'Apply to post').disabled,true)
 await view.unmount();busy=false
 view=await open()
 assert.doesNotMatch(view.host.textContent,/Could not read the retained original/)
 await view.unmount()
})

test('Picture apply stops when the original cannot be read, then a retry keeps the first original',async()=>{
 reset()
 const FIRST='data:image/png;base64,T1JJRw=='
 let busy=false
 const applied=[]
 handler=async(cmd,args)=>{
  if(cmd==='get_original'){if(busy)throw 'disk';return args.src===PNG?FIRST:null}
  return cmd==='process_picture'?OUT:null
 }
 const {host,unmount}=await mount(M.React.createElement(M.Picture,{t:en,target:{src:PNG,alt:''},close(){},apply:a=>{applied.push(a)}}))
 const width=host.querySelector('input[type=number][max="8192"]')
 await M.act(async()=>{Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set.call(width,'800');width.dispatchEvent(new W.Event('input',{bubbles:true}))})
 busy=true
 await M.act(async()=>{button(host,'Apply to post').click()});await M.act(tick)
 assert.deepEqual(applied,[])
 assert.equal(calls.some(c=>c[0]==='keep_original'),false)
 assert.match(host.textContent,/Could not read the retained original/)
 busy=false
 await M.act(async()=>{button(host,'Apply to post').click()});await M.act(tick)
 assert.equal(applied.length,1)
 assert.deepEqual(calls.filter(c=>c[0]==='keep_original').map(c=>c[1]),[{src:OUT,original:FIRST}])
 await unmount()
})

test('PictureBatch shows the automatic paste settings and stores them locally',async()=>{
 reset()
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert(){}}))
 const box=[...host.querySelectorAll('.auto-paste input[type=checkbox]')][0]
 assert.ok(box);assert.equal(box.checked,false)
 await M.act(async()=>{box.click()})
 assert.deepEqual(JSON.parse(localStorage.getItem('olw.picture.autopaste')),{enabled:true,preset:'web1200'})
 assert.ok(button(host,'Choose…'),'logo picker')
 await unmount()
})
