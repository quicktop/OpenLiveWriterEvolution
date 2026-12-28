// Windows, Node 24. Run from writer-rust: node tests/wave2-upgrade.mjs [out-directory] [76|77|78|79]
// The Alpha 79 baseline targets Beta 1. Earlier baselines target the next alpha.
// Only use the official test-ID-aware x64 packages. No installed profile or global input.
import {execFileSync,spawn} from 'node:child_process'
import {existsSync,mkdirSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {removeSandbox,waitForRelease,withCleanup} from './fixtures/sandbox.mjs'

const id=randomUUID(),sandbox=join(tmpdir(),'writer-test-'+id)
function executable(channel){
 const version='0.4.0-'+channel
 const exe=resolve(process.argv[2]||'out','WriterRust-'+version+'-win-x64','WriterRust.exe')
 const actual=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
  '(Get-Item -LiteralPath $env:WRITER_TEST_EXE -ErrorAction Stop).VersionInfo.ProductVersion'],
  {env:{...process.env,WRITER_TEST_EXE:exe},windowsHide:true,encoding:'utf8'})
 assert.equal(actual.trim(),version)
 return exe
}
const from=Number(process.argv[3]??76)
assert.ok([76,77,78,79].includes(from),'Use an isolated Alpha 76–79 test baseline')
const to=from===79?'beta.1':'alpha.'+(from+1)
const old=executable('alpha.'+from),current=executable(to)

async function until(check,label,ms=15000){
 const end=Date.now()+ms
 do{
  const result=await check()
  if(result)return result
  await wait(100)
 }while(Date.now()<end)
 throw Error('Timed out: '+label)
}

async function connect(page,sockets){
 const ws=new WebSocket(page.webSocketDebuggerUrl)
 sockets.push(ws)
 await once(ws,'open',{signal:AbortSignal.timeout(10000)})
 let seq=0
 function send(method,params={}){
  return new Promise((resolve,reject)=>{
   const id=++seq
   const timer=setTimeout(()=>reject(Error('No WebView response: '+(params.expression||method))),30000)
   function receive(e){
    const msg=JSON.parse(e.data)
    if(msg.id!==id)return
    clearTimeout(timer)
    ws.removeEventListener('message',receive)
    if(msg.error||msg.result.exceptionDetails)reject(Error(JSON.stringify(msg.error||msg.result.exceptionDetails)))
    else resolve(msg.result)
   }
   ws.addEventListener('message',receive)
   ws.send(JSON.stringify({id,method,params}))
  })
 }
 const ev=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result.value
 const ready=expression=>until(()=>ev(expression),expression)
 const click=selector=>ev('document.querySelector('+JSON.stringify(selector)+').click()')
 return {ev,ready,click,send}
}

async function run(exe,portable,check){
 const server=createServer().listen(0,'127.0.0.1')
 await once(server,'listening')
 const port=server.address().port
 await new Promise(resolve=>server.close(resolve))
 const env={...process.env,WRITER_RUST_TEST_ID:id,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}
 delete env.WEBVIEW2_USER_DATA_FOLDER
 const app=spawn(exe,[],{env,windowsHide:true,cwd:sandbox})
 const sockets=[]
 await withCleanup(async()=>{
  async function pages(){
   assert.equal(app.exitCode,null,'Writer exited during launch')
   try{
    const response=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(2000)})
    return (await response.json()).filter(x=>x.type==='page'&&new URL(x.url).origin==='http://tauri.localhost')
   }catch(error){
    // A stalled target list cannot prove that the preferences window closed.
    if(error.name!=='TimeoutError'&&error.cause?.code!=='ECONNREFUSED')throw error
    if(error.name==='TimeoutError')console.warn('Retrying WebView2 target discovery:',error.message)
    return null
   }
  }
  const page=await until(async()=>(await pages())?.[0],'WebView2',30000)
  const main=await connect(page,sockets)
  await main.ready("!!document.querySelector('.tiptap')")
  const invoke=(name,args={})=>main.ev('window.__TAURI_INTERNALS__.invoke('+JSON.stringify(name)+','+JSON.stringify(args)+')')
  const info=await invoke('storage_info')
  assert.equal(info.portable,portable)
  assert.equal(info.base,portable?join(sandbox,'test-bin','Data'):sandbox)
  assert.ok(existsSync(join(info.base,'EBWebView')))
  await check({...main,invoke,info,pages,sockets})
  const exit=once(app,'exit')
  await main.ev('window.__TAURI_INTERNALS__.invoke("plugin:window|destroy",{label:"main"});true')
  await until(()=>app.exitCode!==null,'Writer shutdown')
  assert.equal((await exit)[0],0)
 },async()=>{
  for(const ws of sockets)ws.close()
  if(app.exitCode===null){const exit=once(app,'exit');app.kill();await exit}
  await waitForRelease(sandbox)
 })
}

