import test from 'node:test'
import assert from 'node:assert/strict'
import {splitImages} from '../parts.js'
import {publicationLink,changedFields,validEstimate,publishErrorCode,httpHelp} from '../publish-review.js'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
test('replace only real img src, preserve remote images, comments and line endings',()=>{
 const src='data:image/png;base64,AAAA'
 const html='<!-- wp:x -->\r\n<!--<img src="'+src+'">--><P>😀'+src+'</P><IMG ALT="x" SRC=\''+src+'\'><img src="https://example.org/a.jpg">'
 const parts=splitImages(html)
 assert.equal(parts.join(''),html)
 assert.equal(parts.length,3)
 assert.equal(parts[1],src)
 assert.equal(parts[0].slice(-5),"SRC='")
})
test('unsupported local image references stop publishing',()=>{
 for(const src of ['file:///local.png','blob:local','data:image/svg+xml;base64,AA=='])assert.throws(()=>splitImages('<img src="'+src+'">'))
})

const en=(_,english)=>english
test('publish review summarizes options without showing the post password',()=>{
 const fields=changedFields(en,{options:{slug:'new-slug',password:'secret',visibility:'password',featured:0},preserveDate:true,
  seo:{title:'SEO title'},featuredImage:null},'Example','Published')
 assert.deepEqual(fields.slice(3),[
  ['Slug','new-slug'],['Visibility','Password protected'],['Featured image','Remove'],
  ['Publication date (UTC)','Keep the WordPress date'],['SEO','Selected SEO fields']
 ])
 assert.equal(validEstimate({newCount:0,reusedCount:2,bytes:0}),true)
 assert.equal(validEstimate({newCount:1,reusedCount:2,bytes:-1}),false)
 assert.equal(validEstimate({newCount:1,bytes:0}),false)
 assert.match(httpHelp(en,publishErrorCode({status:413})),/Reduce the image size/)
 assert.match(httpHelp(en,publishErrorCode('HTTP:429')),/verify the outcome/)
 assert.equal(httpHelp(en,publishErrorCode('connection failed with a secret')),null)
})

