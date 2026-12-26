// Alpha 43 #7: recovery wizard and storage safety banner (jsdom, mocked
// Tauri `invoke`). Synthetic data only; no disk, no network.
// 復原精靈與資料位置安全提示；jsdom 與模擬 invoke，不碰磁碟或網路。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {join,dirname} from 'node:path'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {needsRecovery,databaseText,sourcesOf,recoveryStep,readyFolder,recoveryErrorText,saveErrorText,sourceHint,integrityOf,storageNotices,canTrust,canReturnToDefaults,RECOVERY_STEPS} from '../recovery.js'

const en=(_,e)=>e,zh=z=>z
const status=(over={})=>({database:'damaged',problems:['*** in database main ***'],schema:2,drafts:null,folder:'C:\\D\\Backups',
 archives:[{name:'writer-backup-1.olwbak',path:'C:\\D\\Backups\\writer-backup-1.olwbak',size:4096,modified:3,encrypted:true,scheduled:false}],
 retired:[{name:'writer-backup-0-auto.olwbak',path:'C:\\D\\Backups\\Retired\\writer-backup-0-auto.olwbak',size:10,modified:1,encrypted:false,scheduled:true}],
 snapshots:[{name:'drafts-v1-to-v2-20261216-000000-abcdef.sqlite',path:'C:\\D\\Drafts\\PreUpgrade\\x.sqlite',size:2048,modified:2,from:1}],
 restored:[{name:'restore-1',folder:'C:\\D\\Restored\\restore-1\\Drafts',modified:4,drafts:9,history:9}],
 pending:null,...over})

test('helpers: states, sources and steps',()=>{
 assert.ok(needsRecovery(status()))
 assert.ok(needsRecovery(status({database:'missing'})))
 assert.ok(!needsRecovery(status({database:'ok'})))
 assert.ok(!needsRecovery(status({database:'newer'})),'never offer to replace a newer database')
 assert.ok(!needsRecovery(null))
 assert.match(databaseText(en,status({database:'ok',drafts:7})),/healthy \(7 articles\)/)
 assert.match(databaseText(zh,status()),/已損毀/)
 assert.match(databaseText(en,status({database:'newer'})),/newer Writer/)
 const s=sourcesOf(status())
 assert.deepEqual(s.map(x=>x.kind),['archive','retired','snapshot','restored'])
 assert.equal(s[0].encrypted,true)
 assert.equal(readyFolder(s[3]),'C:\\D\\Restored\\restore-1\\Drafts')
 assert.equal(readyFolder(s[0]),'')
 assert.deepEqual(sourcesOf(null),[])
 assert.equal(recoveryStep({}),'diagnose')
 assert.equal(recoveryStep({status:status()}),'choose')
 assert.equal(recoveryStep({status:status(),source:s[0]}),'restore')
 assert.equal(recoveryStep({status:status(),source:s[0],restored:{folder:'x'}}),'stage')
 assert.equal(recoveryStep({status:status({pending:{folder:'x'}})}),'restart')
 assert.equal(RECOVERY_STEPS.length,5)
})

test('autosave names a removed or swapped data disk instead of a generic failure',()=>{
 assert.match(saveErrorText(zh,'volume-missing'),/已移除.*重新接上.*自動儲存/)
 assert.match(saveErrorText(en,'volume-missing'),/Reconnect it/)
 assert.match(saveErrorText(zh,'volume-swapped'),/換回原磁碟/)
 assert.equal(saveErrorText(zh,'disk'),'儲存失敗，稍後重試')
 assert.match(readFileSync(new URL('../Autosave.jsx',import.meta.url),'utf8'),/saveErrorText\(t, s\.error\)/)
})

// 1366x768 at 150% leaves about 432 logical pixels below the title bar once the taskbar is taken off.
test('every window fits a small or strongly scaled screen',()=>{
 const main=JSON.parse(readFileSync(new URL('../tauri.conf.json',import.meta.url),'utf8')).app.windows[0]
 assert.ok(main.minHeight<=430&&main.preventOverflow&&main.center)
 const windows=[...readFileSync(new URL('../src/main.rs',import.meta.url),'utf8').matchAll(/min_inner_size\(\d+\.,\s*(\d+)\.\)(\.prevent_overflow\(\)\.center\(\))?/g)]
 assert.equal(windows.length,2)
 for(const [,height,fits] of windows)assert.ok(+height<=430&&fits)
})

