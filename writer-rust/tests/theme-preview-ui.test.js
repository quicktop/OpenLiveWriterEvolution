import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {JSDOM} from 'jsdom'

const ID='0b4f1a43-9d2e-4c55-8f7e-1b2c3d4e5f60'
const SITE='https://blog.test/'

async function load(){
 const {outputFiles}=await build({
  stdin:{contents:`export {ThemePreview} from './ThemePreview.jsx'
   export {createElement, act} from 'react'
   export {createRoot} from 'react-dom/client'`,resolveDir:fileURLToPath(new URL('../',import.meta.url))},
  bundle:true,write:false,format:'esm',loader:{'.css':'empty'},
  plugins:[{name:'mocks',setup(b){
   b.onResolve({filter:/^(react|react-dom\/client)$/},a=>({path:import.meta.resolve(a.path),external:true}))
   b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'core',namespace:'mock'}))
   b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(...a)=>globalThis.__invoke(...a)',loader:'js'}))
  }}],
 })
 return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
}

function setup(){
 const dom=new JSDOM('<main></main>',{url:'https://localhost/'})
 const {window}=dom
 globalThis.window=window
 globalThis.document=window.document
 globalThis.IS_REACT_ACT_ENVIRONMENT=true
 window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
 window.HTMLDialogElement.prototype.close=function(){this.open=false}
 return dom
}
const flush=()=>new Promise(r=>setTimeout(r,0))
const button=label=>[...document.querySelectorAll('button')].find(b=>b.textContent===label)

