// Opens every tool and settings page of the real app in the light and dark theme and checks that
// text, placeholders and field values reach WCAG AA contrast (4.5, or 3 for large text).
// node tests/contrast-ui-smoke.mjs [exe] [light|dark]
import {spawn} from 'node:child_process'
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {removeSandbox,withCleanup} from './fixtures/sandbox.mjs'

const server=createServer().listen(0,'127.0.0.1')
await once(server,'listening')
const {port}=server.address()
server.close()
const profile=mkdtempSync(join(tmpdir(),'olw-contrast-')),testId=randomUUID(),sandbox=join(tmpdir(),'writer-test-'+testId)
const exe=process.argv[2]||'target/x86_64-pc-windows-msvc/release/writer-rust.exe'
const app=spawn(exe,[],{windowsHide:true,env:{...process.env,WRITER_RUST_TEST_ID:testId,WEBVIEW2_USER_DATA_FOLDER:profile,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}})
const sockets=[]

async function connect(match){
 for(let i=0;i<300;i++){
  if(app.exitCode!==null)throw Error('App exited '+app.exitCode)
  const list=await fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json()).catch(()=>[])
  const page=list.find(p=>p.type==='page'&&p.url.startsWith('http://tauri.localhost')&&match(p.url))
  if(page){
   const ws=new WebSocket(page.webSocketDebuggerUrl);await once(ws,'open');sockets.push(ws)
   let last=0
   const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++last,listen=e=>{const m=JSON.parse(e.data);if(m.id!==id)return;ws.removeEventListener('message',listen);m.error?reject(Error(method+': '+m.error.message)):resolve(m.result)}
    ws.addEventListener('message',listen);ws.send(JSON.stringify({id,method,params}))
   })
   const evaluate=async expression=>{
    const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
    if(r.exceptionDetails)throw Error(expression.slice(0,120)+': '+(r.exceptionDetails.exception?.description??r.exceptionDetails.text))
    return r.result.value
   }
   const until=async(expression,limit=8000)=>{for(const end=Date.now()+limit;!await evaluate(expression);await wait(25))if(Date.now()>end)throw Error('Timed out: '+expression.slice(0,160))}
   return {send,evaluate,until}
  }
  await wait(50)
 }
 throw Error('WebView not ready')
}

// Runs in the page. Disabled controls and the swatches/previews of user colours are exempt.
const HELPERS=`window.faint=scope=>{
 const ctx=(window.faintCanvas??=document.createElement('canvas').getContext('2d',{willReadFrequently:true})),seen=(window.faintColours??=new Map())
 const parse=c=>{if(!seen.has(c)){const n=c.startsWith('rgb')&&c.match(/[\\d.]+/g).map(Number);if(n)seen.set(c,[n[0],n[1],n[2],n[3]??1]);else{ctx.clearRect(0,0,1,1);ctx.fillStyle=c;ctx.fillRect(0,0,1,1);const d=ctx.getImageData(0,0,1,1).data;seen.set(c,[d[0],d[1],d[2],d[3]/255])}}return seen.get(c)}
 const over=(a,b,o=1)=>[0,1,2].map(i=>a[i]*a[3]*o+b[i]*(1-a[3]*o))
 const light=c=>{const [r,g,b]=c.map(v=>(v/=255)<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b}
 const bad=new Set()
 const test=(e,pseudo,text)=>{
  if(!text.trim()||!e.checkVisibility({opacityProperty:true,visibilityProperty:true})||!e.getClientRects().length||e.closest(':disabled,option,[aria-disabled=true],.tiptap,.cm-content,[data-contrast-skip]'))return
  let bg=[255,255,255],alpha=1
  const chain=[];for(let n=e;n;n=n.parentElement){chain.unshift(n);if(n.matches('dialog'))break}
  for(const n of chain){const s=getComputedStyle(n);bg=over(parse(s.backgroundColor),bg);alpha*=+s.opacity}
  const s=getComputedStyle(e,pseudo),fg=over(parse(s.color),bg,alpha*(pseudo?+s.opacity:1)),x=light(fg),y=light(bg),ratio=(Math.max(x,y)+.05)/(Math.min(x,y)+.05)
  const size=parseFloat(s.fontSize),large=size>=24||size>=18.66&&+s.fontWeight>=700
  if(ratio<(large?3:4.5)-.005)bad.add(ratio.toFixed(2)+' '+s.color+' on rgb('+bg.map(Math.round)+') '+chain.slice(-3).map(n=>n.localName+(typeof n.className==='string'&&n.className?'.'+n.className.trim().replace(/\\s+/g,'.'):'')).join('>')+(pseudo||'')+' "'+text.trim().slice(0,16)+'"')
 }
 let texts=0
 for(const root of document.querySelectorAll(scope)){
  const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
  while(walk.nextNode()){texts++;test(walk.currentNode.parentElement,null,walk.currentNode.data)}
  for(const e of root.querySelectorAll('input,textarea,select')){
   if(/checkbox|radio|range|color|file/.test(e.type))continue
   if(e.localName!=='select'&&!e.value&&e.placeholder)test(e,'::placeholder',e.placeholder)
   else test(e,null,e.localName==='select'?e.selectedOptions[0]?.text??'':e.value||'')
  }
 }
 return {texts,bad:[...bad]}
}
document.head.append(Object.assign(document.createElement('style'),{textContent:'*,*::before,*::after,*::placeholder{transition:none!important;animation:none!important}'}));0`
const settle='new Promise(done=>setTimeout(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(0))),120))'

