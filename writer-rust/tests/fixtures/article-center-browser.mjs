// Serves the fixture on 127.0.0.1 and drives a disposable headless Edge/Chrome profile over CDP.
import {spawn} from 'node:child_process'
import {existsSync,mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {createServer} from 'vite'

const browsers=[process.env.WRITER_BROWSER,
 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
 'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium']

export async function startBrowser(){
 const exe=browsers.find(path=>path&&existsSync(path))
 if(!exe)throw Error('Set WRITER_BROWSER to a Chromium executable')
 const server=await createServer({configFile:false,logLevel:'error',root:fileURLToPath(new URL('../..',import.meta.url)),server:{host:'127.0.0.1',port:0}})
 await server.listen()
 const profile=mkdtempSync(join(tmpdir(),'olw-article-center-'))
 const app=spawn(exe,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-extensions','about:blank'],{stdio:'ignore'})
 let port
 for(let i=0;i<300&&!port;i++){
  await wait(150)
  try{port=readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]}catch{}
 }
  if(!port){app.kill();await server.close();throw Error('Browser did not open a debugging port')}
 const page=(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x=>x.type==='page')
 const ws=new WebSocket(page.webSocketDebuggerUrl)
 await once(ws,'open')
 let id=0
 const pending=new Map()
 ws.addEventListener('message',e=>{const reply=JSON.parse(e.data),job=pending.get(reply.id)
  if(job){pending.delete(reply.id);reply.error?job[1](Error(reply.error.message)):job[0](reply.result)}})
 const send=(method,params={})=>new Promise((ok,fail)=>{pending.set(++id,[ok,fail]);ws.send(JSON.stringify({id,method,params}))})
 const evaluate=async expression=>{
  const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||expression)
  return r.result.value
 }
 const until=async expression=>{
  for(let i=0;i<600;i++){if(await evaluate(expression))return;await wait(50)}
  throw Error('Timed out: '+expression)
 }
 const keys={Escape:27,Enter:13,Tab:9,ArrowDown:40,ArrowUp:38,Home:36,End:35,F10:121,' ':32}
 const press=async(key,modifiers=0)=>{
  const base={key,code:key===' '?'Space':key,windowsVirtualKeyCode:keys[key],modifiers}
  await send('Input.dispatchKeyEvent',{type:'keyDown',...base,...(key==='Enter'?{text:'\r'}:key===' '?{text:' '}:{})})
  await send('Input.dispatchKeyEvent',{type:'keyUp',...base})
  await wait(60)
 }
 return {
  send,evaluate,until,press,
  async open({width,height,scale=1,lang='zh-TW',theme='light'}){
   await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:scale,mobile:false})
   await evaluate('window.__old=true')
   await send('Page.navigate',{url:`${server.resolvedUrls.local[0]}tests/fixtures/article-center.html?lang=${lang}&theme=${theme}`})
   await until("!window.__old&&!!document.querySelector('.ac-top select')&&!!document.querySelector('.ac-server-search')")
   await evaluate("document.querySelector('.ac-sync button').click()")
   await until("!!document.querySelector('.ac-list button:not(:disabled)')")
  },
  async close(){
   ws.close();app.kill();await server.close()
   await wait(500)
   try{rmSync(profile,{recursive:true,force:true})}catch{}
  }
 }
}
