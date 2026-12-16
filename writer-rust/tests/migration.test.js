// Alpha 39 #7: opt-in migration wizard in the Backup dialog (jsdom, mocked
// Tauri `invoke`). Synthetic data only; no disk, no network, no credentials.
// 移轉精靈：選用、需明確同意、帳號不含密碼、只還原到新的獨立資料夾。
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {packageProblem,exportStep,exportLines,migrationSummary,reenterText,problemText,errorText} from '../backup.js'
import {collectSettings} from '../portable-settings.js'

const en=(_,e)=>e,zh=z=>z
const root=join(dirname(fileURLToPath(import.meta.url)),'..')

test('the Rust allowlist equals the portable settings allowlist',()=>{
 const all={getItem:()=>'{}'}
 const js=Object.keys(collectSettings(all)).sort()
 const rs=readFileSync(join(root,'src','backup','migrate.rs'),'utf8')
 const block=rs.slice(rs.indexOf('pub const PORTABLE_KEYS'),rs.indexOf('];',rs.indexOf('pub const PORTABLE_KEYS')))
 const keys=[...block.matchAll(/"([^"]+)"/g)].map(m=>m[1]).sort()
 assert.deepEqual(keys,js)
 assert.ok(!keys.some(k=>/password|secret|token|account|credential/i.test(k)))
})

test('migration helpers: names, steps and texts in both languages',()=>{
 assert.equal(packageProblem('writer-migration-1.olwmig'),'')
 assert.equal(packageProblem('E:\\Move\\writer.olwmig'),'')
 for(const bad of ['','x.olwbak','..\\x.olwmig','C:x.olwmig','.hidden.olwmig','a b.olwmig'])assert.equal(packageProblem(bad),'path',bad)
 const s=o=>exportStep({encrypt:true,pw:'long enough',pw2:'long enough',dest:'',consent:false,created:null,...o})
 assert.equal(s({}),'consent')
 assert.equal(s({consent:true}),'ready')
 assert.equal(s({pw2:'other'}),'options')
 assert.equal(s({encrypt:false,pw:''}),'consent')
 assert.equal(s({dest:'relative\\dir',consent:true}),'options')
 assert.equal(s({created:{}}),'done')
 const lines=exportLines(en,{settings:false,accounts:true,encrypt:false})
 assert.equal(lines.length,3)
 assert.match(lines[1],/No password, key or "remember" state/)
 assert.match(lines[2],/anyone with the file/)
 assert.match(exportLines(zh,{settings:true,accounts:false,encrypt:true}).join(),/可攜設定.*AES-256/)
 const p={created:0,drafts:2,history:4,attachments:1,remotes:0,settings:1,bytes:1024,portable:{settings:3,accounts:1,names:['Blog']}}
 assert.match(migrationSummary(en,p),/2 articles.*; 3 portable settings, 1 account profiles$/)
 assert.match(migrationSummary(zh,p),/帳號設定檔 1 個$/)
 assert.equal(reenterText(en,[]),'')
 assert.match(reenterText(en,['A','B']),/enter each one again in Accounts before use: A, B$/)
 assert.match(reenterText(zh,['甲','乙']),/重新輸入：甲、乙$/)
 assert.match(problemText(en,'portable-accounts'),/such as passwords/)
 assert.match(problemText(zh,'portable-settings'),/白名單/)
 assert.match(errorText(en,'consent'),/explicit consent/)
 assert.match(errorText(zh,'secret'),/未寫入任何資料/)
})

// ---- dialog --------------------------------------------------------------------------------
const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','Event','MouseEvent','KeyboardEvent','InputEvent','localStorage']){
 if(!(k in g)||k==='navigator'||k==='localStorage')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
W.HTMLDialogElement.prototype.close=function(){this.open=false}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const calls=[]
let handlers={}
g.__migrationInvoke=(cmd,args)=>{calls.push([cmd,args]);const h=handlers[cmd];return h?Promise.resolve().then(()=>h(args)):Promise.reject('unexpected')}

