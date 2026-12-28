import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','sessionStorage','localStorage','requestAnimationFrame','cancelAnimationFrame']){
 if(!(k in g)||['navigator','localStorage','sessionStorage'].includes(k))Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
const out=mkdtempSync(join(tmpdir(),'writer-publish-ui-'))
const file=join(out,'ui.mjs')
await build({
 stdin:{contents:`export {Publish} from './Publish.jsx'
 export {SiteManager} from './SiteManager.jsx'
 export {act,createElement} from 'react'
 export {createRoot} from 'react-dom/client'`,resolveDir:dirname(dirname(fileURLToPath(import.meta.url))),loader:'jsx'},
 bundle:true,outfile:file,format:'esm',jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},
 plugins:[{name:'mock',setup(b){
  b.onResolve({filter:/^(@tauri-apps\/api\/(core|event)|\.\/Picture)$/},a=>({path:a.path,namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:`
   export const Modal=({children})=>children
   export const invoke=(...args)=>globalThis.mockInvoke(...args)
   export const listen=async()=>()=>{}`}))
 }}]
})
const {act,createRoot,createElement,Publish,SiteManager}=await import(pathToFileURL(file))
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const accounts=['a','b'].map(id=>({id,name:id,settings:{site:'https://'+id+'.invalid',user:'writer',route:'sftp',host:id+'.invalid',port:22,login:id,folder:'/files',public:'https://cdn.invalid/',fingerprint:'SHA256:'+id}}))
const find=s=>document.querySelector(s)
const click=label=>act(async()=>{
 const el=typeof label==='string'?[...document.querySelectorAll('button')].find(b=>b.textContent===label):label
 assert.ok(el,'missing button '+label)
 el.click()
})
const change=(selector,value)=>act(async()=>{
 const el=find(selector)
 Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
 el.dispatchEvent(new W.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))
})
async function mount(t,Component=Publish,remote={},saved=accounts){
 localStorage.clear();sessionStorage.clear()
 localStorage.writerAccount='a'
 localStorage.writerSite=JSON.stringify(accounts[0].settings)
 const requests=[],writes=[]
 g.mockInvoke=async(cmd,args)=>{
  if(cmd==='accounts')return saved
  if(cmd==='cached_terms')return null
  if(cmd==='remote')return remote
  if(cmd==='site_types')return {types:[],taxonomies:[{slug:'category',name:'Categories'}]}
  if(cmd==='site_terms')return {terms:[{id:7,name:args.accountId}]}
  if(cmd==='site_term_delete'){writes.push(args);return}
  return new Promise((resolve,reject)=>requests.push({cmd,args,resolve,reject}))
 }
 const root=createRoot(find('#root'))
 t.after(()=>act(async()=>root.unmount()))
 await act(async()=>root.render(createElement(Component,{draft:{id:'draft',title:'Test',html:''},t:(_,s)=>s})))
 return {requests,writes}
}
const media=title=>({page:1,pages:1,items:[{id:7,title}]})
const settle=(r,value,fail=false)=>act(async()=>{if(fail)r.reject('http');else r.resolve(value)})
const choose='Choose from library',account='.account select',search='[placeholder="Search media"]'
for(const action of ['reopen','search','switch'])for(const failure of [false,true]){
 test(action+' ignores old media '+(failure?'failure':'success'),async t=>{
  const {requests}=await mount(t)
  await click(choose)
  if(action==='search'){
   await change(search,'latest')
   await click('Search')
   assert.equal(requests[1]?.args.search,'latest')
  }else{
   if(action==='switch')await change(account,'b')
   else await click('Close library')
   await click(choose)
  }
  await settle(requests[1],media('new'))
  await settle(requests[0],media('old'),failure)
  assert.equal(find('.grid button')?.title,'new')
  assert.equal(find('[role=alert]')?.textContent,undefined)
 })
}
const read='Read host key',check='Test connection (read-only)'
for(const label of [read,check])for(const timing of ['before','after','error']){
 test(label+' '+timing+' switch',async t=>{
  const {requests}=await mount(t)
  await click(label)
  const value=label===read?'SHA256:old':{user:'old-user'}
  if(timing==='before'){
   await settle(requests[0],value)
   assert.match(document.body.textContent,/SHA256:old|old-user/)
  }
  await change(account,'b')
  if(timing!=='before')await settle(requests[0],value,timing==='error')
  assert.doesNotMatch(document.body.textContent,/SHA256:old|old-user/)
  assert.equal(find('[role=alert]')?.textContent,undefined)
 })
}
for(const same of [false,true])test('linked manual profile same installation='+same,async t=>{
 const site=same?'https://a.invalid/':'https://c.invalid/'
 const {requests}=await mount(t,Publish,{site,post:7},accounts.slice(1))
 assert.equal(find(account).value,'')
 await click(check)
 const c=requests[0].args.settings
 assert.equal(c.route,same?'sftp':'wp')
 assert.equal(c.host,same?'a.invalid':'')
 assert.equal(c.user,same?'writer':'')
 assert.equal(c.fingerprint,same?'SHA256:a':null)
})
test('changing sites cancels deletion even with identical term IDs',async t=>{
 const {writes}=await mount(t,SiteManager)
 await click('Connect');await click('Taxonomies');await click('List')
 await click(find('[aria-label="Delete a"]'))
 assert.ok(find('[role=alertdialog]'))
 await change('[aria-label=Account]','b')
 if(find('[role=alertdialog]'))await click('Delete permanently')
 assert.deepEqual(writes,[])
 await click('Connect');await click('List');await click(find('[aria-label="Delete b"]'))
 await click('Delete permanently')
 assert.deepEqual(writes.map(x=>[x.accountId,x.id]),[['b',7]])
})
test('editing host invalidates the previous lookup and still requires pinning',async t=>{
 const {requests}=await mount(t)
 await click(read)
 await change('[placeholder="sftp.example.org"]','changed.invalid')
 await click(read)
 await settle(requests[0],'SHA256:old')
 assert.ok(find('.probe button').disabled)
 await settle(requests[1],'SHA256:new')
 await click(check)
 assert.equal(requests.length,2)
 await click('Matches, pin it')
 await click(check)
 assert.equal(requests[2].args.settings.fingerprint,'SHA256:new')
})
