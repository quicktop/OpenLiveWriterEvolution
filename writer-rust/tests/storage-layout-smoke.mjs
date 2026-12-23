// Settings > Data location and the main-window storage banner, in headless Edge with a fake Tauri IPC.
// No app, no registry, no user folders: the build and the browser profile live in one temporary directory.
// Usage: node tests/storage-layout-smoke.mjs [screenshotDir]   (EDGE overrides the browser path)
import {spawn} from 'node:child_process'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join,extname,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {build} from 'vite'
import {fakeIpc,scenarios} from './fixtures/storage-ipc.mjs'
import {inspectStorage} from './fixtures/storage-inspect.mjs'

const root=fileURLToPath(new URL('..',import.meta.url))
const shots=process.argv[2]&&resolve(process.argv[2])
const edge=process.env.EDGE||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const work=await mkdtemp(join(tmpdir(),'olw-storage-ui-'))
const dist=join(work,'dist')
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}
const failures=[]
let server,browser,ws
try{
 await build({root,base:'/',logLevel:'error',build:{outDir:dist,emptyOutDir:true,chunkSizeWarningLimit:5000,
  rollupOptions:{input:{main:join(root,'index.html'),status:join(root,'tests/fixtures/storage-status.html')}}}})
 server=createServer(async(req,res)=>{
  const file=resolve(dist,'.'+decodeURIComponent(new URL(req.url,'http://x').pathname))
  if(!file.startsWith(dist+sep))return res.writeHead(404).end()
  try{const body=await readFile(file);res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream'}).end(body)}
  catch{res.writeHead(404).end()}
 }).listen(0,'127.0.0.1')
 await once(server,'listening')
 const origin='http://127.0.0.1:'+server.address().port
 const profile=join(work,'profile')
 browser=spawn(edge,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run',
  '--no-default-browser-check','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','about:blank'],{stdio:'ignore'})
 let port
 for(let i=0;i<150&&!port;i++){await wait(100);port=(await readFile(join(profile,'DevToolsActivePort'),'utf8').catch(()=>''))?.split('\n')[0]}
 assert.ok(port,'Edge did not start')
 const page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page')
 ws=new WebSocket(page.webSocketDebuggerUrl)
 await once(ws,'open')
 let seq=0
 const waiting=new Map()
 ws.addEventListener('message',e=>{const m=JSON.parse(e.data);waiting.get(m.id)?.(m);waiting.delete(m.id)})
 const send=(method,params={})=>new Promise((ok,no)=>{
  const id=++seq,alarm=setTimeout(()=>no(Error('timeout '+method)),30000)
  waiting.set(id,m=>{clearTimeout(alarm);m.error?no(Error(method+': '+m.error.message)):ok(m.result)})
  ws.send(JSON.stringify({id,method,params}))
 })
 const run=async expression=>{
  const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||'evaluation failed')
  return r.result.value
 }
 const until=async(expression,what)=>{for(let i=0;i<300;i++){if(await run(expression))return;await wait(50)}throw Error('Timed out: '+what+' '+await run('String(window.__errors)'))}
 const press=async(key,code,vk,extra={})=>{
  await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:vk,...extra})
  await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:vk})
  await wait(120)
 }
 const enter=()=>press('Enter','Enter',13,{text:'\r'})
 await send('Page.enable')
 let script
 async function open(scenario,{lang,theme,size:[width,height]},banner=false){
  if(script)await send('Page.removeScriptToEvaluateOnNewDocument',{identifier:script})
  const source=`(${fakeIpc})(${JSON.stringify(scenarios[scenario])},${JSON.stringify(lang)},${JSON.stringify(theme)},${JSON.stringify(banner?'main':'preferences')})`
  script=(await send('Page.addScriptToEvaluateOnNewDocument',{source})).identifier
  await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false})
  // The opposite OS scheme: the app theme, not the OS, must decide the colors.
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme==='dark'?'light':'dark'}]})
  await send('Page.navigate',{url:origin+(banner?'/tests/fixtures/storage-status.html':'/index.html')+'?'+seq})
  if(banner){await until("!!document.querySelector('.olw-storage-status')",'banner');return}
  await until("document.readyState==='complete'&&!!document.querySelector('.pref-sidebar nav button')",'preferences')
  await run("[...document.querySelectorAll('.pref-sidebar nav button')].find(b=>/資料儲存位置|Data location/.test(b.textContent)).click()")
  await until("!!document.querySelector('.storage-pane h3,.storage-pane [role=alert]')",'storage page')
  await wait(60)
 }
 async function inspect(label,name){
  for(const f of await run(`(${inspectStorage})(document)`))failures.push(label+': '+f)
  if(shots&&name){
   await mkdir(shots,{recursive:true})
   const {data}=await send('Page.captureScreenshot',{format:'png'})
   await writeFile(join(shots,name+'.png'),Buffer.from(data,'base64'))
  }
 }
 const sizes=[[930,670],[730,490],[430,320]]
 for(const lang of ['zh','en'])for(const theme of ['light','dark'])for(const size of sizes){
  const view={lang,theme,size}
  for(const scenario of Object.keys(scenarios)){
   const label=`${scenario} ${lang} ${theme} ${size[0]}`,name=label.replaceAll(' ','-')
   await open(scenario,view)
   await inspect(label,name)
   if(shots){
    await run("document.querySelector('.pref-page').scrollTop=1e6")
    await inspect(label+' (end)',name+'-end')
   }
   if(scenarios[scenario].info?.offline){
    await open(scenario,view,true)
    await inspect('banner '+label,'banner-'+name)
   }
  }
 }

 // Keyboard: focus must follow each step that replaces the focused button.
 const focused=()=>run("(a=>a===document.body?'body':a.name||a.textContent.trim())(document.activeElement)")
 const expect=async(step,pattern)=>{const got=await focused();if(!pattern.test(got))failures.push(`keyboard ${step}: focus is "${got.slice(0,40)}"`)}
 const focus=selector=>run(`document.querySelector(${JSON.stringify(selector)}).focus()`)
 const view={lang:'en',theme:'dark',size:[730,490]}
 await open('custom',view)
 await focus('[name=storage-change]');await enter()
 await expect('open confirmation',/^storage-back$/)
 await enter()
 await expect('leave confirmation',/storage-change/)
 await enter()
 await press('Tab','Tab',9)
 await expect('tab to confirm',/storage-confirm/)
 await enter()
 await expect('after scheduling',/^storage-cancel$/)
 await enter()
 await expect('after cancelling',/storage-change/)
 await focus('[name=storage-change]');await enter();await press('Escape','Escape',27)
 await expect('escape closes confirmation',/storage-change/)
 await open('rejected',view)
 await focus('[name=storage-change]');await enter();await press('Tab','Tab',9);await enter()
 await expect('after a refused switch',/storage-confirm/)
 await inspect('refused switch','refused')
 const refused=await run("document.querySelector('.storage-status')?.textContent||''")
 if(!/Choose empty folders/.test(refused))failures.push('refused switch: message is "'+refused+'"')
 for(const [scenario,modes] of [['missing','default'],['swapped','default'],['custom','custom,portable,default']]){
  await open(scenario,view)
  const got=await run("[...document.querySelectorAll('[name=storage-mode] option')].map(o=>o.value).join()")
  if(got!==modes)failures.push(scenario+': offers modes '+got)
 }
 await open('readonly',view)
 if(await run("!!document.querySelector('[name=storage-change]')"))failures.push('readonly: offers a switch Rust refuses')
 await open('failed',view)
 if(!await run("[...document.querySelectorAll('.storage-pane button')].some(b=>b.textContent==='Retry')"))failures.push('failed: no retry')
 await open('swapped',view,true)
 await focus('.olw-storage-status button');await enter()
 await expect('banner trust question',/^trust-cancel$/)
 await enter()
 await expect('banner trust cancelled',/^trust-ask$/)
}finally{
 ws?.close()
 if(browser&&browser.exitCode===null){browser.kill();await once(browser,'exit')}
 server?.close()
 await rm(work,{recursive:true,force:true,maxRetries:30,retryDelay:200})
}
assert.deepEqual(failures,[],failures.length+' storage UI failures')
console.log('storage layout smoke passed')