const bundle=await build({
 stdin:{contents:`export {Backup} from './Backup.jsx'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',write:false,jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-mock',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/(core|event|webviewWindow|window|path)$/},a=>({path:a.path,namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(c,a)=>globalThis.__migrationInvoke(c,a);export const listen=async()=>()=>{};export const getCurrentWebviewWindow=()=>({});export const getCurrentWindow=()=>({})',loader:'js'}))
 }}]
})
const M=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))
test.after(()=>{dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const overview={folder:'C:\\Data\\Backups',due:false,schedule:{enabled:false,hours:24,last:0,keep:0},retired:[],backups:[]}
const PACKAGE='writer-migration-20261215-010000-abcdef.olwmig'

async function mount(){
 const box=document.createElement('div');document.body.append(box)
 const r=M.createRoot(box)
 await M.act(async()=>r.render(M.React.createElement(M.Backup,{t:en,close:()=>{}})))
 return {box,unmount:()=>M.act(()=>r.unmount())}
}
const button=(box,text)=>[...box.querySelectorAll('button')].find(b=>b.textContent.includes(text))
const labelled=(box,text)=>[...box.querySelectorAll('label')].find(l=>l.textContent.includes(text))?.querySelector('input')
const current=box=>box.querySelector('.olw-migrate-steps [aria-current=step]')?.textContent
async function click(el){await M.act(async()=>{el.dispatchEvent(new W.MouseEvent('click',{bubbles:true}))})}
async function type(el,value){
 Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set.call(el,value)
 await M.act(async()=>{el.dispatchEvent(new W.Event('input',{bubbles:true}))})
}
async function tick(el){await M.act(async()=>{el.click()})}

test('export is opt-in, needs consent and sends only allowlisted settings',async()=>{
 calls.length=0
 localStorage.clear()
 localStorage.setItem('lang','en')
 localStorage.setItem('olw.theme','dark')
 localStorage.setItem('writer.accounts.cache','{"password":"fixture"}')
 handlers={backup_list:()=>overview,
  migration_create:a=>({info:{name:PACKAGE,path:'C:\\Data\\Backups\\'+PACKAGE,size:1,modified:1,encrypted:!!a.password,scheduled:false},
   portable:{settings:Object.keys(a.settings||{}).length,accounts:a.accounts?2:0,names:a.accounts?['Blog','Files']:[]},dropped:0})}
 const {box,unmount}=await mount()
 assert.deepEqual(calls.map(c=>c[0]),['backup_list'],'nothing about migration loads until asked')
 assert.equal(box.querySelector('.olw-migrate'),null)
 await click(button(box,'Open migration wizard'))
 const wizard=box.querySelector('.olw-migrate')
 assert.equal(current(wizard),'Contents','encryption is on by default and needs a password')
 assert.ok(!labelled(wizard,'Include account profiles').checked,'accounts are opt-in')
 assert.ok(labelled(wizard,'I agree to write').disabled)
 await type(labelled(wizard,'Migration file password'),'correct horse')
 await type(labelled(wizard,'Confirm password'),'correct horse')
 assert.equal(current(wizard),'Consent')
 assert.ok(button(wizard,'Create migration file').disabled,'no consent, no file')
 await tick(labelled(wizard,'Include account profiles'))
 assert.match(wizard.textContent,/No password, key or "remember" state/)
 await tick(labelled(wizard,'I agree to write'))
 assert.equal(current(wizard),'Create')
 // Changing what is included withdraws consent.
 await tick(labelled(wizard,'Include portable settings'))
 assert.equal(current(wizard),'Consent')
 await tick(labelled(wizard,'Include portable settings'))
 await tick(labelled(wizard,'I agree to write'))
 await click(button(wizard,'Create migration file'))
 const [,args]=calls.find(c=>c[0]==='migration_create')
 assert.deepEqual(args,{password:'correct horse',dest:null,settings:{lang:'en','olw.theme':'dark'},accounts:true,consent:true})
 assert.equal(current(wizard),'Done')
 assert.match(wizard.textContent,/2 portable settings, 2 account profiles/)
 assert.ok(!labelled(wizard,'I agree to write').checked,'consent is not sticky')
 assert.equal(labelled(wizard,'Migration file password').value,'','password is cleared')
 await unmount()
})

test('import previews, verifies, restores into a new folder and asks for passwords again',async()=>{
 calls.length=0
 const preview={encrypted:false,created:0,app:'writer-rust',drafts:3,history:6,attachments:1,remotes:0,settings:1,bytes:4096,size:2048,
  portable:{settings:4,accounts:2,names:['部落格','Files']}}
 const check={ok:true,encrypted:false,drafts:3,history:6,attachments:1,remotes:0,settings:1,bytes:4096,problems:[]}
 handlers={backup_list:()=>overview,migration_list:()=>[{name:PACKAGE,path:'C:\\Data\\Backups\\'+PACKAGE,size:2048,modified:1,encrypted:false,scheduled:false}],
  migration_inspect:()=>preview,migration_verify:()=>check,
  migration_restore:a=>({folder:'C:\\Data\\Restored\\writer-migration-x',drafts:'C:\\Data\\Restored\\writer-migration-x\\Drafts',
   settings_file:a.settings?'C:\\Data\\Restored\\writer-migration-x\\settings.json':null,settings:a.settings?4:0,
   accounts:a.accounts?2:0,skipped:0,reenter:a.accounts?['部落格','Files']:[],check})}
 const {box,unmount}=await mount()
 await click(button(box,'Open migration wizard'))
 const wizard=box.querySelector('.olw-migrate')
 await click(button(wizard,'Restore on this computer'))
 assert.ok(calls.some(c=>c[0]==='migration_list'))
 assert.equal(current(wizard),'Choose')
 await click(wizard.querySelector('.olw-backup-items li'))
 assert.equal(current(wizard),'Preview')
 assert.ok(button(wizard,'Verify all').disabled,'preview first')
 await click(button(wizard,'Preview migration file'))
 assert.match(wizard.textContent,/3 articles.*4 portable settings, 2 account profiles/)
 assert.match(wizard.textContent,/Account profiles: 部落格, Files/)
 assert.equal(button(wizard,'Restore into a new independent folder'),undefined,'restore appears only after verification')
 await click(button(wizard,'Verify all'))
 assert.equal(current(wizard),'Confirm')
 const restoreButton=button(wizard,'Restore into a new independent folder')
 assert.ok(restoreButton.disabled)
 await type(labelled(wizard,'Restore into'),'relative')
 assert.match(wizard.textContent,/Invalid location/)
 await type(labelled(wizard,'Restore into'),'')
 await tick(labelled(wizard,'Recreate account profiles'))
 await tick(labelled(wizard,'I agree to restore'))
 await click(button(wizard,'Restore into a new independent folder'))
 const [,args]=calls.find(c=>c[0]==='migration_restore')
 assert.deepEqual(args,{path:PACKAGE,password:null,settings:true,accounts:false,consent:true,dest:null})
 assert.equal(current(wizard),'Done')
 assert.match(wizard.textContent,/point the drafts folder in Storage settings to: C:\\Data\\Restored\\writer-migration-x\\Drafts/)
 assert.match(wizard.textContent,/Portable settings \(4\)/)
 assert.equal(wizard.querySelector('.olw-migrate-reenter'),null,'no accounts, no prompt')
 await unmount()
})

test('restored profiles are listed for password re-entry',async()=>{
 calls.length=0
 const check={ok:true,encrypted:true,drafts:1,history:1,attachments:0,remotes:0,settings:0,bytes:1,problems:[]}
 handlers={backup_list:()=>overview,migration_list:()=>[],
  migration_inspect:()=>({encrypted:true,created:0,app:'x',drafts:1,history:1,attachments:0,remotes:0,settings:0,bytes:1,size:1,portable:{settings:0,accounts:1,names:['Blog']}}),
  migration_verify:()=>check,
  migration_restore:()=>({folder:'D:\\New\\writer-migration-y',drafts:'D:\\New\\writer-migration-y\\Drafts',settings_file:null,settings:0,accounts:1,skipped:1,reenter:['Blog'],check})}
 const {box,unmount}=await mount()
 await click(button(box,'Open migration wizard'))
 const wizard=box.querySelector('.olw-migrate')
 await click(button(wizard,'Restore on this computer'))
 assert.equal(wizard.querySelector('.olw-backup-items'),null)
 await type(labelled(wizard,'Migration file (name'),'D:\\Move\\a.olwbak')
 assert.match(wizard.textContent,/Invalid location/)
 await type(labelled(wizard,'Migration file (name'),'D:\\Move\\a.olwmig')
 await type(labelled(wizard,'Migration file password'),'pass phrase')
 await click(button(wizard,'Preview migration file'))
 assert.equal(labelled(wizard,'Restore portable settings'),undefined,'no settings in the package, no option')
 await click(button(wizard,'Verify all'))
 await type(labelled(wizard,'Restore into'),'D:\\New')
 await tick(labelled(wizard,'I agree to restore'))
 await click(button(wizard,'Restore into a new independent folder'))
 assert.deepEqual(calls.find(c=>c[0]==='migration_restore')[1],{path:'D:\\Move\\a.olwmig',password:'pass phrase',settings:false,accounts:true,consent:true,dest:'D:\\New'})
 assert.match(wizard.querySelector('.olw-migrate-reenter').textContent,/enter each one again in Accounts before use: Blog/)
 assert.match(wizard.textContent,/1 account profiles failed validation/)
 assert.equal(labelled(wizard,'Migration file password').value,'','password is cleared after restore')
 await unmount()
})
