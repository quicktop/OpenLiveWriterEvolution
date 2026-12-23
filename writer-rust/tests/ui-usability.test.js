// Ribbon / editor toolbar usability: popover placement, Escape focus return and the narrow-window styles.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const dom=new JSDOM('<!doctype html><div></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','DOMParser','Event','KeyboardEvent','MouseEvent','requestAnimationFrame','cancelAnimationFrame','localStorage']){
 if(!(k in g)||k==='navigator'||k==='localStorage')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-usability-test-'))
await build({
 stdin:{contents:`export {Ribbon} from './Ribbon.jsx'
export {fitPopover} from './EditorToolbar.jsx'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

// A popover whose box follows the styles fitPopover applies, inside a fixed-size window.
function popover({view,anchorTop,left,width,height}){
 Object.defineProperty(window,'innerWidth',{configurable:true,value:view[0]})
 Object.defineProperty(window,'innerHeight',{configurable:true,value:view[1]})
 const anchor=document.createElement('span'),el=document.createElement('div');anchor.append(el)
 anchor.getBoundingClientRect=()=>({top:anchorTop,bottom:anchorTop+30})
 el.getBoundingClientRect=()=>{
  const [dx=0,dy=0]=el.style.translate.split(' ').map(parseFloat).map(v=>v||0)
  const h=el.style.maxHeight?Math.min(height,parseFloat(el.style.maxHeight)):height,top=anchorTop+36+dy
  return {left:left+dx,right:left+dx+width,top,bottom:top+h,width,height:h}
 }
 M.fitPopover(el)
 return {el,rect:el.getBoundingClientRect()}
}
const inside=(r,[w,h])=>r.left>=0&&r.top>=0&&r.right<=w&&r.bottom<=h

test('toolbar popover stays inside the window',()=>{
 for(const c of [
  {view:[1280,800],anchorTop:315,left:970,width:300,height:560}, // too tall and at the right edge
  {view:[360,500],anchorTop:345,left:12,width:336,height:212},    // opens upwards
  {view:[480,360],anchorTop:234,left:350,width:210,height:193},
  {view:[320,500],anchorTop:100,left:-40,width:280,height:120}
 ]){
  const {rect}=popover(c)
  assert.ok(inside(rect,c.view),JSON.stringify([c,rect]))
 }
 const fits=popover({view:[1280,800],anchorTop:200,left:100,width:210,height:120})
 assert.equal(fits.el.style.translate,'');assert.equal(fits.el.style.maxHeight,'')
})

const click=el=>M.act(async()=>el.dispatchEvent(new window.MouseEvent('click',{bubbles:true})))
const escape=el=>M.act(async()=>el.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true})))

test('ribbon panels and menu close with Escape and give focus back',async()=>{
 const el=document.createElement('div');document.body.append(el)
 const r=M.createRoot(el)
 await M.act(async()=>r.render(M.React.createElement(M.Ribbon,{t:(_,e)=>e,actions:{save(){}}})))
 for(const [name,panel] of [['ribbon-qat-customize','.olw-rb-qatpanel:not(.olw-rb-layout)'],['ribbon-customize','.olw-rb-layout']]){
  const trigger=el.querySelector(`[name="${name}"]`)
  // Escape while focus is still on the button that opened the panel.
  trigger.focus();await click(trigger);assert.ok(el.querySelector(panel),name)
  await escape(trigger);assert.equal(el.querySelector(panel),null,name)
  assert.equal(document.activeElement,trigger,name)
  // Escape from a control inside the panel.
  await click(trigger)
  const inner=el.querySelector(panel).querySelector('button:not(:disabled),input,summary');inner.focus()
  await escape(inner);assert.equal(el.querySelector(panel),null,name)
  assert.equal(document.activeElement,trigger,name)
 }
 const command=el.querySelector('[data-qat="save"]')
 command.focus()
 await M.act(async()=>command.dispatchEvent(new window.MouseEvent('contextmenu',{bubbles:true,cancelable:true})))
 const item=el.querySelector('.olw-rb-menu button');assert.ok(item)
 await escape(item);assert.equal(el.querySelector('.olw-rb-menu'),null);assert.equal(document.activeElement,command)
 await M.act(async()=>r.unmount());el.remove()
})

test('component styles cover dark theme and narrow windows',()=>{
 const read=f=>readFileSync(join(root,f),'utf8')
 assert.match(read('EditorToolbar.css'),/data-theme=dark\] :is\(\.etb,\.etb-pop,\.etb-float\)\{background:/)
 assert.match(read('Ribbon.css'),/max-width:980px\)\{[^\n]*\.olw-rb-qat\{position:relative;overflow:visible/)
})
