// Article Center (contract #03): pure logic plus a jsdom render against an in-memory mock backend.
// No Tauri, no network, no real data.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import * as A from '../article-center.js'

const zh=z=>z, en=(_,e)=>e

// ---------------------------------------------------------------- pure helpers
test('searchArgs trims, clamps and uses the exact command argument names',()=>{
 assert.deepEqual(A.searchArgs('  hello   world ',-5,0),{query:'hello world',offset:0,limit:A.PAGE})
 assert.deepEqual(A.searchArgs('x',12.7,1000),{query:'x',offset:12,limit:A.MAX_LIMIT})
 assert.equal(A.searchArgs('a'.repeat(500)).query.length,A.MAX_QUERY)
 assert.deepEqual(Object.keys(A.searchArgs()),['query','offset','limit'])
})

test('local rows are validated and pages merge without duplicates',()=>{
 const rows=A.localRows([{id:'a',title:'A',updated:5,revision:2,excerpt:'x'},{id:''},null,{title:'no id'},{id:'b'}])
 assert.deepEqual(rows.map(r=>r.id),['a','b'])
 assert.deepEqual(rows[1],{id:'b',title:'',updated:0,revision:0,excerpt:''})
 const merged=A.mergePage(rows,A.localRows([{id:'b'},{id:'c'}]),2)
 assert.deepEqual(merged.map(r=>r.id),['a','b','c'])
 assert.deepEqual(A.mergePage(merged,A.localRows([{id:'z'}]),0).map(r=>r.id),['z'])
 assert.equal(A.hasMore(new Array(30),30),true)
 assert.equal(A.hasMore(new Array(29),30),false)
 assert.deepEqual(A.localRows({}),[])
})

test('remote rows require positive integer ids and string lists',()=>{
 const rows=A.remoteRows([{id:1,title:'T',html:'<p>x</p>',status:'publish',updated:'2026-01-02T03:04:05',categories:['News',' ',7],tags:null},{id:1},{id:-2},{id:'3'},{id:1.5},{id:4}])
 assert.deepEqual(rows.map(r=>r.id),[1,4])
 assert.deepEqual(rows[0].categories,['News'])
 assert.deepEqual(rows[0].tags,[])
 assert.equal(rows[1].html,'')
})

test('textOf strips markup, scripts and decodes entities without rendering',()=>{
 assert.equal(A.textOf('<p>A &amp; B<script>alert(1)</script></p><!-- c --><style>p{}</style>&#x4E2D;&#25991;&nbsp;!'),'A & B 中文 !')
 assert.equal(A.textOf('&bogus; &#0;'),'&bogus;')
 assert.equal(A.excerpt('<p>'+'x'.repeat(200)+'</p>',10),'xxxxxxxxx…')
})

test('remote filter combines words, status, category and tag; facets count values',()=>{
 const posts=A.remoteRows([
  {id:1,title:'Rust 入門',html:'<p>Ownership</p>',status:'publish',categories:['Tech'],tags:['rust']},
  {id:2,title:'旅行',html:'<p>Taipei food</p>',status:'draft',categories:['Life'],tags:['food','tw']},
  {id:3,title:'Rust async',html:'<p>Tokio</p>',status:'draft',categories:['Tech'],tags:['rust']}
 ])
 assert.deepEqual(A.filterRemote(posts,{query:'rust'}).map(p=>p.id),[1,3])
 assert.deepEqual(A.filterRemote(posts,{query:'RUST tokio'}).map(p=>p.id),[3])
 assert.deepEqual(A.filterRemote(posts,{query:'taipei'}).map(p=>p.id),[2])
 assert.deepEqual(A.filterRemote(posts,{status:'draft',category:'Tech'}).map(p=>p.id),[3])
 assert.deepEqual(A.filterRemote(posts,{tag:'food'}).map(p=>p.id),[2])
 assert.deepEqual(A.filterRemote(posts,{query:'<p>'}).map(p=>p.id),[])
 const f=A.facets(posts)
 assert.deepEqual(f.status,[{value:'draft',count:2},{value:'publish',count:1}])
 assert.deepEqual(f.tags.find(x=>x.value==='rust'),{value:'rust',count:2})
})

test('line diff finds minimal edits, collapses context and falls back for huge input',()=>{
 const a=A.htmlLines('<p>one</p><p>two</p>\r\n<p>three</p><p>four</p><p>five</p><p>six</p><p>seven</p>')
 assert.deepEqual(a.slice(0,2),['<p>one</p>','<p>two</p>'])
 const b=a.slice();b[3]='<p>FOUR</p>';b.push('<p>eight</p>')
 const d=A.diffLines(a,b)
 assert.equal(d.added,2);assert.equal(d.removed,1);assert.equal(d.coarse,false)
 assert.deepEqual(d.ops.filter(o=>o.op!=='=').map(o=>o.op+o.text),['-<p>four</p>','+<p>FOUR</p>','+<p>eight</p>'])
 const h=A.hunks(d.ops,1)
 assert.equal(h[0].op,'…');assert.equal(h[0].count,2)
 assert.ok(h.some(o=>o.op==='-'))
 const big=A.diffLines(['a','x','b'],['a','y','b'],0)
 assert.equal(big.coarse,true);assert.deepEqual(big.ops.map(o=>o.op),['=','-','+','='])
 assert.equal(A.diffLines([],['n']).coarse,false)
})

