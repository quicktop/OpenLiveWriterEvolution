// Exercise real WebView2 profiles across restarts. No user folders, accounts or network.
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {removeSandbox,waitForRelease,withCleanup} from './fixtures/sandbox.mjs'
const id=randomUUID(),sandbox=join(tmpdir(),'writer-test-'+id)
assert.ok(!existsSync(sandbox))
async function run(check){
 const server=createServer().listen(0,'127.0.0.1')
 await once(server,'listening')
 const port=server.address().port
 server.close()
 const env={...process.env,WRITER_RUST_TEST_ID:id,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}
 delete env.WEBVIEW2_USER_DATA_FOLDER
 const app=spawn(process.argv[2]||'target/x86_64-pc-windows-msvc/release/writer-rust.exe',[],{env,windowsHide:true})
 let ws
 await withCleanup(async()=>{
  let page
  for(let i=0;i<100&&!page;i++){
   await wait(200)
   try{page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page'&&x.url.startsWith('http://tauri.localhost'))}catch{}
  }
  assert.ok(page,'launch')
  ws=new WebSocket(page.webSocketDebuggerUrl)
  await once(ws,'open')
  let seq=0
  function evaluate(expression){
   return new Promise((resolve,reject)=>{
    const key=++seq
    const timeout=setTimeout(()=>reject(Error('timeout')),10000)
    ws.onmessage=e=>{
     const m=JSON.parse(e.data)
     if(m.id!==key)return
     clearTimeout(timeout)
     if(m.result.exceptionDetails)reject(Error(JSON.stringify(m.result.exceptionDetails)))
     else resolve(m.result.result.value)
    }
    ws.send(JSON.stringify({id:key,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}))
   })
  }
  for(let i=0;i<60&&!await evaluate("!!document.querySelector('.tiptap')");i++)await wait(100)
  const invoke=(name,args={})=>evaluate('window.__TAURI_INTERNALS__.invoke('+JSON.stringify(name)+','+JSON.stringify(args)+')')
  await check(invoke,await invoke('storage_info'),evaluate)
  const exit=once(app,'exit')
  await evaluate('window.__TAURI_INTERNALS__.invoke("plugin:window|destroy",{label:"main"});true').catch(()=>{})
  for(let i=0;i<150&&app.exitCode===null;i++)await wait(100)
  assert.notEqual(app.exitCode,null,'Window destroy did not end the app')
  await exit
 },async()=>{
  ws?.close()
  if(app.exitCode===null){app.kill();await once(app,'exit')}
  // The next launch reuses this profile: an old browser process would ignore its new debug port.
  await waitForRelease(sandbox)
 })
}
const paths={drafts:join(sandbox,'稿件'),images:join(sandbox,'圖片'),backups:join(sandbox,'備份')}
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
let draft,src
await withCleanup(async()=>{
 await run(async(invoke,info,ev)=>{
  assert.equal(info.portable,false)
  src=await invoke('save_attachment',{src:png})
  draft=await invoke('save',{draft:{id:'',title:'測試',html:'<img src="'+src+'">',revision:0,updated:0}})
  await ev("localStorage.lang='en'")
  await invoke('settings_file',{values:{lang:'en'}})
  await invoke('storage_plan',{plan:{mode:'custom',paths,copy:true}})
 })
 await run(async(invoke,info)=>{
  assert.deepEqual(info.paths,paths)
  assert.equal(await invoke('read_attachment',{src}),png)
  assert.deepEqual(await invoke('load_draft',{id:draft.id}),draft)
  const backup=await invoke('backup_create',{password:''})
  assert.equal((await invoke('backup_verify',{path:backup.name,password:''})).attachments,1)
  assert.ok(existsSync(join(paths.images,src.split('/')[1])))
  await invoke('storage_plan',{plan:{mode:'portable',paths,copy:true}})
 })
 await run(async(invoke,info,ev)=>{
  assert.equal(info.portable,true)
  assert.equal(info.base,join(sandbox,'test-bin','Data'))
  assert.ok(existsSync(join(info.base,'EBWebView')))
  assert.equal(await ev('localStorage.lang'),'en')
  assert.equal(await invoke('read_attachment',{src}),png)
  assert.deepEqual(await invoke('load_draft',{id:draft.id}),draft)
  assert.equal((await invoke('backup_list')).backups.length,1)
  assert.ok(existsSync(join(info.paths.drafts,src)))
  await invoke('storage_plan',{plan:{mode:'return',paths,copy:false}})
 })
 await run(async(invoke,info)=>{
  assert.deepEqual(info.paths,paths)
  assert.equal(info.portable,false)
  assert.deepEqual(await invoke('load_draft',{id:draft.id}),draft)
 })
 console.log('Storage restart passed: custom paths, backup, portable WebView, relative images, return to local')
},()=>removeSandbox(sandbox))
