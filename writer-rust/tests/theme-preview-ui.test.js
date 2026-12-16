import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {JSDOM} from 'jsdom'

const ID='0b4f1a43-9d2e-4c55-8f7e-1b2c3d4e5f60'
const SITE='https://blog.test/'

async function load(){
 const {outputFiles}=await build({
  stdin:{contents:`export {ThemePreview} from './ThemePreview.jsx'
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

function setup(){
 const dom=new JSDOM('<main></main>',{url:'https://localhost/'})
 const {window}=dom
 globalThis.window=window
 globalThis.document=window.document
 globalThis.IS_REACT_ACT_ENVIRONMENT=true
 window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
 window.HTMLDialogElement.prototype.close=function(){this.open=false}
 return dom
}
const flush=()=>new Promise(r=>setTimeout(r,0))
const button=label=>[...document.querySelectorAll('button')].find(b=>b.textContent===label)

test('theme preview: cache on select, explicit fetch, devices, sandboxed and inert',async()=>{
 const dom=setup()
 const {ThemePreview,createElement,act,createRoot}=await load()
 const calls=[],cache={}
 let homepage='<link rel="stylesheet" href="/wp-content/themes/t/style.css"><style>.inline{color:green}</style>'
 globalThis.__invoke=async(cmd,args)=>{
  calls.push([cmd,args])
  if(cmd==='accounts')return [{id:ID,name:'My blog',settings:{site:SITE}},{id:'x',name:'Broken',settings:{}}]
  if(cmd==='theme_cache')return cache[args.accountId]??null
  if(cmd==='theme_cache_save')return cache[args.accountId]={css:args.css,sheets:args.sheets,saved:1700000000}
  if(cmd==='theme_cache_clear'){delete cache[args.accountId];return null}
  if(cmd==='theme_resource'){
   if(homepage===null)throw 'redirect'
   return args.href?'.theme{color:red;background:url(https://cdn.test/bg.png)}':homepage
  }
  throw 'unknown '+cmd
 }
 const resolved=[]
 const root=createRoot(document.querySelector('main'))
 try{
  await act(async()=>root.render(createElement(ThemePreview,{
   t:(_,en)=>en,
   draft:{title:'Hello <world>',html:'<p>Body</p><img src="attachments/a.png"><a href="https://evil.test">x</a><script>bad()</script>'},
   resolveHtml:async html=>{resolved.push(html);return html.replace('attachments/a.png','data:image/png;base64,AAAA')},
   close:()=>{},
  })))
  await act(flush)
  const options=[...document.querySelectorAll('select option')].map(o=>o.textContent)
  assert.deepEqual(options,['Select a site','My blog'])
  assert.equal(resolved.length,1)
  const frame=()=>document.querySelector('iframe')
  assert.equal(frame().getAttribute('sandbox'),'')
  let doc=frame().getAttribute('srcdoc')
  assert.match(doc,/data:image\/png;base64,AAAA/)
  assert.ok(!/<script|evil\.test|href=/i.test(doc))
  assert.match(doc,/Hello &#60;world&#62;/)
  // Selecting a site reads only the cache, never the network.
  const select=document.querySelector('select')
  await act(async()=>{select.value=ID;select.dispatchEvent(new window.Event('change',{bubbles:true}))})
  await act(flush)
  assert.deepEqual(calls.map(c=>c[0]),['accounts','theme_cache'])
  assert.match(document.querySelector('.theme-preview-status').textContent,/No styles for this site yet/)
  // Explicit fetch: homepage, one stylesheet, then the cache is written.
  await act(async()=>button('Fetch site styles').click())
  await act(flush)
  assert.deepEqual(calls.slice(2).map(c=>[c[0],c[1].href]),[['theme_resource',undefined],['theme_resource','https://blog.test/wp-content/themes/t/style.css'],['theme_cache_save',undefined]])
  assert.ok(calls.every(([,a])=>!a||!('password' in a)))
  doc=frame().getAttribute('srcdoc')
  assert.ok(doc.includes('.theme{color:red')&&doc.includes('.inline{color:green}')&&!doc.includes('cdn.test'))
  assert.match(document.querySelector('.theme-preview-status').textContent,/Site styles fetched \(1 stylesheet/)
  // Devices change the frame width.
  assert.equal(frame().style.width,'1280px')
  await act(async()=>button('Mobile').click())
  assert.equal(frame().style.width,'390px')
  assert.equal(button('Mobile').getAttribute('aria-pressed'),'true')
  await act(async()=>button('Tablet').click())
  assert.equal(frame().style.width,'820px')
  // Offline: reselecting shows the cache; a failing fetch keeps it and explains.
  await act(async()=>{select.value='';select.dispatchEvent(new window.Event('change',{bubbles:true}))})
  await act(async()=>{select.value=ID;select.dispatchEvent(new window.Event('change',{bubbles:true}))})
  await act(flush)
  assert.match(document.querySelector('.theme-preview-status').textContent,/Offline cache/)
  homepage=null
  await act(async()=>button('Fetch site styles').click())
  await act(flush)
  const status=document.querySelector('.theme-preview-status').textContent
  assert.match(status,/redirects are not followed/)
  assert.match(status,/Using the offline cache/)
  assert.ok(frame().getAttribute('srcdoc').includes('.theme{color:red'))
  // Clearing the cache drops the styles.
  await act(async()=>button('Clear cache').click())
  await act(flush)
  assert.equal(cache[ID],undefined)
  assert.ok(!frame().getAttribute('srcdoc').includes('.theme{'))
 }finally{
  await act(async()=>root.unmount())
  delete globalThis.__invoke
  dom.window.close()
 }
})