test('helpers: bilingual errors and storage notices',()=>{
 assert.match(recoveryErrorText(en,'snapshot-space'),/not upgraded and is unchanged/)
 assert.match(recoveryErrorText(zh,'volume-swapped'),/不同的資料磁碟/)
 assert.match(recoveryErrorText(en,'weird'),/Operation failed \(weird\)/)
 assert.match(recoveryErrorText(en,'newer-drafts'),/newer drafts/)
 assert.match(recoveryErrorText(zh,'newer-drafts'),/新草稿/)
 const info={offline:'missing',configured:{drafts:'E:\\Writer\\Drafts'},notices:['space:drafts:1048576','recovered:C:\\D\\Drafts\\Damaged\\damaged-1','recovery-failed:integrity','recovery-waiting'],defaults:{},pending:null}
 const lines=storageNotices(en,info)
 assert.deepEqual(lines.map(l=>l.level),['error','warning','info','error','warning'])
 assert.match(lines[0].text,/missing \(E:\\Writer\\Drafts\)\..*offline library/)
 assert.match(lines[1].text,/Only 1 MB free/)
 assert.match(lines[2].text,/damaged-1/)
 assert.match(lines[3].text,/integrity check/)
 assert.match(storageNotices(zh,{offline:'readonly',configured:{drafts:'F:\\Data\\Drafts'},notices:[]})[0].text,/無法寫入/)
 assert.deepEqual(storageNotices(en,{offline:null,notices:[]}),[])
 assert.ok(canTrust({offline:'swapped',configured:{}}))
 assert.ok(canTrust({offline:'unverified',configured:{}}))
 assert.ok(!canTrust({offline:'missing',configured:{}}))
 assert.ok(canReturnToDefaults({offline:'missing'}))
 assert.ok(!canReturnToDefaults({offline:'readonly'}),'portable media is never switched away from')
 assert.ok(!canReturnToDefaults({offline:'missing',pending:{mode:'default'}}))
 assert.ok(!canReturnToDefaults({offline:null}))
})

test('helpers: a file name never counts as verification',()=>{
 const named={kind:'archive',completeness:'complete'}
 assert.match(sourceHint(en,named),/Named as complete · not verified/)
 assert.match(sourceHint(zh,{...named,completeness:'partial'}),/檔名標示部分 · 尚待驗證/)
 assert.match(sourceHint(en,{kind:'retired',completeness:'unknown'}),/not recorded · not verified/)
 assert.equal(integrityOf(en,named,null).state,'pending')
 assert.equal(integrityOf(en,{kind:'restored'},{folder:'x',unverified:true}).state,'pending')
 const of=(completeness,problems=[])=>integrityOf(en,named,{check:{ok:true,completeness,problems}})
 assert.equal(of('complete').state,'complete')
 assert.equal(of('unknown').state,'unknown')
 assert.equal(of(null).state,'unknown')
 assert.equal(of('complete',['count-mismatch']).state,'unknown')
 assert.equal(of('complete',['search-index:2']).state,'complete')
 const lost=of('partial',['attachment-missing:a.png','search-index:2'])
 assert.deepEqual([lost.state,lost.missing,lost.other],['partial',['attachment-missing:a.png'],['search-index:2']])
 assert.match(integrityOf(zh,{...named,encrypted:true},null).steps[0],/需要密碼/)
})

