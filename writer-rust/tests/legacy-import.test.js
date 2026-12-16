// Legacy .wpost import (contract #12): pure helpers plus a jsdom render against an in-memory mock
// backend. No Tauri, no network, no real data.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {File as NodeFile} from 'node:buffer'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import * as L from '../legacy-import.js'

const zh=z=>z, en=(_,e)=>e
const here=dirname(fileURLToPath(import.meta.url))

// ---------------------------------------------------------------- pure helpers
test('acceptFile checks extension, emptiness and size',()=>{
 assert.equal(L.acceptFile({name:'Post.WPOST',size:10}),null)
 assert.equal(L.acceptFile({name:'post.docx',size:10}),'type')
 assert.equal(L.acceptFile({name:'post.wpost',size:0}),'empty')
 assert.equal(L.acceptFile({name:'post.wpost',size:L.MAX_BYTES+1}),'too-large')
 assert.equal(L.acceptFile(null),'type')
})

test('toBase64 matches Buffer for large and binary input',()=>{
 const bytes=new Uint8Array(200_000).map((_,i)=>(i*31)&255)
 assert.equal(L.toBase64(bytes),Buffer.from(bytes).toString('base64'))
 assert.equal(L.toBase64(bytes.buffer),Buffer.from(bytes).toString('base64'))
 assert.equal(L.toBase64(new Uint8Array()),'')
})

test('readFile reads the real Windows-written fixture without changing it',async()=>{
 const raw=readFileSync(join(here,'fixtures/legacy/sample.wpost'))
 const copy=Buffer.from(raw)
 const b64=await L.readFile(new NodeFile([raw],'sample.wpost'))
 assert.deepEqual(Buffer.from(b64,'base64'),copy)
 assert.deepEqual(raw,copy)
 // OLE compound file signature
 assert.equal(raw.subarray(0,8).toString('hex'),'d0cf11e0a1b11ae1')
})

test('errorText never echoes raw backend strings',()=>{
 assert.match(L.errorText(en,'format'),/Open Live Writer/)
 assert.match(L.errorText(zh,'too-large'),/上限/)
 assert.match(L.errorText(en,'command legacy_import not found'),/not available/)
 const secret='C:\\Users\\secret\\file.wpost locked'
 assert.ok(!L.errorText(en,secret).includes('secret'))
 assert.ok(!L.errorText(en,new Error(secret)).includes('secret'))
})

test('normalizeSummary tolerates junk and keeps known fields',()=>{
 const s=L.normalizeSummary({meta:{title:' T ',format:2,isPage:true,categories:['a',' ',3,'b '],tags:'x',published:5,excerpt:1},files:2.7,bytes:-1,missing:1,warnings:['format-unknown',null]})
 assert.deepEqual(s,{title:'T',format:2,isPage:true,categories:['a','b'],tags:[],excerpt:'',slug:'',author:'',published:5,files:2,bytes:0,missing:1,warnings:['format-unknown']})
 assert.deepEqual(L.normalizeSummary(null).categories,[])
 assert.equal(L.normalizeSummary({meta:{format:9}}).format,0)
})

test('displayTitle, facts and importNote',()=>{
 assert.equal(L.displayTitle({title:'Kept'},'x.wpost','U'),'Kept')
 assert.equal(L.displayTitle({title:''},'C:\\a\\My post.WPOST','U'),'My post')
 assert.equal(L.displayTitle(null,'.wpost','U'),'U')
 const s=L.normalizeSummary({meta:{format:0,categories:['News'],tags:['t']},files:1,bytes:2048,missing:2})
 const f=L.facts(en,s,true)
 assert.equal(f[0],'Post')
 assert.ok(f.includes('1 embedded file (2.0 KB)'))
 assert.ok(f.includes('2 missing references'))
 assert.ok(f.includes('Categories: News'))
 assert.ok(f.some(x=>/Unknown file version/.test(x)))
 assert.equal(L.importNote(en,{stored:2,failed:1,missing:1}),'Created a new local draft. Copied 2 files. 1 file could not be copied and keep the original reference. 1 reference was already missing in the source.')
 assert.equal(L.importNote(zh,{}),'已建立新的本機草稿。')
})

