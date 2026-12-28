// #3 alpha.24-27 UI in jsdom: trim white edges (native + fallback), frame presets, magnifier tool,
// layer duplicate/rotate/align with undo, and autoPaste output.presetId. invoke is stubbed.
// No Tauri, no network: invoke is stubbed, canvas and Image are minimal fakes.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {savePreset} from '../picture-tools.js'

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
const out=mkdtempSync(join(tmpdir(),'olw-picture-transform-ui-'))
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
const tick=()=>new Promise(r=>setTimeout(r,5))
const reset=()=>{calls.length=0;drawn.length=0;localStorage.clear();handler=async cmd=>cmd==='process_picture'?OUT:null}
const requests=()=>calls.filter(c=>c[0]==='process_picture').map(c=>c[1].request)
// WebView fallback for trimming reads pixels: a white 1600×1200 picture with content at x 400..1199, y 300..899.
const baseGet=W.HTMLCanvasElement.prototype.getContext
W.HTMLCanvasElement.prototype.getContext=function(...a){
 const c=baseGet.apply(this,a)
 if(!('getImageData' in c))c.getImageData=(x,y,w,h)=>{const d=new Uint8ClampedArray(w*h*4).fill(255);for(let yy=300;yy<900;yy++)for(let xx=400;xx<1200;xx++){const i=(yy*w+xx)*4;d[i]=d[i+1]=d[i+2]=0};return {data:d}}
 return c
}

async function mount(el){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 await M.act(async()=>{r.render(el)});await M.act(tick)
 return {host,unmount:()=>M.act(()=>r.unmount())}
}
const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(text))
const labelled=(host,text,sel='select')=>[...host.querySelectorAll('label')].find(l=>l.textContent.startsWith(text))?.querySelector(sel)
const setValue=(el,v)=>{
 const proto=el.tagName==='SELECT'?W.HTMLSelectElement.prototype:W.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v)
 el.dispatchEvent(new W.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))
}
async function editor(apply=()=>{}){
 const m=await mount(M.React.createElement(M.Picture,{t:en,target:{src:PNG,alt:''},close(){},apply}))
 // A synthetic input can change a disabled slider before the initial undo snapshot exists.
 const rotation=labelled(m.host,'Free image rotation','input')
 for(let i=0;i<200&&rotation.disabled;i++)await M.act(tick)
 assert.equal(rotation.disabled,false,'Picture must finish loading before editing')
 const canvas=m.host.querySelector('canvas')
 canvas.getBoundingClientRect=()=>({left:0,top:0,width:400,height:300,right:400,bottom:300})
 const fire=(type,x,y,o={})=>canvas.dispatchEvent(new W.MouseEvent(type,{bubbles:true,clientX:x,clientY:y,...o}))
 const drag=async(x1,y1,x2,y2,o)=>{await M.act(async()=>{fire('pointerdown',x1,y1)});await M.act(async()=>{fire('pointermove',x2,y2,o)});await M.act(async()=>{fire('pointerup',x2,y2)})}
 return {...m,canvas,fire,drag}
}

test('Trim white edges: native bounds become an undoable crop; WebView fallback when missing',async()=>{
 reset()
 handler=async cmd=>cmd==='trim_picture'?{x:160,y:120,width:1280,height:960,imageWidth:1600,imageHeight:1200}:cmd==='process_picture'?OUT:null
 const {host,unmount}=await editor()
 await M.act(async()=>{button(host,'Crop').click()})
 assert.equal(button(host,'Reset crop').disabled,true)
 await M.act(async()=>{button(host,'Trim white edges').click()});await M.act(tick)
 assert.deepEqual(calls.find(c=>c[0]==='trim_picture')[1],{request:{src:PNG,tolerance:12}})
 assert.equal(button(host,'Reset crop').disabled,false);assert.match(host.textContent,/White edges trimmed/)
 assert.match(host.textContent,/Output 1280×960/,'crop applied: 80% of 1600×1200')
 await M.act(async()=>{button(host,'Undo').click()})
 assert.equal(button(host,'Reset crop').disabled,true,'undo restores the full picture')
 // Older build: the command is missing → pixels are scanned in the WebView.
 handler=async cmd=>{if(cmd==='trim_picture')throw new Error('Command trim_picture not found');return cmd==='process_picture'?OUT:null}
 await M.act(async()=>{button(host,'Trim white edges').click()});await M.act(tick)
 assert.equal(button(host,'Reset crop').disabled,false)
 assert.match(host.textContent,/Output 800×600/)
 // A blank picture reports nothing to trim and keeps the crop.
 handler=async cmd=>cmd==='trim_picture'?null:null
 await M.act(async()=>{button(host,'Reset crop').click()})
 await M.act(async()=>{button(host,'Trim white edges').click()});await M.act(tick)
 assert.match(host.textContent,/No white edges to trim/);assert.equal(button(host,'Reset crop').disabled,true)
 await unmount()
})