test('theme preview: cache on select, explicit fetch, devices, sandboxed and inert',async()=>{
 const dom=setup()
 const {ThemePreview,createElement,act,createRoot}=await load()
 const calls=[],cache={}
 let homepage='<link rel="stylesheet" href="/wp-content/themes/t/style.css"><style>.inline{color:green}</style>'
 globalThis.__invoke=async(cmd,args)=>{
  calls.push([cmd,args])
  if(cmd==='accounts')return [{id:ID,name:'My blog',settings:{site:SITE}},{id:'x',name:'Broken',settings:{}}]
  if(cmd==='theme_cache')return cache[args.accountId]??null
  if(cmd==='theme_cache_save')return cache[args.accountId]={css:args.css,sheets:args.sheets,saved:1700000000}
  if(cmd==='theme_cache_clear'){delete cache[args.accountId];return null}
  if(cmd==='theme_resource'){
   if(homepage===null)throw 'redirect'
   return args.href?'.theme{color:red;background:url(https://cdn.test/bg.png)}':homepage
  }
  throw 'unknown '+cmd
 }
 const resolved=[]
 const root=createRoot(document.querySelector('main'))
 try{
  await act(async()=>root.render(createElement(ThemePreview,{
   t:(_,en)=>en,
   draft:{title:'Hello <world>',html:'<p>Body</p><img src="attachments/a.png"><a href="https://evil.test">x</a><script>bad()</script>'},
   resolveHtml:async html=>{resolved.push(html);return html.replace('attachments/a.png','data:image/png;base64,AAAA')},
   close:()=>{},
  })))
  await act(flush)
  const options=[...document.querySelectorAll('select option')].map(o=>o.textContent)
  assert.deepEqual(options,['Select a site','My blog'])
  assert.equal(resolved.length,1)
  const frame=()=>document.querySelector('iframe')
  assert.equal(frame().getAttribute('sandbox'),'')
  let doc=frame().getAttribute('srcdoc')
  assert.match(doc,/data:image\/png;base64,AAAA/)
  assert.ok(!/<script|evil\.test|href=/i.test(doc))
  assert.match(doc,/Hello &#60;world&#62;/)
  // Selecting a site reads only the cache, never the network.
  const select=document.querySelector('select')
  await act(async()=>{select.value=ID;select.dispatchEvent(new window.Event('change',{bubbles:true}))})
  await act(flush)
  assert.deepEqual(calls.map(c=>c[0]),['accounts','theme_cache'])
  assert.match(document.querySelector('.theme-preview-status').textContent,/No styles for this site yet/)
  // Explicit fetch: homepage, one stylesheet, then the cache is written.
  await act(async()=>button('Fetch site styles').click())
  await act(flush)
  assert.deepEqual(calls.slice(2).map(c=>[c[0],c[1].href]),[['theme_resource',undefined],['theme_resource','https://blog.test/wp-content/themes/t/style.css'],['theme_cache_save',undefined]])
  assert.ok(calls.every(([,a])=>!a||!('password' in a)))
  doc=frame().getAttribute('srcdoc')
  assert.ok(doc.includes('.theme{color:red')&&doc.includes('.inline{color:green}')&&!doc.includes('cdn.test'))
  assert.match(document.querySelector('.theme-preview-status').textContent,/Site styles fetched \(1 stylesheet/)
  // Devices change the frame width.
  assert.equal(frame().style.width,'1280px')
  await act(async()=>button('Mobile').click())
  assert.equal(frame().style.width,'390px')
  assert.equal(button('Mobile').getAttribute('aria-pressed'),'true')
  await act(async()=>button('Tablet').click())
  assert.equal(frame().style.width,'820px')
  // Offline: reselecting shows the cache; a failing fetch keeps it and explains.
  await act(async()=>{select.value='';select.dispatchEvent(new window.Event('change',{bubbles:true}))})
  await act(async()=>{select.value=ID;select.dispatchEvent(new window.Event('change',{bubbles:true}))})
  await act(flush)
  assert.match(document.querySelector('.theme-preview-status').textContent,/Offline cache/)
  homepage=null
  await act(async()=>button('Fetch site styles').click())
  await act(flush)
  const status=document.querySelector('.theme-preview-status').textContent
  assert.match(status,/redirects are not followed/)
  assert.match(status,/Using the offline cache/)
  assert.ok(frame().getAttribute('srcdoc').includes('.theme{color:red'))
  // Clearing the cache drops the styles.
  await act(async()=>button('Clear cache').click())
  await act(flush)
  assert.equal(cache[ID],undefined)
  assert.ok(!frame().getAttribute('srcdoc').includes('.theme{'))
 }finally{
  await act(async()=>root.unmount())
  delete globalThis.__invoke
  dom.window.close()
 }
})

// ---- Regressions: slow responses, account switches, offline fallback ------
const B='11111111-2222-4333-8444-555555555555'
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
const cached=(css,sheets=1)=>({css,sheets,saved:1700000000})

// Mounts the dialog with two synthetic accounts; `handlers` answers each command.
async function mount(handlers,run){
 const dom=setup()
 const {ThemePreview,createElement,act,createRoot}=await load()
 const calls=[]
 globalThis.__invoke=async(cmd,args)=>{
  calls.push([cmd,args])
  if(cmd==='accounts')return [{id:ID,name:'A',settings:{site:SITE}},{id:B,name:'B',settings:{site:'https://other.test/'}}]
  return handlers[cmd]?handlers[cmd](args):null
 }
 let root=createRoot(document.querySelector('main'))
 let mounted=true
 const ui={
  calls,
  select:()=>document.querySelector('select'),
  srcdoc:()=>document.querySelector('iframe').getAttribute('srcdoc'),
  status:()=>document.querySelector('.theme-preview-status')?.textContent||'',
  settle:()=>act(flush),
  choose:async v=>{await act(async()=>{const s=ui.select();s.value=v;s.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});await act(flush)},
  click:async label=>{await act(async()=>button(label).click());await act(flush)},
  unmount:async()=>{mounted=false;await act(async()=>root.unmount())},
  closed:0,
  type:async(el,value)=>{await act(async()=>{
   Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype,'value').set.call(el,value)
   el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))
  })},
  escape:async()=>{await act(async()=>document.querySelector('dialog').dispatchEvent(new dom.window.Event('cancel',{cancelable:true})))},
  reopen:async()=>{await ui.unmount();root=createRoot(document.querySelector('main'));mounted=true;await render();await act(flush)},
 }
 const render=()=>act(async()=>root.render(createElement(ThemePreview,{t:(_,en)=>en,draft:{title:'T',html:'<p>x</p>'},close:()=>{ui.closed++}})))
 try{
  await render()
  await act(flush)
  await run(ui)
 }finally{
  if(mounted)await ui.unmount()
  delete globalThis.__invoke
  dom.window.close()
 }
}
const page='<link rel="stylesheet" href="/a.css">'