test('addFiles de-duplicates and marks invalid files',()=>{
 const a={name:'a.wpost',size:3,lastModified:1},b={name:'b.txt',size:3,lastModified:1}
 let rows=L.addFiles([],[a,b])
 assert.deepEqual(rows.map(r=>[r.name,r.status,r.error]),[['a.wpost','reading',null],['b.txt','error','type']])
 rows=L.addFiles(rows,[a])
 assert.equal(rows.length,2)
 rows=L.update(rows,rows[0].key,{status:'ready'})
 assert.equal(L.importable(rows).length,1)
 assert.equal(L.busy(rows),false)
 assert.equal(L.busy(L.update(rows,rows[0].key,{status:'importing'})),true)
 assert.equal(L.sizeText(0),'0 B')
 assert.equal(L.sizeText(5*1024*1024),'5.0 MB')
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

const root=join(here,'..')
const out=mkdtempSync(join(tmpdir(),'olw-legacy-import-test-'))
await build({
 stdin:{contents:`export {LegacyImport} from './LegacyImport.jsx'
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

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const settle=async(ms=15)=>{for(let i=0;i<4;i++)await M.act(()=>sleep(ms))}
const click=async el=>{assert.ok(el,'element exists');await M.act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))});await settle()}
// Never hand a DOM node to assert: on failure node:assert would try to print the whole jsdom graph.
const button=(host,text,scope='button')=>[...host.querySelectorAll(scope)].find(b=>b.textContent.trim()===text)
const rowButton=(host,text)=>button(host,text,'.li-list button')

/** In-memory fake of legacy_inspect / legacy_import with the contract's argument shapes. */
function backend(){
 const calls=[],drafts=[]
 let n=0
 g.__invoke=async(cmd,args)=>{
  calls.push([cmd,args])
  assert.deepEqual(Object.keys(args),['name','data'])
  const bytes=Buffer.from(args.data,'base64')
  const ok=bytes.subarray(0,8).toString('hex')==='d0cf11e0a1b11ae1'
  if(cmd==='legacy_inspect'){
   if(!ok)throw 'format'
   return {meta:{title:'舊版文章',format:2,isPage:false,categories:['News'],tags:['olw'],published:1_700_000_000_000},files:2,bytes:900,missing:1,warnings:[]}
  }
  if(cmd==='legacy_import'){
   if(!ok)throw 'format'
   const d={id:'00000000-0000-4000-8000-'+String(++n).padStart(12,'0'),title:'舊版文章',html:'<p>x</p><img src="attachments/1.png">',revision:1,updated:1}
   drafts.push(d)
   return {draft:d,meta:{},stored:2,failed:0,missing:1,warnings:[]}
  }
  throw Error('unexpected '+cmd)
 }
 return {calls,drafts}
}

async function mount(){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host),opened=[],closed={n:0}
 await M.act(async()=>{r.render(M.React.createElement(M.LegacyImport,{t:en,close:()=>closed.n++,open:d=>opened.push(d)}))})
 await settle()
 return {host,opened,closed,unmount:()=>M.act(()=>r.unmount()).then(()=>host.remove())}
}
async function pick(host,files){
 const input=host.querySelector('input[type=file]')
 assert.equal(input.getAttribute('accept'),'.wpost')
 Object.defineProperty(input,'files',{configurable:true,value:files})
 await M.act(async()=>{input.dispatchEvent(new dom.window.Event('change',{bubbles:true}))})
 await settle()
}

const sample=()=>new NodeFile([readFileSync(join(here,'fixtures/legacy/sample.wpost'))],'sample.wpost',{lastModified:1})

test('preview, import as new draft, then open via parent',async()=>{
 const b=backend(),v=await mount()
 assert.match(v.host.textContent,/No files chosen/)
 await pick(v.host,[sample(),new NodeFile(['x'],'notes.txt')])
 assert.equal(b.calls.filter(c=>c[0]==='legacy_inspect').length,1,'invalid files never reach Rust')
 assert.match(v.host.textContent,/舊版文章/)
 assert.match(v.host.textContent,/2 embedded files/)
 assert.match(v.host.textContent,/1 missing reference/)
 assert.match(v.host.textContent,/Choose a \.wpost file/)
 await click(rowButton(v.host,'Import'))
 assert.equal(b.drafts.length,1)
 assert.match(v.host.textContent,/Created a new local draft\. Copied 2 files\./)
 assert.ok(!rowButton(v.host,'Import'),'an imported row is not imported twice by accident')
 assert.ok(button(v.host,'Import','.row button').disabled,'nothing left to import')
 await click(rowButton(v.host,'Open'))
 assert.deepEqual(v.opened,[b.drafts[0]])
 await click(button(v.host,'Close'))
 assert.equal(v.closed.n,1)
 await v.unmount()
})

test('import all creates one independent draft per file and reports bad files',async()=>{
 const b=backend(),v=await mount()
 const other=new NodeFile([readFileSync(join(here,'fixtures/legacy/sample.wpost'))],'second.wpost',{lastModified:2})
 const broken=new NodeFile(['not ole'],'broken.wpost',{lastModified:3})
 await pick(v.host,[sample(),other,broken])
 assert.match(v.host.textContent,/Not a recognisable Open Live Writer post/)
 await click(button(v.host,'Import all (2)'))
 assert.equal(b.drafts.length,2)
 assert.notEqual(b.drafts[0].id,b.drafts[1].id)
 assert.equal(v.host.querySelectorAll('.li-imported').length,2)
 await pick(v.host,[sample()])
 assert.equal(v.host.querySelectorAll('.li-row').length,3,'picking the same file again is ignored')
 await v.unmount()
})

test('missing backend command shows a friendly message',async()=>{
 g.__invoke=async()=>{throw 'command legacy_inspect not found'}
 const v=await mount()
 await pick(v.host,[sample()])
 assert.match(v.host.textContent,/not available in this build/)
 await v.unmount()
})