test('compare is exact, mirrors reconcile, and flags whitespace-only differences',()=>{
 const local={title:'T',html:'<p>a</p>\n<p>b</p>'}
 assert.equal(A.compare(local,{title:'T',html:local.html}).exact,true)
 const ws=A.compare(local,{title:'T',html:'<p>a</p><p>b</p>'})
 assert.equal(ws.exact,false);assert.equal(ws.spacing,true)
 const t=A.compare(local,{title:'T2',html:local.html})
 assert.equal(t.title,false);assert.equal(t.exact,false)
 assert.equal(A.compare(null,{}),null)
})

test('link state honours site, pending and linked post',()=>{
 const site='https://example.org/blog/'
 assert.equal(A.linkState(null,site,1),'none')
 assert.equal(A.linkState({site:'https://example.org/blog',post:0,pending:true},site,1),'pending')
 assert.equal(A.linkState({site:'https://other.example/',post:0,pending:true},site,1),'elsewhere')
 assert.equal(A.linkState({site:'https://EXAMPLE.org/blog/',post:7,pending:false},site,7),'linked')
 assert.equal(A.linkState({site,post:7,pending:false},site,8),'other')
 assert.equal(A.linkState({site:'',post:0,pending:false},site,8),'none')
 assert.equal(A.canReconcile({site,post:0,pending:true},site,{id:'x'},{id:1}),true)
 assert.equal(A.canReconcile({site,post:0,pending:true},site,{id:'x'},null),false)
 assert.equal(A.canReconcile({site:'https://other.example',post:0,pending:true},site,{id:'x'},{id:1}),false)
 assert.equal(A.sameSite('nope','nope'),false)
})

test('error messages are bilingual and unknown codes fall back safely',()=>{
 for(const [k,v] of Object.entries(A.messages))assert.ok(v[0]&&v[1],k)
 assert.equal(A.errorText(en,'mismatch'),A.messages.mismatch[1])
 assert.equal(A.errorText(zh,new Error('network')),A.messages.network[0])
 assert.equal(A.errorText(en,'<b>secret path C:\\x</b>'),A.messages.unknown[1])
 assert.equal(A.statusLabel(en,'future'),'Scheduled')
 assert.equal(A.statusLabel(en,'odd'),'odd')
 assert.equal(A.when('',true),'')
 assert.ok(A.when('2026-01-02T03:04:05',true).includes('2026'))
})

