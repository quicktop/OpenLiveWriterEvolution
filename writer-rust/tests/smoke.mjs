// Run only against the executable launched here, with a temporary WebView profile.
import {spawn} from 'node:child_process'
import {mkdirSync,writeFileSync,mkdtempSync,existsSync,readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {removeSandbox,withCleanup} from './fixtures/sandbox.mjs'
const server=createServer().listen(0,'127.0.0.1')
await once(server,'listening')
const port=server.address().port
server.close()
const profile=mkdtempSync(join(tmpdir(),'olw-rust-ui-'))
const testId=randomUUID()
const sandbox=join(tmpdir(),'writer-test-'+testId)
assert.ok(!existsSync(sandbox))
const exe=process.argv[2] || 'target/x86_64-pc-windows-msvc/release/writer-rust.exe'
const app=spawn(exe,[],{windowsHide:true,env:{...process.env,WRITER_RUST_TEST_ID:testId,WEBVIEW2_USER_DATA_FOLDER:profile,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}})
let ws
const release=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version
const screenshots=process.env.WRITER_DOC_SCREENSHOTS==='1'
const marker=screenshots?'週末散步筆記':'Writer test '+randomUUID()
await withCleanup(async()=>{
 let page
 for(let i=0;i<120&&!page;i++){
  await wait(250)
  try {page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page'&&x.url.startsWith('http://tauri.localhost'))} catch {}
  if(app.exitCode!==null) throw Error('App exited '+app.exitCode)
 }
 assert.ok(page,'WebView not ready')
 ws=new WebSocket(page.webSocketDebuggerUrl)
 await once(ws,'open')
 ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown'||m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')console.error(m.params.exceptionDetails?.exception?.description||JSON.stringify(m.params).slice(0,1200))})
 ws.send(JSON.stringify({id:90000,method:'Runtime.enable'}))
 let id=0
 function evaluate(expression,socket=ws){
  return new Promise((resolve,reject)=>{
   const key=++id
   const alarm=setTimeout(()=>reject(Error('No WebView response: '+expression.slice(0,65))),30000)
   function message(e){
    const m=JSON.parse(e.data);if(m.id!==key)return
    socket.removeEventListener('message',message); clearTimeout(alarm)
    if(m.result.exceptionDetails)reject(Error(expression.slice(0,85)+' '+m.result.exceptionDetails.exception?.description))
    else resolve(m.result.result.value)
   }
   socket.addEventListener('message',message)
   socket.send(JSON.stringify({id:key,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}))
  })
 }
 for(let i=0;i<40&&!await evaluate("!!document.querySelector('.tiptap')");i++)await wait(200)
 assert.ok(await evaluate("!!document.querySelector('.tiptap')"),await evaluate('document.body.innerText'))
 await evaluate("document.querySelector('.tiptap').focus(); document.execCommand('insertText',false,'測試 Writer')")
 await wait(200)
 for(const [i,selector] of [[1,'.cm-content'],[2,'iframe'],[0,'.tiptap']]){
  await evaluate("document.querySelectorAll('.modes button')["+i+"].click()")
  await wait(350)
  const content=await evaluate("document.querySelector('"+selector+"')?.srcdoc || document.querySelector('"+selector+"')?.textContent")
  assert.ok(content?.includes('測試 Writer'),selector+' '+content)
 }
 await evaluate(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(document.querySelector('.title'),'${marker}');document.querySelector('.title').dispatchEvent(new Event('input',{bubbles:true}))`)
 await wait(150)
 await evaluate("document.querySelector('header .primary').click()")
 assert.ok(await evaluate("document.querySelector('#local-drafts').hidden && !document.querySelector('#local-drafts .item')"))
 await evaluate("document.querySelector('.drafts-toggle').click()")
 for(let i=0;i<300&&!await evaluate("!!document.querySelector('.current')");i++)await wait(100)
 assert.ok(await evaluate("!!document.querySelector('.current')"),await evaluate("document.body.innerText.slice(-500)"))
 assert.ok(await evaluate("document.querySelector('.drafts-toggle').ariaExpanded==='true' && !!document.querySelector('#local-drafts input')"))
 assert.ok(existsSync(join(sandbox,'Drafts')), 'Expected a sandboxed draft store')
 const invoke=(name,args={})=>evaluate('window.__TAURI_INTERNALS__.invoke('+JSON.stringify(name)+','+JSON.stringify(args)+')')
 assert.equal(await evaluate("document.querySelectorAll('.olw-ribbon [role=tab]').length"),8)
 assert.ok(await evaluate("!!document.querySelector('.draft-tabs-select')"))
 assert.ok(await evaluate("document.querySelector('.brand img')?.naturalWidth>0"),'Blue cloud logo is loaded')
 const click=async sel=>{await evaluate('document.querySelector('+JSON.stringify(sel)+').click()');await wait(220)}
 const until=async expression=>{
  for(let n=0;n<300;n++){
   if(await evaluate(expression))return
   await wait(100)
  }
  throw Error(expression+' '+await evaluate('document.body.innerText.slice(-500)'))
 }
 async function openFixture(name){
  await click('.center-button')
  const row="Array.from(document.querySelectorAll('.ac-list li button')).find(b=>b.innerText.includes('"+name+"'))"
  await until("!!("+row+")")
  await evaluate(row+".click()")
  await until("!!document.querySelector('.ac-actions button:nth-child(2):enabled')")
  await click('.ac-actions button:nth-child(2)')
  await until("document.querySelector('.title')?.value==='"+name+"'")
  await wait(600)
 }
 // Dedicated isolated fixture for protected image editing.
 if(screenshots){
  const photoDir=new URL('../docs/'+release+'/',import.meta.url)
  mkdirSync(photoDir,{recursive:true})
  ws.send(JSON.stringify({id:++id,method:'Emulation.setDeviceMetricsOverride',params:{width:1440,height:960,deviceScaleFactor:1,mobile:false}}))
  await until('innerWidth===1440 && innerHeight===960')
  async function capture(name){
   await wait(500)
   const key=++id
   const png=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Screenshot timed out')),10000)
    function message(e){
     const m=JSON.parse(e.data)
     if(m.id!==key)return
     clearTimeout(timer)
     ws.removeEventListener('message',message)
     if(m.error)reject(Error(m.error.message))
     else resolve(m.result.data)
    }
    ws.addEventListener('message',message)
    ws.send(JSON.stringify({id:key,method:'Page.captureScreenshot',params:{format:'png'}}))
   })
   writeFileSync(new URL(name+'.png',photoDir),Buffer.from(png,'base64'))
  }
  const title='把咖啡館搬回家：週末手沖筆記'
  const html='<p>星期六早上，我把同一包豆子分成兩份，試著只改變水溫，看看杯子裡的味道差多少。</p><h2>今天的沖煮配方</h2><div style="background-color:#fff3dc;border-left:4px solid #c6751b;padding:10px 16px"><p><strong>一人份</strong>　咖啡豆 15 克，熱水 240 克。先用 30 克水悶蒸 30 秒，再分兩次注水。</p></div><h2>兩杯咖啡的風味比較</h2><table><tbody><tr><th>水溫</th><th>剛沖好</th><th>稍微放涼後</th></tr><tr><td>88°C</td><td>淡淡的花香</td><td>像蜂蜜檸檬，尾韻清爽</td></tr><tr><td>93°C</td><td>烤堅果與焦糖香</td><td>口感厚實，帶一點可可苦味</td></tr></tbody></table>'
  for(const name of ['春天的植物觀察日記','用手機記錄旅行風景','巷口咖啡店的午後',title])
   await invoke('save',{draft:{id:'',revision:0,title:name,html,updated:0}})
  await openFixture(title)
  await click('#olw-rb-tab-home')
  await click('.drafts-toggle[aria-expanded=true]')
  await click('[name=ribbon-quick-right]')
  await until("!!document.querySelector('.writing-sidebar')")
  await evaluate("document.querySelector('.tiptap').focus()")
  await capture('editor')
  await click('[data-workspace-tools]')
  await until("document.querySelectorAll('.writer-tool-grid button').length===8")
  await capture('more-tools')
  await click('dialog[open] .dialog-corner button')
  await click('.drafts-toggle[aria-expanded=false]')
  await click('.center-button')
  await until("!!document.querySelector('.ac-list li button')")
  await capture('article-center')
 }else if(process.env.WRITER_SMOKE_BLOCK_DELETE==='1'){
  const title='Delete HTML block',block='<section data-special="x">Protected text</section>'
  await invoke('save',{draft:{id:'',revision:0,title,html:'<p>Before</p>'+block+'<p>After</p>',updated:0}})
  await openFixture(title)
  await evaluate("document.querySelector('.tiptap .olw-raw').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))")
  await until("!!document.querySelector('dialog.hblock[open]')")
  await evaluate(`(()=>{
   const area=document.querySelector('dialog.hblock textarea')
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(area,'')
   area.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  await click('.hblock-apply')
  await until("!!document.querySelector('.hblock-ask')")
  await click('.hblock-apply')
  await until("!document.querySelector('dialog.hblock,.tiptap .olw-raw')")
  assert.equal(await evaluate("document.querySelector('.tiptap').textContent"),'BeforeAfter')
  await click('[data-ribbon=undo]:enabled')
  await until("!!document.querySelector('.tiptap .olw-raw')")
  await click('[data-ribbon=redo]:enabled')
  await until("!document.querySelector('.tiptap .olw-raw')")
  await click('.modes button:nth-child(2)')
  await until("document.querySelector('.cm-content')?.textContent.includes('<p>Before</p><p>After</p>')")
  console.log('HTML block deletion, dialog close, undo, redo and source passed')
 }else if(process.env.WRITER_SMOKE_SEARCH==='1'){
  for(const mode of [1,3]){
   await evaluate("document.querySelectorAll('.modes button')["+mode+"].click()")
   await until("!!document.querySelector('.cm-content')")
   await evaluate(`(()=>{
    const input=document.querySelector('.cm-content')
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'f',code:'KeyF',ctrlKey:true,bubbles:true,cancelable:true}))
   })()`)
   await until("!!document.querySelector('.cm-panel.cm-search')")
   for(const width of [1100,420,260]){
    const metrics=await evaluate(`(async()=>{
     const panel=document.querySelector('.cm-panel.cm-search')
     panel.closest('.cm-editor').style.width='${width}px'
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
     return {height:panel.scrollHeight,overflow:panel.scrollWidth-panel.clientWidth,
      checks:[...panel.querySelectorAll('input[type=checkbox]')].map(x=>x.offsetWidth),
      caption:panel.querySelector('[name=next]').textContent}
    })()`)
    console.log('Search panel',mode,width,metrics)
    assert.equal(metrics.overflow,0)
    assert.ok(metrics.checks.length===3&&metrics.checks.every(w=>w>=12&&w<=20))
    if(width===1100)assert.ok(metrics.height<=90)
    assert.match(metrics.caption,/下一個|next/)
   }
   await click('.cm-search [name=close]')
   assert.ok(await evaluate("!document.querySelector('.cm-search')"))
  }
 }else if(process.env.WRITER_SMOKE_EDITING==='1'){
  await evaluate("document.querySelector('.tiptap').focus();document.execCommand('insertText',false,'Snapshot-43')")
  await until("document.querySelector('.tiptap').textContent.includes('Snapshot-43')")
  await wait(800)
  await evaluate("document.querySelectorAll('.modes button')[1].click()")
  await until("document.querySelector('.cm-content')?.textContent.includes('Snapshot-43')")
  await until("!!document.querySelector('[data-ribbon=undo]:enabled')")
  await click('[data-ribbon=undo]:enabled')
  await until("document.querySelector('.cm-content')&&!document.querySelector('.cm-content').textContent.includes('Snapshot-43')")
  await click('[data-ribbon=redo]:enabled')
  await until("document.querySelector('.cm-content')?.textContent.includes('Snapshot-43')")
  console.log('Cross-mode undo and redo verified')
 }else if(process.env.WRITER_SMOKE_LAYOUT==='1'){
  const title='Inline formatting'
  const html='<p>前文<strong>粗體</strong>後文</p><h4>標題<strong>重點</strong>說明</h4>'
  await invoke('save',{draft:{id:'',revision:0,title,html,updated:0}})
  await openFixture(title)
  const inline=await evaluate(`(()=>{
   const bold=document.querySelector('.tiptap p strong')
   const range=document.createRange()
   range.selectNodeContents(bold.parentElement)
   const rects=Array.from(range.getClientRects()).filter(r=>r.width)
   const row=selector=>getComputedStyle(document.querySelector('aside .item.current '+selector))
   // Test the app stylesheet separately from Tiptap's supported HTML schema.
   const probe=document.querySelector('.tiptap').cloneNode(false)
   probe.style.cssText='position:fixed;visibility:hidden;width:500px;top:0;left:0'
   document.querySelector('.paper').append(probe)
   const broken=[]
   try{
    for(const tag of 'strong time b a span em i u s del ins code kbd samp var mark small sub sup abbr cite q label'.split(' ')){
     const el=document.createElement(tag)
     el.textContent='中'
     probe.replaceChildren('前',el,'後')
     const css=getComputedStyle(el)
     if(css.display!=='inline'||css.whiteSpace==='nowrap'||css.marginLeft==='auto')broken.push(tag)
    }
   }finally{probe.remove()}
   return {broken,heading:getComputedStyle(document.querySelector('.tiptap h4')).display,
    display:getComputedStyle(bold).display,wrap:getComputedStyle(bold).whiteSpace,
    sameLine:rects.every(r=>r.top<rects[0].bottom&&r.bottom>rects[0].top),
    sidebar:[row('strong').display,row('strong').textOverflow,row('time').display]}
  })()`)
  console.log('Inline formatting',inline)
  assert.deepEqual(inline.broken,[])
  assert.equal(inline.heading,'block')
  assert.equal(inline.display,'inline')
  assert.notEqual(inline.wrap,'nowrap')
  assert.ok(inline.sameLine)
  assert.deepEqual(inline.sidebar,['block','ellipsis','block'])
  await click('.modes button:nth-child(2)')
  await until("document.querySelector('.cm-content')?.textContent.includes('前文<strong>粗體</strong>後文')")
  const {runUiLayoutSmoke}=await import('./ui-layout-smoke.mjs')
  const results=await runUiLayoutSmoke((method,params)=>new Promise((resolve,reject)=>{
   const key=++id
   const alarm=setTimeout(()=>reject(Error(method)),30000)
   function receive(e){const m=JSON.parse(e.data);if(m.id!==key)return
    ws.removeEventListener('message',receive);clearTimeout(alarm)
    if(m.error)reject(Error(m.error.message));else resolve(m.result)}
   ws.addEventListener('message',receive)
   ws.send(JSON.stringify({id:key,method,params}))
  }))
  console.log('WebView2 layouts',results.length)
 }else if(process.env.WRITER_SMOKE_SCALE==='1'){
  const sources=await evaluate(`(async()=>{
   const paths=[], canvas=document.createElement('canvas');canvas.width=900;canvas.height=500
   const ctx=canvas.getContext('2d')
   for(let i=0;i<100;i++){
    ctx.fillStyle='hsl('+i*3+' 50% 55%)';ctx.fillRect(0,0,900,500)
    ctx.fillStyle='black';ctx.font='48px sans-serif';ctx.fillText('Sample '+i,40,100)
    paths.push(await window.__TAURI_INTERNALS__.invoke('save_attachment',{src:canvas.toDataURL()}))
   }
   return paths
  })()`)
  assert.equal(new Set(sources).size,100)
  const html=sources.map((src,i)=>'<p>第 '+i+' 段。'+'長文章與圖片捲動測試。'.repeat(100)+'</p><img src="'+src+'" alt="image '+i+'">').join('\r\n')
  const d=await invoke('save',{draft:{id:'',revision:0,title:'Scale-test',html,updated:0}})
  const start=Date.now()
  await openFixture('Scale-test')
  await until("document.querySelectorAll('.tiptap img').length===100")
  console.log('100 distinct attachments, elapsed ms including dialog',Date.now()-start)
  for(const n of [0,25,50,75,99]){
   const img="document.querySelectorAll('.tiptap img')["+n+"]"
   await evaluate(img+".scrollIntoView()")
   await until(img+".naturalWidth===900")
   console.log('scroll to',n,'JS heap',await evaluate('performance.memory?.usedJSHeapSize'))
  }
  for(const mode of [1,2,0]){
   await evaluate("document.querySelectorAll('.modes button')["+mode+"].click()")
   await until(mode===1?"!!document.querySelector('.source .cm-content')":mode===2?"document.querySelector('iframe[data-olw-reading-preview]')?.contentDocument?.images.length===100":"document.querySelectorAll('.tiptap img').length===100")
  }
  assert.deepEqual(await invoke('load_draft',{id:d.id}),d)
  console.log('100 pictures and source preservation passed')
 }else if(process.env.WRITER_SMOKE_DETACH==='1'){
  const draft=(await invoke('library')).drafts.find(d=>d.title===marker)
  await assert.rejects(invoke('detach_draft',{id:'../invalid'}))
  await invoke('detach_draft',{id:draft.id})
  let child
  for(let i=0;i<100&&!child;i++){
   await wait(100)
   child=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.url.endsWith('#draft-'+draft.id))
  }
  assert.ok(child,'Detached editor missing')
  const socket=new WebSocket(child.webSocketDebuggerUrl)
  await once(socket,'open')
  for(let i=0;i<100&&!await evaluate("!!document.querySelector('.tiptap')",socket);i++)await wait(100)
  assert.equal(await evaluate("document.querySelector('.title')?.value",socket),marker)
  assert.ok(await evaluate("document.querySelector('.tiptap').innerText.includes('測試 Writer')",socket))
  await evaluate("setTimeout(()=>window.__TAURI_INTERNALS__.invoke('plugin:window|destroy'),50);true",socket)
  socket.close()
  console.log('Detached window loads the requested saved draft')
 }else if(process.env.WRITER_SMOKE_RECOVERY==='1'){
  await evaluate("(()=>{const old=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k.startsWith('writer.recovery.'))throw new DOMException('full','QuotaExceededError');return old.call(this,k,v)};document.querySelector('.tiptap').focus();document.execCommand('insertText',false,'Recovery-fixture')})()")
  const entries="new Promise((resolve,reject)=>{const db=indexedDB.open('writer-recovery',1);db.onsuccess=()=>{const r=db.result.transaction('entries').objectStore('entries').getAll();r.onsuccess=()=>resolve(r.result.some(x=>x.html?.includes('Recovery-fixture')));r.onerror=()=>reject(r.error)}})"
  await until(entries)
  await evaluate("location.reload()")
  await until("!!document.querySelector('.autosave-recovery')")
  await click('.autosave-recovery li button.primary')
  await until("document.querySelector('.tiptap')?.innerText.includes('Recovery-fixture')")
  console.log('IndexedDB overflow and recovery following reload passed')
 }else if(process.env.WRITER_SMOKE_READING==='1'){
  const html=Array.from({length:150},(_,n)=>'<p>第 '+n+' 段，'+'巡覽文章時保留閱讀位置。'.repeat(6)+'</p>').join('\r\n')
  const d=await invoke('save',{draft:{id:'',revision:0,title:'Reading-test',html,updated:0}})
  await openFixture('Reading-test')
  await evaluate("document.querySelectorAll('.tiptap p')[75].scrollIntoView({block:'start'})")
  await wait(300)
  for(const [mode,el] of [[1,'.source .cm-scroller'],[3,'.split-source .cm-scroller'],[2,'iframe[data-olw-reading-preview]'],[0,'.paper']]){
   await evaluate("document.querySelectorAll('.modes button')["+mode+"].click()")
   await wait(850)
   const fraction=await evaluate("(()=>{let e=document.querySelector('"+el+"');if(e.contentDocument)e=e.contentDocument.scrollingElement;return e.scrollTop/(e.scrollHeight-e.clientHeight)})()")
   console.log('reading position',mode,fraction)
   assert.ok(fraction>.30&&fraction<.70,'position lost in mode '+mode)
  }
  const stored=await invoke('load_draft',{id:d.id})
  assert.equal(stored.html,html)
  assert.equal(stored.revision,d.revision)
  console.log('Reading position and untouched CRLF source verified')
 }else if(process.env.WRITER_SMOKE_GALLERY==='1'){
  const data=await evaluate("(()=>{let c=document.createElement('canvas');c.width=640;c.height=320;return c.toDataURL()})()")
  const path=await invoke('save_attachment',{src:data})
  const html='<!-- wp:gallery --><figure><a href="/keep"><img src="'+path+'" alt="first"></a><img width="700" src="'+path+'" title="Keep" alt="second"><figcaption>圖說</figcaption></figure><!-- /wp:gallery -->'
  const d=await invoke('save',{draft:{id:'',revision:0,title:'Source-test',html,updated:0}})
  await openFixture('Source-test')
  const pics=".tiptap .existing-picture img"
  assert.equal(await evaluate("document.querySelectorAll('"+pics+"').length"),2)
  await click('.existing-picture .existing-details')
  await evaluate("(()=>{const input=document.querySelector('dialog input[name=alt]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'changed');input.dispatchEvent(new Event('input',{bubbles:true}));})()")
  await evaluate("document.querySelector('dialog .ed-form').requestSubmit()")
  await wait(2400)
  assert.equal((await invoke('load_draft',{id:d.id})).html,html.replace('alt="first"','alt="changed"'))
  await evaluate("document.querySelector('.tiptap').editor.commands.undo()")
  await wait(450)
  assert.equal(await evaluate("document.querySelector('.existing-picture img').alt"),'first')
  await evaluate("document.querySelectorAll('"+pics+"')[1].dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true,view:window}))")
  await wait(650)
  assert.ok(await evaluate("!!document.querySelector('dialog canvas')"),'image editor did not open')
  await evaluate(`for(const [selector,value] of [['input[type=number]','320'],['input[placeholder="©"]','測試']]){
    const el=document.querySelector('dialog '+selector)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value)
    el.dispatchEvent(new Event('input',{bubbles:true}))}`)
  await wait(350)
  await click('dialog .primary')
  await wait(2600)
  const stored=await invoke('load_draft',{id:d.id})
  const src=stored.html.match(/attachments[^"]+/g)[1]
  assert.notEqual(src,path)
  assert.equal(stored.html,html.replace('700" src="'+path,'700" src="'+src))
  assert.equal(await invoke('read_attachment',{src:path}),data)
  assert.equal(await evaluate("document.querySelectorAll('"+pics+"')[1].naturalWidth"),320)
  await evaluate("document.querySelectorAll('"+pics+"')[1].dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,view:window,clientX:400,clientY:400}))")
  await wait(250)
  await click('[role=menuitem]')
  await wait(500)
  assert.ok(await evaluate("!!document.querySelector('dialog canvas')"),'context command')
  console.log('WebView2 Gutenberg gallery, repeated source, double-click, watermark, exact save, original and context menu passed')
 }else{
 assert.equal((await invoke('draft_index',{query:marker,offset:0,limit:1})).drafts[0].html,undefined)
 assert.ok(await evaluate("!!document.querySelector('.olw-exp-bar')"))
 for(const [action,selector] of [['workflow','.image-workflow'],['diagnostics','.writer-diagnostics'],['accountTransfer','dialog input[type=password]']]){
   await click('[data-workspace-tools]')
   await click('[data-tool='+action+']')
   await until("!!document.querySelector('"+selector+"')")
   await evaluate("document.querySelector('dialog[open]').dispatchEvent(new Event('cancel',{cancelable:true}))")
   await wait(180)
 }
 await click('[name=ribbon-quick-right]')
 assert.ok(await evaluate("document.querySelector('.writing-sidebar').clientWidth>0 && document.querySelector('.paper').clientHeight>80"))
 await click('[name=ribbon-quick-right]')
 await click('[name=ribbon-quick-focus]')
 assert.equal(await evaluate("!!document.querySelector('.olw-ribbon')"),false)
 await click('article header > button')
 for(const [tab,name] of [['tools','sourceTools'],['insert','blockTemplates'],['insert','templates'],['file','backup'],['file','exportPost'],['home','organizer'],['home','related'],['picture','imageManager'],['wp','previewTheme']]){
   await click('#olw-rb-tab-'+tab)
   const sel='[data-ribbon="'+name+'"]'
   if(!await evaluate('!!document.querySelector('+JSON.stringify(sel)+')'))await click('[name=ribbon-more]')
   await click(sel)
   await until("!!document.querySelector('dialog[open]')")
   if(name==='previewTheme')assert.equal(await evaluate("document.querySelector('.theme-preview iframe')?.getAttribute('sandbox')"),'')
   assert.ok(await evaluate("!!document.querySelector('dialog[open]')"),name)
   await evaluate("document.querySelector('dialog[open]').dispatchEvent(new Event('cancel',{cancelable:true}))")
   await wait(180)
   assert.equal(await evaluate("!!document.querySelector('dialog[open]')"),false,name)
 }
 await click('#olw-rb-tab-home')
 await click('article header .row button:nth-child(2)')
 assert.ok(await evaluate("!!document.querySelector('dialog.insert-tools[open]')"))
 await evaluate("document.querySelector('dialog[open]').dispatchEvent(new Event('cancel',{cancelable:true}))")
 await wait(180)
 console.log('Ribbon, tabs, source tools, templates, offline theme, insert and backup dialogs passed')
 const account={id:'',name:'Local test',remember:true,settings:{site:'https://example.invalid/',user:'writer',password:'dummy-never-send',route:'wp',host:'',login:'',port:21,secret:'',folder:'',public:''}}
 const savedAccount=await invoke('account_save',{account})
 assert.ok(savedAccount.id)
 assert.ok(!readFileSync(join(sandbox,'Drafts','accounts.json'),'utf8').includes('dummy-never-send'))
 assert.equal((await invoke('accounts'))[0].settings.password,'')
 const portableAccount=await invoke('account_transfer',{password:'fixture.pass.only',id:savedAccount.id})
 assert.ok(!Buffer.from(portableAccount,'base64').includes('dummy-never-send'))
 await invoke('account_transfer',{password:'fixture.pass.only',file:portableAccount})
 const duplicate=(await invoke('accounts')).find(a=>a.id!==savedAccount.id)
 assert.ok(duplicate?.stored.password)
 await invoke('account_delete',{id:duplicate.id})
 await click('[data-workspace-tools]')
 await click('[data-tool=siteLibrary]')
 await until("!!document.querySelector('.site-library-panes')")
 assert.equal(await evaluate("document.querySelector('.site-library-bar input').checked"),false)
 await click('.site-library-bar button:last-child')
 await click('.center-button')
 await wait(400)
 await until("!!document.querySelector('.article-center [data-account]')")
 if(!await evaluate("!!document.querySelector('.ac-top select')"))await click('.article-center [data-account]')
 assert.ok(await evaluate("(()=>{const [kind,s]=document.querySelectorAll('.ac-top select');return kind.value==='posts'&&s.value==='20'&&Array.from(s.options,x=>x.value).join(',')==='20,50,100,200'&&s.parentElement.scrollWidth<=s.parentElement.clientWidth+1})()"))
 assert.ok(await evaluate(`(()=>{
   const table=document.querySelector('.ac-table'),head=table.querySelector('.ac-head')
   if(document.querySelector('.ac-dates').textContent.includes('UTC'))return false
   const list=table.querySelector('.ac-continuous')
   const items=Array.from({length:50},(_,i)=>{
    const li=document.createElement('li')
    li.innerHTML='<button class="ac-line">Test '+i+'</button>'
    list.append(li)
    return li
   })
   try{
    const y=head.getBoundingClientRect().top
    table.scrollTop=600
    return table.scrollTop===600&&Math.abs(head.getBoundingClientRect().top-y)<1
   }finally{table.scrollTop=0;items.forEach(li=>li.remove())}
 })()`),'site list scrolls under its fixed heading')
 await click('.ac-columns summary')
 const columnRows=await evaluate(`Array.from(document.querySelectorAll('.ac-columns label'),label=>{
  const text=document.createRange()
  text.selectNodeContents(label.lastChild)
  const slider=label.nextElementSibling.getBoundingClientRect()
  return [text.getClientRects().length,slider.left,slider.left-text.getBoundingClientRect().right]
 })`)
 assert.equal(columnRows.length,7)
 assert.ok(columnRows.every(([lines,left,gap])=>lines===1&&left===columnRows[0][1]&&gap>0))
 await click('.ac-columns summary')
 console.log('Article Center: seven single-line labels and aligned sliders passed')
 await click('.ac-offline')
 await until("document.querySelector('.ac-offline')?.getAttribute('aria-pressed')==='true'&&!document.querySelector('.ac-local').disabled")
 assert.ok(await evaluate("!document.querySelector('.ac-preview') && !document.querySelector('.article-center .ac-diff')"))
 await click('.ac-local')
 await until("!!document.querySelector('.ac-list button')")
 await click('.ac-list button')
 await wait(250)
 await evaluate("document.querySelector('.ac-list button').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:400,clientY:320}))")
 await wait(150)
 await click('.ac-menu button')
 await wait(200)
 assert.ok(await evaluate("!!document.querySelector('.ac-preview iframe')"))
 await click('.ac-detail .ac-x')
 await click('.article-center .ac-x')
 await wait(180)
 console.log('Article center opens preview from the first context menu item')
 const library=await invoke('library')
 assert.equal(library.skipped,0)
 const post=library.drafts.find(d=>d.title===marker)
 assert.equal((await invoke('history',{id:post.id}))[0].html,post.html)
 const versions=await invoke('draft_history_index',{id:post.id})
 assert.ok(versions[0].current&&versions.every(v=>!('html' in v)))
 assert.equal((await invoke('draft_history_version',{id:post.id,seq:versions[0].seq})).html,post.html)
 await invoke('account_delete',{id:savedAccount.id})
 {
 const account={id:'',name:'Demo',remember:false,settings:{site:'https://example.invalid/',user:'writer',password:'',route:'wp',host:'',login:'',port:21,secret:'',folder:'',public:''}}
 const saved=await invoke('account_save',{account})
 mkdirSync(join(sandbox,'Drafts','sync'),{recursive:true})
 writeFileSync(join(sandbox,'Drafts','sync',saved.id+'.json'),JSON.stringify({site:account.settings.site,user:account.settings.user,categories:{4:'Demo category',5:'3C',6:'AI相關',7:'Android軟體',8:'APP01',9:'Featured',10:'VeryLongCategoryName'.repeat(4),...Object.fromEntries(Array.from({length:74},(_,i)=>[100+i,'Topic '+i]))},tags:{9:'Windows'}}))
 const draft=(await invoke('draft_index',{query:marker})).drafts[0]
 await evaluate('location.reload()')
 await wait(1200)
 await click('.drafts-toggle')
 await evaluate("Array.from(document.querySelectorAll('.item')).find(b=>b.innerText.includes('Writer test')).click()")
 await wait(600)
 const type=async (sel,val)=>{await evaluate("(()=>{let el=document.querySelector('"+sel+"');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'"+val+"');el.dispatchEvent(new Event('input',{bubbles:true}))})()");await wait(120)}
 console.log(await evaluate("document.querySelector('.post-props').innerText"))
 // Force overflow even with a single saved tab, in both locales.
 assert.ok(await evaluate(`(()=>{
   const nav=document.querySelector('.draft-tabs-list'), recent=document.querySelector('.draft-tabs-actions button:last-child')
   const before=[recent.textContent,nav.style.maxWidth]
   try{
     nav.style.maxWidth='155px'
     const buttons=nav.querySelectorAll('.draft-tabs-item:first-child button')
     const group=buttons[0].parentElement, box=group.getBoundingClientRect()
     return buttons.length===4 && parseFloat(getComputedStyle(group).borderTopWidth)>0 &&
       Array.from(buttons).every(b=>b.getBoundingClientRect().right<=box.right) &&
       ['最近關閉','Recently closed'].every(label=>{
         recent.textContent=label
         return nav.scrollWidth>nav.clientWidth && recent.offsetHeight<40 && recent.scrollWidth<=recent.clientWidth+1
       })
   }finally{recent.textContent=before[0];nav.style.maxWidth=before[1]}
 })()`),'Tab actions remain grouped and Recently closed stays horizontal')
 await click('.pp-categories>button')
 for(const width of [1100,750,550,380]){
  const ok=await evaluate("(()=>{const p=document.querySelector('.post-props');p.style.width='"+width+"px';let r=p.getBoundingClientRect(),f=p.querySelector('.pp-popup').getBoundingClientRect();return [p.scrollWidth,p.clientWidth,Math.floor(f.left-r.left),Math.floor(r.right-f.right)]})()")
  console.log(width,ok)
  assert.ok(ok[0]<=ok[1]+1&&ok[2]>=0&&ok[3]>=0)
  assert.ok(await evaluate(`(()=>{
    const list=document.querySelector('.pp-list')
    const labels=Array.from(list.querySelectorAll('label'))
    const rowFor=name=>labels.find(row=>row.textContent===name)
    const long=rowFor('VeryLongCategoryName'.repeat(4)).querySelector('span')
    return list.scrollWidth<=list.clientWidth+1 && long.offsetHeight>parseFloat(getComputedStyle(long).lineHeight)*1.5 &&
      ['3C','AI相關','Android軟體','APP01','Featured'].every(name=>{
        const row=rowFor(name), box=row.querySelector('input').getBoundingClientRect()
        const text=row.querySelector('span'), r=text.getBoundingClientRect()
        return box.width<=18 && box.left-row.getBoundingClientRect().left<12 &&
          r.left>box.right && r.left-box.right<12 && r.height<=parseFloat(getComputedStyle(text).lineHeight)+1
      })
  })()`),'Short category names fit beside left-aligned checkboxes at '+width+'px')
 }
 await evaluate("document.querySelector('.post-props').style.width=''")
 assert.ok(await evaluate(`(()=>{
   const list=document.querySelector('.pp-list'), bar=document.querySelector('.post-props')
   const r=list.getBoundingClientRect()
   if(r.top<=bar.getBoundingClientRect().bottom || r.height<100 || list.scrollHeight<=list.clientHeight)return false
   list.scrollTop=list.scrollHeight
   const last=list.querySelector('label:last-child input').getBoundingClientRect()
   const visible=document.elementFromPoint(last.left+4,last.top+4)===list.querySelector('label:last-child input')
   list.scrollTop=0
   return visible && bar.scrollHeight>=bar.clientHeight && getComputedStyle(bar).overflowY==='visible'
 })()`),'Last category is clickable over editor after scrolling 81 categories')
 console.log('Grouped tabs, single-line Recently closed and category overlay passed')
 await click('.pp-list input')
 await type('.pp-categories .new-categories input','News')
 await evaluate("(()=>{const el=document.querySelector('.pp-categories .new-categories select');el.value='5';el.dispatchEvent(new Event('change',{bubbles:true}))})()")
 await wait(120)
 await click('.pp-tags>input')
 await click('.pp-tags .pp-popup div button')
 assert.equal(await evaluate("document.querySelector('.pp-tags>input').value"),'Windows, ')
 await type('.pp-tags>input','Windows, 教學')
 await click('.pp-date>button')
 await type('.pp-date input','2030-10-05T15:12')
 await click('.pp-fold')
 assert.ok(!await evaluate("!!document.querySelector('.pp-site')"))
 await click('.pp-fold')
 await click('.pp-more')
 await wait(350)
 assert.ok(await evaluate("document.querySelector('details.advanced').open"))
 // Exercise the actual publish stylesheet without connecting to a site.
 assert.ok(await evaluate(`(()=>{
  const list=document.createElement('div')
  list.className='cats'
  document.querySelector('details.advanced .terms').append(list)
  try{
   for(const name of ['3C','AI相關','Android軟體','APP01','Featured','Category'.repeat(20)]){
    const row=document.createElement('label')
    row.innerHTML='<input type="checkbox"><span></span>'
    row.lastChild.textContent=name
    list.append(row)
   }
   return [230,510].every(width=>{
    list.style.width=width+'px'
    return list.scrollWidth<=list.clientWidth+1&&[...list.children].every((row,i)=>{
     const [box,text]=[...row.children].map(el=>el.getBoundingClientRect())
     return box.width<=20&&text.left-box.right<=12&&text.width>width/2&&(i===5||text.height<32)
    })
   })
  }finally{list.remove()}
 })()`),'publish categories should remain left aligned with compact checkboxes')
 assert.equal(await evaluate("document.querySelector('input[list=publish-tags]').value"),'Windows, 教學')
 assert.equal(await evaluate("document.querySelector('.terms .new-categories input').value"),'News')
 assert.equal(await evaluate("document.querySelector('.terms .new-categories select').value"),'5')
 assert.equal(await evaluate("document.querySelector('input[type=datetime-local]').value"),'2030-10-05T15:12')
 await type('dialog input[type=password]','synthetic-not-sent')
 assert.ok(await evaluate("document.querySelector('dialog .primary').textContent.includes('檢查發布內容')"))
 await click('dialog .primary')
 await until("!!document.querySelector('dialog .publish-review input[type=checkbox]:not(:checked)')")
 assert.ok(await evaluate("document.querySelector('dialog .primary').disabled"))
 assert.ok(!await evaluate("document.querySelector('.publish-review').textContent.includes('[object Object]')"))
 await type('input[list=publish-tags]','Tags from dialog')
 await click('dialog:has(.publish-dialog)>.dialog-corner button')
 assert.equal(await evaluate("document.querySelector('.pp-tags>input').value"),'Tags from dialog')
 assert.equal((await invoke('load_draft',{id:draft.id})).revision,draft.revision)
 console.log('Properties, responsive positions, bidirectional preferences, schedule, no writes passed')

 await invoke('account_delete',{id:saved.id})
 }
 assert.equal((await invoke('accounts')).length,0)
 await evaluate('location.reload()')
 await wait(1000)
 await click('.drafts-toggle')
 await evaluate(`Array.from(document.querySelectorAll('.item')).find(b=>b.innerText.includes('${marker}')).click()`)
 await wait(250)
 assert.equal(await evaluate("document.querySelector('.tiptap').textContent"),'測試 Writer')
 await evaluate("document.querySelector('.publish').click()")
 await wait(400)
 assert.ok(await evaluate("!!document.querySelector('dialog fieldset:not(:disabled)')"),'publish settings unavailable')
 assert.ok(await evaluate("document.querySelector('dialog .primary').textContent.includes('檢查發布內容')&&!document.querySelector('dialog .publish-review')"),'review before publication')
 await evaluate("document.querySelector('dialog option[value=ftps]').parentElement.value='ftps';document.querySelector('dialog option[value=ftps]').parentElement.dispatchEvent(new Event('change',{bubbles:true}))")
 await wait(200)
 assert.equal(await evaluate("document.querySelectorAll('dialog input[type=password]').length"),2)
 await evaluate("document.querySelector('.publish-dialog>button').click()")
 await wait(150)
 assert.equal(await evaluate("document.querySelector('.olw-rb-quick .olw-version').textContent"),release.replace('-alpha.',' α'))
 assert.ok(await evaluate("!document.querySelector('aside .locale') && !/網站帳號|版本歷史/.test([...document.querySelectorAll('aside>button')].map(b=>b.textContent).join(''))"))
 async function openSettings(){
 await evaluate("document.querySelector('#settings').click()")
 let pref
 for(let i=0;i<60&&!pref;i++){
   await wait(150)
   pref=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page'&&x.id!==page.id&&x.url.startsWith('http://tauri.localhost'))
 }
 assert.ok(pref,'settings window')
 const settings=new WebSocket(pref.webSocketDebuggerUrl)
 await once(settings,'open')
 for(let i=0;i<40&&!await evaluate("!!document.querySelector('#paste-format')",settings);i++)await wait(100)
 return settings
 }
 const settings=await openSettings()
 assert.ok(await evaluate("document.querySelectorAll('nav button').length>=11",settings),'settings groups')
 const filterSettings=async value=>{
   await evaluate("(()=>{const el=document.querySelector('.pref-search');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,"+JSON.stringify(value)+");el.dispatchEvent(new Event('input',{bubbles:true}))})()",settings)
   await wait(120)
 }
 await filterSettings('portable')
 assert.equal(await evaluate("document.querySelectorAll('.prefs nav button').length",settings),1)
 await filterSettings('')
 await evaluate("document.querySelector('.prefs nav .pref-category:nth-child(4) button').click()",settings)
 await wait(150)
 await evaluate("document.querySelector('.pref-page .primary').click()",settings)
 for(let i=0;i<30&&!await evaluate("!!document.querySelector('.accounts .fields select:enabled')",settings);i++)await wait(100)
 for(const scale of [1.25,1.5,1.75,2]){
   settings.send(JSON.stringify({id:92000+scale*100,method:'Emulation.setDeviceMetricsOverride',params:{width:Math.floor(1500/scale),height:Math.floor(1050/scale),deviceScaleFactor:scale,mobile:false}}))
   await wait(180)
   assert.ok(Math.abs(await evaluate('window.devicePixelRatio',settings)-scale)<1e-6,'WebView2 scale matches within floating-point precision')
   const route=['wp','sftp','ftps','ftp'][scale*4-5]
   await evaluate(`(()=>{const el=document.querySelector('.accounts .fields select')
     el.value='${route}';el.dispatchEvent(new Event('change',{bubbles:true}))})()`,settings)
   await wait(140)
   const layout=await evaluate(`(()=>{
     const el=document.querySelector('.accounts .fields select'),dialog=el.closest('dialog')
     const user=el.closest('.fields').querySelector('label:first-child input')
     const rect=el.getBoundingClientRect(),ref=user.getBoundingClientRect()
     return {route:el.value,width:rect.width,peer:ref.width,indent:Math.abs(rect.left-ref.left),
       overflow:dialog.scrollWidth-dialog.clientWidth,fieldOverflow:el.parentElement.scrollWidth-el.parentElement.clientWidth}
   })()`,settings)
   assert.equal(layout.route,route)
   assert.ok(layout.width>0&&Math.abs(layout.width-layout.peer)<1&&layout.indent<1&&layout.overflow===0&&layout.fieldOverflow===0,JSON.stringify(layout))
 }
 settings.send(JSON.stringify({id:93000,method:'Emulation.clearDeviceMetricsOverride'}))
 console.log('Account upload selector aligned without horizontal overflow for WordPress, SFTP, FTPS and FTP')
 await evaluate("document.querySelector('.accounts').closest('dialog').dispatchEvent(new Event('cancel',{cancelable:true}))",settings)
 await wait(180)
 assert.ok(await evaluate("!!document.querySelector('[name=discard-account]')",settings),'Account changes require confirmation')
 await evaluate("document.querySelector('[name=discard-account]').click()",settings)
 await wait(180)
 await evaluate("document.querySelector('.prefs nav .pref-category:last-child button:last-child').click()",settings)
 for(let i=0;i<30&&!await evaluate("!!document.querySelector('[name=storage-mode]')",settings);i++)await wait(100)
 assert.equal(await evaluate("document.querySelector('#store-drafts').value",settings),join(sandbox,'Drafts'))
 await evaluate("const mode=document.querySelector('[name=storage-mode]');mode.value='portable';mode.dispatchEvent(new Event('change',{bubbles:true}))",settings)
 await wait(150)
 await evaluate("document.querySelector('[name=storage-change]').click()",settings)
 await wait(120)
 await evaluate("document.querySelector('[name=storage-confirm]').click()",settings)
 await wait(350)
 assert.equal((await invoke('storage_info')).pending?.mode,'portable')
 await evaluate("document.querySelector('.storage-confirm button').click()",settings)
 await wait(300)
 assert.equal((await invoke('storage_info')).pending,null)
 await evaluate("document.querySelector('.prefs nav .pref-category:nth-child(3) button').click()",settings)
 await wait(150)
 const choose=async format=>{
   await evaluate("document.querySelector('#paste-format').value='"+format+"'; document.querySelector('#paste-format').dispatchEvent(new Event('change',{bubbles:true}))",settings)
   await wait(100)
   await evaluate("document.querySelector('.pref-foot button:last-child').click()",settings)
   await wait(150)
   assert.equal(await evaluate("JSON.parse(localStorage.getItem('writer.preferences')).format"),format)
 }
 const paste=async()=>await evaluate(`(()=>{
  const canvas=document.createElement('canvas');canvas.width=640;canvas.height=320
  const ctx=canvas.getContext('2d');ctx.fillStyle='#12746a';ctx.fillRect(0,0,640,320)
  canvas.toBlob(blob=>{
   const dt=new DataTransfer()
   dt.items.add(new File([blob],'sample.png',{type:'image/png'}))
   const root=document.querySelector('.tiptap')
   root.focus()
   dt.setData('text/plain','Office text')
   root.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))
   if (!root.textContent.includes('Office text'))return
   dt.clearData('text/plain')
   root.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))
  })
 })()`)
 let pastedCount=0
 for(const [format,ext,signature] of [['auto','png','89504e47'],['jpeg','jpg','ffd8ff'],['webp','webp','52494646'],['png','png','89504e47']]){
   await choose(format)
   await paste()
   const getPath="Array.from(document.querySelectorAll('.tiptap img')).map(i=>i.getAttribute('src')).find(p=>p.endsWith('."+ext+"'))"
   pastedCount++
   for(let i=0;i<300&&await evaluate("document.querySelectorAll('.tiptap img').length")<pastedCount;i++)await wait(100)
   assert.equal(await evaluate("document.querySelectorAll('.tiptap img').length"),pastedCount,'each image remains in the article '+await evaluate('document.body.innerText.slice(-400)'))
   const path=await evaluate(getPath)
   assert.match(path||'',/^attachments\/[0-9a-f]{64}\.(png|webp|jpg)$/,format+' '+await evaluate("document.body.innerText.slice(-500)"))
   const bytes=readFileSync(join(sandbox,'Drafts',path))
   assert.equal(bytes.subarray(0,signature.length/2).toString('hex'),signature)
   if(format==='webp'){
     assert.equal(await invoke('export_post_images',{id:post.id,directory:sandbox,images:[path],name:'writer'}),1)
     assert.deepEqual(readFileSync(join(sandbox,post.id,'writer-001.webp')),bytes)
   }
   if(format==='webp')assert.equal(bytes.toString('ascii',8,12),'WEBP')
   await wait(220)
   assert.equal(await evaluate("document.querySelector('.tiptap img[src$=\"."+ext+"\"]')?.naturalWidth"),640,'paste '+format)
 }
 await evaluate("document.querySelector('#paste-format').value='jpeg'; document.querySelector('#paste-format').dispatchEvent(new Event('change',{bubbles:true}))",settings)
 await wait(120)
 await evaluate("document.querySelector('.pref-foot button:nth-child(2)').click();true",settings).catch(()=>{})
 settings.close()
 await wait(250)
 assert.equal(await evaluate("JSON.parse(localStorage.getItem('writer.preferences')).format"),'png','cancel')
 await evaluate("document.querySelectorAll('.modes button')[1].click()")
 await wait(400)
 const source=await evaluate("document.querySelector('.cm-content').textContent")
 assert.ok(!source.includes('base64')&&['.jpg','.webp','.png'].every(x=>source.includes(x)),source.slice(0,240))
 await evaluate("document.querySelectorAll('.modes button')[0].click()")
 await wait(450)
 console.log('Preferences, PNG, JPG, WebP files and relative HTML verified')
 await evaluate(`document.querySelector('.tiptap img[src$=".png"]').scrollIntoView({block:'center'})`);await wait(200)
 await evaluate(`['mousedown','mouseup','click','mousedown','mouseup','click','dblclick'].forEach(type=>{const img=document.querySelector('.tiptap img[src$=".png"]'), r=img.getBoundingClientRect();img.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,clientX:r.left+10,clientY:r.top+10,view:window}))})`)
 await wait(400)
 assert.ok(await evaluate("!!document.querySelector('dialog canvas')"),'image editor did not open')
 // The settings unlock only once the picture has loaded and its natural width is filled in.
 await until("!!document.querySelector('dialog input[type=number]:enabled') && document.querySelector('dialog').innerText.includes('640×320')")
 await evaluate(`for(const [selector,value] of [['input[type=number]','320'],['input[placeholder="©"]','測試']]){
 const el=document.querySelector('dialog '+selector)
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value)
 el.dispatchEvent(new Event('input',{bubbles:true}))}`)
 await wait(300)
 for(let i=0;i<50&&!await evaluate("document.querySelector('dialog').innerText.includes('320×160')");i++)await wait(100)
 assert.equal(await evaluate("document.querySelector('dialog').innerText.includes('320×160')"),true)
 assert.ok(await evaluate("document.querySelector('dialog canvas').getContext('2d').getImageData(0,0,640,320).data.some((n,i)=>i%4===0&&n>100)"),'watermark pixels')
 await evaluate("document.querySelector('dialog .primary').click()")
 for(let i=0;i<50&&await evaluate("!!document.querySelector('dialog[open]')");i++)await wait(100)
 for(let i=0;i<50&&await evaluate("document.querySelector('.tiptap img[src$=png]')?.naturalWidth!==320");i++)await wait(100)
 assert.equal(await evaluate("document.querySelector('.tiptap img[src$=png]').naturalWidth"),320)
 await evaluate("document.querySelector('aside .primary').click()")
 await wait(200)
 for(let i=0;i<80&&await evaluate("!!document.querySelector('.current')");i++)await wait(100)
 assert.ok(await evaluate("!document.querySelector('.current')"),'autosave before switching')
 assert.ok(await evaluate("document.querySelectorAll('.draft-tabs-select').length>=2"))
 const latest=(await invoke('history',{id:post.id}))[0].html
 assert.ok(!latest.includes('loading=')&&!latest.includes('decoding=')&&latest.includes('attachments/')&&!latest.includes('base64'),'saved HTML must be file backed')
 await evaluate("document.querySelector('.drafts-toggle[aria-expanded=false]')?.click()")
 await evaluate("document.querySelector('aside .item').click()")
 await wait(800)
 assert.equal(await evaluate("document.querySelector('.tiptap img[src$=png]')?.naturalWidth"),320,'reopened file')
 await evaluate(`(()=>{
   const c=document.createElement('canvas');c.width=18;c.height=12
   const dt=new DataTransfer()
   dt.setData('text/html','<p>Inline test</p><img src="'+c.toDataURL()+'">')
   const root=document.querySelector('.tiptap');root.focus()
   root.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))
 })()`)
 for(let i=0;i<60&&!await evaluate("document.querySelector('.tiptap').textContent.includes('Inline test')");i++)await wait(100)
 assert.ok(await evaluate("Array.from(document.querySelectorAll('.tiptap img')).some(x=>x.naturalWidth===18&&x.getAttribute('src').startsWith('attachments/'))"),'HTML-only clipboard image stored on disk')
 await evaluate("document.querySelectorAll('.modes button')[3].click()")
 await wait(700)
 assert.ok(await evaluate("document.querySelector('.cm-content').textContent.includes('Inline test')&&!document.querySelector('.cm-content').textContent.includes('base64')"),'split source')
 const fixture={name:'sample.wpost',data:readFileSync('tests/fixtures/legacy/sample.wpost').toString('base64')}
 const info=await invoke('legacy_inspect',fixture)
 assert.equal(info.files,2)
 const imported=await invoke('legacy_import',fixture)
 assert.notEqual(imported.draft.id,post.id)
 assert.ok(imported.draft.html.includes('attachments/')&&!imported.draft.html.includes('base64'))
 assert.equal((await invoke('load_draft',{id:imported.draft.id})).html,imported.draft.html)
 assert.ok((await invoke('search_drafts',{query:marker})).some(x=>x.id===post.id))
 console.log('HTML clipboard, split, legacy import and SQLite search passed')
 const password='Synthetic.test.only.21'
 const markerFile=post.id+'.'+'a'.repeat(64)+'.staging'
 writeFileSync(join(sandbox,'Drafts',markerFile),'uncertain')
 const organizerPath=join(sandbox,'Drafts','organizer.json')
 writeFileSync(organizerPath,JSON.stringify({entries:{['local:'+post.id]:{starred:true}},folders:{}}))
 assert.equal((await invoke('library')).skipped,0)
 const snapshot=await invoke('backup_create',{password})
 assert.ok(snapshot.encrypted)
 assert.ok((await invoke('backup_inspect',{path:snapshot.name,password})).bytes>0)
 assert.ok(await invoke('backup_capacity'))
 assert.ok(await invoke('drafts_optimize',{vacuum:false}))
 const restored=await invoke('backup_restore',{path:snapshot.name,password})
 assert.ok(restored.check.ok&&restored.check.attachments>0)
 assert.ok(existsSync(join(restored.folder,'drafts.sqlite')))
 assert.deepEqual(readFileSync(join(restored.folder,'organizer.json')),readFileSync(organizerPath))
 assert.equal(readFileSync(join(restored.folder,markerFile),'utf8'),'uncertain')
 assert.equal((await invoke('load_draft',{id:imported.draft.id})).html,imported.draft.html)
 console.log('Encrypted backup and independent restore passed')
 await evaluate("document.querySelectorAll('.modes button')[0].click()")
 await wait(350)
 await evaluate("const ed=document.querySelector('.tiptap'); ed.focus(); ed.dispatchEvent(new KeyboardEvent('keydown',{key:'t',code:'KeyT',ctrlKey:true,altKey:true,bubbles:true,cancelable:true}))")
 await wait(300)
 assert.ok(await evaluate("!!document.querySelector('.tt-bar')"),'table properties visible')
 const labels=[]
 for(let lang=0;lang<2;lang++){
  labels.push(await evaluate("document.querySelector('.tt-switch button').textContent"))
  for(let i=0;i<6;i++){
   await evaluate("document.querySelectorAll('.tt-switch button')["+i+"].click()")
   await wait(80)
   const sizes=await evaluate(`[300,240,186].map(width=>{
    const bar=document.querySelector('.tt-bar')
    bar.closest('.properties-panel').style.flexBasis=(width+32)+'px';bar.style.width=width+'px'
    const controls=[...bar.querySelectorAll('button,.tt-label,select')].filter(e=>e.offsetWidth)
    const body=bar.closest('.properties-body')
    body.scrollTop=body.scrollHeight
    const reachable=body.clientHeight>0 && body.scrollTop+body.clientHeight>=body.scrollHeight-1
    body.scrollTop=0
    return [bar.clientWidth,bar.scrollWidth,bar.offsetHeight,reachable&&controls.every(e=>getComputedStyle(e).writingMode==='horizontal-tb'&&e.offsetHeight<=55&&e.offsetWidth>=14)]
   })`)
   for(const [w,scroll,height,fit] of sizes)
    assert.ok(w>=180&&scroll<=w+1&&height>0&&fit,JSON.stringify({labels,i,sizes}))
  }
  const prefs=await openSettings()
  await evaluate("document.querySelector('.prefs nav button:nth-of-type(2)').click()",prefs)
  await wait(180)
  assert.equal(await evaluate("document.querySelector('.release-notes details summary')?.textContent",prefs),release)
  assert.equal(await evaluate("document.querySelector('.release-notes h3').textContent",prefs),lang?'Release notes':'版本更新紀錄')
  await evaluate("document.querySelector('.prefs nav button').click()",prefs)
  await wait(150)
  await evaluate("(()=>{const select=document.querySelector('.pref-page select');select.value='"+(lang?'zh':'en')+"';select.dispatchEvent(new Event('change',{bubbles:true}))})()",prefs)
  await wait(150)
  await evaluate("document.querySelector('.pref-foot button:last-child').click()",prefs)
  for(let i=0;i<40&&await evaluate("localStorage.lang",prefs)!==(lang?'zh':'en');i++)await wait(100)
  assert.equal(await evaluate("localStorage.lang",prefs),lang?'zh':'en')
  await wait(350)
  if(lang){
   await evaluate("document.querySelector('.prefs nav .pref-category:last-child button:nth-of-type(2)').click()",prefs)
   await wait(150)
   for(let i=0;i<50&&!await evaluate("!!document.querySelector('#settings-history:enabled')",prefs);i++)await wait(100)
   assert.ok(await evaluate("!!document.querySelector('#settings-history:enabled')",prefs),'History action ready')
   await evaluate("document.querySelector('#settings-history').click();true",prefs).catch(()=>{})
   for(let i=0;i<30&&!await evaluate("!!document.querySelector('.autosave-history')");i++)await wait(100)
   assert.ok(await evaluate("!!document.querySelector('.autosave-history')"),'History opened from Settings')
   await click('.autosave-history .close')
  }else await evaluate("document.querySelector('.pref-foot button:nth-child(2)').click();true",prefs).catch(()=>{})
  prefs.close()
  await wait(180)
 }
 assert.deepEqual(labels.sort(),['Style','樣式'])
 console.log('Table properties passed in both languages at 300, 240 and 186px')
 await evaluate(`(()=>{
   const dt=new DataTransfer()
   dt.setData('text/html','<p><strong>paste options</strong></p>')
   dt.setData('text/plain','paste options')
   const root=document.querySelector('.tiptap');root.focus()
   root.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))
 })()`)
 await wait(250)
 assert.ok(await evaluate("!!document.querySelector('dialog[open] h2')"),'paste choices')
 await evaluate("Array.from(document.querySelectorAll('dialog[open] button')).find(b=>/純文字|Plain text/.test(b.textContent)).click()")
 await wait(200)
 assert.ok(await evaluate("document.querySelector('.tiptap').textContent.includes('paste options')"))
 const sample='<div style="display:grid;grid-template-columns:1fr 1fr"><div>One</div><div>Two</div></div><figure class="wp-block-table"><table><tbody><tr><td>A</td><td>B</td></tr></tbody></table></figure><section data-special="x">Protected text</section>'
 await invoke('save',{draft:{id:'',revision:0,title:'Visual-blocks-fixture',html:sample,updated:0}})
 await openFixture('Visual-blocks-fixture')
 await until("document.querySelectorAll('.tiptap td').length===2")
 assert.equal(await evaluate("getComputedStyle(document.querySelector('.tiptap [data-olw-layout]')).display"),'grid')
 assert.equal(await evaluate("document.querySelector('.tiptap .olw-block-preview')?.getAttribute('sandbox')"),'')
 await evaluate("document.querySelector('.tiptap .olw-raw').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))")
 await until("!!document.querySelector('dialog.hblock[open]')")
 await click('dialog.hblock>.dialog-corner button')
 await until("!document.querySelector('dialog.hblock[open]')")
 await wait(250)
 console.log('Visual grid, editable legacy table and HTML block dialog passed')
 assert.ok(await evaluate(`(()=>{
  const side=document.querySelector('.workspace-resize-left').parentElement
  const old=side.style.flexBasis
  try{return [200,245,290].every(w=>{
    side.style.flexBasis=w+'px'
    const handle=side.querySelector('.workspace-resize-left').getBoundingClientRect()
    return side.scrollWidth<=side.clientWidth+1&&handle.right<=side.getBoundingClientRect().right&&handle.width>=7
  })}finally{side.style.flexBasis=old}
 })()`),'sidebar resize handle fits without horizontal scrolling')
 await invoke('save',{draft:{id:'',revision:0,title:'Notice-fixture',html:'<p><img src="https://external.invalid/fixture.png"></p>',updated:0}})
 await openFixture('Notice-fixture')
 await until("!!document.querySelector('article>.ac-images .image-notice-close')")
 await click('article>.ac-images .image-notice-close')
 await until("!document.querySelector('article>.ac-images')&&!!document.querySelector('footer .image-notice-show')")
 assert.equal(await evaluate("localStorage.getItem('olw.hideImageNotice')"),'1')
 await until("document.querySelector('footer .load-web-images bdi')?.textContent==='external.invalid'")
 await click('footer .image-notice-show')
 await until("!!document.querySelector('article>.ac-images')")
 console.log('Sidebar geometry, dialog close buttons and image notice toggle passed')
 const closing=once(app,'exit')
 const closer=spawn('powershell.exe',['-NoProfile','-Command','(Get-Process -Id '+app.pid+').CloseMainWindow()'],{windowsHide:true})
 await once(closer,'exit')
 if(app.exitCode===null)await Promise.race([closing,wait(8000)])
 assert.notEqual(app.exitCode,null,'Expected a clean window close')
 console.log('WordPress, FTPS settings, paste, resize, watermark passed')
 console.log('WebView2 passed: visual, source, preview, encrypted account, history, autosave and reopen')
 }
},async()=>{
 ws?.close()
 if(app.exitCode===null){app.kill();await once(app,'exit')}
 // Settle both directories so one failure does not leave the other behind.
 const failed=(await Promise.allSettled([sandbox,profile].map(dir=>removeSandbox(dir)))).filter(x=>x.status==='rejected')
 if(failed.length)throw new AggregateError(failed.map(x=>x.reason),'Sandbox cleanup failed')
})
