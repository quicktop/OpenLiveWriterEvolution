// Complete, partial and failed backups in the Backup dialog (jsdom, mocked
// Tauri `invoke`). Synthetic data only.
// 完整、部分與失敗備份的提示；jsdom 與模擬 invoke，不碰磁碟或網路。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {failureText,completenessText,createdMessage,scheduleWarning,purgeRisk,checkSummary,previewSummary,problemText} from '../backup.js'

const en=(_,e)=>e,zh=z=>z
const FILE='a'.repeat(64)+'.png'

test('completeness texts never call an unrecorded backup complete',()=>{
 assert.equal(completenessText(zh,'complete'),'完整')
 assert.match(completenessText(zh,'partial'),/部分/)
 for(const c of ['unknown',undefined])assert.match(completenessText(en,c),/not recorded/)
 assert.ok(createdMessage(zh,{name:'x',completeness:'complete'}).ok.includes('完整備份：x'))
 const m=createdMessage(en,{name:'x',completeness:'partial',problems:['p']})
 assert.ok(!m.ok&&/Only a partial backup/.test(m.warn));assert.deepEqual(m.problems,['p'])
 assert.match(createdMessage(zh,{name:'x',completeness:'partial'},true).warn,/部分移轉檔/)
 assert.match(failureText(zh,'space'),/備份失敗.*現有備份未變動.*磁碟空間不足/)
 assert.match(failureText(en,'denied'),/no new backup was created.*Access denied/)
})

test('summaries and problem codes in both languages',()=>{
 const c={ok:true,drafts:1,history:1,attachments:0,remotes:0,problems:[]}
 assert.match(checkSummary(zh,{...c,completeness:'partial'}),/檔案驗證通過，但這是部分備份/)
 assert.match(checkSummary(en,{...c,completeness:'unknown'}),/^Check passed: .*older version/)
 assert.doesNotMatch(checkSummary(en,{...c,completeness:'complete'}),/older|partial/)
 assert.match(checkSummary(en,{...c,ok:false,completeness:'partial'}),/^Problems found/)
 assert.match(previewSummary(en,{...c,completeness:'partial'}),/completeness: partial/)
 for(const k of ['mismatch','missing','unreadable','too-large','unsafe'].map(k=>'attachment-'+k).concat('state-unsafe'))for(const t of [zh,en]){
  const s=problemText(t,`${k}:${FILE}`)
  assert.ok(s.endsWith(FILE)&&!s.includes(k+':'),s)
 }
 assert.match(problemText(zh,'skipped-more:12'),/另有 12 個/)
})

test('schedule warning and purge risk',()=>{
 const auto=(completeness,modified)=>({name:'n'+modified,scheduled:true,completeness,modified})
 assert.equal(scheduleWarning(en,{backups:[auto('partial',1),auto('complete',2)]}),'')
 assert.match(scheduleWarning(zh,{backups:[auto('partial',3),auto('complete',2)]}),/只有部分內容/)
 assert.match(scheduleWarning(en,{backups:[auto('complete',3)],failed:{at:5,code:'volume-x'}}),/failed.*volume-x/)
 assert.equal(scheduleWarning(en,null),'')
 assert.ok(purgeRisk({retired:[{}],backups:[auto('partial',1),auto('unknown',2)]}))
 assert.ok(!purgeRisk({retired:[{}],backups:[auto('complete',1)]})&&!purgeRisk({retired:[],backups:[]}))
})

// ---- dialog --------------------------------------------------------------------------------
const dom=new JSDOM('<!doctype html>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','Event','MouseEvent','KeyboardEvent','InputEvent'])
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
W.HTMLDialogElement.prototype.close=function(){this.open=false}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
let handlers={}
g.__backupStatusInvoke=(cmd,args)=>handlers[cmd]?Promise.resolve().then(()=>handlers[cmd](args)):Promise.reject('unexpected')
const bundle=await build({
 stdin:{contents:`export {Backup} from './Backup.jsx'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:join(dirname(fileURLToPath(import.meta.url)),'..'),loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',write:false,jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri-mock',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/(core|event|webviewWindow|window|path)$/},a=>({path:a.path,namespace:'mock'}))
  b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(c,a)=>globalThis.__backupStatusInvoke(c,a);export const listen=async()=>()=>{};export const getCurrentWebviewWindow=()=>({});export const getCurrentWindow=()=>({})',loader:'js'}))
 }}]
})
const M=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))
test.after(()=>{dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

test('dialog separates partial, failed and complete backups',async()=>{
 const NAME='writer-backup-20261201-010000-auto-partial-aaaaaa.olwbak'
 const item=(name,completeness,modified)=>({name,path:'C:\\B\\'+name,size:1,modified,encrypted:false,scheduled:true,completeness,problems:[]})
 const view={folder:'C:\\B',due:false,failed:null,schedule:{enabled:true,hours:24,last:1,keep:3},retired:[item('old-auto-x.olwbak','unknown',1)],backups:[item(NAME,'partial',2)]}
 let result=()=>({name:NAME,completeness:'partial',problems:['attachment-unreadable:'+FILE]})
 handlers={backup_list:()=>view,backup_create:()=>result(),backup_inspect:()=>({drafts:1,history:1,attachments:0,remotes:0,bytes:1,completeness:'partial',problems:['attachment-missing:'+FILE]})}
 const box=document.createElement('div');document.body.append(box)
 const root=M.createRoot(box)
 await M.act(async()=>root.render(M.React.createElement(M.Backup,{t:en,close:()=>{}})))
 const press=async text=>M.act(async()=>{[...box.querySelectorAll('button')].find(b=>b.textContent.includes(text)).dispatchEvent(new W.MouseEvent('click',{bubbles:true}))})
 assert.match(box.querySelector('.olw-backup-items li').textContent,/partial/)
 assert.match(box.textContent,/latest scheduled backup is only partial/)
 assert.match(box.textContent,/holds no confirmed complete backup/)
 await press('Back up now')
 const alert=()=>box.querySelector('.olw-backup > [role=alert]')
 assert.match(alert().textContent,/Only a partial backup was created/)
 assert.ok(alert().querySelector('li').textContent.includes(FILE))
 assert.equal(box.querySelector('.success'),null,'a partial backup is never shown as success')
 result=()=>Promise.reject('denied')
 await press('Back up now')
 assert.match(alert().textContent,/Backup failed; no new backup was created.*Access denied/)
 result=()=>({name:'ok.olwbak',completeness:'complete',problems:[]})
 await press('Back up now')
 assert.equal(alert(),null)
 assert.match(box.querySelector('.success').textContent,/Complete backup created and verified: ok/)
 await M.act(async()=>box.querySelector('.olw-backup-items li').click())
 await press('Preview contents')
 assert.match(box.querySelector('.olw-backup-actions .olw-backup-warning').textContent,/restore will lack:.*does not exist/)
 await M.act(()=>root.unmount())
})