const RIBBON=[['file','legacy','exportPost','library','backup','center'],['home','organizer','stages','related'],['insert','blockTemplates','templates'],['picture','imageManager','batch'],
 ['wp','publish','preflight','previewTheme','site','accounts','transfer'],['tools','tools','merge','sourceTools'],['settings','shortcuts']]
const EXTRA=['siteLibrary','workflow','articleOriginals','imageCache','accountTransfer','diagnostics']
const shots=process.env.WRITER_CONTRAST_SHOTS
const found=new Map(),opened=[]
let checks=0

await withCleanup(async()=>{
 let page=await connect(url=>!url.includes('#preferences'))
 const invoke=(command,args={})=>page.evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`)
 await page.until("!!document.querySelector('.tiptap')")
 const picture='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
 const html=`<h2>段落標題</h2><p>內文與<a href="https://example.invalid/a">連結</a></p><p><img src="${picture}" alt="示範"></p><table><tbody><tr><th>甲</th><td>乙</td></tr></tbody></table><h2>結論</h2><p>第二段。</p>`
 let draft=await invoke('save',{draft:{id:'',revision:0,title:'對比檢查文章',html,updated:0}})
 draft=await invoke('save',{draft:{...draft,html:html+'<p>第二版。</p>'}})
 await invoke('save',{draft:{id:'',revision:0,title:'另一篇文章',html:'<p>相關內容 段落標題</p>',updated:0}})
 const settings={site:'https://example.invalid/',user:'writer',password:'',route:'wp',host:'',login:'',port:21,secret:'',folder:'',public:''}
 const account=await invoke('account_save',{account:{id:'',name:'Demo',remember:false,settings}})
 mkdirSync(join(sandbox,'Drafts','sync'),{recursive:true})
 const post=(id,status)=>({id,title:'線上文章 '+id,html:'<p>線上內文</p>',status,modified:'2026-01-0'+id+'T00:00:00',date_gmt:'2026-01-0'+id+'T00:00:00',categories:[4],tags:[9],author:1,link:'https://example.invalid/'+id,slug:'post-'+id})
 writeFileSync(join(sandbox,'Drafts','sync',account.id+'.json'),JSON.stringify({site:settings.site,user:settings.user,posts:['publish','draft','pending','future','private'].map((s,i)=>post(i+1,s)),categories:{4:'示範分類'},tags:{9:'Windows'}}))

 const record=async(where,target=page,scope='dialog,.overlay,[role=dialog],.site-library,.article-batch')=>{
  await target.evaluate("document.querySelectorAll('dialog details:not([open]),.prefs details:not([open])').forEach(d=>d.open=true)")
  await target.evaluate(settle)
  const {texts,bad}=await target.evaluate(`faint(${JSON.stringify(scope)})`)
  if(!texts)throw Error(where+': nothing to check')
  checks+=texts
  if(shots)writeFileSync(join(shots,where.replace(/[^\w\u4e00-\u9fff]+/g,'-')+'.png'),Buffer.from((await target.send('Page.captureScreenshot')).data,'base64'))
  for(const line of bad)found.set(line,[...(found.get(line)??[]),where])
 }
 const hasDialog="!!document.querySelector('dialog[open],.overlay [role=dialog],.site-library,.article-batch')"
 const closeAll=async()=>{
  for(let i=0;i<6&&await page.evaluate(hasDialog);i++){
   await page.evaluate(`(()=>{const all=[...document.querySelectorAll('dialog[open]')],d=all.at(-1);if(d)d.dispatchEvent(new Event('cancel',{cancelable:true}));else([...document.querySelectorAll(':is(.site-library,.article-batch) button')].find(b=>b.innerText.trim()==='關閉'||b.ariaLabel==='關閉')??document.querySelector('.overlay button'))?.click()})()`)
   await page.evaluate(settle)
  }
  if(await page.evaluate(hasDialog))throw Error('A dialog stays open')
 }
 const checkTiles=async count=>{
  for(const [width,columns] of [[375,2],[1700,4]]){
   await page.send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false})
   await page.evaluate(settle)
   if(!await page.evaluate(`(()=>{
    const grid=document.querySelector('.writer-tool-grid')
    return grid?.children.length===${count} &&
     getComputedStyle(grid).gridTemplateColumns.split(' ').length===${columns} &&
     [...grid.children].every(b=>b.querySelector('svg') && b.scrollWidth<=b.clientWidth && !b.disabled)
   })()`))throw Error('Unexpected tool layout or disabled command at '+width+'px')
  }
 }
 const sweep=async name=>{
  await page.until(hasDialog).catch(()=>{throw Error(name+' did not open')})
  await page.evaluate(settle)
  await record(name)
  if(name.endsWith(' library'))await checkTiles(4)
  const tabs=await page.evaluate("document.querySelectorAll('dialog [role=tab]').length")
  for(let i=1;i<tabs;i++){
   if(!await page.evaluate(`(()=>{const b=document.querySelectorAll('dialog [role=tab]')[${i}];if(!b||b.disabled)return false;b.click();return true})()`))continue
   await record(name+' tab '+i)
  }
  if(name.endsWith('organizer')||name.endsWith('siteLibrary')){
   if(await page.evaluate("(()=>{const b=document.querySelector('dialog li button,.site-library li button');b?.click();return !!b})()"))await record(name+' selected')
  }
  await closeAll()
  opened.push(name)
 }
 for(const theme of process.argv[3]?[process.argv[3]]:['light','dark']){
  await page.evaluate(`localStorage.setItem('olw.theme','${theme}');localStorage.setItem('lang','zh');localStorage.setItem('writerAccount',${JSON.stringify(account.id)});window.stale=1;setTimeout(()=>location.reload(),0);0`)
  await page.until("!window.stale&&!!document.querySelector('.tiptap')&&!!document.querySelector('.drafts-toggle[aria-expanded=false]')")
  await page.evaluate("document.querySelector('.drafts-toggle').click()")
  await page.until("document.querySelectorAll('#local-drafts .item').length>1")
  await page.evaluate(`(()=>{
   const field=document.querySelector('#local-drafts input')
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'no-such-draft')
   field.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  await page.until("!document.querySelector('#local-drafts .item')")
  await page.evaluate("document.querySelector('.drafts-toggle').click()")
  await page.until("document.querySelector('#local-drafts').hidden")
  await page.evaluate("document.querySelector('.drafts-toggle').click()")
  await page.until("document.querySelector('#local-drafts input')?.value==='' && document.querySelectorAll('#local-drafts .item').length>1")
  await page.send('Emulation.setDeviceMetricsOverride',{width:1700,height:1000,deviceScaleFactor:1,mobile:false})
  await page.evaluate(HELPERS)
  if(await page.evaluate('document.documentElement.dataset.theme')!==theme)throw Error('Theme not applied: '+theme)
  await page.evaluate("[...document.querySelectorAll('.item')].find(b=>b.innerText.includes('對比檢查文章')).click()")
  await page.until("document.querySelector('.title').value==='對比檢查文章'")
  await page.until("!!document.querySelector('[data-ribbon]')")
  await record(theme+' main',page,'main')
  for(const [tab,...commands] of RIBBON){
   await page.evaluate(`document.getElementById('olw-rb-tab-${tab}').click()`)
   await page.evaluate(settle)
   await record(theme+' ribbon '+tab,page,'main')
   for(const command of commands){
    const state=await page.evaluate(`(()=>{const b=document.querySelector('[data-ribbon="${command}"]');if(!b)return 'missing';if(b.disabled)return 'disabled';b.click();return ''})()`)
    if(state)throw Error(theme+' '+command+' is '+state)
    await sweep(theme+' '+command)
   }
  }
  for(const tool of EXTRA){
   // Resizing below 720px hides the sidebar until explicitly reopened.
   await page.evaluate("if(!document.querySelector('[data-workspace-tools]'))document.querySelector('[name=ribbon-quick-left]').click()")
   await page.until("!!document.querySelector('[data-workspace-tools]')")
   await page.evaluate("document.querySelector('[data-workspace-tools]').click()")
   await page.until(`!!document.querySelector('[data-tool="${tool}"]')`)
   if(tool===EXTRA[0]){
    await record(theme+' more tools')
    await checkTiles(8)
   }
   await page.evaluate(`document.querySelector('[data-tool="${tool}"]').click()`)
   await page.until(`!document.querySelector('[data-tool="${tool}"]')`)
   await sweep(theme+' '+tool)
  }
  await page.evaluate(`document.getElementById('olw-rb-tab-file').click()`)
  await page.until("!!document.querySelector('[data-ribbon=history]:not(:disabled)')")
  await page.evaluate("document.querySelector('[data-ribbon=history]').click()")
  await sweep(theme+' history')
  await page.until("[...document.querySelectorAll('.picture-actions button')].some(b=>b.innerText.includes('批次調整')&&!b.disabled)")
  await page.evaluate("[...document.querySelectorAll('.picture-actions button')].find(b=>b.innerText.includes('批次調整')).click()")
  await sweep(theme+' article batch')
  await page.evaluate("document.getElementById('olw-rb-tab-home').click()");await page.evaluate(settle)
  await page.evaluate("document.querySelector('[data-ribbon=findReplace]').click();[...document.querySelectorAll('article header button')].find(b=>b.innerText.trim()==='屬性').click()")
  await page.until("!!document.querySelector('.olw-find')&&!!document.querySelector('.properties-panel')")
  await record(theme+' find and properties',page,'main')
  for(let i=1;i<=3;i++){
   if(!await page.evaluate(`(()=>{const b=document.querySelectorAll('.modes button')[${i}];b?.click();return !!b})()`))break
   await page.evaluate(settle);await record(theme+' mode '+i,page,'main')
  }
  await page.evaluate("document.querySelectorAll('.modes button')[0].click()")
  // Settings live in their own window.
  await invoke('open_preferences',{english:false})
  const prefs=await connect(url=>url.includes('#preferences'))
  await prefs.until("document.querySelectorAll('.prefs nav button').length>5")
  await prefs.evaluate(HELPERS)
  if(await prefs.evaluate('document.documentElement.dataset.theme')!==theme)throw Error('Settings theme not applied: '+theme)
  const pages=await prefs.evaluate("document.querySelectorAll('.prefs nav button').length")
  for(let i=0;i<pages;i++){
   const name=await prefs.evaluate(`(()=>{const b=document.querySelectorAll('.prefs nav button')[${i}];b.click();return b.innerText.trim()})()`)
   await prefs.evaluate(settle)
   await record(theme+' settings '+name,prefs,'.prefs')
  }
  await prefs.evaluate("setTimeout(()=>window.__TAURI_INTERNALS__.invoke('plugin:window|destroy',{label:'preferences'}),0);0")
  for(let i=0;i<100;i++){const list=await fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json());if(!list.some(p=>p.url.includes('#preferences')))break;await wait(50)}
 }
},async()=>{
 for(const ws of sockets)ws.close()
 if(app.exitCode===null){app.kill();await once(app,'exit')}
 for(const dir of [profile,sandbox])await removeSandbox(dir)
})
for(const [line,where] of [...found].sort((a,b)=>parseFloat(a[0])-parseFloat(b[0])))console.error(line+'  ['+[...new Set(where)].slice(0,3).join(', ')+(where.length>3?' +'+(where.length-3):'')+']')
console.log(`${opened.length} dialogs, ${checks} texts, ${found.size} too faint`)
if(found.size)process.exitCode=1
