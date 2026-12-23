// Regressions for publish preflight, link-check freshness and the SEO preview.
// Synthetic data and a mocked Tauri `invoke` only: no network, no library, no publishing.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {checkPreflight} from '../preflight.js'
import {width,clip,plainText,snippet,classifyLink,collectLinks,preflight} from '../seo.js'

const anchorWarnings=async html=>(await checkPreflight({draft:{title:'T',html}})).filter(i=>i.code==='anchor').map(i=>i.index)

test('fragments a browser resolves are not reported as missing anchors',async()=>{
 const html='<p>x</p><a href="#top">回頂端</a><a href="#TOP">top</a><a href="#:~:text=x">text</a>'+
  '<h2 id="a%20b">literal</h2><a href="#a%20b">literal</a><h2 id="說明:~:x">d</h2>'+
  '<a href="#%E8%AA%AA%E6%98%8E">missing</a><h2 id="q&amp;a">QA</h2><a href="#q&#38;a">entity</a>'
 assert.deepEqual(await anchorWarnings(html),[5])
 assert.deepEqual(await anchorWarnings('<h2 id="段落">h</h2><a href="#段落:~:text=h">ok</a><a href="#nope:~:text=h">no</a>'),[2])
})

test('named fragment targets are not links without a URL',()=>{
 const codes=html=>preflight({html,title:'T'}).filter(i=>i.code==='link-empty').map(i=>i.count)
 assert.deepEqual(codes('<a id="s1"></a><a name="s2">段落</a>'),[])
 assert.deepEqual(codes('<a>x</a><a href=" ">y</a><a id="s" href="">z</a>'),[3])
})

test('relative links are counted apart from local attachments',()=>{
 const file=`attachments/${'c'.repeat(64)}.png`
 const r=collectLinks(`<a href="about.html">關於</a><a href="/feed/">feed</a><a href="?p=2">p</a><img src="${file}" alt="">`)
 assert.equal(r.relative,3)
 assert.equal(r.local,1)
 assert.deepEqual(r.check,[])
 assert.equal(classifyLink('../a.html'),'relative')
 assert.equal(classifyLink(file),'local')
})

test('emoji and combined characters are measured and cut as whole characters',()=>{
 assert.equal(width('✅⭐'),4)
 assert.equal(width('👨‍👩‍👧'),2)
 assert.equal(width('🇹🇼'),2)
 assert.equal(width('é'),1)
 assert.equal(width('❤️'),2)
 assert.equal(width('©™'),2)
 assert.equal(clip('ab👨‍👩‍👧cdef',5).text,'ab👨‍👩‍👧…')
 assert.equal(clip('abc👨‍👩‍👧def',5).text,'abc…')
 assert.equal(clip('abé'+'cdefg',4).text,'abé…')
})

test('block boundaries separate text on both sides',()=>{
 assert.equal(plainText('<div>Hello</div>world<ul><li>中文</li></ul>&amp;<br>end'),'Hello world 中文 & end')
})

test('post titles are not treated as SEO templates and blank titles are missing',()=>{
 assert.equal(snippet({title:'Using %title% and %%sep%%'}).title,'Using %title% and %%sep%%')
 assert.equal(snippet({title:'P',seo:{title:'%title% %sep% x'}}).title,'P - x')
 assert.equal(snippet({title:'   '}).title,'')
 assert.ok(preflight({title:'   '}).some(i=>i.code==='title-missing'))
})