test('Border & shadow preset is sent as effects, kept in the recipe and undoable',async()=>{
 reset()
 const {host,unmount}=await editor()
 const frame=labelled(host,'Border & shadow');assert.equal(frame.value,'none')
 await M.act(async()=>{setValue(frame,'card')})
 assert.equal(labelled(host,'Border & shadow').value,'card')
 await M.act(async()=>{button(host,'Compare output size').click()});await M.act(tick)
 assert.deepEqual(requests()[0].effects,{border:1,color:'#dddddd',radius:12,shadow:10})
 await M.act(async()=>{button(host,'Undo').click()})
 assert.equal(labelled(host,'Border & shadow').value,'none')
 await unmount()
})

test('Magnifier tool bakes the enlarged region into the source, not the mask',async()=>{
 reset()
 const {host,unmount,drag}=await editor()
 await M.act(async()=>{button(host,'Magnifier').click()})
 assert.match(host.textContent,/drag the lens/)
 await drag(40,30,80,60)
 assert.match(host.querySelector('.pic-layers').textContent,/Magnifier/)
 await M.act(async()=>{host.querySelector('.pic-layers ul[role=listbox] .pic-layer-name').click()})
 const zoom=labelled(host,'Zoom','input');assert.ok(zoom,'zoom slider for the selected magnifier')
 await M.act(async()=>{setValue(zoom,'3')});assert.match(host.querySelector('.pic-layer-edit').textContent,/Zoom 3×/)
 drawn.length=0
 await M.act(async()=>{button(host,'Compare output size').click()});await M.act(tick)
 const [req]=requests();assert.equal(req.mask,undefined,'nothing for the overlay mask')
 assert.notEqual(req.src,PNG,'source redrawn with the lens');assert.ok(drawn.some(c=>c[0]==='clip'))
 await unmount()
})

