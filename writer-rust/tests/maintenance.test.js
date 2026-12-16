// #16 Library maintenance: pure helpers and the dialog in jsdom with a stubbed invoke.
// Synthetic data only; no Tauri, no disk, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {DEFAULT_POLICY,normalizePolicy,samePolicy,keepTexts,formatBytes,batchTime,errorText,integrityRows,confirmText,backendPolicy} from '../maintenance.js'

const en=(_,e)=>e
const zh=z=>z
const HASH='a'.repeat(64)

test('maintenance policy is clamped to the backend limits',()=>{
 assert.deepEqual(normalizePolicy({}),DEFAULT_POLICY)
 assert.deepEqual(normalizePolicy({keepVersions:0,keepDays:-5,graceDays:99999}),{keepVersions:1,keepDays:0,graceDays:3650})
 assert.deepEqual(normalizePolicy({keepVersions:'3.6',keepDays:'x',graceDays:2}),{keepVersions:4,keepDays:90,graceDays:2})
 assert.ok(samePolicy({keepVersions:'4',keepDays:90,graceDays:2},{keepVersions:4,keepDays:90,graceDays:2}))
 assert.ok(!samePolicy(DEFAULT_POLICY,{...DEFAULT_POLICY,keepDays:1}))
 assert.deepEqual(Object.keys(backendPolicy({keepVersions:2,extra:1})),['keepVersions','keepDays','graceDays'])
})

test('maintenance keep texts include open editors and every recovery journal entry',()=>{
 const data=new Map([['writer.recovery.o1.1','{"html":"<img src=\\"attachments/'+HASH+'.png\\">"}'],['writer.recovery.o2.1','not json '+HASH],['other','x'],['writer.saved','y']])
 const storage={get length(){return data.size},key:i=>[...data.keys()][i],getItem:k=>data.get(k)}
 const out=keepTexts({storage,extra:['<p>a</p>',{title:'T',html:'<p>b</p>'},null,7]})
 assert.deepEqual(out.slice(0,3),['<p>a</p>','<p>b</p>','T'])
 assert.equal(out.length,5)
 assert.ok(out.slice(3).every(s=>s.includes(HASH)))
 assert.deepEqual(keepTexts({storage:{get length(){throw new Error('denied')}}}),[])
 assert.deepEqual(keepTexts(),[])
})

test('maintenance formatting and batch ids',()=>{
 assert.equal(formatBytes(0),'0 B')
 assert.equal(formatBytes(1536),'1.5 KB')
 assert.equal(formatBytes(50*1024*1024),'50 MB')
 assert.equal(batchTime('1700000000000-0b0c7a2e-1111-4222-8333-944445555666'),1700000000000)
 assert.equal(batchTime('../evil'),0)
})

test('maintenance errors and integrity rows are bilingual and explicit',()=>{
 assert.match(errorText('changed',en),/Preview again/)
 assert.match(errorText(new Error('busy'),zh),/忙碌/)
 assert.match(errorText('scan: big.bin',en),/big\.bin$/)
 assert.equal(errorText('weird',en),'weird')
 const rows=integrityRows({database:['ok'],archive:['ok'],drafts:2,versions:5,missingBlobs:1,unindexed:1,attachments:3,
  damaged:[HASH+'.png'],missing:[{name:'b.png',quarantined:true},{name:'c.png',quarantined:false}]},en)
 assert.deepEqual(rows.map(r=>r.level),['ok','error','warn','ok','error','warn','error'])
 assert.equal(integrityRows({database:['missing'],attachments:0},en)[0].level,'ok')
 assert.equal(integrityRows({database:['row 3 missing'],archive:['bad']},en).filter(r=>r.level==='error').length,2)
 assert.match(confirmText({kind:'archive',count:3,bytes:2048},en),/3 old versions \(2\.0 KB\)/)
 assert.match(confirmText({kind:'quarantine',count:1,bytes:10},zh),/不會刪除/)
 assert.equal(confirmText({kind:'nope'},en),'')
})