// ---- components ----------------------------------------------------------------------------
const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','Event','MouseEvent','KeyboardEvent','InputEvent']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
const calls=[]
let handlers={}
g.__recoveryInvoke=(cmd,args)=>{calls.push([cmd,args]);const h=handlers[cmd];return h?Promise.resolve().then(()=>h(args)):Promise.reject('unexpected')}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const bundle=await build({
 stdin:{contents:`export {Recovery} from './Recovery.jsx'
export {StorageStatus} from './StorageStatus.jsx'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',write:false,jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-mock',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},a=>({path:a.path,namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(c,a)=>globalThis.__recoveryInvoke(c,a)',loader:'js'}))
 }}]
})
const M=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))
test.after(()=>{dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

async function mount(type,props){
 const box=document.createElement('div');document.body.append(box)
 const r=M.createRoot(box)
 await M.act(async()=>r.render(M.React.createElement(type,{t:en,...props})))
 return {box,unmount:()=>M.act(()=>r.unmount())}
}
const button=(box,text)=>[...box.querySelectorAll('button')].find(b=>b.textContent.includes(text))
const current=box=>box.querySelector('.olw-backup-steps [aria-current=step]')?.textContent
async function click(el){await M.act(async()=>{el.dispatchEvent(new W.MouseEvent('click',{bubbles:true}))})}
async function type(el,value){
 Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set.call(el,value)
 await M.act(async()=>{el.dispatchEvent(new W.Event('input',{bubbles:true}))})
}

test('wizard: damaged → encrypted backup → verify → stage → restart',async()=>{
 calls.length=0
 let pending=null
 const folder='C:\\D\\Restored\\restore-2\\Drafts'
 handlers={
  recovery_status:()=>status({pending}),
  backup_restore:()=>({folder,check:{ok:true,drafts:12}}),
  recovery_stage:a=>(pending={folder:a.folder,staged:1,drafts:12}),
  recovery_restart:()=>null
 }
 const {box,unmount}=await mount(M.Recovery,{})
 assert.equal(current(box),'Choose source')
 assert.match(box.textContent,/database is damaged/)
 await click(box.querySelector('.olw-backup-items li'))
 assert.equal(current(box),'Restore & verify')
 const restore=button(box,'Restore and verify')
 assert.ok(restore.disabled,'an encrypted backup needs its password')
 await type(box.querySelector('input[type=password]'),'secret-password')
 await click(button(box,'Restore and verify'))
 assert.deepEqual(calls.find(c=>c[0]==='backup_restore'),['backup_restore',{path:'C:\\D\\Backups\\writer-backup-1.olwbak',password:'secret-password'}])
 assert.equal(current(box),'Confirm replacement')
 assert.match(box.textContent,/Verified: 12 articles/)
 assert.match(box.textContent,/Save all changes before scheduling/)
 const schedule=button(box,'Schedule replacement')
 assert.ok(schedule.disabled,'needs explicit consent')
 await M.act(async()=>{box.querySelector('.olw-recovery input[type=checkbox]').click()})
 await click(button(box,'Schedule replacement'))
 assert.deepEqual(calls.find(c=>c[0]==='recovery_stage'),['recovery_stage',{folder}])
 assert.equal(current(box),'Restart')
 assert.match(box.textContent,/moves the current database to the Damaged folder/)
 assert.match(box.textContent,/close all Writer windows/)
 assert.match(box.textContent,/add or change drafts after scheduling.*cancel the replacement on restart/)
 assert.doesNotMatch(box.textContent,/Save your other drafts/)
 assert.ok(!calls.some(c=>c[0]==='recovery_restart'))
 await unmount()
})

test('wizard: snapshot source uses the snapshot command; earlier restore skips restoring',async()=>{
 calls.length=0
 handlers={recovery_status:()=>status(),recovery_snapshot_restore:()=>({folder:'C:\\D\\Restored\\restore-3\\Drafts',check:{ok:true,drafts:5}})}
 const {box,unmount}=await mount(M.Recovery,{})
 const items=[...box.querySelectorAll('.olw-backup-items li')]
 await click(items[2])
 await click(button(box,'Restore and verify'))
 assert.deepEqual(calls.find(c=>c[0]==='recovery_snapshot_restore'),['recovery_snapshot_restore',{name:'drafts-v1-to-v2-20261216-000000-abcdef.sqlite'}])
 await click(items[3])
 assert.equal(current(box),'Confirm replacement')
 assert.equal(button(box,'Restore and verify'),undefined)
 await unmount()
})

test('wizard: errors are shown bilingually and nothing is staged',async()=>{
 calls.length=0
 handlers={recovery_status:()=>status(),recovery_snapshot_restore:()=>Promise.reject('integrity')}
 const {box,unmount}=await mount(M.Recovery,{t:zh})
 await click(box.querySelectorAll('.olw-backup-items li')[2])
 await click([...box.querySelectorAll('button')].find(b=>b.textContent==='還原並驗證'))
 assert.match(box.querySelector('[role=alert]').textContent,/完整性檢查/)
 assert.ok(!calls.some(c=>c[0]==='recovery_stage'))
 await unmount()
})

test('wizard: Chinese instructions put saving before scheduling and explain cancellation',async()=>{
 let pending=null
 handlers={recovery_status:()=>status({pending}),recovery_stage:a=>(pending={folder:a.folder,staged:1,drafts:9})}
 const {box,unmount}=await mount(M.Recovery,{t:zh})
 await click(box.querySelectorAll('.olw-backup-items li')[3])
 assert.match(box.textContent,/先儲存所有變更，再排定替換/)
 await M.act(async()=>{box.querySelector('.olw-recovery input[type=checkbox]').click()})
 await click(button(box,'排定替換'))
 assert.match(box.textContent,/排定後新增或變更草稿.*重新啟動時取消替換/)
 assert.doesNotMatch(box.textContent,/請先儲存/)
 await unmount()
})

test('wizard: a staged request can be cancelled',async()=>{
 calls.length=0
 let pending={folder:'C:\\D\\Restored\\restore-1\\Drafts',staged:1,drafts:9}
 handlers={recovery_status:()=>status({pending}),recovery_cancel:()=>{pending=null}}
 const {box,unmount}=await mount(M.Recovery,{})
 assert.equal(current(box),'Restart')
 await click(button(box,'Cancel replacement'))
 assert.ok(calls.some(c=>c[0]==='recovery_cancel'))
 assert.equal(current(box),'Choose source')
 await unmount()
})

test('banner: offline swapped disk can be trusted after confirmation; quiet when healthy',async()=>{
 calls.length=0
 handlers={storage_trust:()=>null}
 const info={offline:'swapped',configured:{drafts:'E:\\W\\Drafts'},notices:[],defaults:{drafts:'C:\\x'},pending:null}
 const {box,unmount}=await mount(M.StorageStatus,{info})
 assert.match(box.querySelector('[role=alert]').textContent,/different disk/)
 await click(button(box,'Trust this location'))
 assert.ok(!calls.some(c=>c[0]==='storage_trust'),'needs a second click')
 await click(button(box,'Trust and use after restart'))
 assert.deepEqual(calls.find(c=>c[0]==='storage_trust'),['storage_trust',{confirm:true}])
 assert.match(box.textContent,/Restart Writer/)
 await unmount()
 const quiet=await mount(M.StorageStatus,{info:{offline:null,notices:[]}})
 assert.equal(quiet.box.textContent,'')
 await quiet.unmount()
})

test('banner: missing disk offers switching back to defaults without copy',async()=>{
 calls.length=0
 let info={offline:'missing',configured:{drafts:'E:\\W\\Drafts'},notices:[],defaults:{drafts:'C:\\H\\Drafts',images:'C:\\H\\Drafts\\attachments',backups:'C:\\H\\Backups'},pending:null}
 handlers={storage_plan:a=>{info={...info,pending:a.plan}},storage_info:()=>info}
 const {box,unmount}=await mount(M.StorageStatus,{info})
 assert.equal(button(box,'Trust this location'),undefined)
 await click(button(box,'Switch back to Windows defaults'))
 assert.deepEqual(calls.find(c=>c[0]==='storage_plan')[1].plan.copy,false)
 assert.equal(calls.find(c=>c[0]==='storage_plan')[1].plan.mode,'default')
 assert.match(box.textContent,/old setting is kept aside/)
 await unmount()
})

test('wizard: switching sources drops the previous result, error and consent; arrows move focus',async()=>{
 calls.length=0
 const name='b'.repeat(8)+'.png'
 handlers={
  recovery_status:()=>status(),
  recovery_snapshot_restore:()=>({folder:'C:\\D\\Restored\\restore-3\\Drafts',check:{ok:true,drafts:5,problems:['attachment-missing:'+name]}})
 }
 const {box,unmount}=await mount(M.Recovery,{})
 const items=()=>[...box.querySelectorAll('.olw-backup-items li')]
 const panel=()=>box.querySelector('.olw-recovery-integrity')
 const key=(el,k)=>M.act(async()=>{el.dispatchEvent(new W.KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}))})
 assert.deepEqual(items().map(i=>i.tabIndex),[0,-1,-1,-1])
 items()[0].focus()
 await key(items()[0],'ArrowDown')
 await key(items()[1],'ArrowDown')
 assert.equal(document.activeElement,items()[2])
 assert.equal(panel(),null,'moving the focus selects nothing')
 await key(items()[2],'Enter')
 assert.match(panel().textContent,/Not verified yet/)
 await click(button(box,'Restore and verify'))
 assert.ok(panel().classList.contains('partial'))
 assert.ok(panel().textContent.includes(name))
 await M.act(async()=>{box.querySelector('.olw-recovery input[type=checkbox]').click()})
 await click(items()[2])
 assert.ok(panel().classList.contains('partial'),'selecting the same source again keeps its result')
 await click(items()[0])
 assert.ok(panel().classList.contains('pending'))
 assert.ok(!box.textContent.includes(name))
 assert.doesNotMatch(box.textContent,/Verified:/)
 assert.match(panel().textContent,/password is required/)
 await click(items()[3])
 assert.ok(panel().classList.contains('pending'),'an earlier restore is not verified')
 assert.match(box.textContent,/has not been verified/)
 assert.equal(box.querySelector('.olw-recovery input[type=checkbox]').checked,false)
 await click(button(box,'Check again'))
 assert.equal(panel(),null)
 await unmount()
})