async function preferences({click,pages,sockets,ready},english){
 const start=Date.now()
 await click('#settings')
 const target=await until(async()=>(await pages())?.find(p=>p.url.endsWith('#preferences')),'preferences')
 const pref=await connect(target,sockets)
 await pref.ready("!!document.querySelector('#paste-format')")
 console.log('Preferences ready in',Date.now()-start,'ms')
 assert.ok(await pref.ev("document.querySelectorAll('nav button').length>=11"))
 const label=english?'Search settings':'搜尋設定'
 assert.equal(await pref.ev('document.documentElement.lang'),english?'en':'zh-Hant')
 const {nodes}=await pref.send('Accessibility.getFullAXTree')
 assert.ok(nodes.some(n=>n.role?.value==='searchbox'&&n.name?.value===label),label)
 for(const scale of [1.25,1.5,2]){
  await pref.send('Emulation.setDeviceMetricsOverride',{width:1600/scale|0,height:1200/scale,deviceScaleFactor:scale,mobile:false})
  await pref.ready('Math.abs(devicePixelRatio-'+scale+')<1e-6')
  assert.ok(await pref.ev(`[...document.querySelectorAll('.pref-search,.pref-foot button')].every(e=>{
   const r=e.getBoundingClientRect()
   return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight
  })`),'settings controls at '+scale)
 }
 await pref.send('Emulation.clearDeviceMetricsOverride')
 await pref.ev("document.querySelector('.pref-search').focus()")
 for(const [modifiers,selector] of [[0,'.prefs nav button'],[8,'.pref-search']]){
  for(const type of ['keyDown','keyUp'])
   await pref.send('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers})
  await pref.ready("document.activeElement===document.querySelector('"+selector+"')")
 }
 if(!english){
  await pref.click('.prefs nav button')
  await pref.ev("const el=document.querySelector('.pref-page select');el.value='en';el.dispatchEvent(new Event('change',{bubbles:true}))")
  await pref.click('.pref-foot button:last-child')
  await ready("document.documentElement.lang==='en'")
 }
 await pref.click('.pref-foot button:nth-child(2)')
 await until(async()=>(await pages())?.some(p=>p.id===target.id)===false,'close preferences')
}

const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const title='升級文章 Upgrade',edit=' '+to+' 已編輯'
let draft,other,src,edited
async function verify({invoke,info,ev,ready},expected){
 assert.deepEqual(await invoke('load_draft',{id:draft.id}),expected)
 assert.deepEqual(await invoke('load_draft',{id:other.id}),other)
 assert.equal(await invoke('read_attachment',{src}),png)
 assert.ok(existsSync(join(info.paths.drafts,src)))
 await ready("document.documentElement.lang==='en'")
 assert.equal(await ev("document.querySelector('#settings').textContent.trim()"),'Settings…')
}

mkdirSync(sandbox)
await withCleanup(async()=>{
 await run(old,false,async ui=>{
  const {invoke,ev}=ui
  assert.equal(await ev("document.querySelector('#settings').textContent.trim()"),'設定…')
  src=await invoke('save_attachment',{src:png})
  draft=await invoke('save',{draft:{id:'',title,html:'<p>原始內文</p><img alt="範例" src="'+src+'">',revision:0,updated:0}})
  other=await invoke('save',{draft:{id:'',title:'保留稿',html:'<p>Untouched</p>',revision:0,updated:0}})
  await preferences(ui,false)
  console.log('Alpha',from,'seeded, zh-Hant to English')
 })
 await run(current,false,async ui=>{
  await verify(ui,draft)
  const {click,ev,ready,invoke}=ui
  for(let i=0;i<3;i++)await preferences(ui,true)
  await click('.center-button')
  const row="Array.from(document.querySelectorAll('.ac-list li button')).find(b=>b.innerText.includes('"+title+"'))"
  await ready('!!'+row)
  await ev(row+'.click()')
  await ready("!!document.querySelector('.ac-actions button:nth-child(2):enabled')")
  await click('.ac-actions button:nth-child(2)')
  await ready("document.querySelector('.title')?.value==='"+title+"' && document.querySelector('.tiptap p')?.textContent==='原始內文'")
  await ready("document.querySelector('.tiptap img')?.naturalWidth===1")
  await click('.etb-zoom button:last-child')
  await ready("getComputedStyle(document.querySelector('.olw-editor-zoom-surface')).zoom==='1.1'")
  await click('.etb-zoom button:nth-child(2)')
  await ready("document.querySelector('.etb-zoom button:nth-child(2)').textContent==='100%'")
  await ev("document.querySelector('.tiptap').focus();getSelection().collapse(document.querySelector('.tiptap p'),1)")
  await ui.send('Input.insertText',{text:edit})
  await ready("document.querySelector('.tiptap').textContent.includes('"+edit+"')")
  await click('header .primary')
  edited=await until(async()=>{
   const saved=await invoke('load_draft',{id:draft.id})
   return saved.revision>draft.revision&&saved.html.includes(edit)&&saved
  },'save edited article')
  assert.ok(edited.html.includes('原始內文'+edit)&&edited.html.includes(src)&&edited.html.includes('範例'),edited.html)
  console.log(to,'upgrade and editor save passed',draft.revision,edited.revision)
 })
 await run(current,false,async ui=>{
  await verify(ui,edited)
  await preferences(ui,true)
  await ui.invoke('storage_plan',{plan:{mode:'portable',paths:ui.info.paths,copy:true}})
  console.log('Local reopen passed')
 })
 await run(current,true,async ui=>{
  await verify(ui,edited)
  await preferences(ui,true)
  console.log('Portable copy passed')
 })
 await run(current,true,async ui=>{
  await verify(ui,edited)
  await preferences(ui,true)
  await ui.invoke('storage_plan',{plan:{mode:'return',paths:ui.info.paths,copy:false}})
  console.log('Portable reopen passed')
 })
 await run(current,false,async ui=>{
  await verify(ui,edited)
  console.log('Return to local passed')
 })
},()=>removeSandbox(sandbox))