// ---- Dialog in jsdom ---------------------------------------------------------------------
const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','localStorage','requestAnimationFrame','cancelAnimationFrame']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
W.HTMLDialogElement.prototype.close=function(){this.open=false}
const calls=[]
let handler=async()=>null
g.__invoke=async(cmd,args)=>{calls.push([cmd,args]);return handler(cmd,args)}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-maintenance-test-'))
await build({
 stdin:{contents:`export * from './Maintenance.jsx'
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

const tick=()=>new Promise(r=>setTimeout(r,5))
const overview=(over={})=>({policy:{...DEFAULT_POLICY},at:1700000000000,
 history:{items:[{seq:1,id:'d',title:'Old',revision:1,updated:1,stored:1,bytes:10}],count:1,bytes:10,kept:2,token:'H1'},
 attachments:{items:[{name:HASH+'.png',bytes:5,modified:1}],count:1,bytes:5,referenced:2,recent:1,other:0,token:'A1'},
 archives:[],quarantine:[],...over})

async function mount(props={}){
 const host=document.getElementById('root')
 const r=M.createRoot(host)
 await M.act(async()=>{r.render(M.React.createElement(M.Maintenance,{t:en,close:()=>{},...props}));await tick()})
 return {host,r}
}
const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith(text))
const click=async el=>{await M.act(async()=>{el.click();await tick()})}

test('maintenance dialog previews, requires explicit confirmation and re-previews after applying',async()=>{
 calls.length=0;localStorage.clear()
 localStorage.setItem('writer.recovery.x.1',JSON.stringify({html:'<img src="attachments/'+'b'.repeat(64)+'.png">',title:'r'}))
 let refreshed=0
 handler=async cmd=>cmd==='maintenance_overview'?overview():cmd==='maintenance_archive_history'?'1700000000000-batch':null
 const {host,r}=await mount({refresh:()=>refreshed++,keep:[{title:'Open',html:'<p>open</p>'}]})
 const first=calls.find(c=>c[0]==='maintenance_overview')[1]
 assert.equal(first.policy,null)
 assert.ok(first.keep.includes('<p>open</p>'))
 assert.ok(first.keep.some(s=>s.includes('b'.repeat(64))))
 assert.match(host.textContent,/1 old versions/)
 await click(button(host,'Archive old versions'))
 const apply=button(host,'Apply')
 assert.ok(apply.disabled,'apply needs the acknowledgement checkbox')
 assert.equal(calls.filter(c=>c[0]==='maintenance_archive_history').length,0)
 const box=host.querySelector('.maint-confirm input[type=checkbox]')
 await click(box)
 await click(button(host,'Apply'))
 const call=calls.find(c=>c[0]==='maintenance_archive_history')[1]
 assert.deepEqual(call,{policy:DEFAULT_POLICY,at:1700000000000,token:'H1'})
 assert.equal(refreshed,1)
 assert.equal(calls.filter(c=>c[0]==='maintenance_overview').length,2)
 assert.match(host.textContent,/Old versions archived/)
 await M.act(async()=>r.unmount())
})

test('maintenance dialog blocks applying an unpreviewed policy and reports stale plans',async()=>{
 calls.length=0;localStorage.clear()
 handler=async cmd=>{if(cmd==='maintenance_overview')return overview();if(cmd==='maintenance_quarantine')throw 'changed';return null}
 const {host,r}=await mount()
 await click([...host.querySelectorAll('[role=tab]')][1])
 const input=host.querySelector('input[type=number]')
 await M.act(async()=>{
  const set=Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set
  set.call(input,'5');input.dispatchEvent(new W.Event('input',{bubbles:true}));await tick()
 })
 assert.ok(button(host,'Move to quarantine').disabled,'changed policy must be previewed first')
 await click(button(host,'Preview'))
 assert.equal(calls.filter(c=>c[0]==='maintenance_overview').at(-1)[1].policy.keepVersions,5)
 // The stub keeps returning the default policy, so keep it previewed by resetting the input.
 await M.act(async()=>{
  const set=Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set
  set.call(input,String(DEFAULT_POLICY.keepVersions));input.dispatchEvent(new W.Event('input',{bubbles:true}));await tick()
 })
 await click(button(host,'Move to quarantine'))
 await click(host.querySelector('.maint-confirm input[type=checkbox]'))
 await click(button(host,'Apply'))
 const q=calls.find(c=>c[0]==='maintenance_quarantine')[1]
 assert.equal(q.token,'A1');assert.ok(Array.isArray(q.keep))
 assert.match(host.querySelector('[role=alert]').textContent,/Preview again/)
 await M.act(async()=>r.unmount())
})

test('maintenance dialog restores batches and runs the read-only integrity check',async()=>{
 calls.length=0;localStorage.clear()
 const batch='1700000000000-0b0c7a2e-1111-4222-8333-944445555666'
 handler=async cmd=>({
  maintenance_overview:overview({quarantine:[{batch,created:1700000000000,count:2,bytes:9}]}),
  maintenance_restore_attachments:{restored:1,kept:1},
  maintenance_integrity:{ok:false,database:['ok'],archive:[],drafts:1,versions:1,missingBlobs:0,unindexed:0,attachments:1,damaged:[],missing:[{name:'x.png',quarantined:true}]},
 })[cmd]??null
 const {host,r}=await mount()
 await click([...host.querySelectorAll('[role=tab]')][1])
 await click(button(host,'Restore'))
 await click(host.querySelector('.maint-confirm input[type=checkbox]'))
 await click(button(host,'Apply'))
 assert.deepEqual(calls.find(c=>c[0]==='maintenance_restore_attachments')[1],{batch})
 assert.match(host.textContent,/1 stay in quarantine/)
 await click([...host.querySelectorAll('[role=tab]')][2])
 await click(button(host,'Run check'))
 assert.ok(calls.some(c=>c[0]==='maintenance_integrity'))
 assert.match(host.textContent,/in quarantine and can be restored: x\.png/)
 assert.match(host.textContent,/Problems found/)
 await M.act(async()=>r.unmount())
})