// ---------------------------------------------------------------- jsdom render
const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','KeyboardEvent','MouseEvent','InputEvent','FocusEvent','localStorage']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')}
dom.window.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open')}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-article-center-test-'))
await build({
 stdin:{contents:`export {forDisplay,showWebImages,webImages} from './ArticleImages.jsx'
export {ArticleCenter} from './ArticleCenter.jsx'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'mock-tauri',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri',namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(cmd,args)=>globalThis.__invoke(cmd,args)',loader:'js'}))
 }}]
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const SITE='https://example.org/'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))

/** In-memory fake of the Rust commands with the contract's argument shapes. */
function backend(){
 const drafts=Array.from({length:45},(_,i)=>({id:uuid(i+1),title:i===0?'Pending post':'Draft '+(i+1),html:i===0?'<p>Hello</p>\n<p>World</p>':'<p>Body '+(i+1)+'</p>',revision:1,updated:1_700_000_000_000-i*1000}))
 const remote={[uuid(1)]:{site:SITE,post:0,pending:true}}
 const posts=[
  {id:11,slug:'pending-post',date:'2026-03-01T10:00:00',modified:'2026-03-01T10:00:00',categoryIds:[2],tagIds:[4],title:'Pending post',html:'<p>Hello</p>\n<p>World</p>',status:'publish',updated:'2026-03-01T10:00:00',categories:['News'],tags:['hello']},
  {id:12,slug:'other',date:'2026-03-02T10:00:00',modified:'2026-03-02T10:00:00',categoryIds:[3],tagIds:[],title:'Other',html:'<p>Different</p>',status:'draft',updated:'2026-03-02T10:00:00',categories:['Life'],tags:[]}
 ]
 const pages=[{...posts[0],title:'About page',slug:'about',html:'<p>Page body</p><img src="https://cdn.example.org/page.png">'}]
 const calls=[]
 const b={drafts,remote,calls,posts,pages,delay:{},
  async invoke(cmd,args){
   calls.push([cmd,args])
   if(b.delay[cmd])await sleep(b.delay[cmd](args))
   switch(cmd){
    case 'draft_index':{
     assert.deepEqual(Object.keys(args),['query','offset','limit'])
     const q=args.query.toLowerCase()
     const hits=drafts.filter(d=>!q||(d.title+d.html).toLowerCase().includes(q))
     return {total:hits.length,drafts:hits.slice(args.offset,args.offset+args.limit).map(({html,...d})=>d)}
    }
    case 'load_draft':{const d=drafts.find(x=>x.id===args.id);if(!d)throw 'missing';return {...d}}
    case 'remote':return remote[args.id]||{site:'',post:0,pending:false}
    case 'accounts':return [{id:'acc-1',name:'Blog',settings:{site:SITE,user:'u'}},{id:'acc-2',name:'Second',settings:{site:'https://two.example/',user:'u'}}]
    case 'sync_posts':assert.equal(args.full,true);return args.accountId==='acc-1'?posts:[]
    case 'center_list':{
     assert.deepEqual(Object.keys(args),['accountId','kind','offset','limit','cached'])
     const all=args.accountId==='acc-1'?(args.kind==='pages'?pages:posts):[]
     return {posts:all.slice(args.offset,args.offset+args.limit),more:args.offset+args.limit<all.length}
    }
    case 'center_update':{
     const p=(args.kind==='pages'?pages:posts).find(row=>row.id===args.id)
     assert.equal(args.confirm,true)
     assert.equal(args.modified,p.modified)
     return {...p,slug:args.changes.slug??p.slug,date:args.changes.date_gmt??p.date,categoryIds:args.changes.categories??p.categoryIds,
      tagIds:args.changes.tags??p.tagIds,modified:'2026-03-03T10:00:00'}
    }
    case 'site_import':{
     assert.deepEqual(args,{accountId:'acc-1',kind:'page',id:11})
     return {draft:{id:uuid(901),title:pages[0].title,html:pages[0].html,revision:1,updated:1}}
    }
    case 'open_site_post':{
     assert.deepEqual(Object.keys(args),['accountId','postId','preferred','reload'])
     const p=posts.find(x=>x.id===args.postId)
     const d={id:uuid(900),title:p.title,html:p.html,revision:1,updated:Date.now()}
     drafts.unshift(d);remote[d.id]={site:SITE,post:p.id,pending:false}
     return {draft:d}
    }
    case 'reconcile_post':{
     assert.deepEqual(Object.keys(args),['accountId','postId','id'])
     const d=drafts.find(x=>x.id===args.id),p=posts.find(x=>x.id===args.postId)
     if(!remote[d.id]?.pending)throw 'pending'
     if(d.title!==p.title||d.html!==p.html)throw 'mismatch'
     remote[d.id]={site:SITE,post:p.id,pending:false}
     return remote[d.id]
    }
   }
   throw Error('unexpected '+cmd)
  }}
 g.__invoke=b.invoke
 return b
}
async function mount(props={}){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host),opened=[],closed={n:0}
 await M.act(async()=>{r.render(M.React.createElement(M.ArticleCenter,{t:en,close:()=>closed.n++,open:d=>opened.push(d),current:null,...props}))})
 await settle()
 return {host,opened,closed,unmount:()=>M.act(()=>r.unmount()).then(()=>host.remove())}
}
const settle=async(ms=20)=>{for(let i=0;i<3;i++)await M.act(()=>sleep(ms))}
const $=(host,s)=>host.querySelector(s)
const $$=(host,s)=>[...host.querySelectorAll(s)]
const button=(host,label)=>$$(host,'button').find(b=>b.textContent.includes(label))
const click=async el=>{assert.ok(el,'element exists');await M.act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))});await settle()}
async function type(el,value){
 const set=Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set
 await M.act(async()=>{set.call(el,value);el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))})
}
async function choose(el,value){
 const set=Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype,'value').set
 await M.act(async()=>{set.call(el,value);el.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});await settle()
}
const localList=host=>$(host,'ul[aria-label="Local drafts"]')
const siteList=host=>$(host,'ul[aria-label="Site posts"]')

test('opens without any network call and pages through local search',async()=>{
 const b=backend()
 const v=await mount()
 assert.equal(b.calls.some(([c])=>c==='center_list'||c==='sync_posts'),false,'sync only on explicit request')
 assert.ok(v.host.textContent.includes('Not synced'))
 await click($(v.host,'.ac-local'))
 assert.equal($$(localList(v.host),'li').length,12)
 await click($(v.host,'[aria-label="Next page"]'))
 assert.equal($$(localList(v.host),'li').length,12)
 assert.deepEqual(b.calls.filter(([c])=>c==='draft_index').map(([,a])=>a.offset),[0,12])
 await click($(localList(v.host),'button'))
 assert.equal($(v.host,'.ac-preview'),null)
 await click(button(v.host,'Preview'))
 assert.ok($(v.host,'.ac-preview'))
 await click($(v.host,'.ac-detail .ac-x'))
 assert.equal($(v.host,'[aria-current=page]').textContent,'2')
 await type($(v.host,'input[aria-label="Search all drafts"]'),'Draft 4')
 await settle(120);await settle(120)
 assert.deepEqual($$(localList(v.host),'b').map(x=>x.textContent).sort(),['Draft 4','Draft 40','Draft 41','Draft 42','Draft 43','Draft 44','Draft 45'])
 await v.unmount()
})

test('ignores out-of-order search responses',async()=>{
 const b=backend()
 b.delay.draft_index=a=>a.query==='Draft 2'?600:0
 const v=await mount()
 await click($(v.host,'.ac-local'))
 const input=$(v.host,'input[aria-label="Search all drafts"]')
 await type(input,'Draft 2');await M.act(()=>sleep(300))
 await type(input,'Pending');await M.act(()=>sleep(350))
 assert.deepEqual($$(localList(v.host),'b').map(x=>x.textContent),['Pending post'],'newer response shown first')
 await M.act(()=>sleep(500));await settle()
 assert.deepEqual($$(localList(v.host),'b').map(x=>x.textContent),['Pending post'])
 await v.unmount()
})

test('explicit sync, filters, diff, import and reconcile with confirmation',async()=>{
 const b=backend()
 const v=await mount()
 await click(button(v.host,'Sync'))
 assert.deepEqual(b.calls.find(([c])=>c==='center_list')[1],{accountId:'acc-1',kind:'posts',offset:0,limit:20,cached:false})
 assert.equal($$(siteList(v.host),'li').length,2)
 assert.ok(v.host.textContent.includes('Last sync'))
 // Filters
 await choose($(v.host,'select[aria-label="Status"]'),'draft')
 assert.deepEqual($$(siteList(v.host),'b').map(x=>x.textContent),['Other'])
 await choose($(v.host,'select[aria-label="Status"]'),'')
 await type($(v.host,'input[aria-label="Filter site posts"]'),'hello');await settle()
 assert.deepEqual($$(siteList(v.host),'b').map(x=>x.textContent),['Pending post'])
 // Select pending local draft and different remote post -> diff, reconcile offered
 await type($(v.host,'input[aria-label="Filter site posts"]'),'');await settle()
 await click($(v.host,'.ac-local'))
 await click($$(localList(v.host),'button').find(x=>x.textContent.includes('Pending post')))
 await click(button(v.host,'Preview'))
 assert.ok(v.host.textContent.includes('unknown outcome'))
 await click($(v.host,'.ac-detail .ac-x'))
 await click(button(v.host,'Blog'))
 await click($$(siteList(v.host),'button').find(x=>x.textContent.includes('Other')))
 assert.equal($(v.host,'.ac-diff'),null)
 await click(button(v.host,'Preview'))
 assert.ok($(v.host,'.ac-preview').textContent.includes('Different'))
 await click(button(v.host,'Compare versions'))
 assert.ok(v.host.textContent.includes('Titles differ'))
 assert.equal($$(v.host,'.ac-ops li.add').some(li=>li.textContent==='<p>Different</p>'),true,'diff is shown as text')
 assert.equal($(v.host,'.ac-ops p'),null,'remote HTML is never rendered as markup')
 // Reconcile requires two clicks; backend refuses a mismatch
 await click(button(v.host,'Link pending publish'))
 assert.equal(b.calls.some(([c])=>c==='reconcile_post'),false)
 await click(button(v.host,'Really link?'))
 assert.ok(v.host.textContent.includes('differs from the site post'))
 await click($(v.host,'.ac-detail .ac-x'))
 // Exact remote post -> identical, reconcile links
 await click($$(siteList(v.host),'button').find(x=>x.textContent.includes('Pending post')))
 await click(button(v.host,'Preview'))
 await click(button(v.host,'Compare versions'))
 assert.ok(v.host.textContent.includes('Title and content are identical'))
 await click(button(v.host,'Link pending publish'))
 await click(button(v.host,'Really link?'))
 assert.deepEqual(b.calls.filter(([c])=>c==='reconcile_post').at(-1)[1],{accountId:'acc-1',postId:11,id:uuid(1)})
 assert.ok(v.host.textContent.includes('Draft linked to the site post'))
 assert.ok(v.host.textContent.includes('This draft is linked to this site post'))
 assert.equal(button(v.host,'Link pending publish'),undefined)
 // Open local draft passes the full Draft to the parent
 await click(button(v.host,'Open draft'))
 assert.equal(v.opened.at(-1).id,uuid(1));assert.equal(v.opened.at(-1).html,'<p>Hello</p>\n<p>World</p>')
 await click($(v.host,'.ac-detail .ac-x'))
 // Import creates a fresh draft and hands it to the parent
 await click(button(v.host,'Open and edit'))
 assert.deepEqual(b.calls.find(([c])=>c==='open_site_post')[1],{accountId:'acc-1',postId:11,preferred:null,reload:null})
 assert.equal(v.opened.at(-1).id,uuid(900))
 assert.equal(b.calls.some(([c])=>c==='save'),false,'no other writes')
 await v.unmount()
})

test('remembers the account, reuses the session cache and marks the current draft',async()=>{
 let b=backend()
 let v=await mount()
 await click(button(v.host,'Second'))
 assert.equal(localStorage.getItem('articleCenterAccount'),'acc-2')
 await click(button(v.host,'Sync'))
 assert.ok(v.host.textContent.includes('No readable posts'))
 await click(button(v.host,'Blog'))
 await click(button(v.host,'Sync'))
 await v.unmount()
 b=backend()
 v=await mount({current:{id:uuid(2)}})
 assert.equal($(v.host,'[data-account][aria-pressed=true]').dataset.account,'acc-1')
 assert.equal($$(siteList(v.host),'li').length,2,'cached posts are shown after reopening')
 assert.equal(b.calls.some(([c])=>c==='center_list'||c==='sync_posts'),false)
 await click($(v.host,'.ac-local'))
 assert.ok($$(localList(v.host),'button').find(x=>x.textContent.includes('Draft 2'))?.textContent.includes('Open'))
 await click(button(v.host,'Preview'))
 assert.ok(button(v.host,'Already open')?.disabled)
 await v.unmount()
})

test('full sync requires confirmation and clears it when switching accounts',async()=>{
 const b=backend()
 localStorage.setItem('articleCenterAccount','acc-1')
 const fullCalls=[]
 g.__invoke=(cmd,args)=>{
  if(cmd==='sync_posts'&&args.full){fullCalls.push(args);return Promise.resolve([])}
  return b.invoke(cmd,args)
 }
 const v=await mount()
 await click($(v.host,'[aria-label="Sync options"]'))
 await M.act(async()=>$(v.host,'.ac-sync input').click())
 await click($(v.host,'.ac-sync button'))
 assert.equal(fullCalls.length,0)
 assert.ok(button(v.host,'Confirm full sync'))
 await click(button(v.host,'Second'))
 assert.equal(button(v.host,'Confirm full sync'),undefined)
 assert.equal(fullCalls.length,0)
 await click($(v.host,'[aria-label="Sync options"]'))
 await M.act(async()=>$(v.host,'.ac-sync input').click())
 await click($(v.host,'.ac-sync button'))
 await click(button(v.host,'Confirm full sync'))
 assert.deepEqual(fullCalls,[{accountId:'acc-2',details:true,full:true}])
 await v.unmount()
})

test('reports backend errors in both languages without leaking raw text',async()=>{
 const b=backend()
 g.__invoke=async(cmd,args)=>{if(cmd==='center_list')throw 'auth';if(cmd==='draft_index')throw 'C:\\Users\\secret\\db locked';return b.invoke(cmd,args)}
 const v=await mount({t:zh})
 await click($(v.host,'.ac-local'))
 assert.ok(v.host.textContent.includes(A.messages.unknown[0]))
 await click(button(v.host,'Blog'))
 assert.equal(v.host.textContent.includes('secret'),false)
 await click(button(v.host,'同步'))
 assert.ok(v.host.textContent.includes(A.messages.auth[0]))
 await click($(v.host,'.ac-x'))
 assert.equal(v.closed.n,1)
 await v.unmount()
})

test('unrelated current draft does not warn or compare, context actions use the selected post',async()=>{
 localStorage.setItem('articleCenterAccount','acc-1')
 const b=backend()
 b.remote[uuid(2)]={site:SITE,post:11,pending:false}
 let copied,browsed
 g.__invoke=async(cmd,args)=>{
  if(cmd==='save'){copied=args.draft;return {...copied,id:uuid(99),revision:1}}
  if(cmd==='browse_site_post'){browsed=args;return}
  return b.invoke(cmd,args)
 }
 const v=await mount({current:b.drafts[1]})
 await click(button(v.host,'Sync'))
 const row=button(siteList(v.host),'Other')
 await click(row)
 assert.equal($(v.host,'.ac-link'),null)
 assert.equal($(v.host,'.ac-diff'),null)
 assert.equal($(v.host,'.ac-preview'),null)
 const menu=async()=>{await M.act(async()=>{row.dispatchEvent(new dom.window.MouseEvent('contextmenu',{bubbles:true,cancelable:true}))});await settle()}
 await menu()
 const first=$(v.host,'.ac-menu button')
 assert.equal(first.textContent,'Preview')
 await click(first)
 assert.equal($(v.host,'.ac-preview').textContent,'Different')
 await click($(v.host,'.ac-detail .ac-x'))
 await menu()
 await click(button($(v.host,'.ac-menu'),'Open in browser'))
 assert.deepEqual(browsed,{accountId:'acc-1',postId:12})
 await menu()
 await click(button($(v.host,'.ac-menu'),'Copy as new post'))
 assert.deepEqual(copied,{id:'',revision:0,updated:0,title:'Other',html:'<p>Different</p>'})
 assert.equal(v.opened.at(-1).id,uuid(99))
 await v.unmount()
})

test('double click uses linked draft, compares fresh content and reloads only by choice',async()=>{
 localStorage.setItem('articleCenterAccount','acc-1')
 const b=backend(),requests=[]
 const local=b.drafts[2]
 g.__invoke=async(cmd,args)=>{
  if(cmd!=='open_site_post')return b.invoke(cmd,args)
  requests.push(args)
  if(args.reload)return {draft:{...local,html:'site version',revision:2}}
  return {choice:true,draft:local,siteTitle:'Live title',siteHtml:'site version',base:'before',expect:'after',changed:true}
 }
 const v=await mount()
 await click(button(v.host,'Sync'))
 const row=button(siteList(v.host),'Other')
 await click(row)
 await M.act(async()=>{row.dispatchEvent(new dom.window.MouseEvent('dblclick',{bubbles:true}))})
 await settle()
 assert.equal(v.opened.length,0)
 assert.equal(requests[0].postId,12)
 await click(button(v.host,'Compare versions'))
 assert.equal($(v.host,'.ac-ops .del').textContent,local.title)
 assert.equal($(v.host,'.ac-ops .add').textContent,'Live title')
 await click(button(v.host,'Load site version'))
 assert.deepEqual(requests[1].reload,{id:local.id,revision:1,base:'before',expect:'after'})
 assert.equal(v.opened.at(-1).html,'site version')
 await v.unmount()
})

test('recent count is per account, persists and only fetches on Sync',async()=>{
 const b=backend()
 localStorage.setItem('articleCenterAccount','acc-1')
 localStorage.setItem('writer.articleCenter.counts','bad json')
 let v=await mount()
 const count=()=>$(v.host,'select[aria-label="Post count"]')
 const switchTo=id=>click($$(v.host,'[data-account]').find(el=>el.dataset.account===id))
 const requests=()=>b.calls.filter(([cmd])=>cmd==='center_list').map(([,args])=>args)
 assert.equal(count().value,'20')
 assert.deepEqual(Array.from(count().options,o=>Number(o.value)),[20,50,100,200])
 await choose(count(),'50')
 await switchTo('acc-2')
 assert.equal(count().value,'20')
 await choose(count(),'200')
 assert.deepEqual(requests(),[])
 await click(button(v.host,'Sync'))
 await switchTo('acc-1')
 assert.equal(count().value,'50')
 await click(button(v.host,'Sync'))
 assert.deepEqual(requests(),[{accountId:'acc-2',kind:'posts',offset:0,limit:200,cached:false},{accountId:'acc-1',kind:'posts',offset:0,limit:50,cached:false}])
 await v.unmount()
 v=await mount()
 assert.equal(count().value,'50')
 await v.unmount()
 localStorage.removeItem('writer.articleCenter.counts')
})

test('sync diagnostics separate post failures from missing labels and thumbnails',async()=>{
 const b=backend()
 g.__invoke=async(cmd,args)=>cmd==='center_list'?{...(await b.invoke(cmd,args)),warnings:[['categories',404],['media',500]]}:b.invoke(cmd,args)
 localStorage.setItem('articleCenterAccount','acc-1')
 const v=await mount()
 await click(button(v.host,'Sync'))
 assert.equal($$(siteList(v.host),'li').length,2)
 assert.match(v.host.textContent,/categories .*404.*thumbnails .*500/)
 g.__invoke=async(cmd,args)=>{if(cmd==='center_list')throw 'posts:2:429';return b.invoke(cmd,args)}
 await click(button(v.host,'Sync'))
 assert.match(v.host.textContent,/page 2 .*HTTP 429.*Too many/)
 assert.equal($$(siteList(v.host),'li').length,2)
 assert.match(A.errorText(zh,'posts:1:404'),/找不到文章 API/)
 assert.equal(A.errorText(en,'posts:1:404 private'),A.messages.unknown[1])
 await v.unmount()
})

test('displaying a redirected WebP never changes the source model',()=>{
 const src='https://example.org/cover.png',url='data:image/webp;base64,AAAA'
 const html='<figure><img src="'+src+'"></figure><img src="attachments/abc.png">'
 assert.deepEqual(M.webImages(html),[src])
 const images=new Map([[src,url]])
 assert.equal(M.forDisplay(html,images),html.replace(src,url))
 const image=document.createElement('img'),raw=document.createElement('div')
 const nodes=[{type:{name:'image'},attrs:{src}},{type:{name:'olwRaw'},attrs:{source:html}}]
 const editor={state:{doc:{descendants:fn=>nodes.forEach(fn)}},view:{nodeDOM:i=>[image,raw][i]}}
 M.showWebImages(editor,images)
 assert.equal(image.src,url)
 assert.equal(raw.querySelector('img').src,url)
 assert.equal(nodes[0].attrs.src,src)
 assert.equal(nodes[1].attrs.source,html)
})

test('loads additional results and filters by inclusive UTC publication date',async()=>{
 const b=backend()
 localStorage.setItem('articleCenterAccount','acc-1')
 b.posts.push(...Array.from({length:20},(_,i)=>({...b.posts[0],id:20+i,title:'More '+i,date:'2026-04-03T01:00:00'})))
 const v=await mount()
 try{
  await click(button(v.host,'Sync'))
  assert.equal($$(siteList(v.host),'li').length,20)
  assert.equal($(v.host,'[aria-label="Next page"]'),null)
  const scroller=$(v.host,'.ac-table')
  scroller.scrollTop=120
  await click(button(v.host,'Load more'))
  assert.equal(scroller.scrollTop,120)
  assert.equal($$(siteList(v.host),'li').length,b.posts.length)
  assert.deepEqual(b.calls.filter(([c])=>c==='center_list').map(([,a])=>a.offset),[0,20])
  assert.equal(button(v.host,'Load more'),undefined)
  await type($(v.host,'[aria-label="Published from"]'),'2026-04-03')
  await type($(v.host,'[aria-label="Published through"]'),'2026-04-03')
  await settle()
  assert.equal($(siteList(v.host),'b').textContent,'More 0')
  assert.match(v.host.textContent,/20 of /)
 }finally{await v.unmount()}
})

test('reads and copies cached pages without live calls and asks before downloading images',async()=>{
 const b=backend(),downloads=[]
 localStorage.setItem('articleCenterAccount','acc-1')
 g.__invoke=(cmd,args)=>cmd==='save'?Promise.resolve({...args.draft,id:uuid(99),revision:1}):b.invoke(cmd,args)
 const Preview=({html,images})=>M.React.createElement('div',null,M.forDisplay(html,images))
 const imageUri='data:image/png;base64,AAAA'
 const previous=g.__invoke
 g.__invoke=(cmd,args)=>{
  if(cmd!=='article_image_cached')return previous(cmd,args)
  b.calls.push([cmd,args])
  assert.equal(args.ask.mode,'offline')
  assert.equal(args.ask.consent,false)
  return Promise.resolve({src:imageUri,cached:true})
 }
 const v=await mount({Preview,downloadImages:async(...args)=>{downloads.push(args);return {saved:1,failed:1}}})
 try{
  await choose($(v.host,'[aria-label="Site content type"]'),'pages')
  await click(button(v.host,'Offline cache'))
  const list=$(v.host,'[aria-label="Site pages"]')
  await click(button(list,'About page'))
  assert.ok(button(v.host,'Open and edit').disabled)
  await click(button(v.host,'Preview'))
  assert.match($(v.host,'.ac-preview').textContent,/Page body/)
  assert.ok($(v.host,'.ac-preview').textContent.includes(imageUri))
  assert.equal(button(v.host,'Load web images'),undefined)
  assert.deepEqual(b.calls.filter(([c])=>c==='center_list'),[['center_list',{accountId:'acc-1',kind:'pages',offset:0,limit:20,cached:true}]])
  assert.ok(!b.calls.some(([c])=>['article_sources','article_image','open_site_post','site_import'].includes(c)))
  await click(button(v.host,'Download images for offline use'))
  assert.deepEqual(downloads,[])
  assert.match(v.host.textContent,/external sites/)
  await click(button(v.host,'Allow connections and download'))
  assert.deepEqual(downloads,[[b.pages[0].html,'acc-1',{thirdParty:true}]])
  assert.match(v.host.textContent,/Saved 1; 1 failed/)
  await click($(v.host,'.ac-detail .ac-x'))
  await click(button(list,'About page'))
  await click(button(v.host,'Copy as new post'))
  assert.equal(v.opened.at(-1).html,b.pages[0].html)
  await click(button(v.host,'Offline cache'))
  await click(button(v.host,'Sync'))
  await click(button(list,'About page'))
  await click(button(v.host,'Open and edit'))
  assert.equal(v.opened.at(-1).id,uuid(901))
  assert.ok(!b.calls.some(([c])=>c==='open_site_post'))
 }finally{await v.unmount()}
})

test('quick edit writes only changed fields after confirmation and scopes shared IDs by kind',async()=>{
 const b=backend()
 localStorage.setItem('articleCenterAccount','acc-1')
 const v=await mount()
 try{
  await choose($(v.host,'[aria-label="Site content type"]'),'pages')
  await click(button(v.host,'Sync'))
  const row=button($(v.host,'[aria-label="Site pages"]'),'About page')
  await M.act(async()=>row.dispatchEvent(new dom.window.MouseEvent('contextmenu',{bubbles:true,cancelable:true})))
  assert.equal($(v.host,'.ac-menu button').textContent,'Preview')
  await click(button(v.host,'Quick edit'))
  await type($$(v.host,'.ac-quick label').find(label=>label.textContent==='Slug').querySelector('input'),'about-us')
  await M.act(async()=>$(v.host,'.ac-quick form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true})))
  assert.ok(!b.calls.some(([c])=>c==='center_update'))
  await click(button(v.host,'Confirm WordPress update'))
  assert.deepEqual(b.calls.filter(([c])=>c==='center_update'),[['center_update',{
   accountId:'acc-1',kind:'pages',id:11,modified:b.pages[0].modified,changes:{slug:'about-us'},confirm:true
  }]])
  assert.match(v.host.textContent,/Updated in WordPress/)
 }finally{await v.unmount()}
})

test('quick edit validates UTC dates and term IDs while distinguishing clears from omitted changes',()=>{
 assert.equal(A.linkState({site:SITE,kind:'page',post:11},SITE,11),'none')
 assert.equal(A.canReconcile({site:SITE,kind:'page',pending:true},SITE,{id:uuid(1)},{id:11}),false)
 const [row]=A.remoteRows([{id:11,slug:'before',date:'2026-03-02T03:04:00',categoryIds:[2],tagIds:[4]}])
 const original=A.editValues(row)
 assert.deepEqual(A.quickChanges(row,{...original,date:'2026-03-02T03:04'}),{})
 assert.deepEqual(A.quickChanges(row,{...original,date:'2026-03-03T03:04',categories:'5, 5, 7',tags:''}),
  {date_gmt:'2026-03-03T03:04:00',categories:[5,7],tags:[]})
 assert.throws(()=>A.quickChanges(row,{...original,slug:'bad/slug'}),e=>e==='slug')
 assert.throws(()=>A.quickChanges(row,{...original,date:'2026-02-30T03:04'}),e=>e==='date')
 assert.throws(()=>A.quickChanges(row,{...original,tags:'one'}),e=>e==='terms')
 assert.throws(()=>A.quickChanges(row,{...original,categories:''}),e=>e==='empty_categories')
})

test('extended quick edit keeps absent metadata untouched and supports explicit clearing',()=>{
 const [row]=A.remoteRows([{id:12,title:'Before',excerpt:'Previous excerpt',featuredMedia:21,previousStatus:'publish'}])
 const values=A.editValues(row)
 assert.equal(row.previousStatus,'publish')
 assert.deepEqual(A.quickChanges(row,values),{})
 assert.deepEqual(A.quickChanges(row,{...values,title:'After',excerpt:'',featuredMedia:'0'}),{title:'After',excerpt:'',featured_media:0})
 assert.throws(()=>A.quickChanges(row,{...values,featuredMedia:'4.2'}),e=>e==='featured_media')
 assert.deepEqual(A.quickChanges({...row,excerpt:undefined,featuredMedia:undefined},A.editValues({...row,excerpt:undefined,featuredMedia:undefined})),{})
})

test('server search pages with its submitted query and only writes after Trash or restore confirmation',async()=>{
 const b=backend()
 localStorage.setItem('articleCenterAccount','acc-1')
 g.__invoke=async(cmd,args)=>{
  if(cmd==='center_search'){
   b.calls.push([cmd,args])
   const rows=b.posts.filter(row=>(args.field==='trash')===(row.status==='trash'))
   return {posts:rows.slice(args.offset,args.offset+1),more:rows.length>args.offset+1}
  }
  if(cmd==='center_trash'){
   b.calls.push([cmd,args])
   const p=b.posts.find(row=>row.id===args.id)
   assert.equal(args.modified,p.modified)
   assert.equal(args.confirm,true)
   p.previousStatus=args.restore?null:p.status
   p.status=args.restore?'draft':'trash'
   p.modified=args.restore?'2026-03-04T10:00:00':'2026-03-03T10:00:00'
   return p
  }
  return b.invoke(cmd,args)
 }
 const v=await mount()
 const field=$(v.host,'[aria-label="WordPress search field"]'),query=$(v.host,'[aria-label="WordPress search query"]')
 const submit=async()=>{
  await M.act(async()=>$(v.host,'.ac-server-search').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true})))
  await settle()
 }
 try{
  assert.equal(b.calls.some(([cmd])=>cmd==='center_search'),false)
  await choose(field,'title')
  await type(query,'pending')
  await submit()
  await type(query,'another query')
  await click(button(v.host,'Load more'))
  assert.deepEqual(b.calls.filter(([cmd])=>cmd==='center_search').map(([,args])=>args),[
   {accountId:'acc-1',kind:'posts',field:'title',query:'pending',offset:0,limit:20},
   {accountId:'acc-1',kind:'posts',field:'title',query:'pending',offset:1,limit:20}
  ])
  await click(button(siteList(v.host),'Pending post'))
  await click(button(v.host,'Move to Trash'))
  assert.equal(b.calls.some(([cmd])=>cmd==='center_trash'),false)
  await click(button(v.host,'Confirm move to Trash'))
  assert.match(v.host.textContent,/Moved to WordPress Trash/)
  await choose(field,'trash')
  await submit()
  await click(button(siteList(v.host),'Pending post'))
  assert.equal(button(v.host,'Open and edit').disabled,true)
  assert.match(button(siteList(v.host),'Pending post').innerHTML,/Previous status/)
  await click(button(v.host,'Restore as draft'))
  assert.equal(b.calls.filter(([cmd])=>cmd==='center_trash').length,1)
  await click(button(v.host,'Confirm restore as draft'))
  assert.equal(b.posts[0].status,'draft')
  assert.deepEqual(b.calls.filter(([cmd])=>cmd==='center_trash').map(([,args])=>args),[
   {accountId:'acc-1',kind:'posts',id:11,modified:'2026-03-01T10:00:00',restore:false,confirm:true},
   {accountId:'acc-1',kind:'posts',id:11,modified:'2026-03-03T10:00:00',restore:true,confirm:true}
  ])
 }finally{await v.unmount()}
})

test('column choices persist, headings sort results and image batches require consent',async()=>{
 const b=backend(),downloads=[]
 localStorage.setItem('articleCenterAccount','acc-1')
 localStorage.removeItem(A.COLUMN_PREFS)
 const v=await mount({downloadImages:async(...args)=>{downloads.push(args);return {saved:1,failed:0}}})
 try{
  await click(button(v.host,'Sync'))
  const title=$$(v.host,'.ac-head button').find(el=>el.getAttribute('aria-label').startsWith('Sort by Post title'))
  await click(title)
  await click(title)
  assert.match($(siteList(v.host),'li').textContent,/Pending post/)
  const slug=$$(v.host,'.ac-columns label').find(el=>el.textContent==='Slug')
  await click(slug.querySelector('input'))
  assert.equal(JSON.parse(localStorage.getItem(A.COLUMN_PREFS)).slug.visible,true)
  assert.ok($$(v.host,'.ac-head button').some(el=>el.textContent==='Slug'))
  await click(button(v.host,'Download image batch'))
  assert.equal(downloads.length,0)
  await click(button(v.host,'Allow connections and download'))
  assert.deepEqual(downloads.map(([,accountId,options])=>[accountId,options.thirdParty]),[['acc-1',true],['acc-1',true]])
  assert.match(v.host.textContent,/Cached 2 images/)
  assert.ok(b.calls.some(([cmd])=>cmd==='center_list'))
 }finally{localStorage.removeItem(A.COLUMN_PREFS);await v.unmount()}
})