test('a slow cache read never replaces freshly fetched styles',async()=>{
 const slow=deferred()
 await mount({theme_cache:()=>slow.promise,theme_resource:a=>a.href?'.fresh{}':page,theme_cache_save:a=>cached(a.css,a.sheets)},async ui=>{
  await ui.choose(ID)
  await ui.click('Fetch site styles')
  slow.resolve(cached('.stale{}'));await ui.settle()
  if(!ui.calls.some(c=>c[0]==='theme_resource'))await ui.click('Fetch site styles')
  assert.ok(ui.srcdoc().includes('.fresh{')&&!ui.srcdoc().includes('.stale{'))
  assert.match(ui.status(),/Site styles fetched/)
 })
})

test('late cache reads stay with their own request across account switches',async()=>{
 const reads=[]
 await mount({theme_cache:a=>{const d=deferred();reads.push(d);return d.promise}},async ui=>{
  await ui.choose(ID);await ui.choose(B)
  reads[1].resolve(cached('.of-b{}'));await ui.settle()
  reads[0].resolve(cached('.of-a{}'));await ui.settle()
  assert.ok(ui.srcdoc().includes('.of-b{')&&!ui.srcdoc().includes('.of-a{'))
  // A → B → A, then clear: the first, late read of A must not bring the cache back.
  await ui.choose(ID);await ui.choose(B);await ui.choose(ID)
  reads[4].resolve(cached('.of-a{}'));await ui.settle()
  await ui.click('Clear cache')
  reads[2].resolve(cached('.of-a{}'));await ui.settle()
  assert.ok(!ui.srcdoc().includes('.of-a{'))
 })
})

test('a slow cache clear cannot be overtaken by an account switch',async()=>{
 const slow=deferred()
 await mount({theme_cache:a=>cached(a.accountId===ID?'.of-a{}':'.of-b{}'),theme_cache_clear:()=>slow.promise},async ui=>{
  await ui.choose(ID)
  await ui.click('Clear cache')
  assert.equal(ui.select().disabled,true)
  assert.ok(button('Fetch site styles').disabled&&button('Clear cache').disabled)
  slow.resolve(null);await ui.settle()
  assert.equal(ui.select().disabled,false)
  await ui.choose(B)
  assert.ok(ui.srcdoc().includes('.of-b{'))
 })
})

test('failed stylesheet requests keep the richer offline cache',async()=>{
 await mount({theme_cache:()=>cached('.good{}',2),theme_resource:a=>{if(a.href)throw 'network';return '<style>.inline{}</style>'+page},theme_cache_save:a=>cached(a.css,a.sheets)},async ui=>{
  await ui.choose(ID)
  await ui.click('Fetch site styles')
  assert.ok(!ui.calls.some(c=>c[0]==='theme_cache_save'),'partial result must not overwrite the cache')
  assert.ok(ui.srcdoc().includes('.good{'))
  assert.match(ui.status(),/Offline cache/)
  assert.match(ui.status(),/could not be fetched; kept/)
 })
})

test('closing during a slow fetch sends no further requests',async()=>{
 const slow=deferred()
 await mount({theme_resource:a=>a.href?'p{}':slow.promise},async ui=>{
  await ui.choose(ID)
  await ui.click('Fetch site styles')
  await ui.unmount()
  slow.resolve(page+'<link rel="stylesheet" href="/b.css">')
  await flush();await flush()
  assert.deepEqual(ui.calls.map(c=>c[0]),['accounts','theme_cache','theme_resource'])
 })
})

// ---- Regressions: a slow site must not lock the dialog ---------------------
const many=Array.from({length:12},(_,i)=>`<link rel="stylesheet" href="/s${i}.css">`).join('')
const requests=ui=>ui.calls.filter(c=>c[0]==='theme_resource').length
const saves=ui=>ui.calls.filter(c=>c[0]==='theme_cache_save')
const corner=()=>document.querySelector('.dialog-corner button')

