import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {JSDOM} from 'jsdom'
import {fileURLToPath} from 'node:url'
import {applyBulk,bulkPlan,copyAsLocal,emptyFilter,nextScheduleSlots,readLibraryView,
 readSiteCache,saveLibraryView,siteRows,thumbnailSource,visibleRows} from '../site-library.js'

const modified='2026-12-10T03:21:44'
const remote={id:7,title:'Guest article',html:'<h1>Preview</h1>',status:'future',modified,
 date:'2090-01-01T05:00:00',thumbnail:'https://cdn.example.test/image.png',categories:['News'],tags:['Tips']}
const accountRows=siteRows('alpha',[remote])
const [row]=accountRows

test('offline hydration scopes colliding post IDs and isolates a failed site',async()=>{
 const calls=[]
 const result=await readSiteCache(async(name,args)=>{
  calls.push([name,args])
  if(args.accountId==='error')throw Error('disk')
  return [remote]
 },[{id:'alpha'},{id:'beta'},{id:'error'}])
 assert.deepEqual(calls,['alpha','beta','error'].map(accountId=>['cached_posts',{accountId}]))
 assert.notEqual(result[0][1].rows[0].key,result[1][1].rows[0].key)
 assert.equal(result[0][1].rows[0].date,remote.date)
 assert.deepEqual(result[2][1],{rows:[],error:true})
 assert.deepEqual(visibleRows(result.flatMap(([,entry])=>entry.rows),{
  site:'alpha',query:'preview',category:'News',tag:'Tips',status:'future'
 }),accountRows)
})

test('folders persist filter metadata without credentials or thumbnail permission',()=>{
 const data=new Map()
 const storage={getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value)}
 const view={filter:{...emptyFilter,site:'alpha',tag:'Tips'},folders:[{name:'Scheduled',filter:{...emptyFilter,status:'future'}}]}
 saveLibraryView(storage,view)
 assert.deepEqual(readLibraryView(storage),view)
 assert.equal(thumbnailSource(row,false),undefined)
 assert.equal(thumbnailSource(row,true),remote.thumbnail)
 assert.equal(thumbnailSource({...row,thumbnail:'https://user:password@example.test/x'},true),undefined)
 assert.equal(thumbnailSource({...row,thumbnail:'http://example.test/x'},true),undefined)
 const attachment='attachments/'+'f'.repeat(64)+'.png'
 assert.equal(thumbnailSource({...row,html:`<img src="https://tracker.test"><img src="${attachment}">`},false),'./'+attachment)
})

test('bulk changes require a single site, known revision, future scheduled posts and explicit confirmation',async()=>{
 const {date,value}=nextScheduleSlots(new Date(2089,0,1))[0]
 const plan=bulkPlan([row],{date:value,author:'2',categories:'3, 7, 3',tags:'-'})
 assert.deepEqual(plan,{accountId:'alpha',items:[{id:7,modified}],changes:{
  date_gmt:date.toISOString().slice(0,19),author:2,categories:[3,7],tags:[],
 }})
 assert.throws(()=>bulkPlan([row,...siteRows('beta',[remote])],{author:'2'}),/scope/)
 assert.throws(()=>bulkPlan([{...row,modified:''}],{author:'2'}),/version/)
 assert.throws(()=>bulkPlan([{...row,status:'publish'}],{date:value}),/date/)
 assert.throws(()=>bulkPlan([row],{date:'2000-01-01T09:00'}),/date/)
 assert.throws(()=>bulkPlan([row],{author:'1.5'}),/fields/)
 assert.throws(()=>bulkPlan([row],{categories:'-'}),/fields/)
 const calls=[]
 const mock=async(...args)=>{calls.push(args);return [{id:7,ok:true}]}
 await assert.rejects(applyBulk(mock,plan,false),/confirm/)
 assert.deepEqual(calls,[])
 assert.deepEqual(await applyBulk(mock,plan,true),[{id:7,ok:true}])
 assert.deepEqual(calls,[['bulk_update',{...plan,confirm:true}]])
 assert.deepEqual(await applyBulk(async()=>[],plan,true),[{id:7,ok:false,error:'unconfirmed'}])
})

test('copy writes a fresh local draft with only sanitized content',async()=>{
 const saved=await copyAsLocal(async(name,args)=>{
  assert.equal(name,'save')
  assert.deepEqual(args,{draft:{id:'',revision:0,updated:0,title:'Guest article',html:'safe'}})
  return {...args.draft,id:'new-draft'}
 },{...row,user:'someone',password:'secret',link:'https://example.test/source'},html=>{
  assert.equal(html,remote.html);return 'safe'
 })
 assert.equal(saved.id,'new-draft')
})

