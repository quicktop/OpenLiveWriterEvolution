// SourceTools dialog (#03) in jsdom: working copy only reaches apply() on explicit Apply,
// checks/format/find/markdown flows, error gate, undo/reset. Workers and libs are injected.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','Event','MouseEvent','KeyboardEvent','InputEvent'])
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-srctools-test-'))
await build({
 stdin:{contents:`export {SourceTools} from './SourceTools.jsx'
export {regexJob} from './source-tools.js'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 external:['marked','turndown'],define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const en=(_,e)=>e
// In-thread fake worker (async reply) so the dialog flow is tested without real threads.
const fakeWorker=()=>{const w={onmessage:null,onerror:null,terminated:false,postMessage:d=>setTimeout(()=>!w.terminated&&w.onmessage?.({data:M.regexJob(d)}),0),terminate(){w.terminated=true}};return w}
const libs={
 turndown:async()=>class{keep(){}turndown(h){return h.replace(/<h1>(.*?)<\/h1>/g,'# $1\n\n').replace(/<p[^>]*>(.*?)<\/p>/g,'$1').trim()}},
 marked:async()=>({parse:s=>s.split('\n\n').map(b=>b.startsWith('# ')?`<h1>${b.slice(2)}</h1>`:`<p>${b}</p>`).join('')})
}
async function mount(html,extra={}){
 const box=document.createElement('div');document.body.append(box)
 const applied=[],closed=[]
 const r=M.createRoot(box)
 await M.act(async()=>r.render(M.React.createElement(M.SourceTools,{t:en,html,apply:h=>applied.push(h),close:()=>closed.push(1),libs,createWorker:fakeWorker,...extra})))
 return {box,applied,closed,unmount:()=>M.act(()=>{r.unmount();box.remove()})}
}
const btn=(box,text)=>{const all=[...box.querySelectorAll('button')];return all.find(b=>b.textContent.trim()===text)||all.find(b=>b.textContent.startsWith(text))}
async function click(el){assert.ok(el,'button exists');await M.act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))})}
async function type(el,value){
 const proto=el.tagName==='SELECT'?dom.window.HTMLSelectElement.prototype:el.tagName==='TEXTAREA'?dom.window.HTMLTextAreaElement.prototype:dom.window.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,el.type==='checkbox'?'checked':'value').set.call(el,value)
 await M.act(async()=>{el.dispatchEvent(new dom.window.Event(el.type==='checkbox'?'click':'change',{bubbles:true}));el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))})
}
const source=box=>box.querySelector('.srctools-source')
const settle=()=>M.act(async()=>{await new Promise(r=>setTimeout(r,5))})

test('srctools dialog is accessible, lists issues and never applies without changes',async()=>{
 const {box,applied,closed,unmount}=await mount('<div><span>a</div><img src="x.png">')
 const d=box.querySelector('dialog.srctools')
 assert.equal(d.getAttribute('aria-labelledby'),'srctools-title')
 assert.ok(d.open||d.hasAttribute('open'))
 const tabs=[...box.querySelectorAll('[role=tab]')]
 assert.equal(tabs.length,4);assert.equal(tabs[0].getAttribute('aria-selected'),'true')
 assert.match(tabs[0].textContent,/Check \(2\)/)
 assert.equal(box.querySelectorAll('.srctools-issues li.srctools-error').length,1)
 assert.match(box.querySelector('.srctools-issues').textContent,/Line 1, col 6: <span> is not closed before <\/div>/)
 assert.ok(btn(box,'Apply to post').disabled)
 await M.act(async()=>{box.querySelector('[role=tablist]').dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))})
 assert.equal(box.querySelector('[role=tab][aria-selected=true]').textContent,'Format')
 await click(btn(box,'Cancel'))
 assert.deepEqual([applied.length,closed.length],[0,1])
 await unmount()
})

test('srctools format, undo, reset and explicit apply',async()=>{
 const src='<div><p>a</p><ul><li>b</li></ul></div>'
 const {box,applied,closed,unmount}=await mount(src)
 await click(btn(box,'Format'))
 await click(btn(box,'Re-indent'))
 assert.equal(source(box).value,'<div>\n  <p>a</p>\n  <ul>\n    <li>b</li>\n  </ul>\n</div>')
 assert.equal(applied.length,0,'nothing reaches the editor before Apply')
 await click(btn(box,'Undo'))
 assert.equal(source(box).value,src)
 await type(source(box),src+'<p>c</p>')
 await type(source(box),src+'<p>cd</p>')
 await click(btn(box,'Undo'))
 assert.equal(source(box).value,src,'typing is one undo step')
 await type(source(box),'<p>x</p>')
 await click(btn(box,'Reset'))
 assert.equal(source(box).value,src)
 await type(source(box),'<p>new</p>')
 await click(btn(box,'Apply to post'))
 assert.deepEqual(applied,['<p>new</p>']);assert.equal(closed.length,1)
 await unmount()
})

test('srctools errors gate Apply behind an explicit confirmation',async()=>{
 const {box,applied,unmount}=await mount('<p>ok</p>')
 await type(source(box),'<div><p>broken')
 const apply=btn(box,'Apply to post')
 assert.ok(apply.disabled)
 const force=box.querySelector('.srctools-force input')
 assert.match(box.querySelector('.srctools-force').textContent,/Apply despite 1 error/)
 await type(force,true)
 assert.ok(!btn(box,'Apply to post').disabled)
 await click(btn(box,'Apply to post'))
 assert.deepEqual(applied,['<div><p>broken'])
 await unmount()
})

test('srctools find and replace run through the bounded worker',async()=>{
 const {box,applied,unmount}=await mount('<p>cat</p>\n<p>Cat</p>')
 await click(btn(box,'Find & replace'))
 const [find,rep]=box.querySelectorAll('.srctools-form input:not([type])')
 await type(find,'cat');await type(rep,'dog')
 await click(btn(box,'Find'));await settle()
 assert.match(box.querySelector('.srctools-panel').textContent,/2 match\(es\)/)
 assert.deepEqual([...box.querySelectorAll('.srctools-matches li')].map(l=>l.textContent),['Line 1: cat','Line 2: Cat'])
 const matchCase=[...box.querySelectorAll('.srctools-opts input')][1]
 await type(matchCase,true)
 await click(btn(box,'Replace all'));await settle()
 assert.equal(source(box).value,'<p>dog</p>\n<p>Cat</p>')
 assert.match(box.querySelector('.srctools-status').textContent,/Replaced 1 match/)
 assert.equal(applied.length,0)
 await unmount()
})

test('srctools runaway pattern times out without touching the working copy',async()=>{
 const hang=()=>({onmessage:null,postMessage(){},terminate(){}})
 const {box,unmount}=await mount('<p>aaaa</p>',{createWorker:hang,timeout:30})
 await click(btn(box,'Find & replace'))
 await type(box.querySelector('.srctools-form input:not([type])'),'(a+)+$')
 await click(btn(box,'Replace all'));await M.act(async()=>{await new Promise(r=>setTimeout(r,60))})
 assert.match(box.querySelector('.srctools-status').textContent,/stopped after 30 ms/)
 assert.equal(source(box).value,'<p>aaaa</p>')
 await unmount()
})

test('srctools markdown requires a fresh preview before use, preview is sandboxed',async()=>{
 const {box,applied,unmount}=await mount('<h1>T</h1><p class="lead">Body</p>')
 await click(btn(box,'Markdown'))
 assert.ok(btn(box,'Use in working copy').disabled)
 await click(btn(box,'Convert HTML to Markdown'))
 const md=box.querySelector('.srctools-md')
 assert.equal(md.value,'# T\n\nBody')
 await click(btn(box,'Preview'))
 const frame=box.querySelector('iframe.srctools-preview')
 assert.equal(frame.getAttribute('sandbox'),'')
 assert.match(frame.getAttribute('srcdoc'),/default-src 'none'.*<h1>T<\/h1><p>Body<\/p>/s)
 assert.match(box.textContent,/@class 1→0/)
 await type(md,'# T\n\nBody 2')
 assert.ok(btn(box,'Use in working copy').disabled,'stale preview cannot be used')
 assert.match(box.textContent,/preview again/)
 await click(btn(box,'Preview'))
 await click(btn(box,'Use in working copy'))
 assert.equal(source(box).value,'<h1>T</h1><p>Body 2</p>')
 assert.equal(applied.length,0)
 await click(btn(box,'Apply to post'))
 assert.deepEqual(applied,['<h1>T</h1><p>Body 2</p>'])
 await unmount()
})

test('srctools reports converter load failure',async()=>{
 const {box,unmount}=await mount('<p>x</p>',{libs:{marked:()=>Promise.reject(new Error('missing')),turndown:()=>Promise.reject(new Error('missing'))}})
 await click(btn(box,'Markdown'))
 await click(btn(box,'Convert HTML to Markdown'))
 assert.match(box.querySelector('[role=alert]').textContent,/Could not load/)
 assert.equal(source(box).value,'<p>x</p>')
 await unmount()
})
