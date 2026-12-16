// Alpha 27 #7: restore wizard, capacity, rotation and retired backups in the
// Backup dialog (jsdom, mocked Tauri `invoke`). Synthetic data only.
// 還原精靈、容量、輪替與已輪替備份；jsdom 與模擬 invoke，不碰磁碟或網路。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {keepValid,keepLabel,previewSummary,spaceProblem,capacityLines,restoreStep,problemText,checkSummary,errorText,MIN_KEEP,MAX_KEEP} from '../backup.js'

const en=(_,e)=>e,zh=z=>z

test('wizard helpers: rotation, space and steps',()=>{
 assert.ok(keepValid(0)&&keepValid(MIN_KEEP)&&keepValid(MAX_KEEP))
 assert.ok(!keepValid(1)&&!keepValid(2)&&!keepValid(MAX_KEEP+1)&&!keepValid(3.5)&&!keepValid('x'))
 assert.match(keepLabel(en,0),/No rotation/)
 assert.match(keepLabel(zh,7),/保留最新 7 份.*仍可還原/)
 assert.equal(spaceProblem(100,null),'','unknown free space never blocks')
 assert.equal(spaceProblem(100,200*1024*1024),'')
 assert.equal(spaceProblem(10*1024*1024,20*1024*1024),'space')
 const s=o=>restoreStep({target:'a.olwbak',problem:'',inspected:null,verified:false,agree:false,restored:null,...o})
 assert.equal(s({target:''}),'choose')
 assert.equal(s({problem:'path'}),'choose')
 assert.equal(s({}),'inspect')
 assert.equal(s({inspected:{}}),'verify')
 assert.equal(s({inspected:{},verified:true}),'confirm')
 assert.equal(s({inspected:{},verified:true,agree:true}),'ready')
 assert.equal(s({restored:{folder:'x'}}),'done')
})

