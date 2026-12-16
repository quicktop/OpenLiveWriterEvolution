// Screen capture dialog (contract #07): pure helpers plus a jsdom render against an in-memory mock
// backend that returns synthetic PNGs. No Tauri, no real capture, no real window titles.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const zh=z=>z, en=(_,e)=>e
const here=dirname(fileURLToPath(import.meta.url))

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','KeyboardEvent','MouseEvent','InputEvent','FocusEvent']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')}
dom.window.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open')}

const root=join(here,'..')
const out=mkdtempSync(join(tmpdir(),'olw-capture-test-'))
await build({
 stdin:{contents:`export * from './Capture.jsx'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'mock-tauri',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri',namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(cmd,args)=>globalThis.__invoke(cmd,args)',loader:'js'}))
 }}]
})
const C=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

// ---------------------------------------------------------------- pure helpers
test('capture request: modes, delays, window ids and areas',()=>{
 assert.deepEqual(C.captureRequest({mode:'screen'}),{mode:'screen',delay:0,hide:true,keep:false})
 assert.deepEqual(C.captureRequest({mode:'region',delay:5,hide:false,area:{x:-1920,y:0,width:1920.2,height:1080,primary:true}}),
  {mode:'screen',delay:5000,hide:false,keep:true,area:{x:-1920,y:0,width:1920,height:1080}})
 assert.deepEqual(C.captureRequest({mode:'window',delay:3,window:'-123',area:{x:0,y:0,width:5,height:5}}),{mode:'window',delay:3000,hide:true,keep:false,window:'-123'})
 assert.throws(()=>C.captureRequest({mode:'desktop'}),e=>e==='mode')
 assert.throws(()=>C.captureRequest({mode:'screen',delay:11}),e=>e==='delay')
 assert.throws(()=>C.captureRequest({mode:'screen',delay:2}),e=>e==='delay')
 for(const w of ['', '0', '12a', null, 5])assert.throws(()=>C.captureRequest({mode:'window',window:w}),e=>e==='window')
 assert.throws(()=>C.captureRequest({mode:'screen',area:{x:0,y:0,width:0,height:5}}),e=>e==='region')
})

test('capture selection geometry: pointer mapping, clipping, keyboard nudging',()=>{
 const size={width:400,height:200},box={left:10,top:20,width:200,height:100}
 assert.deepEqual(C.toImagePoint(110,70,box,size),{x:200,y:100})
 assert.deepEqual(C.toImagePoint(5,5,{left:0,top:0,width:0,height:0},size),{x:0,y:0})
 assert.deepEqual(C.selection({x:300,y:150},{x:-20,y:250},size),{x:0,y:150,width:300,height:50})
 assert.deepEqual(C.clampRect({x:399,y:-4,width:50,height:'abc'},size),{x:399,y:0,width:1,height:1})
 const r={x:0,y:0,width:10,height:10}
 assert.deepEqual(C.nudge(r,'ArrowRight',{shift:true},size),{x:10,y:0,width:10,height:10})
 assert.deepEqual(C.nudge(r,'ArrowLeft',{},size),r,'cannot leave the picture')
 assert.deepEqual(C.nudge(r,'ArrowDown',{alt:true},size),{x:0,y:0,width:10,height:11})
 assert.deepEqual(C.nudge(r,'ArrowLeft',{alt:true,shift:true},size),{x:0,y:0,width:1,height:10})
 assert.equal(C.nudge(r,'a',{},size),null)
})

test('capture backend answers are normalised and errors never echo raw text',()=>{
 const tg=C.normalizeTargets({desktop:{x:-10,y:0,width:20,height:10},displays:[{x:0,y:0,width:10,height:10,primary:1},{x:0,y:0,width:0,height:1}],
  windows:[{id:'42',title:' 範例視窗 ',x:1,y:2,width:3,height:4},{id:'x',title:'bad'},{id:'5',title:'  '}]})
 assert.deepEqual(tg,{desktop:{x:-10,y:0,width:20,height:10},displays:[{x:0,y:0,width:10,height:10,primary:true}],windows:[{id:'42',title:'範例視窗',x:1,y:2,width:3,height:4}]})
 assert.deepEqual(C.normalizeTargets(null),{desktop:null,displays:[],windows:[]})
 assert.throws(()=>C.normalizeShot({src:'data:image/jpeg;base64,AA',width:1,height:1}),e=>e==='failed')
 assert.throws(()=>C.normalizeShot({src:'data:image/png;base64,AA',width:0,height:1}),e=>e==='failed')
 assert.match(C.errorText(en,'minimized'),/minimised/)
 assert.match(C.errorText(zh,'too-large'),/單一螢幕/)
 const secret='C:\\Users\\secret GDI failure'
 assert.ok(!C.errorText(en,secret).includes('secret'))
 assert.ok(!C.errorText(en,new Error(secret)).includes('secret'))
 assert.equal(C.defaultAlt(en,new Date(2026,0,2,3,4)),'Screenshot 2026-01-02 03:04')
 assert.equal(C.displayLabel(zh,{width:10,height:20,primary:true},0),'螢幕 1（主要） · 10×20')
})

// ---------------------------------------------------------------- jsdom render
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const settle=async(ms=10)=>{for(let i=0;i<4;i++)await C.act(()=>sleep(ms))}
const fire=async(el,ev)=>{assert.ok(el,'element exists');await C.act(async()=>{el.dispatchEvent(ev)});await settle()}
const click=el=>fire(el,new dom.window.MouseEvent('click',{bubbles:true}))
const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent.trim()===text)
async function setValue(el,value){
 const proto=el.tagName==='SELECT'?dom.window.HTMLSelectElement.prototype:dom.window.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value)
 await fire(el,new dom.window.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))
}

// A 1×1 transparent PNG; the mock never looks at real pixels.
const PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg=='
function backend({fail}={}){
 const calls=[]
 g.__invoke=async(cmd,args)=>{
  calls.push([cmd,args])
  if(cmd==='capture_targets')return {desktop:{x:-100,y:0,width:300,height:100},
   displays:[{x:0,y:0,width:200,height:100,primary:true},{x:-100,y:0,width:100,height:100,primary:false}],
   windows:[{id:'1001',title:'Synthetic window A',x:0,y:0,width:50,height:40},{id:'1002',title:'Synthetic window B',x:5,y:5,width:60,height:30}]}
  if(cmd==='capture_take'){
   if(fail)throw fail
   const r=args.request
   if(r.mode==='window')return {src:PNG,width:50,height:40,x:0,y:0}
   const a=r.area||{x:-100,y:0,width:300,height:100}
   return {src:PNG,...a}
  }
  if(cmd==='capture_crop')return {src:PNG,width:args.rect.width,height:args.rect.height,x:args.rect.x-100,y:args.rect.y}
  if(cmd==='capture_clear')return null
  throw Error('unexpected '+cmd)
 }
 return calls
}

async function mount(){
 const host=document.createElement('div');document.body.append(host)
 const r=C.createRoot(host),inserted=[],closed={n:0}
 await C.act(async()=>{r.render(C.React.createElement(C.Capture,{t:en,close:()=>closed.n++,insert:v=>inserted.push(v)}))})
 await settle()
 return {host,inserted,closed,unmount:()=>C.act(()=>r.unmount()).then(()=>host.remove())}
}
const radio=(host,v)=>host.querySelector(`input[name=cap-mode][value=${v}]`)
const takes=calls=>calls.filter(c=>c[0]==='capture_take')

test('capture dialog: nothing is captured until the user clicks Capture; full screen inserts PNG',async()=>{
 const calls=backend(),v=await mount()
 assert.deepEqual(calls.map(c=>c[0]),['capture_targets'],'opening only lists targets')
 assert.ok(v.host.querySelector('dialog[open]'))
 await setValue(v.host.querySelector('.cap-options select'),'1')
 await click(button(v.host,'Capture'))
 assert.deepEqual(takes(calls)[0][1],{request:{mode:'screen',delay:0,hide:true,keep:false,area:{x:-100,y:0,width:100,height:100}}})
 assert.match(v.host.textContent,/100×100 PNG/)
 const altInput=v.host.querySelector('.cap-result input')
 await setValue(altInput,'  Test alt ')
 await click(button(v.host,'Insert'))
 assert.deepEqual(v.inserted,[{src:PNG,alt:'Test alt'}])
 assert.equal(v.closed.n,1)
 await v.unmount()
 await settle()
 assert.equal(calls.at(-1)[0],'capture_clear','the kept frame is released on close')
})

test('capture dialog: window mode needs a chosen window and passes delay',async()=>{
 const calls=backend(),v=await mount()
 await click(radio(v.host,'window'))
 assert.ok(button(v.host,'Capture').disabled,'no window chosen yet')
 const sel=v.host.querySelector('.cap-windows select')
 assert.deepEqual([...sel.options].map(o=>o.textContent),['Choose a window…','Synthetic window A','Synthetic window B'])
 await setValue(sel,'1002')
 const delay=[...v.host.querySelectorAll('.cap-options select')].at(-1)
 await setValue(delay,'3')
 await click(v.host.querySelector('.cap-check input'))
 await click(button(v.host,'Capture'))
 assert.deepEqual(takes(calls)[0][1].request,{mode:'window',delay:3000,hide:false,keep:false,window:'1002'})
 assert.ok(button(v.host,'Insert'))
 await click(button(v.host,'Retake'))
 assert.ok(button(v.host,'Capture'))
 await v.unmount()
})

test('capture dialog: region is selected by drag, keyboard and fields, then cropped natively',async()=>{
 const calls=backend(),v=await mount()
 await click(radio(v.host,'region'))
 await click(button(v.host,'Capture'))
 assert.equal(takes(calls)[0][1].request.keep,true)
 const stage=v.host.querySelector('.cap-stage')
 stage.getBoundingClientRect=()=>({left:0,top:0,width:150,height:50,right:150,bottom:50})
 // Displayed at half size: client (10,5)->(20,10), (60,30)->(120,60).
 const pe=(type,x,y)=>Object.assign(new dom.window.MouseEvent(type,{bubbles:true,clientX:x,clientY:y,button:0}),{pointerId:1})
 await fire(stage,pe('pointerdown',10,5))
 await fire(stage,pe('pointermove',40,20))
 await fire(stage,pe('pointerup',60,30))
 const nums=()=>[...v.host.querySelectorAll('.cap-fields input')].map(i=>+i.value)
 assert.deepEqual(nums(),[20,10,100,50])
 await fire(stage,new dom.window.KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true}))
 assert.deepEqual(nums(),[30,10,100,50])
 await setValue(v.host.querySelectorAll('.cap-fields input')[3],'500')
 assert.deepEqual(nums(),[30,10,100,90],'height clamps to the picture')
 await fire(stage,new dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
 const crops=calls.filter(c=>c[0]==='capture_crop')
 assert.deepEqual(crops.map(c=>c[1]),[{rect:{x:30,y:10,width:100,height:90}}])
 assert.match(v.host.textContent,/100×90 PNG/)
 await click(button(v.host,'Reselect'))
 assert.ok(button(v.host,'Crop'),'back to the kept frame without a new capture')
 assert.equal(takes(calls).length,1)
 await v.unmount()
})

test('capture dialog: backend errors are shown as friendly text and the dialog stays usable',async()=>{
 backend({fail:'minimized'})
 const v=await mount()
 await click(button(v.host,'Capture'))
 assert.match(v.host.querySelector('[role=alert]').textContent,/minimised/)
 assert.ok(!button(v.host,'Capture').disabled)
 backend({fail:'GDI said C:\\private'})
 await click(button(v.host,'Capture'))
 assert.equal(v.host.querySelector('[role=alert]').textContent,'Capture failed. Please try again.')
 await click(button(v.host,'Cancel'))
 assert.equal(v.closed.n,1)
 assert.equal(v.inserted.length,0)
 await v.unmount()
})