// ---- Panel ----------------------------------------------------------------------------------
const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','Event','MouseEvent','InputEvent']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const calls=[],pending=[]
// Every backend call stays open until the test answers it (a slow response).
g.__slowInvoke=(cmd,args)=>{calls.push([cmd,args]);return new Promise((resolve,reject)=>pending.push({resolve,reject}))}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-preflight-seo-'))
await build({
 stdin:{contents:`export {SeoPanel} from './SeoPanel.jsx'
export {default as React,useState,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-mock',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri-core',namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(c,a)=>globalThis.__slowInvoke(c,a)',loader:'js'}))
 }}]
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const en=(_,e)=>e
const base={site:'https://blog.example.org/',user:'u',port:'21'}
async function mount({html='<p>x</p><a href="https://example.org/a">a</a>',value={},settings=base}={}){
 calls.length=0;pending.length=0
 const box=document.createElement('div');document.body.append(box)
 const r=M.createRoot(box)
 const state={changes:[],html,settings,value}
 const render=()=>M.act(async()=>r.render(M.React.createElement(Host,{html:state.html,settings:state.settings})))
 function Host({html,settings}){
  const [v,set]=M.useState(value);state.value=v
  return M.React.createElement(M.SeoPanel,{t:en,draft:{title:'Post',html},settings,slug:state.slug,value:v,onChange:next=>{state.changes.push(next);set(next)}})
 }
 await render()
 return {box,state,update:patch=>{Object.assign(state,patch);return render()},unmount:()=>M.act(()=>r.unmount())}
}
const button=(box,text)=>[...box.querySelectorAll('button')].find(b=>b.textContent.includes(text))
const click=el=>M.act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))})
const answer=value=>M.act(async()=>pending.shift().resolve(value))
const consentBox=box=>box.querySelector('.confirm input')
async function type(el,value){
 Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(el,value)
 await M.act(async()=>{el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))})
}
const broken=[{url:'https://example.org/a',status:'broken',code:404}]

test('a slow link result for replaced content is discarded',async()=>{
 const {box,update,unmount}=await mount()
 await click(consentBox(box))
 await click(button(box,'Check links'))
 await update({html:'<p>x</p><a href="https://example.org/b">b</a>'})
 await answer(broken)
 assert.ok(!box.querySelector('.seo-links'),'stale results shown')
 assert.doesNotMatch(box.querySelector('summary').textContent,/broken/)
 assert.match(box.textContent,/content changed while checking/i)
 await unmount()
})

test('consent covers only the URL list that was shown',async()=>{
 const {box,update,unmount}=await mount()
 await click(consentBox(box))
 await update({html:'<p>edited text</p><a href="https://example.org/a">a</a>'})
 assert.ok(consentBox(box).checked,'same URLs keep consent')
 await update({html:'<a href="https://other.example.org/">new</a>'})
 assert.ok(!consentBox(box).checked)
 assert.ok(button(box,'Check links').disabled)
 await click(button(box,'Check links'))
 assert.equal(calls.length,0)
 await unmount()
})

test('edits made while writable fields load slowly are kept',async()=>{
 const {box,state,unmount}=await mount({value:{plugin:'yoast'}})
 await click(button(box,'Read writable fields'))
 await type(box.querySelector('.seo-fields input'),'Typed while waiting')
 const all={title:true,description:true,focus:true,canonical:true,noindex:true}
 await answer({detected:['yoast'],yoast:all,rankmath:all})
 assert.equal(state.value.title,'Typed while waiting')
 await unmount()
})

test('reading fields without anything to change leaves SEO unedited',async()=>{
 const {box,state,unmount}=await mount()
 await click(button(box,'Read writable fields'))
 await answer({detected:[],yoast:{},rankmath:{}})
 assert.deepEqual(state.changes,[])
 await unmount()
})

test('writable fields that arrive for a previous site are ignored',async()=>{
 const {box,state,update,unmount}=await mount()
 await click(button(box,'Read writable fields'))
 await update({settings:{...base,site:'https://second.example.org/'}})
 await answer({detected:['yoast'],yoast:{title:true},rankmath:{}})
 assert.deepEqual(state.changes,[])
 assert.doesNotMatch(box.textContent,/Site REST schema exposes/)
 assert.ok(!button(box,'Read writable fields').disabled)
 await unmount()
})

test('preview follows slug edits under a site subdirectory without writing SEO fields',async()=>{
 const {box,state,update,unmount}=await mount({settings:{...base,site:'https://example.org/blog'}})
 await update({slug:'%E8%B2%93-2'})
 assert.equal(box.querySelector('.seo-crumb').textContent,'example.org › blog › 貓-2')
 await update({slug:''})
 assert.equal(box.querySelector('.seo-crumb').textContent,'example.org › blog › post')
 assert.deepEqual(state.changes,[])
 await unmount()
})

test('preview ignores SEO values that will not be written',async()=>{
 const {box,unmount}=await mount({value:{plugin:'none',title:'Stale SEO title',description:'Stale',canonical:'https://example.org/old'}})
 assert.equal(box.querySelector('.seo-title').textContent,'Post')
 assert.equal(box.querySelector('.seo-crumb').textContent,'blog.example.org › post')
 assert.equal(box.querySelector('.seo-desc').textContent,'x a')
 await unmount()
})

test('description counter measures the expanded text shown in the preview',async()=>{
 const {box,unmount}=await mount({value:{plugin:'rankmath',description:'%title%'}})
 const counters=[...box.querySelectorAll('.seo-count')].map(n=>n.textContent)
 assert.equal(counters[1],'4/160')
 await unmount()
})
