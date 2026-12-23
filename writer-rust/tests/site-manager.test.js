// Site Manager (#09): pure helpers and SiteManager rendering in jsdom with a mocked Tauri
// `invoke` (no network, no Tauri, no real site).
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import * as S from '../site-manager.js'

const en=(_,e)=>e
const zh=z=>z

// ---------------------------------------------------------------- pure helpers
test('site-manager: item args normalise status, search and page',()=>{
 assert.deepEqual(S.itemArgs('a','page',{status:'future',search:'  x\u0001  y ',page:'3'}),{accountId:'a',kind:'page',status:'future',search:'x y',page:3})
 assert.deepEqual(S.itemArgs('a','post',{status:'trash',page:-1}),{accountId:'a',kind:'post',status:'any',search:'',page:1})
 assert.equal(S.itemArgs('a','post',{search:'x'.repeat(500)}).search.length,S.MAX_SEARCH)
 assert.equal(S.itemArgs('a','post',{page:5000}).page,1000)
})

test('site-manager: supported current items link on import',()=>{
 assert.equal(S.linksOnImport('post'),true)
 assert.equal(S.linksOnImport('post',7),false)
 assert.equal(S.linksOnImport('page'),true)
 assert.equal(S.linksOnImport('book'),true)
 assert.equal(S.linksOnImport('book',undefined,false),false)
})

test('site-manager: dates convert local input to UTC and validate schedules',()=>{
 const utc=S.toUtc('2030-05-06T07:08')
 assert.match(utc,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/)
 const local=new Date(2030,4,6,7,8,0)
 assert.equal(new Date(utc+'Z').getTime(),local.getTime())
 for(const bad of ['','2030-02-30T10:00','tomorrow','2030-05-06 07:08'])assert.equal(S.toUtc(bad),'',bad)
 const now=Date.UTC(2026,0,1)
 assert.equal(S.statusProblem('future','2025-12-31T00:00:00',now),'date')
 assert.equal(S.statusProblem('future','',now),'date')
 assert.equal(S.statusProblem('future','2026-01-02T00:00:00',now),'')
 assert.equal(S.statusProblem('trash','',now),'options')
 assert.equal(S.statusProblem('private','',now),'')
 assert.equal(S.when('',true),'')
 assert.ok(S.when('2026-01-02T03:04:05',true).includes('2026'))
})

test('site-manager: ACF changes only include edited, existing fields',()=>{
 const original={price:'10',count:3,tags:[1,2],flag:false,note:null}
 const text=Object.fromEntries(Object.entries(original).map(([k,v])=>[k,S.acfText(v)]))
 assert.deepEqual(S.acfChanges(original,text),{fields:{},error:''})
 assert.deepEqual(S.acfChanges(original,{...text,price:'12',count:'4',tags:'[3]',extra:'x'}),{fields:{price:'12',count:4,tags:[3]},error:''})
 assert.deepEqual(S.acfChanges(original,{...text,count:'four'}),{fields:{},error:'count'})
 assert.deepEqual(S.acfChanges(null,{a:'1'}),{fields:{},error:''})
})

test('site-manager: term payloads, validation and tree',()=>{
 assert.deepEqual(S.termPayload({name:' 新 ',slug:'',description:'',parent:0},true),{name:'新'})
 assert.deepEqual(S.termPayload({id:4,name:'A',slug:'',description:'',parent:0},true),{id:4,name:'A',description:'',parent:0})
 assert.deepEqual(S.termPayload({id:4,name:'A',parent:2},false),{id:4,name:'A',description:''})
 assert.equal(S.termProblem(S.termPayload({name:''},false)),'term')
 assert.equal(S.termProblem({name:'a',slug:'a/b'}),'term')
 assert.equal(S.termProblem({id:3,parent:3}),'term')
 assert.equal(S.termProblem({name:'ok'}),'')
 const terms=[{id:1,name:'A',parent:0},{id:2,name:'B',parent:1},{id:3,name:'C',parent:2},{id:4,name:'Orphan',parent:99},{id:5,name:'X',parent:6},{id:6,name:'Y',parent:5}]
 const tree=S.termTree(terms)
 assert.deepEqual(tree.map(t=>[t.id,t.depth]),[[1,0],[2,1],[3,2],[4,0],[5,0],[6,1]])
 assert.deepEqual([...S.descendants(terms,1)].sort(),[2,3])
})

