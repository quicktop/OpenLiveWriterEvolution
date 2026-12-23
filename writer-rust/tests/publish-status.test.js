import {readFileSync} from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {dirname} from 'node:path'
import {fileURLToPath} from 'node:url'

// Mock backend only: every command is answered locally.
test('the confirmation names the status the server will apply, not the local guess',async()=>{
 const dom=new JSDOM('<div id="root"></div>',{url:'https://app.example.test/'})
 for(const key of ['window','document','navigator','HTMLElement','Node','Element','Event','localStorage','sessionStorage'])
  Object.defineProperty(globalThis,key,{configurable:true,value:dom.window[key]})
 globalThis.IS_REACT_ACT_ENVIRONMENT=true
 const channels=[],NativeChannel=globalThis.MessageChannel
 globalThis.MessageChannel=class{constructor(){const channel=new NativeChannel();channels.push(channel);return channel}}
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')}
 dom.window.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open')}
 const {outputFiles}=await build({
  stdin:{contents:`export {Publish} from './Publish.jsx';
export {createElement,act} from 'react';
export {createRoot} from 'react-dom/client';`,resolveDir:dirname(dirname(fileURLToPath(import.meta.url))),loader:'jsx'},
  bundle:true,format:'esm',platform:'browser',write:false,outfile:'publish.mjs',jsx:'automatic',
  loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"test"'},
  plugins:[{name:'mock-tauri',setup(b){
   b.onResolve({filter:/^@tauri-apps\/api\/(core|event)$/},args=>({path:args.path,namespace:'mock'}))
   b.onLoad({filter:/.*/,namespace:'mock'},()=>({
    contents:'export const invoke=(cmd,args)=>globalThis.__invoke(cmd,args);export const listen=async()=>()=>{}'
   }))
  }}]
 })
 const {Publish,createRoot,createElement,act}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'))
 const site='https://wp.example.test/',writes=[]
 let estimate={newCount:0,reusedCount:0,bytes:0,status:'future'},answer
 globalThis.__invoke=async(cmd,args)=>{
  if(cmd==='accounts')return [{id:'account-1',name:'Blog',settings:{site,user:'editor',route:'wp'}}]
  if(cmd==='remote')return {post:44,pending:false,site,kind:'post'}
  if(cmd==='publish_estimate')return estimate
  if(cmd==='publish'){writes.push(args.job);return answer()}
  throw Error('unexpected '+cmd)
 }
 const host=dom.window.document.getElementById('root'),render=createRoot(host)
 const submit=()=>act(async()=>host.querySelector('form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true})))
 const click=el=>act(async()=>el.click())
 const consent=()=>host.querySelector('.publish-review input[type=checkbox]')
 try{
  await act(async()=>render.render(createElement(Publish,{draft:{id:'test-draft',title:'Post',html:'<p>Draft</p>',revision:5},
   t:(_,english)=>english,close:()=>{},block:()=>{}})))
  const mode=[...host.querySelectorAll('select')].find(select=>select.querySelector('option[value="publish"]'))
  await act(async()=>{mode.value='publish';mode.dispatchEvent(new dom.window.Event('change',{bubbles:true}))})
  const keep=[...host.querySelectorAll('label')].find(el=>el.textContent==='Keep the WordPress publication date')
  await click(keep.querySelector('input'))

  await submit()
  assert.match(host.querySelector('.publish-review dl').textContent,/Publication statusscheduled/)
  assert.equal(consent().parentElement.textContent,'Upload images and schedule the post')
  assert.equal(host.querySelector('button.primary').textContent,'Schedule')
  assert.equal(writes.length,0)

  // The schedule passed before the send: nothing is resent, a new review is required.
  answer=()=>{throw 'status_changed'}
  await click(consent())
  await submit()
  assert.equal(writes.length,1)
  assert.equal(writes[0].preserveDate,true)
  assert.equal(writes[0].expectedStatus,'future')
  assert.equal(host.querySelector('.publish-review'),null)
  assert.match(host.querySelector('[role=alert]').textContent,/Review again/)

  // The second review shows the new status; two submits in one tick send once.
  estimate={...estimate,status:'publish'}
  await submit()
  assert.equal(consent().parentElement.textContent,'Upload images and publish publicly')
  await click(consent())
  let release
  answer=()=>new Promise(resolve=>{release=resolve})
  await act(async()=>{
   const form=host.querySelector('form')
   for(let i=0;i<2;i++)form.dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}))
  })
  assert.equal(writes.length,2)
  assert.equal(writes[1].expectedStatus,'publish')
  await act(async()=>release({post:44,status:'publish',images:0}))
  assert.match(host.textContent,/Server confirmed #44 · published/)
 }finally{
  await act(async()=>render.unmount())
  globalThis.MessageChannel=NativeChannel
  for(const channel of channels){channel.port1.close();channel.port2.close()}
  dom.window.close()
 }
})

test('a firewall block is never explained as a password problem',()=>{
 for(const file of ['Publish.jsx','Accounts.jsx','Staging.jsx','article-center.js','site-manager.js']){
  const text=readFileSync(new URL('../'+file,import.meta.url),'utf8')
  const found=/^ blocked:\['([^']+)','([^']+)'\],\r?$/m.exec(text)
  assert.ok(found,file)
  assert.match(found[1],/防火牆.*與帳號密碼無關/,file)
  assert.match(found[2],/firewall.*not a password problem/,file)
 }
})
