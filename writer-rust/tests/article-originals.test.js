// α41 #3: per-account originals opt-in, whole-article offline originals, redownload, cache
// browsing with individual removal, and display-memory release for large posts.
// No Tauri and no network: invoke is a fake with the commands' shapes.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','localStorage','requestAnimationFrame','cancelAnimationFrame']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
if(W.HTMLDialogElement&&!W.HTMLDialogElement.prototype.showModal){
 W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
 W.HTMLDialogElement.prototype.close=function(){this.open=false}
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const calls=[]
let handler=async()=>null
g.__invoke=async(cmd,args)=>{calls.push([cmd,args]);return handler(cmd,args)}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-article-originals-test-'))
await build({
 stdin:{contents:`export * from './ArticleImages.jsx'
export {ImageCache,ArticleOriginals,describe,formatBytes} from './ImageCache.jsx'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-stub',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri',namespace:'stub'}))
  b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const invoke=(...a)=>globalThis.__invoke(...a)',loader:'js'}))
 }}]
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const A='https://files.example/up/1.png',B='https://files.example/up/2.png',THIRD='https://cdn.other.example/x.png'
const PIC='data:image/png;base64,iVBORw0KGgo='
const en=(_,e)=>e
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const reset=()=>{calls.length=0;localStorage.clear();handler=async()=>null}
const named=cmd=>calls.filter(c=>c[0]===cmd).map(c=>c[1])
const missing=cmd=>Error('Command '+cmd+' not found')
const policy=(route,mode,extra={})=>({accountId:'acc',route,available:true,mode,plaintext:false,plaintextRoute:route==='ftp',changed:false,...extra})
const okItem=(url,extra={})=>({url,ok:true,cached:false,stored:true,error:null,src:PIC,format:'png',width:4,height:3,bytes:9,...extra})

test('automatic mode needs an opt-in for the same route; plain FTP needs its own consent',()=>{
 assert.equal(M.autoMode(null,'sftp'),'off')
 assert.equal(M.autoMode(policy('sftp','prefer'),'sftp'),'prefer')
 assert.equal(M.autoMode(policy('sftp','prefer'),'ftp'),'off','route changed: no downgrade')
 assert.equal(M.autoMode(policy('sftp','prefer',{changed:true}),'sftp'),'off')
 assert.equal(M.autoMode(policy('ftp','fallback'),'ftp'),'off','FTP without plaintext consent')
 assert.equal(M.autoMode(policy('ftp','fallback',{plaintext:true}),'ftp'),'fallback')
 assert.equal(M.autoMode(policy('wp','prefer'),'wp'),'off')
 assert.equal(M.autoMode(policy('sftp','bogus'),'sftp'),'off')
})

test('release plan drops least recently used disk-backed pictures that are not visible',()=>{
 const map=new Map([['a','x'.repeat(40)],['b','x'.repeat(40)],['c','x'.repeat(40)],['d','x'.repeat(40)]])
 const backed=new Set(['a','b','c']),pinned=new Set(['a'])
 assert.deepEqual(M.releasePlan(map,160,100,{keep:'d',backed,pinned}),{release:['b','c'],size:80,fits:true})
 // Pictures that cannot be read back (not on disk) are never released.
 assert.equal(M.releasePlan(map,160,100,{keep:'d',backed:new Set(),pinned}).fits,false)
 assert.deepEqual(M.releasePlan(map,90,100,{}).release,[])
})

test('readOriginals sends bounded chunks and stops at a fatal error',async()=>{
 reset()
 const urls=Array.from({length:90},(_,i)=>`https://files.example/up/${i}.png`)
 handler=async(cmd,{batch})=>{
  assert.equal(cmd,'article_originals')
  if(batch.urls.includes(urls[85]))return {error:'auth',items:batch.urls.map(u=>({url:u,ok:false,error:'auth'}))}
  return {error:null,items:batch.urls.map(u=>okItem(u))}
 }
 const r=await M.readOriginals('acc',urls,{trigger:'manual',confirm:true})
 const sizes=named('article_originals').map(a=>a.batch.urls.length)
 assert.deepEqual(sizes,[40,40,10])
 assert.ok(named('article_originals').every(a=>a.batch.trigger==='manual'&&a.batch.confirm===true&&a.batch.plaintext===false))
 assert.equal(r.error,'auth')
 assert.equal(r.items.length,90)
 handler=async cmd=>{throw missing(cmd)}
 await assert.rejects(M.readOriginals('acc',[A]),/unsupported/)
})

test('whole-article offline originals: only matched URLs, FTP needs consent, redownload refreshes',async()=>{
 reset()
 const html=`<img src="${A}"><img src="${B}"><img src="${THIRD}">`
 let route='sftp'
 handler=async(cmd,args)=>{
  if(cmd==='article_sources')return {accountId:'acc',route,urls:[A,B]}
  if(cmd==='article_originals')return {error:null,items:args.batch.urls.map(u=>u===A?okItem(u,{cached:!args.batch.refresh,src:null}):okItem(u,{src:null}))}
  throw Error('unexpected '+cmd)
 }
 const progress=[]
 const r=await M.downloadArticleOriginals(html,'acc',{onProgress:(n,m)=>progress.push([n,m])})
 assert.deepEqual([r.saved,r.cached,r.failed,r.skipped,r.error],[1,1,0,1,null])
 const [ask]=named('article_originals')
 assert.deepEqual(ask.batch.urls,[A,B],'third-party pictures are never mapped to the server')
 assert.deepEqual([ask.batch.trigger,ask.batch.confirm,ask.batch.inline,ask.batch.refresh],['manual',true,false,false])
 assert.deepEqual(progress,[[2,2]])

 calls.length=0
 const again=await M.downloadArticleOriginals(html,'acc',{refresh:true})
 assert.equal(named('article_originals')[0].batch.refresh,true)
 assert.equal(again.saved,2)

 calls.length=0;route='ftp'
 await assert.rejects(M.downloadArticleOriginals(html,'acc'),/plaintext/)
 assert.equal(named('article_originals').length,0,'no plain FTP without consent')
 await M.downloadArticleOriginals(html,'acc',{plaintext:true})
 assert.equal(named('article_originals')[0].batch.plaintext,true)

 route='wp'
 await assert.rejects(M.downloadArticleOriginals(html,'acc'),/settings/)
})

test('website redownload uses refresh mode',async()=>{
 reset()
 handler=async(cmd,args)=>cmd==='article_sources'?{accountId:'acc',route:'wp',urls:[A]}:{src:PIC,cached:false,stored:true}
 assert.deepEqual(await M.downloadArticleImages(`<img src="${A}">`,'acc',{refresh:true}),{saved:1,failed:0,skipped:0})
 assert.equal(named('article_image_cached')[0].ask.mode,'refresh')
})

function Harness({html,props}){
 const web=M.useArticleImages(html,'s1',en,null,'acc')
 props.web=web
 return M.React.createElement('div',null,web.notice||null)
}
async function mount(html){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host),props={}
 await M.act(async()=>{r.render(M.React.createElement(Harness,{html,props}))})
 for(let i=0;i<4;i++)await M.act(async()=>{await sleep(i?20:220)})
 return {host,props,unmount:()=>M.act(()=>r.unmount()).then(()=>host.remove())}
}

test('prefer mode reads matched originals automatically and falls back to HTTPS on failure',async()=>{
 reset()
 handler=async(cmd,args)=>{
  if(cmd==='article_sources')return {accountId:'acc',route:'sftp',urls:[A,B]}
  if(cmd==='article_original_policy')return policy('sftp','prefer')
  if(cmd==='article_originals')return {error:null,items:args.batch.urls.map(u=>u===A?okItem(u):{url:u,ok:false,error:'path'})}
  if(cmd==='article_image_cached'){if(args.ask.mode==='offline')throw 'miss';return {src:PIC+'#web',cached:false,stored:true,stale:false}}
  throw Error('unexpected '+cmd)
 }
 const v=await mount(`<img src="${A}"><img src="${B}">`)
 const [ask]=named('article_originals')
 assert.deepEqual([ask.batch.trigger,ask.batch.inline,ask.batch.confirm,ask.batch.plaintext],['prefer',true,false,false])
 assert.deepEqual(ask.batch.urls,[A,B])
 assert.ok(v.props.web.originals.has(A))
 assert.equal(v.props.web.images.get(A),PIC)
 // B failed over SFTP and was then read over HTTPS, never the other way round.
 assert.deepEqual(named('article_image_cached').filter(a=>a.ask.url===A).length,0)
 assert.equal(v.props.web.images.get(B),PIC+'#web')
 assert.equal(named('article_original').length,0)
 await v.unmount()
})

test('fallback mode reads an original only after the HTTPS picture failed',async()=>{
 reset()
 handler=async(cmd,args)=>{
  if(cmd==='article_sources')return {accountId:'acc',route:'ftps',urls:[A,B]}
  if(cmd==='article_original_policy')return policy('ftps','fallback')
  if(cmd==='article_originals')return {error:null,items:args.batch.urls.map(u=>okItem(u))}
  if(cmd==='article_image_cached'){
   if(args.ask.source==='original')throw 'miss'
   if(args.ask.url===B)throw 'network'
   return {src:PIC+'#web',cached:false,stored:true,stale:false}
  }
  throw Error('unexpected '+cmd)
 }
 const v=await mount(`<img src="${A}"><img src="${B}">`)
 const asks=named('article_originals')
 assert.equal(asks.length,1)
 assert.deepEqual([asks[0].batch.trigger,asks[0].batch.urls],['fallback',[B]])
 assert.equal(v.props.web.images.get(A),PIC+'#web')
 assert.equal(v.props.web.images.get(B),PIC)
 assert.ok(!v.props.web.failed,'a recovered failure is not reported')
 await v.unmount()
})

test('without an opt-in, or after a route change, nothing is read automatically',async()=>{
 for(const p of [policy('sftp','off'),policy('sftp','prefer',{route:'sftp',changed:true}),policy('ftp','prefer'),null]){
  reset()
  const route=p?.route==='ftp'?'ftp':'sftp'
  handler=async(cmd,args)=>{
   if(cmd==='article_sources')return {accountId:'acc',route,urls:[A]}
   if(cmd==='article_original_policy'){if(!p)throw missing(cmd);return p}
   if(cmd==='article_image_cached'){if(args.ask.mode==='offline')throw 'miss';throw 'network'}
   if(cmd==='article_originals')throw Error('no automatic read expected')
  }
  const v=await mount(`<img src="${A}">`)
  assert.equal(named('article_originals').length,0,JSON.stringify(p))
  await v.unmount()
 }
})

test('released pictures show a local placeholder and are read back when visible',async()=>{
 reset()
 const editorImg=document.createElement('img'),raw=document.createElement('div')
 const nodes=[{type:{name:'image'},attrs:{src:A}},{type:{name:'olwRaw'},attrs:{source:`<img src="${B}">`}}]
 const editor={state:{doc:{descendants:fn=>nodes.forEach((n,i)=>fn(n,i))}},view:{nodeDOM:i=>i===0?editorImg:raw}}
 M.showWebImages(editor,new Map([[A,PIC],[B,PIC]]),en)
 assert.equal(editorImg.getAttribute('src'),PIC)
 assert.equal(editorImg.getAttribute('data-olw-src'),A)
 M.showWebImages(editor,new Map(),en,{released:new Set([A,B])})
 assert.equal(editorImg.getAttribute('src'),M.PLACEHOLDER,'never the remote URL')
 assert.ok(editorImg.classList.contains('olw-released'))
 const rawImg=raw.querySelector('img')
 assert.equal(rawImg.getAttribute('src'),M.PLACEHOLDER)
 assert.equal(rawImg.getAttribute('data-olw-src'),B)
 assert.equal(rawImg.hidden,false,'stays observable')
 M.showWebImages(editor,new Map([[A,PIC]]),en,{released:new Set([B])})
 assert.ok(!editorImg.classList.contains('olw-released'))
 assert.equal(typeof M.observeImages(null,()=>{}),'function')
})

async function render(el){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 await M.act(async()=>{r.render(el)})
 for(let i=0;i<3;i++)await M.act(async()=>{await sleep(20)})
 return {host,unmount:()=>M.act(()=>r.unmount()).then(()=>host.remove())}
}
const button=(host,label)=>[...host.querySelectorAll('button')].find(b=>b.textContent.startsWith(label))
const press=async(b)=>{assert.ok(b);await M.act(async()=>{b.click();await sleep(20)});await M.act(async()=>{await sleep(20)})}

test('cache browser lists metadata, removes individual entries and shows capacity',async()=>{
 reset()
 let items=[
  {id:'web/web/'+'a'.repeat(64),url:A,source:'web',scope:'web',account:null,format:'png',width:640,height:480,bytes:2048,fetched:1700000000,used:1,stale:false},
  {id:'f'.repeat(32)+'/original/'+'b'.repeat(64),url:B,source:'original',scope:'account',account:'acc',format:'jpeg',width:0,height:0,bytes:5_000_000,fetched:1700000000,used:1,stale:true},
 ]
 handler=async(cmd,args)=>{
  if(cmd==='article_image_cache_info')return {entries:2,bytes:5002048}
  if(cmd==='article_image_cache_list')return {total:items.length,bytes:items.reduce((n,i)=>n+i.bytes,0),offset:0,items}
  if(cmd==='article_image_cache_entry')return {id:args.id,src:PIC}
  if(cmd==='article_image_cache_remove'){items=items.filter(i=>!args.ids.includes(i.id));return args.ids.length}
  throw Error('unexpected '+cmd)
 }
 const v=await render(M.React.createElement(M.ImageCache,{t:en,close:()=>{},accountId:'acc'}))
 await press(button(v.host,'Browse cached images'))
 const text=v.host.textContent
 assert.match(text,/PNG · 640 × 480 · 2\.0 KiB/)
 assert.match(text,/JPEG · 4\.8 MiB/)
 assert.match(text,/Original \(transfer account\)/)
 assert.match(text,/\(outdated\)/)
 assert.match(text,/Used 4\.8 MiB \/ 256\.0 MiB/)
 assert.equal(v.host.querySelectorAll('.ic-thumb img').length,2,'thumbnails come from the disk cache')
 assert.ok(named('article_image_cache_entry').every(a=>/^[0-9a-f]{32}\/original\/|^web\/web\//.test(a.id)))
 await press(v.host.querySelectorAll('.ic-grid li button')[1])
 assert.deepEqual(named('article_image_cache_remove'),[{ids:['f'.repeat(32)+'/original/'+'b'.repeat(64)]}])
 assert.equal(v.host.querySelectorAll('.ic-grid li').length,1)
 assert.equal(M.describe({format:'webp',width:10,height:5,bytes:100}),'WEBP · 10 × 5 · 100 B')
 await v.unmount()
})

test('originals panel: FTP opt-in and downloads need explicit plaintext consent',async()=>{
 reset()
 let stored=policy('ftp','off')
 handler=async(cmd,args)=>{
  if(cmd==='article_sources')return {accountId:'acc',route:'ftp',urls:[A]}
  if(cmd==='article_original_policy')return stored
  if(cmd==='article_original_policy_set'){stored=policy('ftp',args.mode,{plaintext:args.plaintext});return stored}
  if(cmd==='article_originals')return {error:null,items:args.batch.urls.map(u=>okItem(u,{src:null}))}
  throw Error('unexpected '+cmd)
 }
 const v=await render(M.React.createElement(M.ArticleOriginals,{t:en,close:()=>{},html:`<img src="${A}"><img src="${THIRD}">`,accountId:'acc'}))
 assert.match(v.host.textContent,/1 of 2 website images map to originals/)
 const download=button(v.host,'Download all originals')
 assert.ok(download.disabled,'plain FTP download waits for consent')
 const prefer=[...v.host.querySelectorAll('input[type=radio]')].find(r=>r.value==='prefer')
 await M.act(async()=>{prefer.click()})
 assert.ok(button(v.host,'Save account setting').disabled,'opt-in waits for plaintext consent')
 const boxes=()=>[...v.host.querySelectorAll('input[type=checkbox]')]
 await M.act(async()=>{boxes()[0].click()})
 await press(button(v.host,'Save account setting'))
 assert.deepEqual(named('article_original_policy_set'),[{accountId:'acc',mode:'prefer',plaintext:true}])
 await M.act(async()=>{boxes().at(-1).click()})
 await press(button(v.host,'Download all originals'))
 const [ask]=named('article_originals')
 assert.deepEqual([ask.batch.urls,ask.batch.plaintext,ask.batch.trigger],[[A],true,'manual'])
 assert.match(v.host.textContent,/Downloaded 1, already cached 0, failed 0, skipped 1/)
 assert.match(v.host.textContent,/PNG · 4 × 3 · 9 B/)
 await v.unmount()
})

test('originals panel explains a route change and non-transfer accounts',async()=>{
 reset()
 handler=async cmd=>cmd==='article_sources'?{accountId:'acc',route:'sftp',urls:[]}:policy('sftp','off',{changed:true})
 let v=await render(M.React.createElement(M.ArticleOriginals,{t:en,close:()=>{},html:`<img src="${A}">`,accountId:'acc'}))
 assert.match(v.host.textContent,/transfer route changed/)
 await v.unmount()
 handler=async cmd=>cmd==='article_sources'?{accountId:'acc',route:'wp',urls:[]}:{accountId:'acc',route:'wp',available:false,mode:'off'}
 v=await render(M.React.createElement(M.ArticleOriginals,{t:en,close:()=>{},html:`<img src="${A}">`,accountId:'acc'}))
 assert.match(v.host.textContent,/no FTP, FTPS or SFTP transfer/)
 assert.equal(v.host.querySelectorAll('fieldset').length,0)
 await v.unmount()
})
