// SourceTools regressions: stale async results, external HTML changes, cancellation, CRLF,
// emoji/CJK find & replace and large documents. Synthetic content only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {regexJob,runBounded,checkHtml,position} from '../source-tools.js'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','Event','MouseEvent','KeyboardEvent','InputEvent'])
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-srctools-regress-'))
await build({
 stdin:{contents:`export {SourceTools} from './SourceTools.jsx'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 external:['marked','turndown'],define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const en=(_,e)=>e
// Workers that answer only when the test says so.
function manualWorkers(){
 const list=[]
 const create=()=>{const w={onmessage:null,onerror:null,terminated:false,postMessage(d){w.req=d},terminate(){w.terminated=true}};list.push(w);return w}
 const reply=i=>M.act(async()=>{const w=list[i];if(!w.terminated)w.onmessage?.({data:regexJob(w.req)})})
 return {list,create,reply}
}
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
const Turndown=class{keep(){}turndown(h){return h.replace(/<[^>]*>/g,'')}}
const marked={parse:s=>`<p>${s}</p>`}
const libs={turndown:async()=>Turndown,marked:async()=>marked}

async function mount(html,extra={}){
 const box=document.createElement('div');document.body.append(box)
 const applied=[],closed=[]
 const r=M.createRoot(box)
 let props={t:en,html,apply:h=>applied.push(h),close:()=>closed.push(1),libs,...extra}
 const render=next=>M.act(async()=>{props={...props,...next};r.render(M.React.createElement(M.SourceTools,props))})
 await render()
 let gone=false
 return {box,applied,closed,render,unmount:()=>M.act(()=>{if(!gone){gone=true;r.unmount();box.remove()}})}
}
const btn=(box,text)=>{const all=[...box.querySelectorAll('button')];return all.find(b=>b.textContent.trim()===text)||all.find(b=>b.textContent.startsWith(text))}
async function click(el){assert.ok(el,'button exists');await M.act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))})}
async function type(el,value){
 const proto=el.tagName==='TEXTAREA'?dom.window.HTMLTextAreaElement.prototype:dom.window.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,el.type==='checkbox'?'checked':'value').set.call(el,value)
 await M.act(async()=>{el.dispatchEvent(new dom.window.Event(el.type==='checkbox'?'click':'change',{bubbles:true}));el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))})
}
const source=box=>box.querySelector('.srctools-source')
const inputs=box=>box.querySelectorAll('.srctools-form input:not([type])')
async function findTab(box,find,replace=''){
 await click(btn(box,'Find & replace'))
 const [f,r]=inputs(box);await type(f,find);await type(r,replace)
}

test('a replace result that arrives after more typing does not overwrite the typing',async()=>{
 const w=manualWorkers(),m=await mount('<p>貓 🐱</p>',{createWorker:w.create,timeout:5000})
 await findTab(m.box,'貓','狗')
 await click(btn(m.box,'Replace all'))
 await type(source(m.box),'<p>貓 🐱</p>\n<p>新增段落</p>')
 await w.reply(0)
 assert.equal(source(m.box).value,'<p>貓 🐱</p>\n<p>新增段落</p>')
 assert.equal(w.list[0].terminated,true,'superseded search is cancelled')
 assert.ok(!btn(m.box,'Replace all').disabled,'search can be restarted at once')
 await click(btn(m.box,'Replace all'));await w.reply(1)
 assert.equal(source(m.box).value,'<p>狗 🐱</p>\n<p>新增段落</p>')
 assert.equal(m.applied.length,0)
 await m.unmount()
})

test('undo, reset and changed search options all discard a pending result',async()=>{
 const w=manualWorkers(),m=await mount('<p>a</p>',{createWorker:w.create,timeout:5000})
 await findTab(m.box,'a','b')
 await type(source(m.box),'<p>aa</p>')
 await click(btn(m.box,'Replace all'));await click(btn(m.box,'Undo'));await w.reply(0)
 assert.equal(source(m.box).value,'<p>a</p>')
 await type(source(m.box),'<p>aa</p>')
 await click(btn(m.box,'Replace all'));await click(btn(m.box,'Reset'));await w.reply(1)
 assert.equal(source(m.box).value,'<p>a</p>')
 await click(btn(m.box,'Replace all'));await type(inputs(m.box)[1],'c');await w.reply(2)
 assert.equal(source(m.box).value,'<p>a</p>','old replacement text is not used')
 await click(btn(m.box,'Find'));await type(inputs(m.box)[0],'p');await w.reply(3)
 assert.equal(m.box.querySelector('.srctools-matches'),null,'matches of the old query are not shown')
 await click(btn(m.box,'Find'));await w.reply(4)
 assert.ok(m.box.querySelector('.srctools-matches'))
 await type(m.box.querySelectorAll('.srctools-opts input')[1],true)
 assert.equal(m.box.querySelector('.srctools-matches'),null,'option change clears matches')
 await m.unmount()
})

test('closing the dialog cancels a running search; a double click starts only one',async()=>{
 const w=manualWorkers(),m=await mount('<p>a</p>',{createWorker:w.create,timeout:5000})
 await findTab(m.box,'a','b')
 const replace=btn(m.box,'Replace all')
 await M.act(async()=>{for(let i=0;i<2;i++)replace.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))})
 assert.equal(w.list.length,1)
 await m.unmount()
 assert.equal(w.list[0].terminated,true)
})

test('runBounded can be aborted',async()=>{
 let terminated=0
 const createWorker=()=>({postMessage(){},terminate(){terminated++}})
 const c=new AbortController(),p=runBounded({},{createWorker,signal:c.signal,timeout:5000})
 c.abort()
 await assert.rejects(p,/aborted/)
 assert.equal(terminated,1)
 const done=new AbortController();done.abort()
 await assert.rejects(runBounded({},{createWorker,signal:done.signal}),/aborted/)
 assert.equal(terminated,1,'no worker is started for an already aborted request')
})

test('a slow converter load cannot overwrite newer Markdown or newer HTML',async()=>{
 const load=deferred(),m=await mount('<p>old</p>',{libs:{...libs,turndown:()=>load.promise}})
 await click(btn(m.box,'Markdown'))
 await click(btn(m.box,'Convert HTML to Markdown'))
 await type(m.box.querySelector('.srctools-md'),'手打內容')
 await M.act(async()=>load.resolve(Turndown))
 assert.equal(m.box.querySelector('.srctools-md').value,'手打內容')
 await m.unmount()
 const load2=deferred(),n=await mount('<p>old</p>',{libs:{...libs,turndown:()=>load2.promise}})
 await click(btn(n.box,'Markdown'))
 await click(btn(n.box,'Convert HTML to Markdown'))
 await type(source(n.box),'<p>new</p>')
 await M.act(async()=>load2.resolve(Turndown))
 assert.equal(n.box.querySelector('.srctools-md').value,'')
 await n.unmount()
})

test('a Markdown preview made before the working copy changed cannot replace it',async()=>{
 const m=await mount('<p>old</p>')
 await click(btn(m.box,'Markdown'))
 await click(btn(m.box,'Convert HTML to Markdown'))
 await click(btn(m.box,'Preview'))
 assert.ok(!btn(m.box,'Use in working copy').disabled)
 await type(source(m.box),'<p>newer edit</p>')
 assert.ok(btn(m.box,'Use in working copy').disabled)
 assert.match(m.box.textContent,/preview again/)
 await click(btn(m.box,'Preview'))
 await click(btn(m.box,'Use in working copy'))
 assert.equal(source(m.box).value,'<p>old</p>')
 assert.doesNotMatch(m.box.textContent,/preview again/,'using the preview does not mark it stale')
 assert.equal(m.applied.length,0)
 await m.unmount()
})

test('CRLF source is not reported as changed and offsets match the textarea',async()=>{
 const src='<p>一</p>\r\n<p>二</p>\r\n<p>目標🎯</p>'
 const w=manualWorkers(),m=await mount(src,{createWorker:w.create,timeout:5000})
 await type(source(m.box),source(m.box).value+'x')
 await type(source(m.box),source(m.box).value.slice(0,-1))
 assert.ok(btn(m.box,'Apply to post').disabled,'typing and deleting leaves no change')
 await findTab(m.box,'目標🎯')
 await click(btn(m.box,'Find'));await w.reply(0)
 await click(m.box.querySelector('.srctools-matches button'))
 const a=source(m.box)
 assert.equal(a.value.slice(a.selectionStart,a.selectionEnd),'目標🎯')
 assert.equal(m.applied.length,0)
 await type(a,a.value.replace('目標','更新'))
 await click(btn(m.box,'Apply to post'))
 assert.deepEqual(m.applied,[src.replace('目標','更新')])
 await m.unmount()
})

test('post HTML changed behind the dialog is never overwritten silently',async()=>{
 const m=await mount('<p>v1</p>')
 await m.render({html:'<p>v2</p>'})
 assert.equal(source(m.box).value,'<p>v2</p>','an untouched working copy follows the post')
 assert.ok(btn(m.box,'Apply to post').disabled)
 await type(source(m.box),'<p>mine</p>')
 await m.render({html:'<p>v3</p>'})
 assert.equal(source(m.box).value,'<p>mine</p>')
 assert.ok(btn(m.box,'Apply to post').disabled)
 assert.match(m.box.querySelector('[role=alert]').textContent,/changed/)
 await click(btn(m.box,'Load latest'))
 assert.equal(source(m.box).value,'<p>v3</p>')
 await click(btn(m.box,'Undo'))
 assert.equal(source(m.box).value,'<p>mine</p>')
 await click(btn(m.box,'Apply to post'))
 assert.deepEqual(m.applied,['<p>mine</p>'])
 await m.unmount()
})

test('Apply calls apply only once on a double click',async()=>{
 const m=await mount('<p>a</p>')
 await type(source(m.box),'<p>b</p>')
 const apply=btn(m.box,'Apply to post')
 await M.act(async()=>{for(let i=0;i<2;i++)apply.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))})
 assert.deepEqual(m.applied,['<p>b</p>'])
 await m.unmount()
})

test('regex find and replace keep emoji intact',()=>{
 const replaced=regexJob({mode:'replace',source:'😀a',find:'x*',replace:'-',regex:true})
 assert.equal(replaced.result,'-😀-a-')
 assert.equal(regexJob({mode:'find',source:'😀a',find:'x*',regex:true}).count,3)
 assert.deepEqual(regexJob({mode:'replace',source:'😀👨‍👩‍👧',find:'^.',replace:'',regex:true}),{count:1,result:'👨‍👩‍👧'})
 const long=regexJob({mode:'find',source:'a'.repeat(199)+'😀',find:'a+😀',regex:true})
 assert.ok(long.matches[0].text.isWellFormed())
 // Patterns that are only valid without the unicode flag keep working.
 assert.equal(regexJob({mode:'find',source:'a-b',find:'a\\-b',regex:true}).count,1)
 assert.equal(regexJob({mode:'replace',source:'中文\n換行 x.y',find:'中文\\n換行',replace:'ok',regex:true}).result,'ok x.y')
})

test('whole word works next to Chinese text and accented words',()=>{
 const count=(source,find)=>regexJob({mode:'find',source,find,wholeWord:true}).count
 assert.equal(count('一隻 貓 跳','貓'),1)
 assert.equal(count('<p>貓</p>','貓'),1)
 assert.equal(count('這是cat嗎 category','cat'),1)
 assert.equal(count('café caf','caf'),1)
 assert.equal(count('<p>x</p> <pre>','<p>'),1)
})

test('checking a large document stays fast and positions stay exact',async()=>{
 const src=Array.from({length:20000},(_,i)=>`<p id="p${i}"><img src="a.png">中文😀</p>`).join('\n')
 const t0=Date.now(),issues=checkHtml(src),ms=Date.now()-t0
 assert.equal(issues.length,20000)
 assert.ok(ms<2000,`checkHtml took ${ms} ms`)
 const last=issues.at(-1),p=position(src,last.start)
 assert.deepEqual([last.line,last.col],[p.line,p.col])
 const m=await mount(src)
 assert.ok(m.box.querySelectorAll('.srctools-issues li').length<=201)
 assert.match(m.box.querySelector('.srctools-issues').textContent,/20000/)
 await m.unmount()
})
