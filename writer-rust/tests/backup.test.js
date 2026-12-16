// #15 Backup: pure helpers and the dialog in jsdom with a mocked Tauri `invoke`.
// Synthetic data only; no Tauri, no disk, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {formatBytes,passwordProblem,hoursValid,isDue,nextRun,archiveProblem,absoluteProblem,errorText,checkSummary,problemText,summarize} from '../backup.js'

const en=(_,e)=>e,zh=z=>z

test('backup helpers: sizes and passwords',()=>{
 assert.equal(formatBytes(0),'0 B')
 assert.equal(formatBytes(1536),'1.5 KB')
 assert.equal(formatBytes(50*1024*1024),'50 MB')
 assert.equal(passwordProblem('short'),'password-short')
 assert.equal(passwordProblem('電池電池電池電池'),'','8 CJK characters count as 8')
 assert.equal(passwordProblem('long enough','different'),'password-mismatch')
 assert.equal(passwordProblem('long enough','long enough'),'')
 assert.equal(passwordProblem('x'.repeat(1025)),'password-long')
})

test('backup helpers: schedule rules match backup.rs',()=>{
 assert.ok(hoursValid(1)&&hoursValid(720))
 assert.ok(!hoursValid(0)&&!hoursValid(721)&&!hoursValid(1.5)&&!hoursValid('x'))
 const h=3600000
 assert.equal(isDue({enabled:false,hours:1,last:0},10*h),false)
 assert.equal(isDue({enabled:true,hours:24,last:0},10*h),false)
 assert.equal(isDue({enabled:true,hours:24,last:h},25*h),true)
 assert.equal(nextRun({enabled:false,hours:24,last:0}),0)
 assert.equal(nextRun({enabled:true,hours:24,last:h},2*h),25*h)
 assert.equal(nextRun({enabled:true,hours:24,last:0},5),5)
})

test('backup helpers: archive and folder paths',()=>{
 assert.equal(archiveProblem('writer-backup-20260101-000000-abc123.olwbak'),'')
 assert.equal(archiveProblem('D:\\Backups\\x.OLWBAK'),'')
 assert.equal(archiveProblem('\\\\nas\\share\\x.olwbak'),'')
 for(const bad of ['','x.zip','..\\x.olwbak','rel\\x.olwbak','C:\\a\\..\\x.olwbak','\\\\?\\C:\\x.olwbak','a b.olwbak','.hidden.olwbak'])
  assert.equal(archiveProblem(bad),'path',bad)
 assert.equal(absoluteProblem('E:\\USB'),'')
 assert.equal(absoluteProblem('E:'),'path')
 assert.equal(absoluteProblem('\\\\.\\PhysicalDrive0'),'path')
})

test('backup helpers: messages in both languages',()=>{
 assert.match(errorText(en,'password'),/Wrong password/)
 assert.match(errorText(zh,'exists'),/未覆寫/)
 assert.match(errorText(en,new Error('nope')),/Error: nope/)
 const c={ok:false,drafts:2,history:5,attachments:3,remotes:1,problems:['attachment-mismatch:abc.png','count-mismatch']}
 assert.equal(checkSummary(en,c),'Problems found: 2 articles, 5 history versions, 3 attachments, 1 publish states')
 assert.match(problemText(en,c.problems[0]),/skipped, unchanged\): abc\.png/)
 assert.match(problemText(zh,c.problems[1]),/不符/)
 const s=summarize([{name:'a',modified:1,size:10},{name:'b',modified:3,size:5,scheduled:true}])
 assert.deepEqual([s.items.map(i=>i.name),s.count,s.bytes,s.scheduled],[['b','a'],2,15,1])
})