test('wizard helpers: texts in both languages',()=>{
 const p={created:0,drafts:3,history:7,attachments:2,remotes:1,settings:2,bytes:2048,encrypted:false}
 assert.match(previewSummary(en,p),/3 articles, 7 history versions, 2 attachments, 1 publish states, 2 settings files; restoring needs 2 KB/)
 assert.match(previewSummary(zh,p),/3 篇文章/)
 assert.match(problemText(en,'missing-blob:'+'a'.repeat(64)),/picture used by an article is missing.*aaaaaaaaaaaa…/)
 assert.match(problemText(zh,'search-index:4'),/4 篇文章不在搜尋索引/)
 assert.match(problemText(en,'missing-blob-more:9'),/9 more pictures/)
 assert.match(problemText(en,'newer-schema'),/newer version/)
 assert.match(checkSummary(en,{ok:true,drafts:1,history:1,attachments:0,remotes:0,settings:2}),/, 2 settings files$/)
 assert.doesNotMatch(checkSummary(en,{ok:true,drafts:1,history:1,attachments:0,remotes:0}),/settings/)
 assert.match(errorText(en,'space'),/nothing was written/)
 assert.match(errorText(zh,'keep'),/3 到 365/)
 const lines=capacityLines(en,{store:{database:4096,wal:0,free:1024,drafts:5,history:9,blobs:1,blob_bytes:10},attachments:2,attachment_bytes:2048,backups:1,backup_bytes:1,retired:0,retired_bytes:0,restored:0,estimate:6144,free:1024*1024,total:2*1024*1024})
 assert.equal(lines.length,6)
 assert.match(lines[0],/4 KB \(log 0 B, reclaimable 1 KB\)/)
 assert.match(lines[5],/1 MB of 2 MB/)
 assert.equal(capacityLines(en,{store:{},attachments:0,attachment_bytes:0,backups:0,backup_bytes:0,retired:0,retired_bytes:0,restored:0,estimate:0,free:null}).length,5)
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
g.__backupWizardInvoke=(cmd,args)=>{calls.push([cmd,args]);const h=handlers[cmd];return h?Promise.resolve().then(()=>h(args)):Promise.reject('unexpected')}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const bundle=await build({
 stdin:{contents:`export {Backup} from './Backup.jsx'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',write:false,jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-mock',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/(core|event|webviewWindow|window|path)$/},a=>({path:a.path,namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(c,a)=>globalThis.__backupWizardInvoke(c,a);export const listen=async()=>()=>{};export const getCurrentWebviewWindow=()=>({});export const getCurrentWindow=()=>({})',loader:'js'}))
 }}]
})
const M=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))
test.after(()=>{dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const ARCHIVE='writer-backup-20261201-010000-aaaaaa.olwbak'
const RETIRED='writer-backup-20261101-010000-auto-cccccc.olwbak'
const overview=(over={})=>({folder:'C:\\Data\\Backups',due:false,schedule:{enabled:true,hours:24,last:0,keep:0},retired:[],backups:[
 {name:ARCHIVE,path:'C:\\Data\\Backups\\'+ARCHIVE,size:2048,modified:2,encrypted:false,scheduled:false}],...over})
const capacity={store:{database:4096,wal:0,free:0,drafts:3,history:5,blobs:0,blob_bytes:0},attachments:0,attachment_bytes:0,remotes:0,estimate:4096,backups:1,backup_bytes:2048,retired:0,retired_bytes:0,restored:0,free:1024,total:4096,fits:false}

async function mount(props={}){
 const box=document.createElement('div');document.body.append(box)
 const r=M.createRoot(box)
 await M.act(async()=>r.render(M.React.createElement(M.Backup,{t:en,close:()=>{},...props})))
 return {box,unmount:()=>M.act(()=>r.unmount())}
}
const button=(box,text)=>[...box.querySelectorAll('button')].find(b=>b.textContent.includes(text))
const current=box=>box.querySelector('.olw-backup-steps [aria-current=step]')?.textContent
async function click(el){await M.act(async()=>{el.dispatchEvent(new W.MouseEvent('click',{bubbles:true}))})}
async function pick(el,value){
 const proto=el.tagName==='SELECT'?W.HTMLSelectElement.prototype:W.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value)
 await M.act(async()=>{el.dispatchEvent(new W.Event('input',{bubbles:true}));el.dispatchEvent(new W.Event('change',{bubbles:true}))})
}
async function tick(el){await M.act(async()=>{el.click()})}

test('restore wizard walks choose → preview → verify → confirm → done and warns about space',async()=>{
 calls.length=0
 const preview={created:0,drafts:3,history:5,attachments:0,remotes:1,settings:2,bytes:900*1024*1024,size:2048,encrypted:false}
 const check={ok:true,encrypted:false,drafts:3,history:5,attachments:0,remotes:1,settings:2,bytes:4096,problems:[]}
 handlers={backup_list:()=>overview(),backup_inspect:()=>preview,backup_capacity:()=>capacity,backup_verify:()=>check,
  backup_restore:()=>({folder:'C:\\Data\\Restored\\restore-1\\Drafts',check}),backup_restored:()=>[{name:'restore-1',folder:'C:\\Data\\Restored\\restore-1\\Drafts',modified:5,drafts:3,history:5}]}
 const {box,unmount}=await mount()
 assert.equal(current(box),'Choose')
 await click(box.querySelector('.olw-backup-items li'))
 assert.equal(current(box),'Preview')
 await click(button(box,'Preview contents'))
 assert.deepEqual(calls.filter(c=>c[0]==='backup_inspect'),[['backup_inspect',{path:ARCHIVE,password:null}]])
 assert.match(box.textContent,/3 articles, 5 history versions.*2 settings files; restoring needs 900 MB/)
 assert.match(box.textContent,/Not enough free disk space/)
 assert.equal(current(box),'Verify')
 await click(button(box,'Verify'))
 assert.equal(current(box),'Confirm')
 await tick(box.querySelector('.olw-backup-actions .olw-backup-check input'))
 await click(button(box,'Restore to a new folder'))
 assert.equal(current(box),'Done')
 assert.match(box.textContent,/Current articles were not changed/)
 assert.ok(!calls.some(c=>c[0]==='backup_restored'),'earlier restores load only on request')
 await click(button(box,'Earlier restores'))
 assert.match(box.querySelector('.olw-backup-earlier').textContent,/restore-1\\Drafts.*3 articles, 5 versions/)
 // Choosing another archive starts over.
 await click(box.querySelector('.olw-backup-items li'))
 assert.equal(current(box),'Choose')
 await unmount()
})

test('rotation is opt-in: keep is sent only when changed, retired backups move back or need explicit purge',async()=>{
 calls.length=0
 const retired=[{name:RETIRED,path:'C:\\Data\\Backups\\Retired\\'+RETIRED,size:1024,modified:1,encrypted:false,scheduled:true}]
 let state=overview()
 handlers={backup_list:()=>state,backup_schedule_set:a=>{state=overview({schedule:{...state.schedule,...a}});return state.schedule},
  backup_rotate:()=>{state=overview({schedule:state.schedule,retired});return [RETIRED]},
  backup_unretire:()=>({name:RETIRED}),backup_purge_retired:a=>a.names}
 const {box,unmount}=await mount()
 assert.equal(box.querySelector('#olw-backup-retired'),null,'no retired section while rotation is off')
 const sched=box.querySelectorAll('section')[2]
 await click(button(box,'Save schedule'))
 assert.deepEqual(calls.find(c=>c[0]==='backup_schedule_set'),['backup_schedule_set',{enabled:true,hours:24}])
 const rotation=sched.querySelectorAll('select')[1]
 assert.deepEqual([...rotation.options].map(o=>o.value),['0','3','7','14','30'])
 await pick(rotation,'7')
 assert.match(sched.textContent,/Manual backups are never rotated/)
 await click(button(box,'Save schedule'))
 assert.deepEqual(calls.filter(c=>c[0]==='backup_schedule_set').at(-1),['backup_schedule_set',{enabled:true,hours:24,keep:7}])
 await click(button(box,'Rotate now'))
 assert.match(box.textContent,/Moved 1 older scheduled backups to the Retired folder/)
 const section=box.querySelector('#olw-backup-retired').closest('section')
 assert.match(section.textContent,new RegExp(RETIRED))
 const purge=button(box,'Delete retired backups')
 assert.ok(purge.disabled)
 await click(purge)
 assert.ok(!calls.some(c=>c[0]==='backup_purge_retired'))
 await click(button(section,'Use for restore'))
 assert.equal([...box.querySelectorAll('label')].find(l=>l.textContent.includes('Or another backup file')).querySelector('input').value,retired[0].path)
 await click(button(section,'Move back'))
 assert.deepEqual(calls.at(-2),['backup_unretire',{name:RETIRED}])
 await tick(section.querySelector('.olw-backup-check input'))
 await click(button(box,'Delete retired backups'))
 assert.deepEqual(calls.find(c=>c[0]==='backup_purge_retired'),['backup_purge_retired',{names:[RETIRED],confirm:true}])
 assert.match(box.textContent,/Permanently deleted 1 retired/)
 await unmount()
})

test('usage and optimize run only on request',async()=>{
 calls.length=0
 handlers={backup_list:()=>overview(),backup_capacity:()=>capacity,
  drafts_optimize:a=>({before:{database:8192},after:{database:4096},reindexed:2,vacuumed:a.vacuum})}
 const {box,unmount}=await mount()
 assert.deepEqual(calls.map(c=>c[0]),['backup_list'])
 await click(button(box,'Show usage'))
 assert.match(box.querySelector('.olw-backup-usage').textContent,/3 articles, 5 history versions/)
 assert.match(box.textContent,/Not enough free disk space/)
 const usage=box.querySelector('#olw-backup-usage').closest('section')
 await tick(usage.querySelector('.olw-backup-check input'))
 await click(button(box,'Optimize database'))
 assert.deepEqual(calls.at(-1),['drafts_optimize',{vacuum:true}])
 assert.match(box.textContent,/8 KB → 4 KB, 2 articles re-indexed/)
 assert.ok(!usage.querySelector('.olw-backup-check input').checked,'compact is not sticky')
 await unmount()
})
