// Serves the picture fixture on 127.0.0.1 and drives a disposable headless Edge/Chrome profile over CDP.
import {spawn} from 'node:child_process'
import {existsSync,mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {createServer} from 'vite'
import {probe,focusInfo} from './image-dark-probe.js'

const browsers=[process.env.WRITER_BROWSER,
 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
 'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium']

export async function startBrowser(){
 const exe=browsers.find(path=>path&&existsSync(path))
 if(!exe)throw Error('Set WRITER_BROWSER to a Chromium executable')
 const temp=mkdtempSync(join(tmpdir(),'olw-image-dark-'))
 const server=await createServer({configFile:false,logLevel:'error',root:fileURLToPath(new URL('../..',import.meta.url)),server:{host:'127.0.0.1',port:0},
  optimizeDeps:{entries:['tests/fixtures/image-dark.html']}})
 await server.listen()
 const profile=join(temp,'profile')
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
  if(reply.method==='Runtime.exceptionThrown')console.error('page:',reply.params.exceptionDetails.exception?.description)
  if(reply.method==='Log.entryAdded'&&reply.params.entry.level==='error')console.error('page:',reply.params.entry.text,reply.params.entry.url)
  if(job){pending.delete(reply.id);reply.error?job[1](Error(reply.error.message)):job[0](reply.result)}})
 const send=(method,params={})=>new Promise((ok,fail)=>{pending.set(++id,[ok,fail]);ws.send(JSON.stringify({id,method,params}))})
 await send('Runtime.enable');await send('Log.enable')
 const evaluate=async expression=>{
  const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||expression)
  return r.result.value
 }
 const until=async expression=>{
  for(let i=0;i<2400;i++){if(await evaluate(expression))return;await wait(50)}
  throw Error('Timed out: '+expression+' | '+await evaluate('location.href+" "+document.body.innerHTML.slice(0,600)'))
 }
 const press=async(key,modifiers=0)=>{
  const base={key,code:key,windowsVirtualKeyCode:{Escape:27,Tab:9,Enter:13,ArrowRight:39}[key],modifiers}
  await send('Input.dispatchKeyEvent',{type:'keyDown',...base,...(key==='Enter'?{text:'\r'}:{})})
  await send('Input.dispatchKeyEvent',{type:'keyUp',...base})
  await wait(60)
 }
 return {
  send,evaluate,until,press,
  async open({view,width,height,lang='zh-TW',theme='light',ready}){
   await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false})
   await evaluate('window.__old=true')
   await send('Page.navigate',{url:`${server.resolvedUrls.local[0]}tests/fixtures/image-dark.html?view=${view}&lang=${lang}&theme=${theme}`})
   await until('!window.__old&&!!document.querySelector('+JSON.stringify(ready)+')')
  },
  contrast:selector=>evaluate(`(${probe})(${JSON.stringify(selector)})`),
  focusInfo:()=>evaluate(`(${focusInfo})()`),
  async close(){
   ws.close();app.kill();await server.close()
   await wait(500)
   try{rmSync(temp,{recursive:true,force:true})}catch{}
  }
 }
}
