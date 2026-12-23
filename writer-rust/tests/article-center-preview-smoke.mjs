// Scrolls the real Article Center preview in a real Chromium engine: large pictures released for
// the memory limit must come back in place. Synthetic data, a unique temporary folder and
// profile, and no name lookup outside 127.0.0.1.
// Usage: node tests/article-center-preview-smoke.mjs   (WRITER_BROWSER=<exe> to choose one)
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createServer} from 'node:http'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import {bundlePreview} from './fixtures/article-preview.mjs'

const exe=[process.env.WRITER_BROWSER,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(p=>p&&existsSync(p))
if(!exe)throw Error('Set WRITER_BROWSER to a Chromium executable')

// The backend runs inside the page. 60 pictures of 3 MB: about 21 fit in 64 MiB.
const page=()=>{
 const pad='x'.repeat(2.25*1024*1024),names=(p,n,h='img.example/blog')=>Array.from({length:n},(_,i)=>`https://${h}/${p}/${i}.png`)
 const a=[...names('a',60),...names('t',2,'cdn.other.example')],z=names('z',3)
 const post=(id,title,urls)=>({id,slug:'p'+id,title,html:urls.map(u=>`<p>text</p><img src="${u}">`).join(''),status:'publish',date:'2026-03-01T10:00:00',modified:'2026-03-01T10:00:00',updated:'2026-03-01T10:00:00',categories:[],tags:[],categoryIds:[],tagIds:[]})
 const posts=[post(1,'Long post',a),post(2,'Next post',z)]
 window.asks=[];window.other=[]
 window.disk=new Set([...a,...z].filter(u=>u.includes('img.example')))
 localStorage.setItem('articleCenterAccount','acc-1')
 window.__invoke=async(cmd,args)=>{
  if(cmd==='accounts')return [{id:'acc-1',name:'Blog',settings:{site:'https://blog.example/',user:'u'}}]
  if(cmd==='draft_index')return {total:0,drafts:[]}
  if(cmd==='center_list')return {posts:args.kind==='posts'?posts:[],more:false}
  if(cmd==='remote')return {site:'',post:0,pending:false}
  if(cmd==='article_original_policy')return null
  if(cmd==='article_sources')return {accountId:'acc-1',route:'wp',urls:args.urls.filter(u=>u.includes('img.example')),webOnly:[]}
  if(cmd!=='article_image_cached'){window.other.push(cmd);throw 'unexpected'}
  const {url,mode,consent}=args.ask
  window.asks.push({url,mode,consent})
  await new Promise(r=>setTimeout(r,2))
  if(!window.disk.has(url)){if(mode==='offline')throw 'miss';window.disk.add(url)}
  return {src:'data:image/svg+xml;base64,'+btoa(`<svg xmlns='http://www.w3.org/2000/svg' width='600' height='400'><!--${url}${pad}--></svg>`),cached:true,stored:true,stale:false}
 }
 M.createRoot(document.getElementById('root')).render(M.React.createElement(M.ArticleCenter,{t:(_,e)=>e,close(){},open(){},current:null,Preview:M.Preview}))
}

const out=mkdtempSync(join(tmpdir(),'olw-article-preview-smoke-'))
let server,app,ws
try{
 await bundlePreview(join(out,'bundle.js'),'iife')
 const files={'/':['text/html','<!doctype html><meta charset="utf-8"><style>.ac-preview iframe{width:100%;height:500px}</style><div id="root"></div><script src="/bundle.js"></script><script src="/page.js"></script>'],
  '/bundle.js':['text/javascript',readFileSync(join(out,'bundle.js'))],'/page.js':['text/javascript',`(${page})()`]}
 // The application's own policy (tauri.conf.json), which srcdoc frames inherit.
 const csp=JSON.parse(readFileSync(new URL('../tauri.conf.json',import.meta.url),'utf8')).app.security.csp
 server=createServer((q,r)=>{const f=files[q.url];r.writeHead(f?200:404,{'content-type':(f?.[0]||'text/plain')+'; charset=utf-8','content-security-policy':csp});r.end(f?.[1])})
 server.listen(0,'127.0.0.1');await once(server,'listening')
 app=spawn(exe,['--headless=new','--remote-debugging-port=0','--user-data-dir='+join(out,'profile'),'--no-first-run','--disable-extensions','--disable-features=IsolateSandboxedIframes','--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1','--disable-background-timer-throttling','about:blank'],{stdio:'ignore'})
 let port
 for(let i=0;i<200&&!port;i++){await wait(100);try{port=readFileSync(join(out,'profile','DevToolsActivePort'),'utf8').split('\n')[0]}catch{}}
 if(!port)throw Error('Browser did not open a debugging port')
 ws=new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x=>x.type==='page').webSocketDebuggerUrl)
 await once(ws,'open')
 let id=0,navigations=0
 const jobs=new Map(),remote=[]
 ws.addEventListener('message',e=>{
  const m=JSON.parse(e.data),job=jobs.get(m.id)
  if(job){jobs.delete(m.id);m.error?job[1](Error(m.error.message)):job[0](m.result)}
  if(m.method==='Page.frameNavigated'&&m.params.frame.parentId)navigations++
  if(m.method==='Network.responseReceived'&&/^https:/.test(m.params.response.url))remote.push(m.params.response.url)
 })
 const send=(method,params={})=>new Promise((ok,no)=>{jobs.set(++id,[ok,no]);ws.send(JSON.stringify({id,method,params}))})
 const evaluate=async(expression,contextId)=>{
  const r=await send('Runtime.evaluate',{expression,contextId,returnByValue:true,awaitPromise:true})
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||expression)
  return r.result.value
 }
 // An isolated world reads the frame whatever its sandbox is, so older builds can be compared.
 const inFrame=async expression=>{
  const child=(await send('Page.getFrameTree')).frameTree.childFrames?.[0]
  if(!child)return null
  const {executionContextId}=await send('Page.createIsolatedWorld',{frameId:child.frame.id,worldName:'smoke'})
  return evaluate(expression,executionContextId)
 }
 const until=async(what,read,ms=8000)=>{
  let value
  for(const end=Date.now()+ms;Date.now()<end;await wait(60)){try{value=await read();if(value===true)return}catch(e){value=e.message}}
  throw Error('Timed out: '+what+' ('+JSON.stringify(value)+')')
 }
 const press=label=>until('button '+label,()=>evaluate(`(()=>{const b=[...document.querySelectorAll('button')].filter(b=>!b.disabled&&b.textContent.includes(${JSON.stringify(label)})).pop();b?.click();return !!b})()`))
 // Every picture in the viewport is a decoded 600x400 picture (placeholders are 1x1).
 const VIEW=`(()=>{const v=[...document.images].filter(i=>{const r=i.getBoundingClientRect();return r.bottom>0&&r.top<innerHeight})
  return v.length>0&&v.every(i=>i.complete&&i.naturalWidth===600)||v.map(i=>i.naturalWidth)})()`
 const HELD="[...new Set([...document.images].map(i=>i.currentSrc||i.src))].reduce((n,s)=>n+(s.startsWith('data:')?s.length:0),0)"
 const scrollTo=n=>inFrame(`document.images[${n}].scrollIntoView({block:'center'})`)
 const quiet=async()=>{for(let last=-1,now;(now=await evaluate('asks.length'))!==last;await wait(500))last=now}
 await send('Page.enable');await send('Network.enable')
 for(const mode of ['offline','online']){
  await send('Page.navigate',{url:`http://127.0.0.1:${server.address().port}/`})
  await press(mode==='offline'?'Offline cache':'Sync')
  await press('Long post');await press('Preview')
  await until(mode+': first pictures',()=>inFrame(VIEW))
  await quiet()
  const before=navigations
  for(const n of [10,25,40,59,30,0]){
   await scrollTo(n)
   await until(`${mode}: picture ${n} after scrolling`,()=>inFrame(VIEW))
   assert.ok(await inFrame(HELD)<=64*1024*1024+200,mode+': memory limit')
  }
  await quiet()
  const settled=await evaluate('asks.length')
  await wait(1200)
  assert.equal(await evaluate('asks.length'),settled,mode+': no reads while idle')
  assert.equal(navigations,before,mode+': the frame never reloads')
  await scrollTo(61);await wait(600)
  assert.ok(await evaluate("asks.filter(a=>a.url.includes('cdn.other')).every(a=>a.mode==='offline'&&!a.consent)"),mode+': third party needs consent')
  if(mode==='offline')assert.ok(await evaluate("asks.every(a=>a.mode==='offline'&&!a.consent)"),'offline: local reads only')
  assert.deepEqual(await evaluate("[document.querySelector('.ac-preview iframe').getAttribute('sandbox'),other]"),['allow-same-origin',[]])
  await evaluate("document.querySelector('.ac-detail .ac-x').click()")
  await press('Next post');await press('Preview')
  await until(mode+': next post',()=>inFrame(`document.images.length===3&&[...document.images].every(i=>i.naturalWidth===600&&atob(i.src.split(',')[1].slice(0,400)).includes('/z/'))`))
  console.log(`${mode}: ${settled} reads, ${Math.round(performance.now()/1000)} s, pictures return on scroll, frame loaded once`)
 }
 assert.deepEqual(remote,[])
}finally{
 // Ask the browser to leave by itself: killing it lets its children keep the profile open.
 if(ws?.readyState===1){ws.send(JSON.stringify({id:1e9,method:'Browser.close'}));if(app.exitCode===null)await Promise.race([once(app,'exit'),wait(8000)])}
 ws?.close();server?.close();server?.closeAllConnections?.()
 if(app&&app.exitCode===null){app.kill();await Promise.race([once(app,'exit'),wait(3000)])}
 for(let i=0;i<40;i++){try{rmSync(out,{recursive:true,force:true});break}catch(e){if(i===39)console.error('Left behind: '+out+' ('+e.code+')');await wait(300)}}
}
