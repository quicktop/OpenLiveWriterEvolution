// α37 #3: batch resize / reformat of an article's pictures. invoke is a fake; no Tauri,
// no network. Only src attributes may change; responsive pictures are never touched.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {batchCandidates,runBatch,applyBatch,normalizeBatch,targetFormat,dataBytes,batchSummary} from '../article-batch.js'
import {blockPictures} from '../existing-images.js'

const A='attachments/'+'a'.repeat(64)+'.png',B='attachments/'+'b'.repeat(64)+'.jpg',G='attachments/'+'c'.repeat(64)+'.gif'
const OUT='attachments/'+'d'.repeat(64)+'.webp'
const WEB='https://example.org/w.jpg'
const BIG='data:image/png;base64,'+'A'.repeat(4000)
const SMALL='data:image/webp;base64,'+'B'.repeat(400)
const HTML='<!-- wp:image {"id":5,"sizeSlug":"large"} -->\n<figure class="wp-block-image size-large"><a href="/full"><img src="'+A+'" alt="x" width="900" height="600" class="wp-image-5"/></a><figcaption>Cap</figcaption></figure>\n<!-- /wp:image -->'+
 '<p><img src="'+A+'" alt="again"><img srcset="'+B+' 2x" src="'+B+'"></p><picture><img src="'+B+'"></picture><img src="'+G+'"><img src="'+WEB+'" width="300">'

function fake(map={}){
 const calls=[]
 const invoke=async(cmd,args)=>{
  calls.push([cmd,args])
  if(cmd==='read_attachment')return BIG
  if(cmd==='process_picture')return map.process?map.process(args.request):SMALL
  if(cmd==='save_attachment')return OUT
  throw Error('unexpected '+cmd)
 }
 return {calls,invoke}
}

test('options are normalized',()=>{
 assert.deepEqual(normalizeBatch(),{width:1200,format:'keep',quality:82,onlySmaller:true,includeWeb:false})
 assert.deepEqual(normalizeBatch({width:'9',format:'bmp',quality:500,onlySmaller:false,includeWeb:true}),{width:64,format:'keep',quality:100,onlySmaller:false,includeWeb:true})
 assert.equal(targetFormat('keep','data:image/jpeg;base64,AA'),'jpeg')
 assert.equal(targetFormat('keep','data:image/gif;base64,AA'),'png')
 assert.equal(targetFormat('webp','data:image/png;base64,AA'),'webp')
 assert.equal(dataBytes('data:image/png;base64,AAAA'),3)
 assert.equal(dataBytes('data:image/png;base64,AA=='),1)
})

test('responsive, animated, unloaded and excluded web pictures are skipped',()=>{
 const list=batchCandidates(HTML,new Map(),{})
 assert.deepEqual(list.map(c=>c.reason),['','','responsive','responsive','gif','web'])
 assert.equal(batchCandidates(HTML,new Map(),{includeWeb:true})[5].reason,'consent')
 assert.equal(batchCandidates(HTML,new Map([[WEB,'data:image/jpeg;base64,AAAA']]),{includeWeb:true})[5].reason,'')
 assert.equal(batchCandidates('<img src="https://x.example/a.avif">',new Map([['https://x.example/a.avif','data:image/avif;base64,AA']]),{includeWeb:true})[0].reason,'avif')
})

test('one process per distinct source; only src changes and layouts are preserved',async()=>{
 const {calls,invoke}=fake(),progress=[]
 const rows=await runBatch(HTML,new Map(),{width:800,format:'webp',quality:70},{invoke,onProgress:(n,m)=>progress.push([n,m])})
 assert.deepEqual(rows.map(r=>r.status),['ok','ok','skipped','skipped','skipped','skipped'])
 assert.equal(calls.filter(c=>c[0]==='process_picture').length,1,'the repeated attachment is processed once')
 assert.deepEqual(calls.find(c=>c[0]==='process_picture')[1].request,{src:BIG,width:800,format:'webp',quality:70})
 assert.deepEqual(progress,[[1,2],[2,2]])
 const next=applyBatch(HTML,rows)
 assert.equal(next,HTML.split(A).join(OUT))
 assert.match(next,/<!-- wp:image \{"id":5,"sizeSlug":"large"\} -->/)
 assert.match(next,/width="900" height="600" class="wp-image-5"/)
 assert.equal(blockPictures(next).filter(p=>p.responsive).length,2)
 const sum=batchSummary(rows)
 assert.equal(sum.ok,2)
 assert.equal(sum.before,dataBytes(BIG))
 assert.equal(sum.after,dataBytes(SMALL))
})

test('larger results are kept out, failures are reported, web pictures never fetched',async()=>{
 const {calls,invoke}=fake({process:()=>BIG+'AAAA'})
 const rows=await runBatch(HTML,new Map([[WEB,'data:image/jpeg;base64,'+'C'.repeat(4000)]]),{includeWeb:true},{invoke})
 assert.deepEqual(rows.map(r=>r.status),['unchanged','unchanged','skipped','skipped','skipped','unchanged'])
 assert.equal(calls.filter(c=>c[0]==='save_attachment').length,0)
 assert.ok(calls.every(c=>!/article_image|article_original/.test(c[0])))
 assert.equal(applyBatch(HTML,rows),HTML)

 const broken=fake({process:()=>{throw 'decode'}})
 const failed=await runBatch(HTML,new Map(),{},{invoke:broken.invoke})
 assert.deepEqual(failed.slice(0,2).map(r=>[r.status,r.error]),[['fail','decode'],['fail','decode']])
 const bad=fake({process:()=>'<svg>'})
 assert.equal((await runBatch(HTML,new Map(),{},{invoke:bad.invoke}))[0].error,'image')
})

