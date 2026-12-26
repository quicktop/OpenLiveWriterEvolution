import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'

const {window}=new JSDOM('<main></main>')
Object.assign(globalThis,{window,document:window.document,Node:window.Node,MutationObserver:window.MutationObserver,IS_REACT_ACT_ENVIRONMENT:true})
const {Editor}=await import('@tiptap/core')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {leavePicture}=await import('../media-browser.js')
const {act,createElement}=await import('react')
const {createRoot}=await import('react-dom/client')
const {outputFiles}=await build({
 entryPoints:[fileURLToPath(new URL('../MediaBrowser.jsx',import.meta.url))],
 bundle:true,write:false,format:'esm',loader:{'.css':'empty'},
 plugins:[{name:'shared-modules',setup(b){
  b.onResolve({filter:/^(react|\.\/media-browser)$/},({path})=>({
   path:import.meta.resolve(path==='react'?path:'../media-browser.js'),external:true
  }))
 }}]
})
const {MediaBrowser}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))

const picture=(name,id=5)=>({id,title:name,url:'https://example.invalid/'+name+'.jpg',thumb:'data:image/png;base64,AA=='})
async function mount(t,insert){
 const calls=[],root=createRoot(document.querySelector('main'))
 window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
  if(cmd==='accounts')return ['a','b'].map(id=>({id,settings:{site:'https://'+id+'.invalid'}}))
  assert.equal(cmd,'media_library')
  return new Promise((resolve,reject)=>calls.push({args,resolve,reject}))
 }}
 const render=()=>act(async()=>root.render(createElement(MediaBrowser,{
  t:(_,en)=>en,insert,close:()=>root.render(null)
 })))
 t.after(async()=>{await act(async()=>root.unmount());delete window.__TAURI_INTERNALS__})
 await render()
 const click=label=>[...document.querySelectorAll('button')].find(b=>b.textContent===label).click()
 const change=(selector,value)=>act(async()=>{
  const el=document.querySelector(selector)
  Object.getOwnPropertyDescriptor(el.constructor.prototype,'value').set.call(el,value)
  el.dispatchEvent(new window.Event(selector==='input'?'input':'change',{bubbles:true}))
 })
 return {calls,render,change,click:(...labels)=>act(async()=>labels.forEach(click)),
  finish:(n,...items)=>act(async()=>calls[n].resolve({items,page:calls[n].args.page,pages:2})),
  fail:n=>act(async()=>calls[n].reject(new Error('offline')))}
}

test('rapid library picks stay together before an existing image and use the originals',async t=>{
 const editor=new Editor({extensions:[StarterKit,Image],content:'<p></p><img src="https://example.invalid/old.jpg"><p>end</p>'})
 t.after(()=>editor.destroy())
 editor.commands.setTextSelection(1)
 const m=await mount(t,html=>{
  editor.commands.insertContent(html)
  leavePicture(editor)
 })
 await m.click('Search')
 await m.finish(0,picture('first'),picture('second',6))
 await m.click('first','second')
 assert.deepEqual([...editor.view.dom.querySelectorAll('img')].map(i=>i.src),
  ['first','second','old'].map(name=>picture(name).url))
})

test('late page and retry cannot replace a new search after switching away and back',async t=>{
 const inserted=[]
 const m=await mount(t,html=>inserted.push(html))
 await m.change('input','old')
 await m.click('Search')
 await m.finish(0,picture('old'))
 await m.click('Next')
 await m.change('select','b')
 await m.click('Search')
 await m.fail(2)
 await m.click('Retry')
 assert.deepEqual(m.calls[3].args,m.calls[2].args)
 await m.change('select','a')
 await m.change('input','new')
 await m.click('Search')
 await m.fail(3)
 assert.ok(document.querySelector('[role=status]'))
 await m.finish(4,picture('new'))
 await m.finish(1,picture('late'))
 assert.equal(document.querySelector('[role=alert]'),null)
 assert.equal(document.querySelector('li').textContent,'new')
 await m.click('new')
 assert.deepEqual(inserted,['<img src="https://example.invalid/new.jpg" alt="">'])
})

test('closing and reopening during the same search isolates old results and refusal',async t=>{
 const m=await mount(t,()=>false)
 await m.click('Search')
 await m.finish(0,picture('old'))
 await m.click('old')
 assert.ok(document.querySelector('[role=alert]'))
 await m.click('Close')
 await m.render()
 assert.equal(document.querySelector('[role=alert]'),null)
 await m.click('Search')
 await m.click('Close')
 assert.equal(document.querySelector('aside'),null)
 await m.render()
 await m.click('Search')
 await m.finish(2,picture('current'))
 await m.finish(1,picture('cancelled'))
 assert.equal(document.querySelector('[role=alert]'),null)
 assert.deepEqual([...document.querySelectorAll('li')].map(li=>li.textContent),['current'])
})

test('paging reuses an ID but drag and click both use the new full-size source',async t=>{
 const inserted=[]
 const m=await mount(t,html=>inserted.push(html))
 await m.click('Search')
 await m.finish(0,picture('old'))
 await m.click('Next')
 assert.equal(document.querySelector('li button'),null)
 await m.finish(1,{...picture('large'),thumb:null})
 const drag=new window.Event('dragstart',{bubbles:true})
 const data=new Map()
 drag.dataTransfer={setData:(type,value)=>data.set(type,value)}
 document.querySelector('li button').dispatchEvent(drag)
 await m.click('large')
 assert.equal(data.get('text/html'),'<img src="https://example.invalid/large.jpg" alt="">')
 assert.deepEqual(inserted,[data.get('text/html')])
})
