// α37 #3: article image disk cache in the UI, explicit offline download and the per-picture
// details button. No Tauri and no network: invoke is a fake with the commands' shapes.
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
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const calls=[]
let handler=async()=>null
g.__invoke=async(cmd,args)=>{calls.push([cmd,args]);return handler(cmd,args)}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-article-image-cache-test-'))
await build({
 stdin:{contents:`export * from './ArticleImages.jsx'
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

const OWN='https://blog.example/wp-content/uploads/a.png'
const THIRD='https://cdn.other.example/b.png'
const MORE='https://img.third.example/c.webp'
const PIC='data:image/png;base64,iVBORw0KGgo='
const en=(_,e)=>e
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const reset=()=>{calls.length=0;localStorage.clear();handler=async()=>null}
const named=cmd=>calls.filter(c=>c[0]===cmd).map(c=>c[1])
const missing=cmd=>Error('Command '+cmd+' not found')

test('cache preferences are bounded and stored',()=>{
 reset()
 assert.deepEqual(M.cachePrefs(localStorage),{enabled:true,maxAgeHours:168,limitMb:256})
 assert.deepEqual(M.saveCachePrefs(localStorage,{enabled:false,maxAgeHours:-5,limitMb:1e9}),{enabled:false,maxAgeHours:0,limitMb:4096})
 assert.deepEqual(M.cachePrefs(localStorage),{enabled:false,maxAgeHours:0,limitMb:4096})
 localStorage.setItem(M.CACHE_KEY,'{bad json')
 assert.equal(M.cachePrefs(localStorage).enabled,true)
})

test('every raw picture occurrence gets its own details button',()=>{
 const source='<figure><img src="'+OWN+'" alt="one"><img src="'+OWN+'" alt="two"></figure><img src="attachments/'+'a'.repeat(64)+'.png">'
 const raw=document.createElement('div')
 const nodes=[{type:{name:'olwRaw'},attrs:{source}}]
 const editor={state:{doc:{descendants:fn=>nodes.forEach((n,i)=>fn(n,i))}},view:{nodeDOM:()=>raw}}
 M.showWebImages(editor,new Map([[OWN,PIC]]),en)
 const rows=[...raw.querySelectorAll('.existing-picture')]
 assert.equal(rows.length,3)
 rows.forEach((row,i)=>{
  assert.equal(row.dataset.pictureIndex,String(i))
  assert.equal(row.querySelector('.existing-details').textContent,'Picture details '+(i+1))
  assert.equal(row.querySelector('.existing-details').type,'button')
  assert.equal(row.querySelector('.existing-edit').textContent,'Edit picture '+(i+1))
  assert.equal(row.querySelector('img').loading,'lazy')
 })
 assert.equal(rows[0].querySelector('img').src,PIC)
 assert.equal(rows[1].querySelector('img').src,PIC)
 assert.ok(!rows[0].querySelector('.existing-details').classList.contains('existing-edit'),'details never triggers editing')
 // Re-render with the same source keeps the rows; only labels follow the language.
 M.showWebImages(editor,new Map([[OWN,PIC]]),(z)=>z)
 assert.equal(raw.querySelectorAll('.existing-details').length,3)
 assert.equal(raw.querySelector('.existing-details').textContent,'圖片詳細資料 1')
})

test('offline download fetches only the account’s own pictures without third-party consent',async()=>{
 reset()
 const html='<p><img src="'+OWN+'"><img src="'+THIRD+'"><img src="'+MORE+'"></p>'
 handler=async(cmd,args)=>{
  if(cmd==='article_sources')return {accountId:'acc',route:'wp',urls:args.urls.filter(u=>u===OWN)}
  if(cmd==='article_image_cached')return {src:PIC,cached:false,stored:true,stale:false}
  throw Error('unexpected '+cmd)
 }
 const progress=[]
 assert.deepEqual(await M.downloadArticleImages(html,'acc',{onProgress:(n,m)=>progress.push([n,m])}),{saved:1,failed:0,skipped:2})
 const asks=named('article_image_cached').map(a=>a.ask)
 assert.deepEqual(asks.map(a=>[a.url,a.accountId,a.mode,a.consent,a.source]),[[OWN,'acc','prefer',true,'web']])
 assert.deepEqual(progress,[[1,1]])
 assert.equal(named('article_image').length,0)

 calls.length=0
 handler=async(cmd,args)=>{
  if(cmd==='article_sources')return {accountId:'acc',route:'wp',urls:[OWN]}
  if(cmd==='article_image_cached'){if(args.ask.url===MORE)throw 'network';return args.ask.url===THIRD?{src:PIC,cached:false,stored:false}:{src:PIC,cached:true,stored:true}}
 }
 assert.deepEqual(await M.downloadArticleImages(html,'acc',{thirdParty:true}),{saved:1,failed:2,skipped:0})
 assert.equal(named('article_image_cached').length,3)

 // Without an account nothing is "own": nothing is fetched unless consented.
 calls.length=0
 assert.deepEqual(await M.downloadArticleImages(html,null),{saved:0,failed:0,skipped:3})
 assert.equal(calls.length,0)
 assert.deepEqual(await M.downloadArticleImages('<p>none</p>','acc'),{saved:0,failed:0,skipped:0})

 // Older builds without the cache command report it instead of falling back.
 handler=async cmd=>{if(cmd==='article_sources')return {accountId:'acc',route:'wp',urls:[OWN]};throw missing(cmd)}
 await assert.rejects(M.downloadArticleImages(html,'acc'),/unsupported/)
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
 await M.act(async()=>{await sleep(220)})
 await M.act(async()=>{await sleep(20)})
 return {host,props,unmount:()=>M.act(()=>r.unmount()).then(()=>host.remove())}
}
const click=async(host,label)=>{
 const b=[...host.querySelectorAll('button')].find(x=>x.textContent.startsWith(label))
 assert.ok(b,'button '+label+' in '+host.textContent)
 await M.act(async()=>{b.click();await sleep(20)})
 await M.act(async()=>{await sleep(20)})
}

test('other months use HTTPS without expanding original transfers or external consent',async()=>{
 reset()
 const older='https://blog.example/2026/11/post/cover.png'
 const html='<img src="'+older+'"><img src="'+THIRD+'">'
 handler=async(cmd,args)=>{
  if(cmd==='article_sources')return {accountId:'acc',route:'sftp',urls:[],webOnly:[older]}
  if(cmd==='article_image_cached'){
   if(args.ask.mode==='offline')throw 'miss'
   return {src:PIC,stored:true}
  }
  throw Error('unexpected '+cmd)
 }
 const v=await mount(html)
 try{
  assert.equal(v.props.web.images.get(older),PIC)
  assert.deepEqual(named('article_image_cached').map(({ask})=>[ask.url,ask.mode,ask.source]),[[older,'prefer','web'],[THIRD,'offline','web']])
  assert.deepEqual(await M.downloadArticleImages(html,'acc'),{saved:1,failed:0,skipped:1})
 }finally{await v.unmount()}
})

test('opening reads third-party pictures only from the cache and offers refresh',async()=>{
 reset()
 const html='<img src="'+OWN+'"><img src="'+THIRD+'"><img src="'+MORE+'">'
 handler=async(cmd,args)=>{
  if(cmd==='article_sources')return {accountId:'acc',route:'wp',urls:[OWN]}
  if(cmd==='article_image_cached'){
   const {url,mode}=args.ask
   if(url===OWN)return {src:PIC,cached:false,stored:true,stale:false}
   if(url===THIRD)return {src:PIC,cached:true,stored:true,stale:mode==='offline'}
   if(mode==='offline')throw 'miss'
   return {src:PIC,cached:false,stored:true,stale:false}
  }
  throw Error('unexpected '+cmd)
 }
 const v=await mount(html)
 const asks=named('article_image_cached').map(a=>a.ask)
 const by=url=>asks.filter(a=>a.url===url).map(a=>[a.mode,a.consent])
 assert.deepEqual(by(OWN),[['prefer',true]])
 assert.deepEqual(by(THIRD),[['offline',false]])
 assert.deepEqual(by(MORE),[['offline',false]])
 assert.ok(asks.every(a=>a.accountId==='acc'&&a.maxAgeHours===168&&a.limitMb===256))
 assert.equal(named('article_image').length,0,'no direct network download')
 assert.equal(v.props.web.images.get(THIRD),PIC)
 assert.ok(!v.props.web.images.has(MORE))
 assert.equal(v.props.web.loadButton.props.title,'Connect to img.third.example to load images')
 assert.equal(v.host.querySelector('.load-web-images bdi').textContent,'img.third.example')
 assert.match(v.host.textContent,/Load web images \(1\)/)
 assert.match(v.host.textContent,/Refresh outdated images \(1\)/)
 assert.doesNotMatch(v.host.textContent,/could not be loaded/,'a cache miss is not an error')

 calls.length=0
 await click(v.host,'Load web images')
 assert.deepEqual(named('article_image_cached').map(a=>[a.ask.url,a.ask.mode,a.ask.consent]),[[MORE,'prefer',true]])
 assert.ok(v.props.web.images.has(MORE))
 assert.equal(v.props.web.loadButton,false)

 calls.length=0
 await click(v.host,'Refresh outdated images')
 assert.deepEqual(named('article_image_cached').map(a=>[a.ask.url,a.ask.mode,a.ask.consent]),[[THIRD,'refresh',true]])
 assert.equal(v.props.web.notice,false)
 await v.unmount()
})

test('without the cache command, consented loads fall back and cache reads stay offline',async()=>{
 reset()
 handler=async(cmd)=>{
  if(cmd==='article_sources')return {accountId:'acc',route:'wp',urls:[OWN]}
  if(cmd==='article_image')return PIC
  throw missing(cmd)
 }
 const v=await mount('<img src="'+OWN+'"><img src="'+THIRD+'">')
 assert.deepEqual(named('article_image').map(a=>a.url),[OWN])
 assert.match(v.host.textContent,/Load web images \(1\)/)
 await click(v.host,'Load web images')
 assert.deepEqual(named('article_image').map(a=>a.url),[OWN,THIRD])
 await v.unmount()

 // With the cache disabled the disk cache is never consulted.
 reset()
 M.saveCachePrefs(localStorage,{enabled:false})
 handler=async(cmd)=>cmd==='article_sources'?{accountId:'acc',route:'wp',urls:[OWN]}:cmd==='article_image'?PIC:null
 const w=await mount('<img src="'+OWN+'"><img src="'+THIRD+'">')
 assert.equal(named('article_image_cached').length,0)
 assert.deepEqual(named('article_image').map(a=>a.url),[OWN])
 await w.unmount()
})

test('originals: cached copies are reused, new reads need the explicit button and are cached',async()=>{
 reset()
 const ORIG='https://files.example/up/o.png'
 let cachedOriginal=false
 handler=async(cmd,args)=>{
  if(cmd==='article_sources')return {accountId:'acc',route:'sftp',urls:[OWN,ORIG]}
  if(cmd==='article_image_cached'){
   const {url,source,mode}=args.ask
   if(source==='original'){assert.equal(mode,'offline');if(url===OWN&&!cachedOriginal){cachedOriginal=true;return {src:PIC,cached:true,stale:false}};throw 'miss'}
   return {src:PIC,cached:false,stored:true,stale:false}
  }
  if(cmd==='article_original')return PIC
  throw Error('unexpected '+cmd)
 }
 const v=await mount('<img src="'+OWN+'"><img src="'+ORIG+'">')
 assert.equal(named('article_original').length,0,'never read over SFTP without the button')
 assert.ok(v.props.web.originals.has(OWN))
 assert.ok(!v.props.web.originals.has(ORIG))
 assert.match(v.host.textContent,/Read originals via SFTP \(1\)/)
 await click(v.host,'Read originals via SFTP')
 assert.deepEqual(named('article_original'),[{url:ORIG,accountId:'acc',confirm:true,cache:true,limitMb:256}])
 assert.ok(v.props.web.originals.has(ORIG))
 await v.unmount()
})

test('transfer failures stop further original reads',async()=>{
 reset()
 const A='https://files.example/up/1.png',B='https://files.example/up/2.png'
 handler=async(cmd,args)=>{
  if(cmd==='article_sources')return {accountId:'acc',route:'ftp',urls:[A,B]}
  if(cmd==='article_image_cached'){if(args.ask.source==='original')throw 'miss';return {src:PIC,cached:false,stored:true}}
  if(cmd==='article_original')throw 'auth'
 }
 const v=await mount('<img src="'+A+'"><img src="'+B+'">')
 assert.match(v.host.textContent,/FTP sends credentials unencrypted/)
 await click(v.host,'Read originals via FTP')
 assert.equal(named('article_original').length,1)
 assert.match(v.host.textContent,/Check saved transfer credentials/)
 await v.unmount()
})