test('applying to a changed article is refused',async()=>{
 const {invoke}=fake()
 const rows=await runBatch(HTML,new Map(),{},{invoke})
 assert.throws(()=>applyBatch(HTML.replace(A,B),rows),/image/)
})

test('cancel during compression skips remaining pictures, does not save, and keeps original src',async()=>{
 const TWO='<p><img src="'+A+'" alt="a"><img src="'+B+'" alt="b"></p>'
 const abort=new AbortController()
 const calls=[]
 const invoke=async(cmd,args)=>{
  calls.push([cmd,args])
  if(cmd==='read_attachment')return BIG
  if(cmd==='process_picture'){abort.abort();return SMALL}
  if(cmd==='save_attachment')return OUT
  throw Error('unexpected '+cmd)
 }
 const rows=await runBatch(TWO,new Map(),{onlySmaller:false},{invoke,signal:abort.signal})
 assert.equal(calls.filter(c=>c[0]==='save_attachment').length,0,'cancelled compression must not write a new attachment')
 assert.equal(calls.filter(c=>c[0]==='process_picture').length,1,'remaining pictures are not compressed after cancel')
 assert.deepEqual(rows.map(r=>[r.status,r.reason||'',r.src]),[['skipped','cancel',A],['skipped','cancel',B]])
 assert.equal(applyBatch(TWO,rows),TWO)
})

test('a failed compression keeps the original attachment src',async()=>{
 const ONE='<p><img src="'+A+'" alt="keep"></p>'
 const {calls,invoke}=fake({process:()=>{throw 'decode'}})
 const rows=await runBatch(ONE,new Map(),{onlySmaller:false},{invoke})
 assert.equal(rows[0].status,'fail')
 assert.equal(rows[0].src,A)
 assert.equal(calls.filter(c=>c[0]==='save_attachment').length,0)
 assert.equal(applyBatch(ONE,rows),ONE)
})

// ---- Dialog ------------------------------------------------------------------------------
const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','localStorage','requestAnimationFrame','cancelAnimationFrame']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
let backend=fake()
g.__invoke=(...a)=>backend.invoke(...a)
const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-article-batch-test-'))
await build({
 stdin:{contents:`export {ArticleBatch} from './ArticleBatch.jsx'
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
const sleep=ms=>new Promise(r=>setTimeout(r,ms))

async function mount(html){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host),state={applied:[],closed:0}
 const render=h=>M.act(async()=>{r.render(M.React.createElement(M.ArticleBatch,{t:en,draft:{id:'d',html:h},images:new Map(),close:()=>state.closed++,apply:x=>state.applied.push(x)}))})
 await render(html)
 return {host,state,render,unmount:()=>M.act(()=>r.unmount()).then(()=>host.remove())}
}
const button=(host,label)=>[...host.querySelectorAll('button')].find(b=>b.textContent.startsWith(label))
const press=async b=>{await M.act(async()=>{b.click();await sleep(10)});await M.act(async()=>{await sleep(10)})}

test('dialog processes, then applies the whole article once',async()=>{
 localStorage.clear();backend=fake()
 const v=await mount(HTML)
 assert.match(v.host.textContent,/Responsive picture/)
 assert.match(v.host.textContent,/GIF may be animated/)
 assert.equal(button(v.host,'Apply to article').disabled,true)
 await press(button(v.host,'Process (2)'))
 assert.match(v.host.textContent,/Done 2, unchanged 0, skipped 4, failed 0/)
 assert.equal(v.state.applied.length,0,'nothing applied before confirmation')
 await press(button(v.host,'Apply to article'))
 assert.deepEqual(v.state.applied,[HTML.split(A).join(OUT)])
 assert.equal(v.state.closed,1)
 await v.unmount()
})

test('dialog refuses to apply when the article changed meanwhile',async()=>{
 localStorage.clear();backend=fake()
 const v=await mount(HTML)
 await press(button(v.host,'Process'))
 await v.render(HTML+'<p>typed</p>')
 assert.match(v.host.textContent,/The article changed/)
 assert.equal(button(v.host,'Apply to article').disabled,true)
 assert.equal(v.state.applied.length,0)
 await v.unmount()
})

test('dialog cancel stops an in-flight compression and does not apply',async()=>{
 localStorage.clear()
 let release
 backend=fake({process:()=>new Promise(r=>{release=()=>r(SMALL)})})
 const v=await mount('<p><img src="'+A+'" alt="a"><img src="'+B+'" alt="b"></p>')
 await press(button(v.host,'Process'))
 assert.ok(button(v.host,'Cancel'),'cancel stays available while compressing')
 await press(button(v.host,'Cancel'))
 release()
 await M.act(async()=>{await sleep(20)})
 assert.equal(backend.calls.filter(c=>c[0]==='save_attachment').length,0)
 assert.equal(v.state.applied.length,0)
 assert.equal(button(v.host,'Apply to article').disabled,true)
 await v.unmount()
})

test('dialog options persist and Escape closes',async()=>{
 localStorage.clear();backend=fake()
 const v=await mount('<p>no pictures</p>')
 assert.match(v.host.textContent,/This article has no pictures/)
 const select=v.host.querySelector('select')
 await M.act(async()=>{select.value='webp';select.dispatchEvent(new W.Event('change',{bubbles:true}))})
 assert.equal(JSON.parse(localStorage.getItem('olw.articleBatch')).format,'webp')
 await M.act(async()=>{document.dispatchEvent(new W.KeyboardEvent('keydown',{key:'Escape'}))})
 assert.equal(v.state.closed,1)
 await v.unmount()
})
