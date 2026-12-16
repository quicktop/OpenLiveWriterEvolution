// #05 shared UI in jsdom: per-site autoPaste(src,accountId), AVIF→WebP fallback with the original
// kept, undo/redo in the editor, dragging the watermark, and per-site settings in PictureBatch.
// No Tauri, no network: invoke is stubbed, canvas and Image are minimal fakes.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {markBox,savePreset,saveSiteAutoPaste,AUTO_KEY} from '../picture-tools.js'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','localStorage','requestAnimationFrame','cancelAnimationFrame']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const drawn=[]
const ctx2d=()=>new Proxy({},{get(t,k){if(k in t)return t[k];return (...a)=>{drawn.push([k,...a])}},set(t,k,v){t[k]=v;return true}})
W.HTMLCanvasElement.prototype.getContext=function(){return this._ctx||(this._ctx=ctx2d())}
W.HTMLCanvasElement.prototype.toDataURL=function(){return 'data:image/png;base64,TUFTSw=='}
W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
W.HTMLDialogElement.prototype.close=function(){this.open=false}
g.Image=class{set src(v){this._src=v;setTimeout(()=>{if(/BROKEN/.test(v))this.onerror?.();else{this.width=1600;this.height=1200;this.onload?.()}},0)}get src(){return this._src}}

