import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {bundlePreview} from './fixtures/article-preview.mjs'

const dom=new JSDOM('<!doctype html>',{pretendToBeVisual:true,url:'http://localhost/'})
const W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','localStorage','requestAnimationFrame','cancelAnimationFrame','DOMParser']){
 Object.defineProperty(globalThis,k,{configurable:true,writable:true,value:W[k]})
}
W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
W.HTMLDialogElement.prototype.close=function(){this.open=false}
globalThis.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=globalThis.MessageChannel
globalThis.MessageChannel=class extends NativeChannel{
 constructor(){super();channels.push(this)}
}
const out=mkdtempSync(join(tmpdir(),'olw-center-races-'))
await bundlePreview(join(out,'bundle.mjs'))
const {React,act,createRoot,ArticleCenter}=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{
 rmSync(out,{recursive:true,force:true});W.close()
 for(const c of channels){c.port1.close();c.port2.close()}
})

const find=s=>document.querySelector(s)
const button=name=>[...document.querySelectorAll('button')].find(b=>b.textContent===name)
const click=async el=>{assert.ok(el&&!el.disabled);await act(async()=>el.click())}
const change=async(el,value)=>act(async()=>{
 Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
 el.dispatchEvent(new W.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))
})
const row=(id,title)=>({id,title,html:'<p>'+title+'</p>',status:'publish'})
const account=id=>({id,name:id,settings:{site:'https://'+id+'.invalid'}})
async function mount(t,invoke,strict=false){
 localStorage.clear()
 const host=document.createElement('div')
 document.body.append(host)
 const root=createRoot(host)
 t.after(async()=>{await act(async()=>root.unmount());host.remove()})
 globalThis.__invoke=async(cmd,args)=>invoke(cmd,args)
 const center=React.createElement(ArticleCenter,{t:(_,en)=>en,close(){},open(){}})
 await act(async()=>root.render(strict?React.createElement(React.StrictMode,null,center):center))
}

for(const mode of ['Enter without selection','filter during open']){
 test(mode+' keeps the version decision on the requested post',async t=>{
  const pending=Promise.withResolvers(),ids=[]
  await mount(t,(cmd,args)=>{
   if(cmd==='accounts')return [account(mode==='filter during open'?'filter':'enter')]
   if(cmd==='draft_index')return {drafts:[],total:0}
   if(cmd==='center_list')return {posts:[row(17,'One'),row(23,'Two')]}
   if(cmd==='open_site_post'){ids.push(args.postId);return pending.promise}
  })
  await click(button('Sync'))
  const first=find('[role=option]')
  if(mode==='Enter without selection'){
   first.focus()
   await act(async()=>first.dispatchEvent(new W.KeyboardEvent('keydown',{key:'Enter',bubbles:true})))
  }else{
   await click(first)
   await click(button('Open and edit'))
   const filter=find('[aria-label="Filter site posts"]')
   await change(filter,'Two')
  }
  assert.deepEqual(ids,[17])
  await act(async()=>pending.resolve({choice:true,draft:row('local','Local'),siteTitle:'One',siteHtml:'One'}))
  await click(button('Load site version'))
  assert.deepEqual(ids,[17,17])
  assert.match(find('.ac-detail').textContent,/#17/)
 })
}

test('an older accounts effect cannot reset a newer site selection',async t=>{
 const first=Promise.withResolvers()
 let calls=0
 await mount(t,cmd=>{
  if(cmd==='accounts')return ++calls===1?first.promise:[account('a'),account('b')]
  if(cmd==='draft_index')return {drafts:[],total:0}
 },true)
 await click(find('[data-account="b"]'))
 await act(async()=>first.resolve([account('a')]))
 assert.equal(find('[aria-pressed=true][data-account]')?.dataset.account,'b')
})

test('late local page and draft responses cannot replace the searched preview',async t=>{
 const page=Promise.withResolvers(),old=Promise.withResolvers(),started=Promise.withResolvers()
 const initial=Promise.withResolvers(),searched=Promise.withResolvers()
 const drafts=[row('old','Old'),row('new','New')]
 await mount(t,(cmd,args)=>{
  if(cmd==='accounts')return []
  if(cmd==='draft_index'){
   if(args.offset===12){started.resolve();return page.promise}
   if(args.query==='new'){searched.resolve();return {drafts:[drafts[1]],total:1}}
   initial.resolve();return {drafts,total:13}
  }
  if(cmd==='load_draft')return args.id==='old'?old.promise:drafts[1]
  if(cmd==='remote')return null
 })
 await act(async()=>initial.promise)
 await click(find('b[title="Old"]').closest('button'))
 await click(find('[aria-label="Next page"]'))
 await started.promise
 await change(find('[aria-label="Search all drafts"]'),'new')
 await act(async()=>searched.promise)
 await click(find('[role=option]'))
 await click(button('Preview'))
 await act(async()=>{
  old.resolve(drafts[0])
  page.resolve({drafts:[drafts[0]],total:13})
 })
 assert.equal(find('.ac-preview').textContent,'New')
 assert.equal(find('[aria-selected=true] b').textContent,'New')
})

test('search pagination stays scoped to the submitted site, kind and query across shared IDs',async t=>{
 const more=Promise.withResolvers(),calls=[]
 await mount(t,(cmd,args)=>{
  if(cmd==='accounts')return [account('left'),account('right')]
  if(cmd==='draft_index')return {drafts:[],total:0}
  if(cmd==='center_list')return {posts:[row(17,args.accountId+' '+args.kind)]}
  if(cmd==='center_search'){
   calls.push(args)
   return args.offset?more.promise:{posts:[row(17,'Result')],more:true}
  }
 })
 await click(button('Sync'))
 await click(find('[data-account="right"]'))
 const kind=find('[aria-label="Site content type"]')
 await change(kind,'pages')
 await click(button('Sync'))
 const query=find('[aria-label="WordPress search query"]')
 await change(query,'original')
 await click(button('Search site'))
 await change(query,'edited')
 await click(button('Load more'))
 assert.equal(kind.disabled,true)
 assert.equal(find('[data-account="left"]').disabled,true)
 assert.equal(button('Back to synced list').disabled,true)
 assert.deepEqual(calls.map(a=>[a.accountId,a.kind,a.query,a.offset]),[
  ['right','pages','original',0],['right','pages','original',1]
 ])
 await act(async()=>more.resolve({posts:[row(17,'Duplicate'),row(18,'Next')]}))
 assert.deepEqual([...document.querySelectorAll('.ac-title b')].map(b=>b.textContent),['Result','Next'])
 await click(button('Back to synced list'))
 await click(find('[role=option]'))
 await click(button('Preview'))
 assert.equal(find('.ac-preview').textContent,'right pages')
 await click(find('.ac-detail .ac-x'))
 await click(find('[data-account="left"]'))
 assert.equal(find('[aria-selected=true]'),null)
 assert.equal(find('.ac-title b').textContent,'left posts')
})