test('Layer duplicate (button and Ctrl+D), rotate, align and snap are reversible steps',async()=>{
 reset()
 const {host,unmount,canvas,drag,fire}=await editor()
 await M.act(async()=>{button(host,'Rectangle').click()})
 await drag(40,30,120,90)
 await M.act(async()=>{button(host,'Select / move').click()})
 await M.act(async()=>{host.querySelector('.pic-layers ul[role=listbox] .pic-layer-name').click()})
 const count=()=>host.querySelectorAll('.pic-layers ul[role=listbox] li').length
 await M.act(async()=>{button(host,'Duplicate').click()});assert.equal(count(),2)
 await M.act(async()=>{canvas.dispatchEvent(new W.KeyboardEvent('keydown',{bubbles:true,key:'d',ctrlKey:true}))});assert.equal(count(),3)
 await M.act(async()=>{host.querySelector('button[aria-label="Rotate right"]').click()})
 assert.match(host.querySelector('.pic-layer-edit').textContent,/Rotate 15°/)
 await M.act(async()=>{setValue(labelled(host,'Rotate','input'),'40')})
 await M.act(async()=>{setValue(labelled(host,'Rotate','input'),'45')})
 assert.match(host.querySelector('.pic-layer-edit').textContent,/Rotate 45°/)
 await M.act(async()=>{button(host,'Undo').click()})
 assert.match(host.querySelector('.pic-layer-edit').textContent,/Rotate 15°/,'a slider drag is one step')
 await M.act(async()=>{button(host,'Undo').click()});await M.act(async()=>{button(host,'Undo').click()})
 assert.equal(count(),2,'duplicate undone')
 // Align, then drag with snapping: guides are drawn while moving and vanish afterwards.
 await M.act(async()=>{host.querySelector('.pic-layers ul[role=listbox] .pic-layer-name').click()})
 await M.act(async()=>{setValue(host.querySelector('select[aria-label="Align to picture"]'),'left')})
 assert.ok(host.querySelector('.pic-tools.sub input[type=checkbox]').checked,'snap on by default')
 drawn.length=0
 const w=canvas.width,h=canvas.height,k=400/w
 await M.act(async()=>{fire('pointerdown',4*k,(.2*h+1)*k)})
 // Left edge 0 → .305: snaps to the other rectangle's right edge (.3) and shows a guide there.
 await M.act(async()=>{fire('pointermove',(4+w*.305)*k,(.2*h+1)*k)})
 assert.ok(drawn.some(c=>c[0]==='setLineDash'&&c[1]?.[0]===4&&c[1]?.[1]===3),'guide drawn')
 assert.ok(drawn.some(c=>c[0]==='lineTo'&&Math.abs(c[1]-w*.3)<.5&&c[2]===h),'vertical guide at x=.3')
 assert.ok(drawn.some(c=>c[0]==='strokeRect'&&Math.abs(c[1]-w*.3)<.5),'layer snapped to .3')
 // Alt moves freely.
 drawn.length=0
 await M.act(async()=>{fire('pointermove',(4+w*.305)*k,(.2*h+1)*k,{altKey:true})})
 assert.ok(drawn.some(c=>c[0]==='strokeRect'&&Math.abs(c[1]-w*.305)<.5),'Alt skips snapping')
 await M.act(async()=>{fire('pointerup',(4+w*.305)*k,(.2*h+1)*k)})
 drawn.length=0;await M.act(async()=>{button(host,'Undo').click()})
 assert.ok(drawn.some(c=>c[0]==='strokeRect'&&c[1]===0),'undo returns the layer to its aligned position')
 await unmount()
})

test('autoPaste honours output.presetId and leaves it out of the render request',async()=>{
 reset()
 const shop=savePreset(localStorage,{name:'Shop',width:640,format:'jpeg',quality:70})
 assert.equal(await M.autoPaste(PNG,'blog-a'),PNG,'legacy: off without presetId');assert.equal(calls.length,0)
 assert.equal(await M.autoPaste(PNG,'blog-a',{presetId:shop.id,exportName:'hero.jpg',quality:60}),OUT)
 const [req]=requests()
 assert.deepEqual([req.width,req.format,req.quality],[640,'jpeg',60])
 assert.ok(!('presetId' in req)&&!('exportName' in req))
 calls.length=0
 assert.equal(await M.autoPaste(PNG,'blog-a',{presetId:'none'}),PNG);assert.equal(calls.length,0)
 assert.equal(await M.autoPaste(PNG,{accountId:'blog-a',presetId:shop.id}),OUT,'legacy object form too')
})

test('Shift-click groups layers and group selection, nudging and ungrouping are reversible',async()=>{
 reset()
 const {host,unmount,canvas,drag}=await editor()
 await M.act(async()=>{button(host,'Rectangle').click()})
 await drag(40,30,120,90)
 await drag(200,120,280,180)
 const rows=()=>[...host.querySelectorAll('[role=option]')]
 const picked=()=>rows().filter(row=>row.getAttribute('aria-selected')==='true')
 await M.act(async()=>{rows()[0].click()})
 await M.act(async()=>{rows()[1].dispatchEvent(new W.MouseEvent('click',{bubbles:true,shiftKey:true}))})
 assert.equal(picked().length,2)
 await M.act(async()=>{button(host,'Group').click()})
 assert.equal(host.querySelectorAll('abbr[title=Grouped]').length,2)
 await M.act(async()=>{rows()[0].click()})
 assert.equal(picked().length,0)
 await M.act(async()=>{rows()[1].click()})
 assert.equal(picked().length,2)
 const key=k=>canvas.dispatchEvent(new W.KeyboardEvent('keydown',{bubbles:true,key:k}))
 drawn.length=0
 await M.act(async()=>{key('ArrowRight')})
 assert.ok(drawn.some(c=>c[0]==='strokeRect'&&Math.abs(c[1]-canvas.width*.105)<.001))
 assert.ok(drawn.some(c=>c[0]==='strokeRect'&&Math.abs(c[1]-canvas.width*.505)<.001))
 drawn.length=0
 await M.act(async()=>{button(host,'Undo').click()})
 assert.ok(drawn.some(c=>c[0]==='strokeRect'&&Math.abs(c[1]-canvas.width*.1)<.001))
 await M.act(async()=>{button(host,'Ungroup').click()})
 assert.equal(host.querySelectorAll('abbr[title=Grouped]').length,0)
 await M.act(async()=>{button(host,'Undo').click()})
 assert.equal(host.querySelectorAll('abbr[title=Grouped]').length,2)
 await unmount()
})

