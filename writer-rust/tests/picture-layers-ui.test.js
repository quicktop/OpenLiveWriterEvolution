// #05 alpha13 Picture UI in jsdom: layers (select/move/edit/delete), new tools, original preview,
// size comparison, effects forwarding (#06), bulk watermark and collage. invoke is stubbed.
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
g.FileReader=W.FileReader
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
const out=mkdtempSync(join(tmpdir(),'olw-picture-layers-test-'))
await build({
 stdin:{contents:`export * from './Picture.jsx'
export * from './PictureBatch.jsx'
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

async function waitForPictureUi(ready,description){
 const deadline=Date.now()+5000
 while(!ready()){
  assert.ok(Date.now()<deadline,description)
  await M.act(tick)
 }
}
async function mount(el){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 await M.act(async()=>{r.render(el)});await M.act(tick)
 return {host,unmount:()=>M.act(()=>r.unmount())}
}
const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(text))


const canvasOf=host=>{const c=host.querySelector('.pic canvas');c.getBoundingClientRect=()=>({left:0,top:0,width:400,height:300,right:400,bottom:300});return c}
const fire=(el,type,x,y,extra={})=>el.dispatchEvent(new W.MouseEvent(type,{bubbles:true,clientX:x,clientY:y,...extra}))
async function dragOn(c,from,to){
 await M.act(async()=>{fire(c,'pointerdown',...from)});await M.act(async()=>{fire(c,'pointermove',(from[0]+to[0])/2,(from[1]+to[1])/2)})
 await M.act(async()=>{fire(c,'pointermove',...to)});await M.act(async()=>{fire(c,'pointerup',...to)})
}
const layerNames=host=>[...host.querySelectorAll('.pic-layers li .pic-layer-name')].map(b=>b.textContent)

test('processPicture forwards options.effects to Rust and keeps neutral requests unchanged',async()=>{
 reset()
 const img=await M.loadImage(PNG)
 await M.processPicture(img,PNG,{...M.defaultSettings(PNG),width:800,effects:{blur:3,shadow:{x:2,y:2},bogus:1}})
 await M.processPicture(img,PNG,{...M.defaultSettings(PNG),width:800,effects:{blur:0}})
 const reqs=calls.filter(c=>c[0]==='process_picture').map(c=>c[1].request)
 assert.deepEqual(reqs[0].effects,{blur:3,shadow:{x:2,y:2}})
 assert.equal('effects' in reqs[1],false)
 handler=async cmd=>{if(cmd==='process_picture')throw new Error('Command process_picture not found');return null}
 await assert.rejects(M.processPicture(img,PNG,{...M.defaultSettings(PNG),format:'png',effects:{blur:2}}),/effects-unavailable/)
})

test('Picture: highlighter, freehand and bubble layers; select, move, edit, reorder and delete',async()=>{
 reset()
 let applied=null
 const {host,unmount}=await mount(M.React.createElement(M.Picture,{t:en,target:{src:PNG,alt:''},close(){},apply:a=>{applied=a}}))
 for(const l of ['Select / move','Highlighter','Freehand','Speech bubble'])assert.ok(button(host,l),l)
 assert.match(host.querySelector('.pic-layers').textContent,/No annotation layers/)
 const c=canvasOf(host)
 await M.act(async()=>{button(host,'Highlighter').click()})
 assert.equal(host.querySelector('input[aria-label="Annotation color"]').value,'#ffeb3b','highlighter defaults to yellow')
 await dragOn(c,[40,30],[200,60])
 await M.act(async()=>{button(host,'Freehand').click()})
 await dragOn(c,[50,200],[150,250])
 await M.act(async()=>{button(host,'Speech bubble').click()})
 await dragOn(c,[220,40],[360,100])
 assert.match(host.textContent,/Type the bubble text first/)
 const text=host.querySelector('input[aria-label="Annotation text"]')
 await M.act(async()=>{const set=Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set;set.call(text,'Hello');text.dispatchEvent(new W.Event('input',{bubbles:true}))})
 await dragOn(c,[220,40],[360,100])
 assert.deepEqual(layerNames(host),['Speech bubble：Hello','Freehand','Highlighter'],'front-most first')
 // Select the highlighter by clicking it, then drag it right.
 await M.act(async()=>{button(host,'Select / move').click()})
 await dragOn(c,[100,45],[180,45])
 assert.equal(host.querySelector('.pic-layers li.on .pic-layer-name').textContent,'Highlighter')
 // Edit its color from the layer panel and send it to the front.
 const color=host.querySelector('.pic-layer-edit input[type=color]')
 await M.act(async()=>{const set=Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set;set.call(color,'#00ff00');color.dispatchEvent(new W.Event('input',{bubbles:true}))})
 await M.act(async()=>{button(host,'To front').click()})
 assert.deepEqual(layerNames(host),['Highlighter','Speech bubble：Hello','Freehand'])
 // Keyboard: arrow nudges, Delete removes the selected layer.
 await M.act(async()=>{c.dispatchEvent(new W.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))})
 await M.act(async()=>{c.dispatchEvent(new W.KeyboardEvent('keydown',{key:'Delete',bubbles:true}))})
 assert.deepEqual(layerNames(host),['Speech bubble：Hello','Freehand'])
 await M.act(async()=>{host.querySelector('.pic-layers li button[aria-label="Delete layer"]').click()})
 assert.deepEqual(layerNames(host),['Freehand'])
 await M.act(async()=>{button(host,'Apply to post').click()});await M.act(tick)
 const req=calls.find(x=>x[0]==='process_picture')[1].request
 assert.ok(req.mask,'freehand rendered into the mask');assert.ok(applied)
 assert.ok(drawn.some(d=>d[0]==='lineTo'),'freehand stroke drawn')
 await unmount()
})

test('Picture: moved highlighter keeps its new position in the mask',async()=>{
 reset()
 const {host,unmount}=await mount(M.React.createElement(M.Picture,{t:en,target:{src:PNG,alt:''},close(){},apply(){}}))
 const c=canvasOf(host)
 await M.act(async()=>{button(host,'Highlighter').click()})
 await dragOn(c,[0,0],[100,75])
 await M.act(async()=>{button(host,'Select / move').click()})
 await dragOn(c,[50,30],[250,180])
 drawn.length=0
 await M.act(async()=>{button(host,'Apply to post').click()});await M.act(tick)
 // Output is 1600×1200; the 0..0.25 box moved by +0.5 → x 800, y 600, 400×300.
 const fill=drawn.filter(d=>d[0]==='fillRect').map(d=>d.slice(1).map(Math.round))
 assert.ok(fill.some(f=>f.join()==='800,600,400,300'),JSON.stringify(fill))
 await unmount()
})

test('Picture: original preview, output size comparison and the optional Effects slot',async()=>{
 reset()
 handler=async(cmd,args)=>cmd==='process_picture'?'data:image/webp;base64,'+'A'.repeat(8):cmd==='get_original'?'data:image/png;base64,T1JJRw==':null
 let fxProps=null
 const Effects=p=>{fxProps=p;return M.React.createElement('button',{onClick:()=>p.onChange({blur:4})},'FX on')}
 let applied=null
 const BIG='data:image/png;base64,'+'A'.repeat(64)
 const {host,unmount}=await mount(M.React.createElement(M.Picture,{t:en,target:{src:BIG,alt:'a'},close(){},apply:a=>{applied=a},Effects}))
 assert.equal(typeof fxProps.onChange,'function');assert.equal(fxProps.value,undefined)
 await waitForPictureUi(()=>button(host,'Show original'),'Original preview button did not appear')
 await M.act(async()=>{button(host,'Show original').click()})
 assert.equal(host.querySelector('.pic-original').getAttribute('src'),'data:image/png;base64,T1JJRw==')
 await M.act(async()=>{button(host,'Show original').click()})
 assert.equal(host.querySelector('.pic-original'),null)
 await M.act(async()=>{button(host,'FX on').click()})
 await M.act(async()=>{button(host,'Compare output size').click()});await M.act(tick)
 const box=host.querySelector('.pic-compare')
 assert.ok(box,'comparison shown');assert.match(box.textContent,/Original/);assert.match(box.textContent,/Output is 42 B smaller \(-87\.5%\)/)
 assert.equal(box.querySelector('.pic-compare-wipe').style.getPropertyValue('--split'),'50%')
 const slider=box.querySelector('.pic-compare-controls input')
 assert.equal(slider.getAttribute('aria-valuetext'),'50%')
 const n=calls.filter(c=>c[0]==='process_picture').length
 assert.deepEqual(calls.find(c=>c[0]==='process_picture')[1].request.effects,{blur:4})
 await M.act(async()=>{button(host,'Apply to post').click()});await M.act(tick)
 assert.equal(calls.filter(c=>c[0]==='process_picture').length,n,'apply reuses the compared output')
 assert.equal(applied.src,'data:image/webp;base64,'+'A'.repeat(8))
 await unmount()
})

test('Picture reopens a saved watermark and annotation recipe from the edit source',async()=>{
 reset()
 const source='data:image/png;base64,U291cmNl'
 const result='data:image/webp;base64,RWRpdGVk'
 handler=async(cmd)=>cmd==='process_picture'?result:null
 await M.originalStore().remember(result,source,{
  version:1,settings:{width:1200,format:'webp',quality:85,targetKB:10,mark:'Example',pos:'br',color:'#ffffff',opacity:75,font:5,
   logo:false,logoPos:'br',logoScale:20,logoOpacity:80},
  crop:{x:0,y:0,w:1,h:1},angle:0,adjust:{brightness:0,contrast:0,flipX:false,flipY:false},
  annotations:[{id:'example',type:'text',text:'Editable words',x1:.2,y1:.3,x2:.2,y2:.3,color:'#ffffff',size:5}],logoSrc:''
 })
 const {host,unmount}=await mount(M.React.createElement(M.Picture,{t:en,target:{src:result},close(){},apply(){}}))
 for(let i=0;i<60&&!layerNames(host).some(name=>name.includes('Editable words'));i++)await M.act(tick)
 assert.ok(layerNames(host).some(name=>name.includes('Editable words')))
 assert.ok([...host.querySelectorAll('input')].some(input=>input.value==='Example'))
 await M.act(async()=>{button(host,'Clear').click()})
 await M.act(async()=>{button(host,'Compare output size').click()});await M.act(tick)
 assert.equal(calls.find(c=>c[0]==='process_picture')[1].request.src,source)
 await unmount()
})

const file=(name,type='image/png')=>new W.File(['x'],name,{type})
async function addFiles(host,files){
 const expected=host.querySelectorAll('.batch-list li').length+files.length
 const input=host.querySelector('.batch-add input[type=file]')
 Object.defineProperty(input,'files',{configurable:true,value:files})
 await M.act(async()=>{input.dispatchEvent(new W.Event('change',{bubbles:true}))})
 await waitForPictureUi(()=>host.querySelectorAll('.batch-list li').length===expected,'Batch did not finish adding pictures')
 await M.act(tick)
}

test('PictureBatch bulk watermark keeps each size and format and requires a watermark',async()=>{
 reset()
 let inserted=null
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert:async l=>{inserted=l},initialMode:'watermark'}))
 assert.equal(host.querySelector('input[value=watermark]').checked,true)
 await addFiles(host,[file('a.png'),file('b.jpg','image/jpeg')])
 assert.equal(button(host,'Process & insert 2').disabled,true)
 assert.match(host.textContent,/Set watermark text or a logo first/);assert.equal(calls.filter(c=>c[0]==='process_picture').length,0)
 const mark=host.querySelector('input[placeholder="©"]')
 await M.act(async()=>{const set=Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set;set.call(mark,'© me');mark.dispatchEvent(new W.Event('input',{bubbles:true}))})
 await M.act(async()=>{button(host,'Process & insert 2').click()});await M.act(tick);await M.act(tick)
 const reqs=calls.filter(c=>c[0]==='process_picture').map(c=>c[1].request)
 assert.equal(reqs.length,2)
 for(const r of reqs){assert.equal(r.width,1600);assert.ok(r.mask)}
 assert.equal(inserted.length,2)
 await unmount()
})

test('PictureBatch collage combines pictures into one insert; watermarkImages for pictures in the post',async()=>{
 reset()
 let inserted=null,closed=false
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){closed=true},insert:async l=>{inserted=l}}))
 await M.act(async()=>{host.querySelector('input[value=collage]').click()})
 await addFiles(host,[file('one.png')])
 assert.equal(button(host,'Combine 1').disabled,true)
 assert.match(host.textContent,/at least 2 pictures/)
 await addFiles(host,[file('two.png')])
 await waitForPictureUi(()=>host.querySelector('.collage-preview canvas'),'Collage preview did not appear')
 assert.ok(host.querySelector('.collage-preview canvas'));assert.match(host.textContent,/About 1200×1806/,'vertical strip with 8px gap, shrunk to the 1200px max width')
 await M.act(async()=>{button(host,'Combine 2').click()});await M.act(tick);await M.act(tick)
 const reqs=calls.filter(c=>c[0]==='process_picture')
 assert.equal(reqs.length,1);assert.equal(inserted.length,1);assert.equal(inserted[0].alt,'one, two');assert.ok(closed)
 assert.ok(drawn.some(d=>d[0]==='fillRect'&&d[3]===1200&&d[4]===1806),'collage background painted at full size')
 // Exported helper for pictures already in the post: failures keep the source and report the error.
 reset()
 handler=async(cmd,args)=>{if(cmd==='process_picture'){if(args.request.src.includes('FAIL'))throw new Error('too-large');return OUT}return null}
 const res=await M.watermarkImages([{src:PNG,alt:'x'},{src:'data:image/png;base64,FAIL',alt:'y'}],{...M.defaultSettings(PNG),mark:'©'},{keep:true})
 assert.deepEqual(res,[{src:OUT,alt:'x',error:''},{src:'data:image/png;base64,FAIL',alt:'y',error:'too-large'}])
 assert.deepEqual(calls.find(c=>c[0]==='keep_original')[1],{src:OUT,original:PNG})
 await unmount()
})

const setValue=(input,value)=>M.act(async()=>{Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new W.Event('input',{bubbles:true}))})

test('PictureBatch refuses an empty output width instead of producing 1px pictures',async()=>{
 reset()
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert(){}}))
 await addFiles(host,[file('a.png'),file('b.png')])
 const width=[...host.querySelectorAll('.batch-watermark-settings label')].find(l=>l.textContent.includes('Max output width')).querySelector('input')
 await setValue(width,'')
 assert.equal(button(host,'Process & insert 2').disabled,true)
 assert.match(host.textContent,/whole number of 1 or more/)
 await M.act(async()=>{host.querySelector('input[value=collage]').click()})
 assert.equal(button(host,'Combine 2').disabled,true)
 assert.equal(host.querySelector('.collage-preview'),null)
 await setValue(width,'800')
 assert.equal(button(host,'Combine 2').disabled,false)
 await unmount()
})

test('PictureBatch waits for reads, then ignores drops and locks settings while processing',async()=>{
 reset()
 let release,inserted=null,closed=false
 handler=async cmd=>cmd==='process_picture'?new Promise(r=>{release=()=>r(OUT)}):null
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){closed=true},insert:async l=>{inserted=l}}))
 await addFiles(host,[file('a.png')])
 const input=host.querySelector('.batch-add input[type=file]')
 Object.defineProperty(input,'files',{configurable:true,value:[file('b.png')]})
 // Synchronous act: the second read is still in flight.
 M.act(()=>{input.dispatchEvent(new W.Event('change',{bubbles:true}))})
 assert.equal(button(host,'Process & insert').disabled,true,'a half-read selection cannot be processed')
 assert.match(host.textContent,/Reading pictures/)
 await waitForPictureUi(()=>button(host,'Process & insert 2')?.disabled===false,'reading never finished')
 await M.act(async()=>{button(host,'Process & insert 2').click()});await M.act(tick)
 assert.equal(host.querySelector('.batch-watermark-settings').disabled,true)
 const drop=new W.Event('drop',{bubbles:true,cancelable:true})
 Object.defineProperty(drop,'dataTransfer',{value:{files:[file('late.png')]}})
 await M.act(async()=>{host.querySelector('.batch').dispatchEvent(drop)});await M.act(tick);await M.act(tick)
 assert.equal(host.querySelectorAll('.batch-list li').length,2,'nothing joins a running batch')
 await M.act(async()=>{release()});await M.act(tick);await M.act(async()=>{release()});await M.act(tick)
 assert.equal(inserted.length,2);assert.ok(closed)
 await unmount()
})

function deferred(){
 let resolve,reject
 const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail})
 return {promise,resolve,reject}
}

test('PictureBatch cancels B after A completes without saving A, then retries fresh',async t=>{
 reset()
 const pending=deferred(),inserted=[],fresh='data:image/webp;base64,TkVX'
 let count=0
 handler=async cmd=>cmd!=='process_picture'?null:++count===2?pending.promise:count===1?OUT:fresh
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert:l=>inserted.push(l)}))
 t.after(unmount)
 await addFiles(host,[file('a.png'),file('b.png')])
 await M.act(async()=>button(host,'Process & insert 2').click())
 await waitForPictureUi(()=>count===2,'second encode never started')
 await M.act(async()=>button(host,'Cancel processing').click())
 await M.act(async()=>pending.resolve(OUT))
 assert.equal(calls.filter(([cmd])=>cmd==='keep_original').length,0)
 assert.deepEqual(inserted,[])
 assert.match(host.textContent,/Cancelled/)
 await M.act(async()=>button(host,'Process & insert 2').click())
 await waitForPictureUi(()=>inserted.length,'retry never inserted')
 assert.deepEqual(inserted.map(list=>list.map(i=>i.src)),[[fresh,fresh]])
})

for(const mode of ['each','collage'])test('PictureBatch locks cancellation during original save in '+mode,async t=>{
 reset()
 const save=deferred(),inserted=[]
 handler=async cmd=>cmd==='process_picture'?OUT:cmd==='keep_original'?save.promise:null
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,initialMode:mode,close(){},insert:l=>inserted.push(l)}))
 t.after(unmount)
 await addFiles(host,[file('a.png'),file('b.png')])
 await M.act(async()=>host.querySelector('.primary').click())
 await waitForPictureUi(()=>calls.some(([cmd])=>cmd==='keep_original'),'save never started')
 assert.equal(button(host,'Cancel processing').disabled,true)
 assert.deepEqual(inserted,[])
 await M.act(async()=>save.resolve())
 await waitForPictureUi(()=>inserted.length,'save never finished')
 assert.equal(inserted[0].length,mode==='each'?2:1)
})

test('PictureBatch collage cancellation stops target KB retries before saving',async t=>{
 reset()
 const first=deferred(),inserted=[]
 let count=0
 handler=async cmd=>cmd!=='process_picture'?null:++count===1?first.promise:OUT
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,initialMode:'collage',close(){},insert:l=>inserted.push(l)}))
 t.after(unmount)
 await addFiles(host,[file('a.png'),file('b.png')])
 const target=[...host.querySelectorAll('.batch-watermark-settings label')].find(l=>l.textContent.includes('Target size'))
 await setValue(target.querySelector('input'),'1')
 await M.act(async()=>button(host,'Combine 2').click())
 await waitForPictureUi(()=>count===1,'collage never started encoding')
 await M.act(async()=>button(host,'Cancel processing').click())
 await M.act(async()=>first.resolve('data:image/jpeg;base64,'+'A'.repeat(4096)))
 await waitForPictureUi(()=>host.textContent.includes('Cancelled'),'collage did not cancel')
 assert.equal(count,1)
 assert.equal(calls.filter(([cmd])=>cmd==='keep_original').length,0)
 assert.deepEqual(inserted,[])
})

for(const scenario of ['target KB','AVIF fallback','canvas fallback'])test('processPicture stops after abort during '+scenario,async()=>{
 reset()
 const ctl=new AbortController(),first=deferred()
 let n=0
 handler=async()=>++n===1?first.promise:OUT
 const work=M.processPicture({width:400,height:300},PNG,{...M.defaultSettings(PNG),format:scenario==='AVIF fallback'?'avif':'jpeg',targetKB:1,signal:ctl.signal,fallback:true})
 assert.equal(n,1)
 ctl.abort()
 if(scenario==='target KB')first.resolve('data:image/jpeg;base64,'+'A'.repeat(4096))
 else first.reject(new Error(scenario==='AVIF fallback'?'avif-unavailable':'unknown command'))
 await assert.rejects(work,{name:'AbortError'})
 assert.equal(n,1)
})

test('PictureBatch only retries failed original saves and never inserts their stale results',async t=>{
 reset()
 const store=M.originalStore(),inserted=[],fresh='data:image/webp;base64,TkVX'
 let attempts=0
 t.mock.method(store,'remember',async()=>{if(++attempts===1)throw new Error('save failed')})
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert:l=>inserted.push(l)}))
 t.after(unmount)
 await addFiles(host,[file('a.png'),file('b.png')])
 await M.act(async()=>button(host,'Process & insert 2').click())
 await waitForPictureUi(()=>inserted.length,'partial insert never finished')
 assert.deepEqual(inserted[0].map(i=>i.alt),['b'])
 assert.match(host.textContent,/save failed/)
 handler=async cmd=>cmd==='process_picture'?fresh:null
 await M.act(async()=>button(host,'Process & insert 1').click())
 await waitForPictureUi(()=>inserted.length===2,'retry never finished')
 assert.deepEqual(inserted[1],[{src:fresh,alt:'a'}])
})

test('PictureBatch unmount during save prevents later saves and insertion',async()=>{
 reset()
 const save=deferred(),inserted=[]
 handler=async cmd=>cmd==='process_picture'?OUT:cmd==='keep_original'?save.promise:null
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert:l=>inserted.push(l)}))
 await addFiles(host,[file('a.png'),file('b.png')])
 await M.act(async()=>button(host,'Process & insert 2').click())
 await waitForPictureUi(()=>calls.some(([cmd])=>cmd==='keep_original'),'save never started')
 await unmount()
 await M.act(async()=>save.resolve())
 assert.deepEqual(inserted,[])
 assert.equal(calls.filter(([cmd])=>cmd==='keep_original').length,1)
})

test('watermarkImages discards completed outputs on cancellation before saving',async()=>{
 reset()
 const ctl=new AbortController(),images=[{src:PNG,alt:'A'},{src:PNG+'Y',alt:'B'}]
 const rows=await M.watermarkImages(images,{...M.defaultSettings(PNG),mark:'©'},{
  signal:ctl.signal,onProgress:n=>{if(n===2)ctl.abort()}
 })
 assert.deepEqual(rows,images.map(i=>({...i,error:'cancel'})))
 assert.equal(calls.filter(([cmd])=>cmd==='keep_original').length,0)
})

test('PictureBatch disables cancellation once insertion starts',async()=>{
 reset()
 let finish
 handler=async cmd=>cmd==='process_picture'?OUT:null
 const insert=()=>new Promise(resolve=>{finish=resolve})
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert}))
 await addFiles(host,[file('a.png'),file('b.png')])
 await M.act(async()=>{button(host,'Process & insert 2').click()});await M.act(tick)
 assert.equal(typeof finish,'function')
 assert.ok(button(host,'Cancel processing').disabled)
 await M.act(async()=>{finish()})
 await unmount()
})

test('PictureBatch cancel stops remaining pictures and does not insert; originals stay',async()=>{
 reset()
 let release,inserted=null
 handler=async cmd=>cmd==='process_picture'?new Promise(r=>{release=()=>r(OUT)}):null
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert:async l=>{inserted=l}}))
 await addFiles(host,[file('a.png'),file('b.png')])
 const originals=[...host.querySelectorAll('.batch-list img')].map(img=>img.getAttribute('src'))
 await M.act(async()=>{button(host,'Process & insert 2').click()});await M.act(tick)
 const cancel=button(host,'Cancel processing')||button(host,'Cancel')
 assert.ok(cancel&&!cancel.disabled,'batch processing can be cancelled')
 await M.act(async()=>{cancel.click()});await M.act(tick)
 release();await M.act(tick);await M.act(tick)
 assert.equal(inserted,null,'cancelled batch does not insert processed pictures')
 assert.equal(calls.filter(c=>c[0]==='process_picture').length,1,'remaining pictures are not processed after cancel')
 assert.deepEqual([...host.querySelectorAll('.batch-list img')].map(img=>img.getAttribute('src')),originals)
 await unmount()
})

test('PictureBatch bulk watermark cancel keeps each original and does not insert',async()=>{
 reset()
 let release,inserted=null
 handler=async cmd=>cmd==='process_picture'?new Promise(r=>{release=()=>r(OUT)}):null
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,close(){},insert:async l=>{inserted=l},initialMode:'watermark'}))
 await addFiles(host,[file('a.png'),file('b.jpg','image/jpeg')])
 const mark=host.querySelector('input[placeholder="©"]')
 await M.act(async()=>{const set=Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set;set.call(mark,'© me');mark.dispatchEvent(new W.Event('input',{bubbles:true}))})
 const originals=[...host.querySelectorAll('.batch-list img')].map(img=>img.getAttribute('src'))
 await M.act(async()=>{button(host,'Process & insert 2').click()});await M.act(tick)
 const cancel=button(host,'Cancel processing')||button(host,'Cancel')
 assert.ok(cancel&&!cancel.disabled,'watermark batch can be cancelled')
 await M.act(async()=>{cancel.click()});await M.act(tick)
 release();await M.act(tick);await M.act(tick)
 assert.equal(inserted,null)
 assert.equal(calls.filter(c=>c[0]==='keep_original').length,0)
 assert.deepEqual([...host.querySelectorAll('.batch-list img')].map(img=>img.getAttribute('src')),originals)
 await unmount()
})

test('watermarkImages cancel keeps remaining originals and does not remember them',async()=>{
 reset()
 const abort=new AbortController()
 let n=0
 handler=async cmd=>{
  if(cmd!=='process_picture')return null
  n++
  if(n===1)abort.abort()
  return OUT
 }
 const images=[{src:PNG,alt:'x'},{src:PNG+'Y',alt:'y'}]
 const res=await M.watermarkImages(images,{...M.defaultSettings(PNG),mark:'©'},{keep:true,signal:abort.signal})
 assert.equal(res[0].src,PNG,'in-flight watermark is discarded after cancel')
 assert.equal(res[1].src,PNG+'Y')
 assert.equal(res[1].error,'cancel')
 assert.equal(calls.filter(c=>c[0]==='keep_original').length,0)
})

test('Picture dialog explains an invalid width and stays busy while copying',async()=>{
 reset()
 let release
 handler=async cmd=>cmd==='process_picture'?new Promise(r=>{release=()=>r(OUT)}):null
 const {host,unmount}=await mount(M.React.createElement(M.Picture,{t:en,target:{src:PNG,alt:''},close(){},apply(){}}))
 await waitForPictureUi(()=>button(host,'Apply to post')&&!button(host,'Apply to post').disabled,'picture never loaded')
 const width=[...host.querySelectorAll('label')].find(l=>l.textContent.includes('Max output width')).querySelector('input')
 await setValue(width,'')
 assert.equal(button(host,'Apply to post').disabled,true)
 assert.match(host.textContent,/whole number of 1 or more/)
 await setValue(width,'800')
 // jsdom has no canvas encoder; a null blob ends the copy with an error.
 W.HTMLCanvasElement.prototype.toBlob=function(done){done(null)}
 await M.act(async()=>{button(host,'Copy').click()});await M.act(tick)
 assert.equal(button(host,'Copy').disabled,true)
 assert.equal([...host.querySelectorAll('button.primary')].at(-1).disabled,true,'apply cannot run beside a copy')
 await M.act(async()=>{release()});await M.act(tick);await M.act(tick)
 assert.equal(button(host,'Copy').disabled,false)
 await unmount()
})