test('Publish reviews one job, invalidates it on edit and reuses the new estimate for submission',async()=>{
 const dom=new JSDOM('<div id="root"></div>',{url:'https://app.example.test/'})
 for(const key of ['window','document','navigator','HTMLElement','Node','Element','Event','localStorage','sessionStorage'])
  Object.defineProperty(globalThis,key,{configurable:true,value:dom.window[key]})
 globalThis.IS_REACT_ACT_ENVIRONMENT=true
 const channels=[],NativeChannel=globalThis.MessageChannel
 globalThis.MessageChannel=class{constructor(){const channel=new NativeChannel();channels.push(channel);return channel}}
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')}
 dom.window.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open')}
 const root=dirname(dirname(fileURLToPath(import.meta.url)))
 const {outputFiles}=await build({
  stdin:{contents:`export {Publish} from './Publish.jsx';
export {createElement,act} from 'react';
export {createRoot} from 'react-dom/client';`,resolveDir:root,loader:'jsx'},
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
 const calls=[],link='https://wp.example.test/hello',site='https://wp.example.test/'
 const draft={id:'test-draft',title:'Edited post',html:'<p>Draft</p>',revision:5}
 const account={id:'account-1',name:'Blog',settings:{site,user:'editor',route:'wp'}}
 globalThis.__invoke=async(cmd,args)=>{
  calls.push([cmd,args])
  if(cmd==='accounts')return [account]
  if(cmd==='remote')return {post:44,pending:false,site,link,kind:'post'}
  if(cmd==='publish_estimate')return {newCount:2,reusedCount:1,bytes:2048,status:'publish'}
  if(cmd==='publish')return {post:44,status:'publish',link,images:3,requestedDate:'2020-01-01T16:15:23',date:'2026-12-20T03:00:00'}
  if(cmd==='open_publication')return undefined
  throw Error('unexpected '+cmd)
 }
 const clipboard=[]
 Object.defineProperty(dom.window.navigator,'clipboard',{value:{writeText:async text=>clipboard.push(text)}})
 const host=dom.window.document.getElementById('root'),render=createRoot(host)
 const button=text=>[...host.querySelectorAll('button')].find(el=>el.textContent===text)
 const click=async(el)=>act(async()=>el.click())
 const submit=async()=>act(async()=>host.querySelector('form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true})))
 let closed=false
 try{
  await act(async()=>render.render(createElement(Publish,{draft,t:en,close:()=>{closed=true},block:()=>{},preflight:async()=>true})))
  const mode=[...host.querySelectorAll('select')].find(select=>select.querySelector('option[value="publish"]'))
  await act(async()=>{mode.value='publish';mode.dispatchEvent(new dom.window.Event('change',{bubbles:true}))})
  assert.ok(button('Review publish'))
  await submit()
  assert.match(host.textContent,/2 new · 1 reused · 2,048 estimated upload bytes/)
  assert.equal(button('Publish publicly').disabled,true)
  await click(host.querySelector('.publish-review input[type=checkbox]'))
  assert.equal(button('Publish publicly').disabled,false)
  const preserve=[...host.querySelectorAll('label')].find(el=>el.textContent==='Keep the WordPress publication date')
  await click(preserve.querySelector('input'))
  assert.equal(host.querySelector('.publish-review'),null)
  assert.equal(calls.some(([cmd])=>cmd==='publish'),false)
  await submit()
  assert.match(host.textContent,/Keep the WordPress date/)
  await click(host.querySelector('.publish-review input[type=checkbox]'))
  await submit()
  const estimates=calls.filter(([cmd])=>cmd==='publish_estimate')
  const writes=calls.filter(([cmd])=>cmd==='publish')
  assert.equal(estimates.length,2)
  assert.equal(writes.length,1)
  assert.equal(estimates[0][1].job.preserveDate,false)
  assert.equal(writes[0][1].job.preserveDate,true)
  assert.deepEqual(writes[0][1].job,{...estimates[1][1].job,expectedStatus:'publish'})
  assert.match(host.textContent,/original publication time was not confirmed/)
  assert.match(host.textContent,/2020-01-01T16:15:23 UTC → 2026-12-20T03:00:00 UTC/)
  await click(button('Open post'))
  await click(button('Copy URL'))
  assert.ok(calls.some(([cmd,args])=>cmd==='open_publication'&&args.id===draft.id))
  assert.deepEqual(clipboard,[link])
  await click(button('Continue editing'))
  assert.equal(closed,true)
 }finally{
  await act(async()=>render.unmount())
  globalThis.MessageChannel=NativeChannel
  for(const channel of channels){channel.port1.close();channel.port2.close()}
  dom.window.close()
 }
})

test('review resolves IDs and new categories with their parents',()=>{
 const job={options:{categories:[7,{name:'網頁編輯',parent:3},{name:'New',parent:0}],tags:[8,9]}}
 const meta={categories:[{id:3,name:'文書軟體'},{id:7,name:'3C'}],tags:[{id:8,name:'AI'}]}
 const rows=Object.fromEntries(changedFields((zh)=>zh,job,'Title','Draft',meta))
 assert.equal(rows.分類,'3C, 文書軟體 › 網頁編輯, New')
 assert.equal(rows.標籤,'AI, #9')
})
test('publication links use WordPress permalink templates and preserve canonical URLs',()=>{
 const post={post:8807,link:'https://blog.test/sub/?p=8807'}
 assert.deepEqual(publicationLink({...post,slug:'saved'},'saved','https://blog.test/%postname%/'),{link:'https://blog.test/saved/',estimated:false})
 assert.deepEqual(publicationLink(post,'open-live-writer-evolution-rust'),{link:'https://blog.test/sub/open-live-writer-evolution-rust/',estimated:true})
 assert.equal(publicationLink(post,'new','https://blog.test/sub/2026/12/%postname%.html').link,'https://blog.test/sub/2026/12/new.html')
 assert.equal(publicationLink(post,'%E6%96%87','https://blog.test/%pagename%/').link,'https://blog.test/%E6%96%87/')
 assert.equal(publicationLink(post,'軟體','https://blog.test/%postname%/').link,'https://blog.test/'+encodeURIComponent('軟體')+'/')
 for(const template of ['https://other.test/%postname%/',post.link,'https://blog.test/%year%/%postname%/']){
  assert.equal(publicationLink(post,'test',template).link,post.link)
 }
 for(const slug of ['','..','a%2Fb','%'])assert.equal(publicationLink(post,slug).link,post.link)
 const existing={...post,slug:'old',link:'https://blog.test/news/old/'}
 assert.equal(publicationLink(existing,'old','https://blog.test/%postname%/').link,existing.link)
})
