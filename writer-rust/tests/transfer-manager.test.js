// #11 TransferManager: pure path helpers + jsdom UI with a stubbed invoke.
// No Tauri, no network, no real hosts or credentials (example.invalid + dummy values).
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
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','requestAnimationFrame','cancelAnimationFrame']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
W.HTMLDialogElement.prototype.close=function(){this.open=false}

const calls=[]
let handler=async()=>null
g.__invoke=async(cmd,args)=>{calls.push([cmd,structuredClone(args)]);return handler(cmd,args)}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-transfer-test-'))
await build({
 stdin:{contents:`export * from './TransferManager.jsx'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-stub',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri',namespace:'stub'}))
  b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const invoke=(...a)=>globalThis.__invoke(...a)',loader:'js'}))
 }}]
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const en=(_,e)=>e
const tick=()=>new Promise(r=>setTimeout(r,5))

test('transfer-manager remote paths mirror manager.rs',()=>{
 assert.equal(M.normalizeRemote(''),'')
 assert.equal(M.normalizeRemote('/'),'/')
 assert.equal(M.normalizeRemote('//a/./b//c/'),'/a/b/c')
 assert.equal(M.normalizeRemote('a/b/../c'),'a/c')
 for(const bad of ['..','/..','a/../..','a\\b','a\nb','a\0b','a/'.repeat(600)])assert.equal(M.normalizeRemote(bad),null,JSON.stringify(bad))
 assert.equal(M.joinRemote('/www','img'),'/www/img')
 assert.equal(M.joinRemote('/www','/srv'),'/srv')
 assert.equal(M.joinRemote('/','..'),null)
 assert.equal(M.parentPath('/www/img'),'/www')
 assert.equal(M.parentPath('/'),'/')
 assert.ok(M.insidePath('/www','/www/img')&&M.insidePath('/','/x')&&!M.insidePath('/www','/www2'))
 assert.deepEqual(M.crumbs('/a/b').map(c=>c.path),['/','/a','/a/b'])
 assert.deepEqual(M.crumbs('a/b').map(c=>c.path),['a','a/b'])
})

test('transfer-manager folder names and upload hook',()=>{
 for(const ok of ['img','2026-12','My Photos','資料夾'])assert.ok(M.validFolderName(ok),ok)
 for(const bad of ['','.','..','a/b','a\\b','-rf',' x','x ','x.','a:b','a|b','a\nb','x'.repeat(256)])assert.ok(!M.validFolderName(bad),JSON.stringify(bad))
 assert.equal(M.relativeUpload('/home/up/www','/home/up/www','a.jpg'),'a.jpg')
 assert.equal(M.relativeUpload('/home/up/www/','/home/up/www/img/2026','a.jpg'),'img/2026/a.jpg')
 assert.equal(M.relativeUpload('/home/up/www','/home/up/www2','a.jpg'),null)
 assert.equal(M.relativeUpload('/w','/w','../a'),null)
 assert.equal(M.suggestFolder({title:'Café Review: 2026!'}),'cafe-review-2026')
 assert.equal(M.suggestFolder({slug:'my-post'}),'my-post')
 assert.equal(M.suggestFolder({title:'中文標題'},new Date(2026,11,15)),'2026-12')
 assert.equal(M.formatSize(512),'512 B')
 assert.equal(M.formatSize(1536),'1.5 KB')
 assert.equal(M.formatSize(null),'')
})

test('transfer-manager sends secrets only when typed and confirm only explicitly',()=>{
 const p={id:'acc'}
 assert.deepEqual(M.askFor(p,'/x'),{account:'acc',path:'/x'})
 assert.deepEqual(M.askFor(p,'',{secret:'s',passphrase:'k'}),{account:'acc',path:'',secret:'s',passphrase:'k'})
 assert.deepEqual(M.askFor(p,'/x',{name:'n'}),{account:'acc',path:'/x',name:'n',confirm:false})
 assert.deepEqual(M.askFor(p,'/x',{name:'n',confirm:'yes'}).confirm,false)
 for(const k of Object.keys(M.transferMessages))assert.equal(M.transferMessages[k].length,2,k)
})

const PROFILES=[
 {id:'p-sftp',name:'Files',route:'sftp',host:'sftp.example.invalid',port:22,login:'up',folder:'/www',pinned:true,stored:false,key:{path:'C:\\keys\\id_test',format:'openssh',encrypted:true},keyError:null},
 {id:'p-ftp',name:'Plain',route:'ftp',host:'ftp.example.invalid',port:21,login:'up',folder:'',pinned:false,stored:true,key:null,keyError:null}
]
const LIST={base:'/www',path:'/www',inside:true,truncated:false,entries:[{name:'img',kind:'dir'},{name:'a.jpg',kind:'file',size:2048,modified:1700000000}]}

async function mount(props={}){
 const el=document.createElement('div');document.body.append(el)
 const r=M.createRoot(el)
 const closed={n:0}
 await M.act(async()=>{r.render(M.React.createElement(M.TransferManager,{t:en,close:()=>closed.n++,draft:{title:'Unboxing Day'},...props}))})
 await M.act(tick)
 return {el,r,closed}
}
const button=(el,text)=>[...el.querySelectorAll('button')].find(b=>b.textContent.trim()===text)
async function click(b){await M.act(async()=>{b.click()});await M.act(tick)}
async function type(input,value){
 const set=Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set
 await M.act(async()=>{set.call(input,value);input.dispatchEvent(new W.Event('input',{bubbles:true}))})
}

test('transfer-manager UI browses and creates a folder only after confirmation',async()=>{
 calls.length=0
 handler=async(cmd,args)=>{
  if(cmd==='transfer_profiles')return PROFILES
  if(cmd==='transfer_list')return args.ask.path==='/www/img'?{...LIST,path:'/www/img',entries:[]}:LIST
  if(cmd==='transfer_mkdir')return {...LIST,entries:[{name:'unboxing-day',kind:'dir'},...LIST.entries]}
 }
 const picked=[]
 const {el,r}=await mount({pick:v=>picked.push(v)})
 assert.equal(calls[0][0],'transfer_profiles')
 assert.match(el.textContent,/fingerprint pinned/)
 assert.ok(el.textContent.includes('Key passphrase'),'encrypted key asks for a passphrase')
 const pw=el.querySelectorAll('input[type=password]')
 await type(pw[0],'dummy-pass')
 await type(pw[1],'dummy-phrase')
 await click(button(el,'Connect and browse'))
 assert.deepEqual(calls.at(-1),['transfer_list',{ask:{account:'p-sftp',path:'',secret:'dummy-pass',passphrase:'dummy-phrase'}}])
 assert.ok(el.textContent.includes('a.jpg')&&el.textContent.includes('2.0 KB'))

 const create=button(el,'Create')
 assert.ok(create.disabled,'no name yet')
 await click(button(el,'Suggest from post'))
 const box=el.querySelector('.xfer-mkdir input[type=checkbox]')
 assert.ok(button(el,'Create').disabled,'not confirmed yet')
 await M.act(async()=>{box.click()})
 await click(button(el,'Create'))
 const mk=calls.find(c=>c[0]==='transfer_mkdir')
 assert.deepEqual(mk[1].ask,{account:'p-sftp',path:'/www',secret:'dummy-pass',passphrase:'dummy-phrase',name:'unboxing-day',confirm:true})
 assert.match(el.textContent,/Created folder/)

 await click(button(el,'📁 img'))
 assert.equal(calls.at(-1)[1].ask.path,'/www/img')
 await click(button(el,'Upload to this folder'))
 assert.deepEqual(picked,[{account:'p-sftp',base:'/www',path:'/www/img',relative:'img'}])
 await M.act(async()=>r.unmount())
})

test('transfer-manager UI shows backend errors and browse-only locations',async()=>{
 calls.length=0
 handler=async(cmd,args)=>{
  if(cmd==='transfer_profiles')return PROFILES
  if(cmd==='transfer_list'&&!args.ask.secret)throw 'fingerprint'
  if(cmd==='transfer_list')return {...LIST,path:'/',inside:false}
 }
 const {el,r,closed}=await mount()
 await click(button(el,'Connect and browse'))
 assert.match(el.textContent,/does not match the pinned fingerprint/)
 assert.ok(!calls.some(c=>c[0]==='transfer_mkdir'))
 const sel=el.querySelector('select')
 await M.act(async()=>{sel.value='p-ftp';sel.dispatchEvent(new W.Event('change',{bubbles:true}))})
 assert.match(el.textContent,/unencrypted/)
 assert.ok(!el.textContent.includes('Private key file'),'keys are SFTP only')
 await type(el.querySelector('input[type=password]'),'dummy')
 await click(button(el,'Connect and browse'))
 assert.match(el.textContent,/browse only/)
 assert.equal(el.querySelector('.xfer-mkdir'),null,'no create form outside the upload folder')
 await click(button(el,'Close'))
 assert.equal(closed.n,1)
 await M.act(async()=>r.unmount())
})

test('transfer-manager UI explains when no file accounts exist',async()=>{
 handler=async()=>[]
 const {el,r}=await mount()
 assert.match(el.textContent,/No FTP\/FTPS\/SFTP accounts yet/)
 await M.act(async()=>r.unmount())
})

test('publishing paths are saved for the selected account without sending its key or password',async()=>{
 calls.length=0
 handler=async(cmd,args)=>{
  if(cmd==='transfer_profiles')return PROFILES
  if(cmd==='transfer_key')return null
  throw new Error(cmd)
 }
 const {el,r}=await mount()
 const select=el.querySelectorAll('select')[1]
 await M.act(async()=>{select.value='date_post';select.dispatchEvent(new W.Event('change',{bubbles:true}))})
 await type(el.querySelector('input[type=url]'),'https://cdn.example.invalid/media/')
 await click(button(el,'Save publishing paths'))
 assert.deepEqual(calls.find(c=>c[0]==='transfer_key'),['transfer_key',{
  account:'p-sftp',options:{folders:'date_post',cdn:'https://cdn.example.invalid/media/'},
 }])
 await M.act(async()=>r.unmount())
})
