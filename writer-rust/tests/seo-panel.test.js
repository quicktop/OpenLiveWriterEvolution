// SeoPanel rendering in jsdom with a mocked Tauri `invoke` (no network, no Tauri).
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
for(const k of ['window','document','navigator','HTMLElement','Node','Element','Event','MouseEvent','InputEvent']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const calls=[]
let reply=()=>Promise.reject(new Error('unexpected'))
g.__seoInvoke=(cmd,args)=>{calls.push([cmd,args]);return reply(cmd,args)}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-seo-test-'))
await build({
 stdin:{contents:`export {SeoPanel} from './SeoPanel.jsx'
export {default as React,useState,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-mock',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri-core',namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(c,a)=>globalThis.__seoInvoke(c,a)',loader:'js'}))
 }}]
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const SHA='ab'.repeat(32)
const draft={id:'d',title:'Cats and kittens',html:`<p>All about cats.</p><img src="data:image/png;base64,AAAA"><img src="attachments/${SHA}.png" alt="cat">
<a href="https://example.org/a">a</a><a href="http://192.168.1.2/">lan</a><a href="attachments/${SHA}.png">file</a>`}
const settings={site:'https://blog.example.org/',user:'u',password:'',route:'wp',port:'21'}
const en=(_,e)=>e
let latest
async function mount(initial={}){
 const box=document.createElement('div');document.body.append(box)
 const r=M.createRoot(box)
 function Host(){
  const [v,set]=M.useState(initial);latest=v
  return M.React.createElement(M.SeoPanel,{t:en,draft,settings,accountId:'acc',value:v,onChange:set})
 }
 await M.act(async()=>r.render(M.React.createElement(Host)))
 return {box,unmount:()=>M.act(()=>r.unmount())}
}
const button=(box,text)=>[...box.querySelectorAll('button')].find(b=>b.textContent.includes(text))
async function click(el){await M.act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))})}
async function change(el,value){
 const proto=el.tagName==='SELECT'?dom.window.HTMLSelectElement.prototype:el.tagName==='TEXTAREA'?dom.window.HTMLTextAreaElement.prototype:dom.window.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,el.type==='checkbox'?'checked':'value').set.call(el,value)
 await M.act(async()=>{el.dispatchEvent(new dom.window.Event(el.type==='checkbox'?'click':'change',{bubbles:true}));el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))})
}

test('renders preview and preflight without any backend call',async()=>{
 calls.length=0
 const {box,unmount}=await mount()
 assert.equal(calls.length,0)
 assert.equal(box.querySelector('.seo-crumb').textContent,'blog.example.org › cats-and-kittens')
 assert.equal(box.querySelector('.seo-title').textContent,'Cats and kittens')
 assert.match(box.querySelector('.seo-desc').textContent,/All about cats/)
 assert.match(box.textContent,/1 image\(s\) missing ALT text/)
 assert.match(box.textContent,/1 external links; 2 local attachments, 0 relative, 1 private\/internal/)
 assert.ok(!box.querySelector('.seo-fields'),'no plugin fields until a plugin is chosen')
 await unmount()
})

test('reads writable fields read-only, auto-selects detected plugin and locks the rest',async()=>{
 calls.length=0
 reply=async()=>({detected:['rankmath'],yoast:{title:false,description:false,focus:false,canonical:false,noindex:false},rankmath:{title:true,description:true,focus:false,canonical:false,noindex:true}})
 const {box,unmount}=await mount({focus:'cats'})
 await click(button(box,'Read writable fields'))
 assert.deepEqual(calls[0],['seo_schema',{settings:{...settings,port:21},accountId:'acc',kind:'posts'}])
 assert.equal(latest.plugin,'rankmath')
 assert.equal(latest.focus,'','unwritable value is blanked so publish cannot fail on it')
 const inputs=box.querySelectorAll('.seo-fields input, .seo-fields textarea, .seo-fields select')
 assert.equal(inputs.length,5)
 assert.equal(box.querySelectorAll('.seo-field.locked').length,2)
 const title=box.querySelector('.seo-fields input')
 await change(title,'Cats | %sitename%')
 assert.equal(latest.title,'Cats | %sitename%')
 assert.equal(box.querySelector('.seo-title').textContent,'Cats | blog.example.org')
 await change(box.querySelector('.seo-fields select'),'noindex')
 assert.equal(latest.noindex,true)
 await unmount()
})

test('link check needs explicit consent and sends only public external URLs',async()=>{
 calls.length=0
 reply=async(cmd,args)=>args.urls.map(url=>({url,status:'broken',code:404}))
 const {box,unmount}=await mount()
 const go=button(box,'Check links')
 assert.ok(go.disabled)
 await click(go)
 assert.equal(calls.length,0)
 await change(box.querySelector('.seo-section .confirm input'),true)
 assert.ok(!button(box,'Check links').disabled)
 await click(button(box,'Check links'))
 assert.deepEqual(calls,[['seo_check_links',{urls:['https://example.org/a'],consent:true}]])
 assert.match(box.querySelector('.seo-links').textContent,/Broken \(404\)/)
 assert.match(box.querySelector('summary').textContent,/1 broken links/)
 await unmount()
})

test('backend errors are shown, not thrown',async()=>{
 calls.length=0
 reply=()=>Promise.reject('auth')
 const {box,unmount}=await mount()
 await click(button(box,'Read writable fields'))
 assert.match(box.textContent,/Cannot read site fields \(auth\)/)
 await unmount()
})