test('the dialog can be closed with every control while a site is slow',async()=>{
 const slow=deferred()
 await mount({theme_resource:()=>slow.promise},async ui=>{
  await ui.choose(ID)
  await ui.click('Fetch site styles')
  assert.equal(corner().disabled,false)
  assert.equal(button('Close').disabled,false)
  await ui.click('Close')
  await ui.escape()
  assert.equal(ui.closed,2)
  // Closing may precede unmounting. Even then, a late home page must not start more work.
  slow.resolve(many);await ui.settle();await ui.settle()
  assert.equal(requests(ui),1)
  assert.equal(saves(ui).length,0)
 })
})

test('cancel stops the remaining requests and keeps the offline cache',async()=>{
 const slow=deferred()
 await mount({theme_cache:()=>cached('.kept{}',3),theme_resource:a=>a.href?slow.promise:many},async ui=>{
  await ui.choose(ID)
  await ui.click('Fetch site styles')
  assert.equal(requests(ui),2)
  await ui.click('Cancel fetch')
  assert.match(ui.status(),/Fetch cancelled/)
  assert.equal(ui.select().disabled,false)
  assert.equal(button('Fetch site styles').disabled,false)
  assert.equal(button('Cancel fetch'),undefined)
  slow.resolve('.late{}');await ui.settle();await ui.settle()
  assert.equal(requests(ui),2)
  assert.equal(saves(ui).length,0)
  assert.ok(ui.srcdoc().includes('.kept{')&&!ui.srcdoc().includes('.late{'))
 })
})

test('a cancelled fetch cannot touch another account or a newer fetch',async()=>{
 const old=deferred(),next=deferred()
 let homes=0
 await mount({theme_cache:a=>a.accountId===B?cached('.of-b{}'):null,
  theme_resource:a=>a.href?'p{}':[old,next][homes++].promise,theme_cache_save:a=>cached(a.css,a.sheets)},async ui=>{
  await ui.choose(ID)
  await ui.click('Fetch site styles')
  await ui.click('Cancel fetch')
  await ui.choose(B)
  await ui.click('Fetch site styles')
  old.resolve(page);await ui.settle();await ui.settle()
  // The stale job neither requests, saves, reports nor unlocks the new one.
  assert.equal(requests(ui),2)
  assert.equal(saves(ui).length,0)
  assert.equal(button('Fetching…').disabled,true)
  assert.ok(ui.srcdoc().includes('.of-b{'))
  next.resolve('<style>.new-b{}</style>');await ui.settle()
  assert.deepEqual(saves(ui).map(c=>c[1].accountId),[B])
  assert.ok(ui.srcdoc().includes('.new-b{'))
 })
})

test('close and reopen: the old slow fetch never overwrites the new result',async()=>{
 const old=deferred(),cache={}
 let homes=0
 await mount({theme_cache:a=>cache[a.accountId]??null,
  theme_resource:a=>a.href?'p{}':homes++?'<style>.second{}</style>':old.promise,
  theme_cache_save:a=>cache[a.accountId]=cached(a.css,a.sheets)},async ui=>{
  await ui.choose(ID)
  await ui.click('Fetch site styles')
  await ui.reopen()
  await ui.choose(ID)
  await ui.click('Fetch site styles')
  old.resolve('<style>.first{}</style>'+many);await ui.settle();await ui.settle()
  assert.equal(requests(ui),2)
  assert.equal(saves(ui).length,1)
  assert.ok(cache[ID].css.includes('.second{')&&!cache[ID].css.includes('.first{'))
  assert.ok(ui.srcdoc().includes('.second{'))
 })
})

test('huge Traditional Chinese styles fit the backend byte limit and can be cached',async()=>{
 const huge='.字{content:"'+'繁體中文樣式𠮷'.repeat(45000)+'"}'
 await mount({theme_resource:a=>a.href?huge:many,theme_cache_save:a=>{
  if(Buffer.byteLength(a.css)>4<<20)throw 'size'
  return cached(a.css,a.sheets)
 }},async ui=>{
  await ui.choose(ID)
  await ui.click('Fetch site styles')
  assert.equal(saves(ui).length,1)
  assert.doesNotMatch(ui.status(),/could not be cached/)
  assert.match(ui.status(),/too large and were truncated/)
  // Extra CSS stays in its own element, so a cut rule cannot swallow it.
  const area=document.querySelector('textarea')
  await ui.type(area,'.extra{color:red}')
  assert.ok(ui.srcdoc().includes('<style>.extra{color:red}</style>'))
 })
})