// ---- dialog --------------------------------------------------------------------------------
const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','Event','MouseEvent','KeyboardEvent','InputEvent']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
W.HTMLDialogElement.prototype.close=function(){this.open=false}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const calls=[]
let handlers={}
g.__backupInvoke=(cmd,args)=>{calls.push([cmd,args]);const h=handlers[cmd];return h?Promise.resolve().then(()=>h(args)):Promise.reject('unexpected')}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-backup-test-'))
await build({
 stdin:{contents:`export {Backup} from './Backup.jsx'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-mock',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/(core|event|webviewWindow|window|path)$/},a=>({path:a.path,namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(c,a)=>globalThis.__backupInvoke(c,a);export const listen=async()=>()=>{};export const getCurrentWebviewWindow=()=>({});export const getCurrentWindow=()=>({})',loader:'js'}))
 }}]
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const overview=(over={})=>({folder:'C:\\Data\\Backups',due:false,schedule:{enabled:false,hours:24,last:0},backups:[
 {name:'writer-backup-20261201-010000-aaaaaa.olwbak',path:'C:\\Data\\Backups\\a',size:2048,modified:2,encrypted:true,scheduled:false},
 {name:'writer-backup-20261130-010000-auto-bbbbbb.olwbak',path:'C:\\Data\\Backups\\b',size:1024,modified:1,encrypted:false,scheduled:true}],...over})

async function mount(props={}){
 const box=document.createElement('div');document.body.append(box)
 const r=M.createRoot(box)
 await M.act(async()=>r.render(M.React.createElement(M.Backup,{t:en,close:()=>{},draft:{id:'d'},...props})))
 return {box,unmount:()=>M.act(()=>r.unmount())}
}
const button=(box,text)=>[...box.querySelectorAll('button')].find(b=>b.textContent.includes(text))
async function click(el){await M.act(async()=>{el.dispatchEvent(new W.MouseEvent('click',{bubbles:true}))})}
async function type(el,value){
 const proto=el.tagName==='SELECT'?W.HTMLSelectElement.prototype:W.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value)
 await M.act(async()=>{el.dispatchEvent(new W.Event('input',{bubbles:true}));el.dispatchEvent(new W.Event('change',{bubbles:true}))})
}
async function tick(el){await M.act(async()=>{el.click()})}

test('backup dialog lists backups and creates an encrypted backup only with matching passwords',async()=>{
 calls.length=0
 let refreshed=0
 handlers={backup_list:()=>overview(),backup_create:a=>({name:'new.olwbak',encrypted:!!a.password})}
 const {box,unmount}=await mount({refresh:()=>refreshed++})
 assert.deepEqual(calls[0],['backup_list',undefined])
 assert.equal(box.querySelectorAll('.olw-backup-items li').length,2)
 assert.match(box.textContent,/2, 3 KB total/)
 assert.match(box.textContent,/unsaved changes in the open article are not included/)
 await tick(box.querySelector('.olw-backup-check input'))
 const [pw,pw2]=box.querySelectorAll('input[type=password]')
 await type(pw,'secret-password');await type(pw2,'secret-passwordX')
 assert.ok(button(box,'Back up now').disabled)
 assert.match(box.textContent,/do not match/)
 await type(pw2,'secret-password')
 assert.ok(!button(box,'Back up now').disabled)
 await click(button(box,'Back up now'))
 assert.deepEqual(calls.find(c=>c[0]==='backup_create'),['backup_create',{password:'secret-password',dest:null}])
 assert.match(box.textContent,/created and verified: new\.olwbak/)
 assert.equal(refreshed,1)
 assert.equal(box.querySelectorAll('input[type=password]')[0].value,'','password cleared after use')
 await unmount()
})

test('backup dialog restore needs explicit confirmation and reports the new folder',async()=>{
 calls.length=0
 const check={ok:true,encrypted:true,drafts:4,history:9,attachments:2,remotes:1,bytes:4096,problems:[]}
 handlers={backup_list:()=>overview(),backup_verify:()=>check,backup_restore:()=>({folder:'C:\\Data\\Restored\\restore-1\\Drafts',check})}
 const {box,unmount}=await mount()
 await click(box.querySelector('.olw-backup-items li'))
 await type(box.querySelector('.olw-backup-actions input[type=password]'),'secret-password')
 await click(button(box,'Verify'))
 assert.deepEqual(calls.at(-1),['backup_verify',{path:'writer-backup-20261201-010000-aaaaaa.olwbak',password:'secret-password'}])
 assert.match(box.textContent,/Check passed: 4 articles, 9 history versions/)
 const restore=button(box,'Restore to a new folder')
 assert.ok(restore.disabled)
 await click(restore)
 assert.ok(!calls.some(c=>c[0]==='backup_restore'))
 await tick(box.querySelector('.olw-backup-actions .olw-backup-check input'))
 await click(button(box,'Restore to a new folder'))
 assert.deepEqual(calls.at(-1),['backup_restore',{path:'writer-backup-20261201-010000-aaaaaa.olwbak',password:'secret-password'}])
 assert.match(box.textContent,/Restored to: C:\\Data\\Restored\\restore-1\\Drafts/)
 await unmount()
})

test('backup dialog shows backend errors, saves schedule and offers maintenance only when given',async()=>{
 calls.length=0
 handlers={backup_list:()=>overview(),backup_integrity:()=>Promise.reject('integrity'),backup_schedule_set:a=>({...a,last:0})}
 let opened=0
 const a=await mount()
 assert.equal(button(a.box,'Maintenance'),undefined)
 await a.unmount()
 const {box,unmount}=await mount({maintenance:()=>opened++})
 await click(button(box,'Check current data'))
 assert.match(box.querySelector('[role=alert]').textContent,/integrity check failed/)
 const sched=box.querySelectorAll('section')[2]
 await tick(sched.querySelector('input[type=checkbox]'))
 await type(sched.querySelector('select'),'72')
 await click(button(box,'Save schedule'))
 assert.deepEqual(calls.find(c=>c[0]==='backup_schedule_set'),['backup_schedule_set',{enabled:true,hours:72}])
 await click(button(box,'Maintenance'))
 assert.equal(opened,1)
 await unmount()
})

test('backup dialog validates an external archive path before any call',async()=>{
 calls.length=0
 handlers={backup_list:()=>overview({backups:[]})}
 const {box,unmount}=await mount()
 assert.match(box.textContent,/No backups yet/)
 const ext=[...box.querySelectorAll('label')].find(l=>l.textContent.includes('Or another backup file')).querySelector('input')
 await type(ext,'relative\\x.olwbak')
 assert.match(box.textContent,/Invalid location/)
 assert.equal(button(box,'Verify'),undefined)
 await type(ext,'E:\\USB\\writer.olwbak')
 assert.ok(button(box,'Verify'))
 assert.deepEqual(calls.map(c=>c[0]),['backup_list'])
 await unmount()
})