test('site-manager: error and confirmation texts are bilingual',()=>{
 assert.match(S.errorText(en,'unconfirmed'),/may or may not/)
 assert.match(S.errorText(zh,'conflict'),/未寫入/)
 assert.equal(S.errorText(en,new Error('???')),S.errorText(en,'unknown'))
 assert.match(S.confirmText(en,'term-delete',{name:'News'}),/Permanently delete the term “News”/)
 assert.match(S.confirmText(zh,'status',{name:'關於',status:'private'}),/私人/)
 assert.match(S.confirmText(en,'acf',{name:'',count:2,keys:'a, b'}),/\(untitled\)/)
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
const out=mkdtempSync(join(tmpdir(),'olw-site-manager-test-'))
await build({
 stdin:{contents:`export {SiteManager} from './SiteManager.jsx'
export {Merge} from './Merge.jsx'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'mock-tauri',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri',namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(cmd,args)=>globalThis.__siteInvoke(cmd,args)',loader:'js'}))
 }}]
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const ACC='00000000-0000-4000-8000-000000000001'
/** In-memory fake of the site_* commands with the contract's argument shapes. */
function backend(){
 const calls=[]
 const page={id:5,title:'關於我們',html:'<p>new</p>\n<p>same</p>',status:'draft',modified:'2026-03-01T00:00:00',date:'2026-03-01T00:00:00',link:null,terms:{},acf:{subtitle:'hi',rank:3}}
 const terms=[{id:3,name:'News',slug:'news',parent:0,count:2},{id:4,name:'Local',slug:'local',parent:3,count:1}]
 const b={calls,page,terms,
  async invoke(cmd,args){
   calls.push([cmd,args])
   switch(cmd){
    case 'accounts':return [{id:ACC,name:'Blog',settings:{site:'https://blog.example/'}}]
    case 'site_types':return {site:'https://blog.example/',types:[{slug:'post',name:'Posts',linkable:true},{slug:'page',name:'Pages',linkable:true}],taxonomies:[{slug:'category',name:'Categories',hierarchical:true}]}
    case 'site_items':return {items:[{id:5,title:page.title,status:page.status,modified:page.modified}],page:1,pages:1}
    case 'site_item':return structuredClone(page)
    case 'site_revisions':return {revisions:[{id:9,date:'2026-02-01T00:00:00',title:'舊標題',html:'<p>old</p>\n<p>same</p>'}]}
    case 'site_import':return {draft:{id:'d-1',title:page.title,html:page.html,revision:1,updated:1},linked:!args.revision}
    case 'site_status':page.status=args.status;page.modified='2026-03-02T00:00:00';return {id:5,status:args.status}
    case 'site_acf':Object.assign(page.acf,args.fields);return {id:5,acf:page.acf}
    case 'site_terms':return {terms:structuredClone(terms),hierarchical:true,page:1,pages:1}
    case 'site_term_delete':return {id:args.id,deleted:true}
    case 'site_term_save':return {id:7,name:args.term.name}
    default:throw new Error('unexpected '+cmd)
   }
  }}
 g.__siteInvoke=b.invoke
 return b
}
const flush=()=>M.act(async()=>{for(let i=0;i<5;i++)await new Promise(r=>setTimeout(r,0))})
async function mount(props={}){
 const box=document.createElement('div');document.body.append(box)
 const r=M.createRoot(box)
 await M.act(async()=>r.render(M.React.createElement(M.SiteManager,{t:en,close:()=>{},open:()=>{},...props})))
 await flush()
 return {box,unmount:()=>M.act(()=>r.unmount())}
}
const button=(box,text)=>[...box.querySelectorAll('button')].find(b=>b.textContent.includes(text))
async function click(el){assert.ok(el,'element exists');await M.act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))});await flush()}
async function change(el,value){
 const proto=el.tagName==='SELECT'?dom.window.HTMLSelectElement.prototype:el.tagName==='TEXTAREA'?dom.window.HTMLTextAreaElement.prototype:dom.window.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value)
 await M.act(async()=>{el.dispatchEvent(new dom.window.Event('change',{bubbles:true}));el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))})
}
const select=(box,label)=>box.querySelector(`select[aria-label="${label}"]`)
const sent=(b,cmd)=>b.calls.filter(c=>c[0]===cmd).map(c=>c[1])

async function openPage(b,props){
 const m=await mount(props)
 assert.deepEqual(b.calls.map(c=>c[0]),['accounts'],'no site access before an explicit connect')
 await click(button(m.box,'Connect'))
 await change(select(m.box,'Content type'),'page')
 await click(button(m.box,'List'))
 await click(m.box.querySelector('.sm-list button'))
 return m
}

test('site-manager ui: page import opens a linked new draft',async()=>{
 const b=backend(),opened=[]
 const {box,unmount}=await openPage(b,{open:d=>opened.push(d)})
 assert.deepEqual(sent(b,'site_items')[0],{accountId:ACC,kind:'page',status:'any',search:'',page:1})
 await click(button(box,'Import as new draft (linked)'))
 assert.deepEqual(sent(b,'site_import'),[{accountId:ACC,kind:'page',id:5}])
 assert.equal(opened.length,1)
 assert.equal(opened[0].id,'d-1')
 assert.match(box.textContent,/new linked draft/)
 assert.equal(sent(b,'site_status').length+sent(b,'site_acf').length,0,'imports never write to the site')
 await unmount()
})

test('site-manager ui: revisions compare and import as unlinked',async()=>{
 const b=backend()
 const {box,unmount}=await openPage(b)
 await click(button(box,'Revisions'))
 assert.match(box.textContent,/Titles differ/)
 assert.ok(box.querySelector('.sm-ops li.del'),'shows removed lines')
 assert.ok([...box.querySelectorAll('.sm-ops li.add')].some(li=>li.textContent.includes('new')))
 await click(button(box,'Import revision'))
 assert.deepEqual(sent(b,'site_import'),[{accountId:ACC,kind:'page',id:5,revision:9}])
 await unmount()
})

test('site-manager ui: status change needs confirmation and sends expect',async()=>{
 const b=backend()
 const {box,unmount}=await openPage(b)
 await change(select(box,'New status'),'private')
 await click(button(box,'Apply'))
 assert.ok(box.querySelector('[role="alertdialog"]'),'asks first')
 assert.equal(sent(b,'site_status').length,0)
 await click(button(box.querySelector('[role="alertdialog"]'),'Cancel'))
 assert.equal(sent(b,'site_status').length,0,'cancel writes nothing')
 await click(button(box,'Apply'))
 await click(button(box.querySelector('[role="alertdialog"]'),'Write'))
 assert.deepEqual(sent(b,'site_status'),[{accountId:ACC,kind:'page',id:5,status:'private',expect:'2026-03-01T00:00:00',confirm:true}])
 assert.match(box.textContent,/Status updated/)
 // A schedule in the past is refused locally.
 await change(select(box,'New status'),'future')
 await change(box.querySelector('input[type="datetime-local"]'),'2001-01-01T00:00')
 await click(button(box,'Apply'))
 assert.ok(!box.querySelector('[role="alertdialog"]'))
 assert.match(box.textContent,/must be in the future/)
 assert.equal(sent(b,'site_status').length,1)
 await unmount()
})

test('site-manager ui: ACF saves only changed fields after confirmation',async()=>{
 const b=backend()
 const {box,unmount}=await openPage(b)
 const areas=box.querySelectorAll('.sm-field textarea')
 assert.equal(areas.length,2)
 await click(button(box,'Save ACF fields'))
 assert.match(box.textContent,/No fields changed/)
 await change(areas[1],'oops')
 await click(button(box,'Save ACF fields'))
 assert.match(box.textContent,/must be valid JSON/)
 await change(areas[1],'4')
 await click(button(box,'Save ACF fields'))
 await click(button(box.querySelector('[role="alertdialog"]'),'Write'))
 assert.deepEqual(sent(b,'site_acf'),[{accountId:ACC,kind:'page',id:5,fields:{rank:4},expect:'2026-03-01T00:00:00',confirm:true}])
 await unmount()
})

test('site-manager ui: terms tree, delete confirmation and create',async()=>{
 const b=backend()
 const {box,unmount}=await mount()
 await click(button(box,'Connect'))
 await click(button(box,'Taxonomies'))
 await click(button(box,'List'))
 const rows=box.querySelectorAll('.sm-term')
 assert.equal(rows.length,2)
 assert.equal(rows[1].style.paddingLeft,'14px','child term is indented')
 await click(box.querySelector('button[aria-label="Delete News"]'))
 const dlg=box.querySelector('[role="alertdialog"]')
 assert.match(dlg.textContent,/cannot be undone/)
 await click(button(dlg,'Delete permanently'))
 assert.deepEqual(sent(b,'site_term_delete'),[{accountId:ACC,taxonomy:'category',id:3,expect:'News',confirm:true}])
 assert.equal(box.querySelectorAll('.sm-term').length,1)
 await click(button(box,'New term'))
 await change(box.querySelector('.sm-field input'),'  新分類 ')
 await click(box.querySelector('form button[type="submit"]'))
 await click(button(box.querySelector('[role="alertdialog"]'),'Write'))
 assert.deepEqual(sent(b,'site_term_save'),[{accountId:ACC,taxonomy:'category',term:{name:'新分類'},confirm:true}])
 await unmount()
})

test('merge saves the reviewed revision and opens the full returned draft',async()=>{
 const draft={id:'local',title:'Local',html:'<p>Local</p>',revision:4,updated:1}
 const returned={...draft,title:'Remote',revision:5,updated:2}
 const opened=[],calls=[]
 g.__siteInvoke=async(cmd,args)=>{
  calls.push([cmd,args])
  if(args.edit)return returned
  return {expect:'remote-version',title:'Remote',html:'<p>Remote</p>'}
 }
 const box=document.createElement('div');document.body.append(box)
 const root=M.createRoot(box)
 const connection={accountId:'account',settings:{}}
 await M.act(async()=>root.render(M.React.createElement(M.Merge,{draft,t:en,close:()=>{},open:d=>opened.push(d),connection})))
 await click(button(box,'Load remote version'))
 assert.deepEqual([...box.querySelectorAll('textarea')].map(el=>el.value),['<p>Local</p>','<p>Remote</p>'])
 await click(button(box,'Use remote title'))
 // Keeping the local text over a different site version has to be confirmed.
 assert.equal(button(box,'Save merged draft').disabled,true)
 await click(box.querySelector('.merge-confirm input'))
 await click(button(box,'Save merged draft'))
 assert.deepEqual(calls,[
  ['merge_remote',{...connection,id:'local',revision:4,edit:null}],
  ['merge_remote',{...connection,id:'local',revision:4,edit:{expect:'remote-version',title:'Remote',html:'<p>Local</p>'}}]
 ])
 assert.deepEqual(opened,[returned])
 await M.act(()=>root.unmount())
})