test('nonmodal view stages drag scheduling and copies offline through the normal open callback',async()=>{
 const dom=new JSDOM('<div id="root"></div>',{url:'http://localhost/',pretendToBeVisual:true})
 const {window}=dom
 for(const key of ['window','document','navigator','localStorage','HTMLElement','Element','Node','Event']){
  Object.defineProperty(globalThis,key,{value:key==='window'?window:window[key],configurable:true})
 }
 const channels=[]
 const NativeChannel=globalThis.MessageChannel
 globalThis.MessageChannel=class extends NativeChannel{
  constructor(){super();channels.push(this)}
 }
 globalThis.IS_REACT_ACT_ENVIRONMENT=true
 const commands=[],opened=[]
 window.__TAURI_INTERNALS__={invoke:async(name,args)=>{
  commands.push([name,args])
  if(name==='accounts')return [{id:'alpha',name:'Alpha',settings:{site:'https://a.example.test'}},
   {id:'beta',name:'Beta',settings:{site:'https://b.example.test'}}]
  if(name==='cached_posts')return args.accountId==='alpha'?[remote]:[]
  if(name==='search_drafts')return []
  if(name==='bulk_update')return [{id:7,ok:true}]
  if(name==='save')return {...args.draft,id:'draft-copy',revision:1}
  throw Error('Unexpected '+name)
 }}
 const {outputFiles}=await build({
  stdin:{contents:`export {SiteLibrary} from './SiteLibrary.jsx';
    export {createRoot} from 'react-dom/client'; export {act,createElement} from 'react';`,
   resolveDir:fileURLToPath(new URL('../',import.meta.url)),loader:'jsx'},
  bundle:true,format:'esm',platform:'browser',write:false,loader:{'.css':'empty'},
  define:{'process.env.NODE_ENV':'"development"'},
 })
 const {SiteLibrary,createRoot,act,createElement}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'))
 const host=window.document.querySelector('#root')
 const root=createRoot(host)
 const click=element=>act(async()=>element.click())
 const button=(label,within=host)=>[...within.querySelectorAll('button')].find(el=>el.textContent.trim()===label)
 try{
  await act(async()=>root.render(createElement(SiteLibrary,{t:(_,en)=>en,open:row=>opened.push(row),close:()=>{}})))
  assert.equal(host.querySelector('dialog,[aria-modal="true"]'),null)
  assert.deepEqual(commands.filter(([name])=>name!=='search_drafts').map(([name])=>name),['accounts','cached_posts','cached_posts'])
  assert.equal(host.querySelector('img'),null)
  const postButton=host.querySelector('.site-library-panes li button')
  await click(postButton)
  const select=host.querySelector('.site-library-copy select')
  await act(async()=>{select.value='beta';select.dispatchEvent(new window.Event('change',{bubbles:true}))})
  await click(button('Create local copy'))
  assert.equal(opened[0].id,'draft-copy')
  assert.equal(commands.some(([name])=>['import_post','publish','sync_posts'].includes(name)),false)
  await click(button('Schedule'))
  const drag=new window.Event('dragstart',{bubbles:true})
  Object.defineProperty(drag,'dataTransfer',{value:{setData(){}}})
  await act(async()=>postButton.dispatchEvent(drag))
  const slot=host.querySelector('.site-library-calendar button')
  await act(async()=>slot.dispatchEvent(new window.Event('drop',{bubbles:true,cancelable:true})))
  assert.ok(button('Confirm site update'))
  assert.equal(commands.some(([name])=>name==='bulk_update'),false)
  await click(button('Cancel',host.querySelector('.site-library-review')))
  assert.equal(commands.some(([name])=>name==='bulk_update'),false)
  await click(slot)
  await click(button('Confirm site update'))
  const updates=commands.filter(([name])=>name==='bulk_update')
  assert.equal(updates.length,1)
  assert.deepEqual(updates[0][1].items,[{id:7,modified}])
  assert.equal(updates[0][1].accountId,'alpha')
  assert.equal(updates[0][1].confirm,true)
  assert.match(updates[0][1].changes.date_gmt,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/)
 }finally{
  await act(async()=>root.unmount())
  for(const channel of channels){channel.port1.close();channel.port2.close()}
  globalThis.MessageChannel=NativeChannel
  dom.window.close()
 }
})
