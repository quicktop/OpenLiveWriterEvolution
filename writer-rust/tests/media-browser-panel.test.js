import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {JSDOM} from 'jsdom'

async function bundle(){
 const {outputFiles}=await build({
  stdin:{contents:`export {MediaBrowser} from './MediaBrowser.jsx'
   export {createElement, act} from 'react'
   export {createRoot} from 'react-dom/client'`,resolveDir:fileURLToPath(new URL('../',import.meta.url))},
  bundle:true,write:false,format:'esm',loader:{'.css':'empty'},
  plugins:[{name:'mocks',setup(b){
   b.onResolve({filter:/^(react|react-dom\/client)$/},a=>({path:import.meta.resolve(a.path),external:true}))
   b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'core',namespace:'mock'}))
   b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(...a)=>globalThis.__invoke(...a)',loader:'js'}))
  }}],
 })
 return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
}

const ACCOUNTS=[
 {id:'a',name:'Site A',settings:{site:'https://a.example/'}},
 {id:'b',name:'Site B',settings:{site:'https://b.example/'}},
]
const item=(id,site='a',extra={})=>({id,title:`${site}-${id}`,alt:'',url:`https://${site}.example/${id}.png`,thumb:null,...extra})
const pageOf=(items,page=1,pages=1)=>({items,page,pages})

async function mount({accounts=async()=>ACCOUNTS,insert=()=>true,zh=false}={}){
 const dom=new JSDOM('<button id="opener">open</button><main></main>',{url:'https://localhost/'})
 const {window}=dom
 Object.assign(globalThis,{window,document:window.document,localStorage:window.localStorage,IS_REACT_ACT_ENVIRONMENT:true})
 const {MediaBrowser,createElement,act,createRoot}=await bundle()
 const calls=[],inserted=[]
 let closed=0
 globalThis.__invoke=(cmd,args)=>{
  if(cmd==='accounts')return accounts()
  assert.equal(cmd,'media_library')
  return new Promise((resolve,reject)=>calls.push({args,resolve,reject}))
 }
 const opener=document.getElementById('opener');opener.focus()
 const root=createRoot(document.querySelector('main'))
 await act(async()=>root.render(createElement(MediaBrowser,{t:(z,e)=>zh?z:e,close:()=>closed++,
  insert:html=>{inserted.push(html);return insert(html)}})))
 const $=s=>document.querySelector(s)
 const button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent===text)
 const set=(el,value)=>act(async()=>{
  Object.getOwnPropertyDescriptor(el.constructor.prototype,'value').set.call(el,value)
  el.dispatchEvent(new window.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))
 })
 const click=el=>act(async()=>el.click())
 return {
  window,calls,inserted,$,button,click,opener,
  closed:()=>closed,
  titles:()=>[...document.querySelectorAll('li span')].map(e=>e.textContent),
  text:()=>document.querySelector('aside').textContent,
  search:async query=>{await set($('input'),query);await click($('form button'))},
  site:id=>set($('select'),id),
  settle:(n,value)=>act(async()=>value instanceof Error?calls[n].reject(value):calls[n].resolve(value)),
  key:(key,init={})=>act(async()=>document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown',{key,bubbles:true,...init}))),
  unmount:()=>act(async()=>root.unmount()),
 }
}

test('a newer search replaces a slow one, and its late answer cannot be selected',async()=>{
 const m=await mount()
 await m.search('cat')
 await m.search('dog')
 assert.deepEqual(m.calls.map(c=>c.args.search),['cat','dog'])
 await m.settle(1,pageOf([item(5,'a',{title:'dog'})]))
 await m.settle(0,pageOf([item(5,'a',{title:'cat',url:'https://a.example/cat.png'})]))
 assert.deepEqual(m.titles(),['dog'])
 await m.click(m.$('li button'))
 assert.deepEqual(m.inserted,['<img src="https://a.example/5.png" alt="">'])
})

