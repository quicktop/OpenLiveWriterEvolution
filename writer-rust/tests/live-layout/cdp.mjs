// CDP client for the live layout harness. Talks only to 127.0.0.1:<port> from state.json.
// node cdp.mjs <evidence> targets
// node cdp.mjs <evidence> eval <js | @file.js> [target]
// node cdp.mjs <evidence> shot <name> [target]            -> <evidence>/<name>.png (WebView content)
// node cdp.mjs <evidence> send <Method> <json> [target]
// target: 'main' (default, first tauri page) or a substring of the page URL / title.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {once} from 'node:events'
const [evidence,cmd,a1,a2,a3]=process.argv.slice(2)
const state=JSON.parse(readFileSync(join(evidence,'state.json'),'utf8'))
const base='http://127.0.0.1:'+state.port
const pages=(await (await fetch(base+'/json/list')).json()).filter(x=>x.type==='page')
if(cmd==='targets'){console.log(JSON.stringify(pages.map(p=>({title:p.title,url:p.url})),null,1));process.exit(0)}
const want=cmd==='send'||cmd==='emulate'||cmd==='measure'?a3:a2
const target=!want||want==='main'?pages.find(p=>p.url.startsWith('http://tauri.localhost')&&!p.url.includes('#'))||pages[0]
 :pages.find(p=>p.url.includes(want)||p.title.includes(want))
if(!target)throw Error('no target '+want)
const ws=new WebSocket(target.webSocketDebuggerUrl)
await once(ws,'open')
let id=0
const send=(method,params={})=>new Promise((resolve,reject)=>{
 const key=++id,alarm=setTimeout(()=>reject(Error('timeout '+method)),60000)
 ws.addEventListener('message',function m(e){const r=JSON.parse(e.data);if(r.id!==key)return
  ws.removeEventListener('message',m);clearTimeout(alarm);r.error?reject(Error(r.error.message)):resolve(r.result)})
 ws.send(JSON.stringify({id:key,method,params}))
})
try{
 if(cmd==='measure'){
  // Reuse one CDP connection so each override remains active during measurement.
  const expression=readFileSync(a1,'utf8')
  try{
   for(const [width,height,deviceScaleFactor] of JSON.parse(readFileSync(a2,'utf8'))){
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor,mobile:false})
    await new Promise(r=>setTimeout(r,500))
    const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description)
    console.log(width,JSON.stringify(r.result.value))
   }
  }finally{await send('Emulation.clearDeviceMetricsOverride',{})}
 }else if(cmd==='eval'){
  const expression=a1.startsWith('@')?readFileSync(a1.slice(1),'utf8'):a1
  const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
  if(r.exceptionDetails)console.log('EXCEPTION',r.exceptionDetails.exception?.description||JSON.stringify(r.exceptionDetails))
  else console.log(typeof r.result.value==='string'?r.result.value:JSON.stringify(r.result.value,null,1))
 }else if(cmd==='shot'){
  const r=await send('Page.captureScreenshot',{format:'png'})
  const file=join(evidence,a1+'.png');writeFileSync(file,Buffer.from(r.data,'base64'));console.log(file)
 }else if(cmd==='emulate'){
  // SIMULATED DPI: emulate <w,h,scale> <shotName>; overrides only this CDP session, then clears it.
  const [w,h,s]=a1.split(',').map(Number)
  await send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:s,mobile:false})
  await new Promise(r=>setTimeout(r,700))
  if(process.env.LIVE_BEFORE)await send('Runtime.evaluate',{expression:readFileSync(process.env.LIVE_BEFORE,'utf8'),awaitPromise:true})
  await new Promise(r=>setTimeout(r,400))
  const probe=await send('Runtime.evaluate',{expression:readFileSync(new URL('./inspect.js',import.meta.url),'utf8'),returnByValue:true})
  console.log(probe.result.value)
  const r=await send('Page.captureScreenshot',{format:'png'})
  const file=join(evidence,a2+'.png');writeFileSync(file,Buffer.from(r.data,'base64'));console.log(file)
  await send('Emulation.clearDeviceMetricsOverride',{})
 }else if(cmd==='send'){
  console.log(JSON.stringify(await send(a1,a2?JSON.parse(a2):{})))
 }
}finally{ws.close()}