const calls=[]
let handler=async()=>null
g.__invoke=async(cmd,args)=>{calls.push([cmd,args]);return handler(cmd,args)}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-picture-site-test-'))
await build({
 stdin:{contents:`export * from './Picture.jsx'
export {PictureBatch,batchDefaults} from './PictureBatch.jsx'
export {PictureLayers} from './PictureLayers.jsx'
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
const reset=()=>{calls.length=0;drawn.length=0;localStorage.clear();handler=async cmd=>cmd==='process_picture'?OUT:null}
const tick=()=>new Promise(r=>setTimeout(r,5))
const requests=()=>calls.filter(c=>c[0]==='process_picture').map(c=>c[1].request)

async function mount(el){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 await M.act(async()=>{r.render(el)});await M.act(tick)
 return {host,unmount:()=>M.act(()=>r.unmount())}
}
const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(text))
const setValue=(el,v)=>{
 const proto=el.tagName==='SELECT'?W.HTMLSelectElement.prototype:W.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v)
 el.dispatchEvent(new W.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))
}

test('autoPaste picks the preset of the given site and keeps the original',async()=>{
 reset()
 const shop=savePreset(localStorage,{name:'Shop',width:640,format:'jpeg',quality:70,mark:'© shop'})
 saveSiteAutoPaste(localStorage,'blog-a',{preset:shop.id})
 assert.equal(await M.autoPaste(PNG,'blog-b'),PNG,'other site: global switch is off')
 assert.equal(calls.length,0)
 assert.equal(await M.autoPaste(PNG,'blog-a'),OUT)
 const [req]=requests();assert.deepEqual([req.width,req.format,req.quality,!!req.mask],[640,'jpeg',70,true])
 assert.deepEqual(calls.find(c=>c[0]==='keep_original')[1],{src:OUT,original:PNG})
 // Legacy autoPaste(src,output) uses the writer account and still lets output override the format.
 calls.length=0;localStorage.setItem('writerAccount','blog-a')
 assert.equal(await M.autoPaste(PNG,{format:'png',quality:90}),OUT)
 assert.deepEqual([requests()[0].width,requests()[0].format],[640,'png'])
 saveSiteAutoPaste(localStorage,'blog-a',{preset:'none'});calls.length=0
 assert.equal(await M.autoPaste(PNG,'blog-a'),PNG,'site opted out');assert.equal(calls.length,0)
})

test('AVIF output falls back to WebP (site or encoder) and the original is still kept',async()=>{
 reset()
 const av=savePreset(localStorage,{name:'Small',width:800,format:'avif',quality:55})
 saveSiteAutoPaste(localStorage,'old-wp',{preset:av.id,avif:false})
 assert.equal(await M.autoPaste(PNG,'old-wp'),OUT)
 assert.deepEqual(requests().map(r=>r.format),['webp'],'site without AVIF never asks for AVIF')
 // Encoder without AVIF: the first attempt fails, the retry uses WebP.
 calls.length=0
 saveSiteAutoPaste(localStorage,'new-wp',{preset:av.id})
 handler=async(cmd,args)=>{if(cmd!=='process_picture')return null;if(args.request.format==='avif')throw new Error('AVIF encoder unavailable');return OUT}
 assert.equal(await M.autoPaste(PNG,'new-wp'),OUT)
 assert.deepEqual(requests().map(r=>r.format),['avif','webp'])
 assert.deepEqual(calls.find(c=>c[0]==='keep_original')[1],{src:OUT,original:PNG})
 // Without fallback (explicit editor call) the error is still reported, and other errors never retry.
 const img=new Image();img.src=PNG;await tick()
 await assert.rejects(M.processPicture(img,PNG,{...M.defaultSettings(PNG),format:'avif'}),/AVIF/)
 handler=async cmd=>{if(cmd==='process_picture')throw new Error('decode failed');return null}
 calls.length=0
 await assert.rejects(M.processPicture(img,PNG,{...M.defaultSettings(PNG),format:'avif',fallback:true}),/decode/)
 assert.equal(requests().length,1)
})

test('Picture editor: undo and redo every edit, by button and keyboard',async()=>{
 reset()
 const {host,unmount}=await mount(M.React.createElement(M.Picture,{t:en,target:{src:PNG,alt:''},close(){},apply(){}}))
 assert.equal(button(host,'Undo').disabled,true);assert.equal(button(host,'Redo').disabled,true)
 await M.act(async()=>{button(host,'Rectangle').click()})
 const canvas=host.querySelector('canvas')
 canvas.getBoundingClientRect=()=>({left:0,top:0,width:400,height:300,right:400,bottom:300})
 const fire=(type,x,y)=>canvas.dispatchEvent(new W.MouseEvent(type,{bubbles:true,clientX:x,clientY:y}))
 await M.act(async()=>{fire('pointerdown',40,30)});await M.act(async()=>{fire('pointermove',200,150)});await M.act(async()=>{fire('pointerup',200,150)})
 await M.act(async()=>{button(host,'Flip H').click()})
 assert.ok(host.querySelector('.pic-layers li .pic-layer-name'),'layer added')
 assert.equal(button(host,'Flip H').getAttribute('aria-pressed'),'true')
 await M.act(async()=>{button(host,'Undo').click()})
 assert.equal(button(host,'Flip H').getAttribute('aria-pressed'),'false','flip undone');assert.ok(host.querySelector('.pic-layers li'),'layer kept')
 const key=(k,o={})=>canvas.dispatchEvent(new W.KeyboardEvent('keydown',{bubbles:true,key:k,ctrlKey:true,...o}))
 await M.act(async()=>{key('z')})
 assert.equal(host.querySelector('.pic-layers ul[role=listbox]'),null,'rectangle undone')
 assert.equal(button(host,'Undo').disabled,true);assert.equal(button(host,'Redo').disabled,false)
 await M.act(async()=>{key('y')});await M.act(async()=>{key('Z',{shiftKey:true})})
 assert.equal(button(host,'Flip H').getAttribute('aria-pressed'),'true','both redone');assert.equal(button(host,'Redo').disabled,true)
 // Ctrl+Z inside a text field is left to the field.
 const alt=[...host.querySelectorAll('label')].find(l=>l.textContent.startsWith('Alt text')).querySelector('input')
 await M.act(async()=>{alt.dispatchEvent(new W.KeyboardEvent('keydown',{bubbles:true,key:'z',ctrlKey:true}))})
 assert.equal(button(host,'Flip H').getAttribute('aria-pressed'),'true')
 await unmount()
})

test('Picture editor: drag the watermark text, reset it, and undo the drag',async()=>{
 reset()
 let applied=null
 const {host,unmount}=await mount(M.React.createElement(M.Picture,{t:en,target:{src:PNG,alt:''},close(){},apply:a=>{applied=a}}))
 const mark=host.querySelector('input[placeholder="©"]')
 await M.act(async()=>{setValue(mark,'© me')})
 assert.ok([...host.querySelectorAll('.pic-wm button')].some(b=>b.textContent.includes('Watermark text')),'listed as a draggable item')
 const canvas=host.querySelector('canvas')
 canvas.getBoundingClientRect=()=>({left:0,top:0,width:canvas.width,height:canvas.height,right:canvas.width,bottom:canvas.height})
 const b=markBox(canvas.width,canvas.height,{mark:'© me',pos:'br',font:5})
 const cx=b.x+b.width/2,cy=b.y+b.height/2
 const fire=(type,x,y)=>canvas.dispatchEvent(new W.MouseEvent(type,{bubbles:true,clientX:x,clientY:y}))
 await M.act(async()=>{fire('pointerdown',cx,cy)});await M.act(async()=>{fire('pointermove',canvas.width/2,canvas.height/2)});await M.act(async()=>{fire('pointerup',canvas.width/2,canvas.height/2)})
 assert.match(host.textContent,/custom position/)
 const posSelect=[...host.querySelectorAll('select')].find(s=>[...s.options].some(o=>o.value==='moved'))
 assert.ok(posSelect,'position shows Custom (dragged)');assert.equal(posSelect.value,'moved')
 // Arrow keys nudge the selected mark (quick nudges merge into the drag step).
 await M.act(async()=>{canvas.dispatchEvent(new W.KeyboardEvent('keydown',{bubbles:true,key:'ArrowLeft'}))})
 await M.act(async()=>{button(host,'Undo').click()})
 assert.doesNotMatch(host.textContent,/custom position/,'undo returns the mark to its anchor')
 assert.equal(host.querySelector('input[placeholder="©"]').value,'© me','typing is a separate step')
 await M.act(async()=>{button(host,'Redo').click()})
 assert.match(host.textContent,/custom position/)
 await M.act(async()=>{host.querySelector('button[aria-label="Reset Watermark text position"]').click()})
 assert.doesNotMatch(host.textContent,/custom position/)
 await M.act(async()=>{button(host,'Undo').click()})
 assert.match(host.textContent,/custom position/,'reset is undoable too')
 drawn.length=0
 await M.act(async()=>{button(host,'Apply to post').click()});await M.act(tick)
 assert.ok(requests()[0].mask,'dragged mark rendered into the mask');assert.ok(applied)
 const text=drawn.find(c=>c[0]==='fillText'&&c[1]==='© me');assert.ok(text)
 assert.ok(text[2]>300&&text[2]<1300,'mask text drawn near the dragged centre, not the right edge ('+text[2]+')')
 await unmount()
})

test('PictureLayers lists the watermark and logo even without annotation layers',async()=>{
 reset()
 let picked=null,reset_=null
 const {host,unmount}=await mount(M.React.createElement(M.PictureLayers,{t:en,layers:[],selected:'@logo',select:id=>{picked=id},change(){},
  watermark:{mark:true,logo:true,logoAt:{x:.5,y:.5}},resetWatermark:p=>{reset_=p}}))
 assert.match(host.textContent,/No annotation layers yet/);assert.match(host.textContent,/Logo · custom position/)
 const [markBtn,markReset,logoBtn,logoReset]=host.querySelectorAll('.pic-wm button')
 assert.equal(markReset.disabled,true,'nothing to reset');assert.equal(logoBtn.getAttribute('aria-pressed'),'true')
 await M.act(async()=>{markBtn.click()});assert.equal(picked,'@mark')
 await M.act(async()=>{logoBtn.click()});assert.equal(picked,null,'clicking the selected item deselects')
 await M.act(async()=>{logoReset.click()});assert.equal(reset_,'logo')
 await unmount()
})

test('PictureBatch: per-site preset rows, AVIF support, and site defaults',async()=>{
 reset()
 const shop=savePreset(localStorage,{name:'Shop',width:640,format:'avif',quality:60,mark:'© shop'})
 const accounts=[{id:'blog-a',name:'Blog A'},{id:'blog-b',name:'Blog B'},{id:'',name:'bad'}]
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert(){},accounts}))
 const rows=host.querySelectorAll('.auto-paste-site');assert.equal(rows.length,2)
 assert.equal(host.querySelector('.auto-paste input[type=checkbox]').checked,false,'global switch first and off')
 await M.act(async()=>{setValue(rows[0].querySelector('select'),shop.id)})
 await M.act(async()=>{rows[0].querySelector('input[type=checkbox]').click()})
 await M.act(async()=>{setValue(rows[1].querySelector('select'),'none')})
 assert.deepEqual(JSON.parse(localStorage.getItem(AUTO_KEY)),{enabled:false,preset:'web1200',sites:{'blog-a':{preset:shop.id,avif:false},'blog-b':{preset:'none'}}})
 await unmount()
 const d=M.batchDefaults(localStorage,'blog-a');assert.deepEqual([d.width,d.format,d.mark],[640,'webp','© shop'])
 assert.deepEqual([M.batchDefaults(localStorage,'blog-b').width,M.batchDefaults(localStorage).format],[1200,'jpeg'])
 const one=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert(){},accountId:'blog-a'}))
 assert.equal(one.host.querySelectorAll('.auto-paste-site').length,1)
 assert.equal(one.host.querySelector('input[placeholder="©"]').value,'© shop','starts from the site preset')
 await one.unmount()
})