test('repeating the search already in flight does not fetch its thumbnails twice',async()=>{
 const m=await mount()
 await m.search('cat')
 await m.search('cat')
 assert.equal(m.calls.length,1)
})

test('switching accounts drops late results and failures, even with identical IDs',async()=>{
 const m=await mount()
 await m.search('')
 await m.site('b')
 await m.search('')
 assert.equal(m.calls[1].args.accountId,'b')
 assert.equal(m.calls[1].args.settings.site,'https://b.example/')
 await m.settle(1,pageOf([item(5,'b')]))
 await m.settle(0,pageOf([item(5,'a')]))
 assert.deepEqual(m.titles(),['b-5'])
 await m.site('a')
 assert.deepEqual(m.titles(),[])
 await m.search('')
 await m.site('b')
 await m.settle(2,new Error('late'))
 assert.ok(!m.$('[role=alert]'))
})

test('retry repeats the failed page and query, not what is now typed',async()=>{
 const m=await mount()
 await m.search('cat')
 await m.settle(0,pageOf([item(1)],1,3))
 await m.click(m.button('Next'))
 await m.settle(1,new Error('network'))
 assert.ok(m.$('[role=alert]'))
 await m.click(m.button('Retry'))
 assert.deepEqual([m.calls[2].args.page,m.calls[2].args.search,m.calls[2].args.accountId],[2,'cat','a'])
 await m.settle(2,pageOf([item(2)],2,3))
 assert.ok(!m.$('[role=alert]'))
 assert.deepEqual(m.titles(),['a-2'])
})

test('a failed account list can be retried in place',async()=>{
 let fail=true
 const m=await mount({accounts:async()=>{if(fail)throw new Error('x');return ACCOUNTS}})
 assert.match(m.$('[role=alert]').textContent,/account/i)
 fail=false
 await m.click(m.button('Retry'))
 assert.ok(!m.$('[role=alert]'))
 assert.equal(m.$('select').value,'a')
 assert.equal(m.calls.length,0)
})

test('a refused insertion is reported and cleared by the next one',async()=>{
 let ok=false
 const m=await mount({insert:()=>ok,zh:true})
 await m.search('')
 await m.settle(0,pageOf([item(1)]))
 await m.click(m.$('li button'))
 assert.match(m.$('[role=alert]').textContent,/無法插入/)
 ok=true
 await m.click(m.$('li button'))
 assert.ok(!m.$('[role=alert]'))
})

test('duplicate IDs keep each button bound to its own file',async()=>{
 const m=await mount()
 await m.search('')
 await m.settle(0,pageOf([item(5),item(5,'a',{title:'second',url:'https://a.example/other.png'})]))
 for(const b of document.querySelectorAll('li button'))await m.click(b)
 assert.deepEqual(m.inserted.map(h=>h.match(/src="([^"]+)"/)[1]),['https://a.example/5.png','https://a.example/other.png'])
})

test('images that cannot be inserted are explained, and nothing but IPC is fetched',async()=>{
 const m=await mount()
 await m.search('')
 await m.settle(0,pageOf([item(1,'a',{url:'http://a.example/1.png'})]))
 assert.match(m.text(),/HTTPS/)
 assert.equal(document.querySelectorAll('li, img').length,0)
})

test('keyboard: focus stays in the panel, Escape closes, IME Escape does not',async()=>{
 const m=await mount()
 assert.ok(document.activeElement===m.$('input'))
 await m.key('Escape',{isComposing:true})
 assert.equal(m.closed(),0)
 await m.search('')
 await m.settle(0,pageOf([item(1)],1,2))
 m.button('Next').focus()
 await m.click(m.button('Next'))
 assert.ok(document.activeElement===m.$('input'))
 await m.key('Escape')
 assert.equal(m.closed(),1)
 await m.unmount()
 assert.ok(document.activeElement===m.opener)
})
