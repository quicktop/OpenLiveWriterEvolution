// EditorExperience (#1) in jsdom: status bar follows a real CodeMirror view built with
// sourceExtensions, settings reach both the view and the visual surface, commands act on the
// active view, and the visual editor gets the IME guard/invisible plugins. In-memory bundle.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','Event','MouseEvent','KeyboardEvent','InputEvent','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','localStorage','DOMRect','Range','Text','CustomEvent','Window','HTMLSelectElement','DocumentFragment','Selection'])
 if(!(k in g)||['navigator','localStorage'].includes(k))Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
g.IS_REACT_ACT_ENVIRONMENT=true
dom.window.Range.prototype.getClientRects=()=>[];dom.window.Range.prototype.getBoundingClientRect=()=>({left:0,right:0,top:0,bottom:0,width:0,height:0})
dom.window.HTMLElement.prototype.getClientRects=function(){return []}
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=await build({
 stdin:{contents:`export {EditorExperience} from './EditorExperience.jsx'
export {captureReadingPosition,restoreReadingPosition} from './reading-position.js'
export {sourceExtensions,experience,activeSourceView,EXPERIENCE_KEY,DEFAULTS} from './editor-experience.js'
export {EditorView,basicSetup} from 'codemirror'
export {html} from '@codemirror/lang-html'
export {EditorSelection} from '@codemirror/state'
export {foldedRanges} from '@codemirror/language'
export {Schema} from '@tiptap/pm/model'
export {EditorState as PMState} from '@tiptap/pm/state'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].text).toString('base64'))
test.after(()=>{M.experience.reset();dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const en=(_,e)=>e
const settle=()=>M.act(async()=>{await new Promise(r=>setTimeout(r,5))})
async function mount(props){
 const box=document.createElement('div');document.body.append(box)
 const r=M.createRoot(box)
 const render=p=>M.act(async()=>r.render(M.React.createElement(M.EditorExperience,{t:en,html:'<p>中文 hello</p>',...props,...p})))
 await render({})
 return {box,render,unmount:()=>M.act(()=>{r.unmount();box.remove()})}
}
const button=(box,label)=>[...box.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===label||b.textContent.trim()===label)
const click=el=>M.act(async()=>{assert.ok(el,'button exists');el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))})

test('source-to-split restore preserves directional selection and leaves focus on the mode button',async()=>{
 const root=document.createElement('article')
 const source=document.createElement('div')
 const split=document.createElement('div')
 const button=document.createElement('button')
 source.className='source'
 split.className='split-source'
 root.append(button,source,split)
 document.body.append(root)
 const doc='<p>第一段</p>\n<p>第二段</p>'
 const a=new M.EditorView({parent:source,doc})
 const b=new M.EditorView({parent:split,doc})
 let cancel
 try{
  a.dispatch({selection:{anchor:7,head:3}})
  button.focus()
  const snapshot=M.captureReadingPosition(1,{root})
  cancel=M.restoreReadingPosition(3,snapshot,{root})
  await new Promise(resolve=>requestAnimationFrame(resolve))
  assert.equal(b.state.selection.main.anchor,7)
  assert.equal(b.state.selection.main.head,3)
  assert.equal(document.activeElement,button)
 }finally{cancel?.();a.destroy();b.destroy();root.remove()}
})
async function choose(sel,value){
 Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype,'value').set.call(sel,String(value))
 await M.act(async()=>{sel.dispatchEvent(new dom.window.Event('change',{bubbles:true}))})
}

test('source mode: cursor status, settings and commands on the live CodeMirror view',async()=>{
 const host=document.createElement('div');document.body.append(host)
 const view=new M.EditorView({parent:host,doc:'<div>\n<p>第一</p>\n<p>第二</p>\n</div>',extensions:[M.basicSetup,M.html(),...M.sourceExtensions]})
 const ui=await mount({mode:1})
 assert.equal(M.activeSourceView(),view)
 assert.match(ui.box.querySelector('.olw-exp-cursor').textContent,/^Ln 1, Col 1$/)
 assert.match(ui.box.querySelector('.olw-exp-counts').textContent,/^7 chars · 2 words/)
 await M.act(async()=>view.dispatch({selection:{anchor:19,head:21}}))
 assert.equal(ui.box.querySelector('.olw-exp-cursor').textContent,'Ln 3, Col 6 · 2 selected')

 // Invisibles toggle: persisted, applied to the view (after a microtask) and the root element.
 await click(button(ui.box,'Show invisible characters'))
 await settle()
 assert.ok(view.dom.classList.contains('olw-invisibles'))
 assert.ok(document.documentElement.hasAttribute('data-olw-invisibles'))
 assert.equal(JSON.parse(localStorage.getItem(M.EXPERIENCE_KEY)).invisibles,true)

 await click(button(ui.box,'Layout'))
 const selects=[...ui.box.querySelectorAll('.olw-exp-panel select')]
 assert.equal(selects.length,7)
 await choose(selects[0],760)
 await choose(selects[1],'sepia')
 await choose(selects[5],18)
 await settle()
 const rootEl=document.documentElement
 assert.equal(rootEl.style.getPropertyValue('--olw-page-width'),'760px')
 assert.equal(rootEl.getAttribute('data-olw-bg'),'sepia')
 assert.match(view.dom.getAttribute('style'),/--olw-src-size:\s*18px/)

 // Multi-cursor and folding commands go to the active view.
 await M.act(async()=>view.dispatch({selection:{anchor:8}}))
 await click(button(ui.box,'Add cursor below (Ctrl+Alt+↓)'))
 assert.equal(view.state.selection.ranges.length,2)
 await M.act(async()=>view.dispatch({selection:{anchor:8}}))
 await click(button(ui.box,'Edit tag pair (Alt+Shift+\\)'))
 assert.deepEqual(view.state.selection.ranges.map(r=>view.state.sliceDoc(r.from,r.to)),['p','p'])
 await click(button(ui.box,'Fold all'))
 let folds=0;M.foldedRanges(view.state).between(0,view.state.doc.length,()=>{folds++})
 assert.ok(folds>=1)
 await click(button(ui.box,'Reset to defaults'))
 await settle()
 assert.ok(!view.dom.classList.contains('olw-invisibles'))
 assert.equal(rootEl.hasAttribute('data-olw-bg'),false)

 await M.act(async()=>{view.destroy();host.remove()})
 await settle()
 assert.equal(ui.box.querySelector('.olw-exp-cursor').textContent,'')
 assert.equal(ui.box.querySelector('.olw-exp-tools button').disabled,true)
 await ui.unmount()
 assert.equal(rootEl.hasAttribute('data-olw-exp'),false)
})

test('visual mode: paragraph cursor and plugins registered on the TipTap editor',async()=>{
 const schema=new M.Schema({nodes:{doc:{content:'block+'},paragraph:{group:'block',content:'inline*'},text:{group:'inline'},hardBreak:{group:'inline',inline:true}}})
 const doc=schema.node('doc',null,[schema.node('paragraph',null,[schema.text('第一段')]),schema.node('paragraph',null,[schema.text('第二段落')])])
 let state=M.PMState.create({doc})
 const handlers={},plugins=[]
 const editor={isDestroyed:false,get state(){return state},
  on(n,f){(handlers[n]??=new Set).add(f)},off(n,f){handlers[n]?.delete(f)},
  registerPlugin(p){plugins.push(p.spec.key.key)},unregisterPlugin(k){const i=plugins.indexOf(k.key);if(i>=0)plugins.splice(i,1)}}
 const ui=await mount({mode:0,editor})
 assert.equal(ui.box.querySelector('.olw-exp-tools'),null)
 assert.ok(plugins.some(k=>k.startsWith('olwImeGuard')))
 assert.ok(!plugins.some(k=>k.startsWith('olwInvisibles')))
 await M.act(async()=>{state=state.apply(state.tr.setSelection(state.selection.constructor.near(state.doc.resolve(9))));for(const f of handlers.selectionUpdate)f()})
 assert.equal(ui.box.querySelector('.olw-exp-cursor').textContent,'Para 2/2, Char 4')
 await click(button(ui.box,'Show invisible characters'))
 assert.ok(plugins.some(k=>k.startsWith('olwInvisibles')))
 await click(button(ui.box,'Show invisible characters'))
 assert.ok(!plugins.some(k=>k.startsWith('olwInvisibles')))
 await ui.render({t:(z)=>z})
 assert.equal(ui.box.querySelector('.olw-exp-cursor').textContent,'第 2/2 段，第 4 字')
 await ui.unmount()
 assert.equal(plugins.length,0)
})