test('Free rotation, spotlight, numbered arrow and opaque redaction reach the export pipeline',async()=>{
 reset()
 const {host,unmount,drag}=await editor()
 const rotation=labelled(host,'Free image rotation','input')
 await M.act(async()=>{setValue(rotation,'32.5')})
 assert.equal(rotation.value,'32.5')
 await M.act(async()=>{button(host,'Undo').click()})
 assert.equal(rotation.value,'0')
 await M.act(async()=>{button(host,'Redo').click()})
 assert.equal(rotation.value,'32.5')
 for(const [tool,points] of [['Spotlight',[30,40,100,100]],['Numbered arrow',[90,100,130,190]],['Opaque redaction',[40,30,80,90]],['Magnifier',[30,20,100,100]]]){
  await M.act(async()=>{button(host,tool).click()})
  await drag(...points)
 }
 drawn.length=0
 await M.act(async()=>{button(host,'Compare output size').click()});await M.act(tick)
 const [request]=requests()
 assert.notEqual(request.src,PNG)
 assert.ok(request.mask)
 assert.ok(drawn.some(c=>c[0]==='rotate'&&Math.abs(c[1]-32.5*Math.PI/180)<1e-8))
 assert.ok(drawn.some(c=>c[0]==='fill'&&c[1]==='evenodd'))
 assert.ok(drawn.some(c=>c[0]==='fillText'&&c[1]==='1'))
 const fillIndexes=drawn.flatMap((c,i)=>c[0]==='fillRect'?[i]:[])
 const clip=drawn.findIndex(c=>c[0]==='clip')
 assert.ok(fillIndexes[0]<clip&&clip<fillIndexes.at(-1),'opaque cover precedes magnifier sampling and is drawn again in the mask')
 await unmount()
})

test('Batch watermark previews settings immediately and shares geometry with the exported mask',async()=>{
 reset()
 globalThis.FileReader=W.FileReader
 let inserted
 const {host,unmount}=await mount(M.React.createElement(M.PictureBatch,{t:en,initialMode:'watermark',close(){},insert(items){inserted=items}}))
 const file=host.querySelector('input[type=file]')
 const images=[new W.File(['1'],'first.png',{type:'image/png'}),new W.File(['2'],'second.png',{type:'image/png'})]
 await M.act(async()=>{
  Object.defineProperty(file,'files',{value:images,configurable:true})
  file.dispatchEvent(new W.Event('change',{bubbles:true}))
 })
 for(let i=0;i<12&&!host.querySelector('.batch-watermark-preview select');i++)await M.act(tick)
 const preview=host.querySelector('.batch-watermark-preview canvas')
 const picker=host.querySelector('.batch-watermark-preview select')
 assert.ok(preview&&picker)
 await M.act(async()=>{setValue(picker,picker.options[1].value)})
 const mark=host.querySelector('input[placeholder="©"]')
 drawn.length=0
 await M.act(async()=>{setValue(mark,'© batch')})
 const markDraw=drawn.find(c=>c[0]==='fillText'&&c[1]==='© batch')
 assert.ok(markDraw,'settings render a watermark without encoding')
 assert.equal(requests().length,0)
 drawn.length=0
 await M.act(async()=>{button(host,'Process & insert').click()})
 for(let i=0;i<12&&!inserted;i++)await M.act(tick)
 assert.equal(inserted.length,2)
 assert.ok(requests().every(r=>r.mask))
 assert.deepEqual(drawn.find(c=>c[0]==='fillText'&&c[1]==='© batch'),markDraw)
 await unmount()
})
