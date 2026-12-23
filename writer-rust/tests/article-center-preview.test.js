// Article Center preview: pictures released to stay within LIMITS.memory come back when they are
// scrolled into view. Synthetic data only: no Tauri, no network, a unique temporary folder.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {bundlePreview} from './fixtures/article-preview.mjs'

const dom=new JSDOM('<!doctype html>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis,W=dom.window
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','localStorage','requestAnimationFrame','cancelAnimationFrame','DOMParser']){
 if(!(k in g)||k==='navigator'||k==='localStorage')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
W.HTMLDialogElement.prototype.showModal=function(){this.open=true}
W.HTMLDialogElement.prototype.close=function(){this.open=false}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
let observers=[]
g.IntersectionObserver=class{
 constructor(fn,o){this.fn=fn;this.o=o;this.seen=[];observers.push(this)}
 observe(e){this.seen.push(e)}
 disconnect(){observers=observers.filter(o=>o!==this)}
}
const out=mkdtempSync(join(tmpdir(),'olw-article-center-preview-'))
await bundlePreview(join(out,'bundle.mjs'))
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const MB=1024*1024,en=(_,e)=>e
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const settle=async(ms=30)=>{for(let i=0;i<4;i++)await M.act(()=>sleep(ms))}
const big='data:image/png;base64,'+'A'.repeat(3*MB)
const pictures=(name,n,host='img.example/blog')=>Array.from({length:n},(_,i)=>`https://${host}/${name}/${i}.png`)
const html=urls=>urls.map((u,i)=>`<p>${i}</p><img src="${u}">`).join('')

/** Two remote posts, a disk cache and a website that are both plain objects. */
function backend(posts,{disk=[],pic=u=>big+'#'+u}={}){
 localStorage.clear();localStorage.setItem('articleCenterAccount','acc-1')
 const b={calls:[],disk:new Set(disk),posts,active:0,peak:0}
 b.asks=()=>b.calls.filter(([c])=>c==='article_image_cached').map(([,a])=>a.ask)
 g.__invoke=async(cmd,args)=>{
  b.calls.push([cmd,args])
  switch(cmd){
   case 'accounts':return [{id:'acc-1',name:'Blog',settings:{site:'https://blog.example/',user:'u'}}]
   case 'draft_index':return {total:0,drafts:[]}
   case 'center_list':return {posts:args.kind==='posts'?posts:[],more:false}
   case 'remote':return {site:'',post:0,pending:false}
   case 'article_sources':{
    const mine=args.urls.filter(u=>u.startsWith('https://img.example/blog/'))
    return {accountId:'acc-1',route:'ftp',urls:mine,webOnly:[]}
   }
   case 'article_original_policy':return null
   case 'article_image_cached':{
    const {url,mode,source}=args.ask
    b.peak=Math.max(b.peak,++b.active);await sleep(1);b.active--
    if(source==='original')throw 'miss'
    if(b.disk.has(url))return {src:pic(url),cached:true,stored:true,stale:false}
    if(mode==='offline')throw 'miss'
    b.disk.add(url)
    return {src:pic(url),cached:false,stored:true,stale:false}
   }
  }
  throw Error('unexpected '+cmd)
 }
 return b
}
const post=(id,title,body)=>({id,slug:'p'+id,title,html:body,status:'publish',date:'2026-03-01T10:00:00',modified:'2026-03-01T10:00:00',updated:'2026-03-01T10:00:00',categories:[],tags:[],categoryIds:[],tagIds:[]})
const button=(host,label)=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(label))
const click=async el=>{assert.ok(el,'element exists');await M.act(async()=>{el.dispatchEvent(new W.MouseEvent('click',{bubbles:true}))});await settle()}

async function center(props={}){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 await M.act(async()=>{r.render(M.React.createElement(M.ArticleCenter,{t:en,close(){},open(){},current:null,Preview:M.Preview,...props}))})
 await settle()
 const v={host,loads:0,frame:()=>host.querySelector('.ac-preview iframe'),
  open:async(title,{cached=false}={})=>{
   if(host.querySelector('.ac-detail'))await click(host.querySelector('.ac-detail .ac-x'))
   const toggle=button(host,'Offline cache')
   if(cached&&toggle.getAttribute('aria-pressed')!=='true'&&!v.cached){v.cached=true;await click(toggle)}
   if(!cached&&!v.synced){v.synced=true;await click(button(host,'Sync'))}
   await click(button(host.querySelector('[aria-label="Site posts"]'),title))
   await click(button(host,'Preview'))
   await v.load()
  },
  // jsdom does not load srcdoc: fill the document the way a browser would, once per change.
  load:async()=>{
   const f=v.frame(),doc=f.contentDocument
   if(v.source===f.srcdoc&&v.last===f)return
   v.source=f.srcdoc;v.last=f;v.loads++
   doc.body.innerHTML=new W.DOMParser().parseFromString(f.srcdoc,'text/html').body.innerHTML
   await M.act(async()=>{f.dispatchEvent(new W.Event('load'))});await settle()
  },
  shown:()=>new Map([...v.frame().contentDocument.querySelectorAll('img')].map((i,n)=>[n,i.getAttribute('src')])),
  // The viewport shows pictures from..to; observers created later report the same view.
  scroll:async(from,to)=>{
   for(let i=0,last=null;i<12;i++){
    const io=observers.find(o=>o.o.root===v.frame().contentDocument)
    assert.ok(io,'the preview reports visible pictures')
    if(io===last)break
    last=io
    await M.act(async()=>io.fn(io.seen.map((target,n)=>({target,isIntersecting:n>=from&&n<to}))))
    await settle(60)
   }
  },
  unmount:()=>M.act(()=>r.unmount()).then(()=>host.remove())}
 return v
}
const bytes=v=>[...new Set(v.shown().values())].reduce((n,s)=>n+(s.startsWith('data:')?s.length:0),0)
const loaded=(v,from,to,urls)=>{const s=v.shown();for(let i=from;i<to;i++)assert.ok(s.get(i)===big+'#'+urls[i],'picture '+i+' is shown')}

for(const cached of [true,false])test(`${cached?'offline':'online'}: released pictures return on scroll without reloading the frame`,async()=>{
 const urls=pictures('a',40),b=backend([post(1,'Long post',html(urls))],{disk:urls})
 const v=await center()
 try{
  await v.open('Long post',{cached})
  assert.equal(v.frame().getAttribute('sandbox'),'allow-same-origin')
  assert.ok(!v.frame().srcdoc.includes('data:image/'),'pictures are never part of the frame source')
  assert.match(v.frame().srcdoc,/default-src 'none'; img-src data:/)
  for(const [from,to] of [[0,4],[18,22],[36,40],[0,4]]){
   await v.scroll(from,to)
   loaded(v,from,to,urls)
   assert.ok(bytes(v)<=M.LIMITS.memory,'memory stays bounded')
  }
  const before=b.calls.length
  await v.scroll(0,4)
  assert.equal(b.calls.length,before,'nothing is read again while the view stays the same')
  await v.load()
  assert.equal(v.loads,1,'the frame was loaded once')
  assert.ok(b.peak<=M.LIMITS.workers)
  assert.ok(!b.calls.some(([c])=>['article_image','article_original','article_originals'].includes(c)),'no FTP originals without consent')
  if(cached){
   assert.ok(b.asks().every(a=>a.mode==='offline'&&a.consent===false))
   assert.ok(!b.calls.some(([c])=>c==='article_sources'))
  }
 }finally{await v.unmount()}
})

test('offline: pictures beyond the first 120 load when visible; missing ones are asked for once per download',async()=>{
 const urls=pictures('m',130),b=backend([post(1,'Many',html(urls))],{disk:urls.filter((_,i)=>i!==125),pic:u=>'data:image/png;base64,AAAA#'+u})
 const v=await center({downloadImages:async()=>{b.disk.add(urls[125]);return {saved:1,failed:0}}})
 const tries=()=>b.asks().filter(a=>a.url===urls[125]).length
 try{
  await v.open('Many',{cached:true})
  for(let i=0,last=-1;i<50&&last!==b.asks().length;i++){last=b.asks().length;await settle()}
  assert.equal(b.asks().length,120)
  await v.scroll(122,130);await v.scroll(0,3);await v.scroll(122,130)
  assert.match(v.shown().get(126),/^data:/)
  assert.equal(v.shown().get(125),urls[125])
  assert.equal(tries(),1)
  await click(button(v.host,'Download images for offline use'))
  await click(button(v.host,'Allow connections and download'))
  assert.match(v.shown().get(125),/^data:/)
  assert.equal(tries(),2)
  await v.load()
  assert.equal(v.loads,1)
  assert.ok(b.asks().every(a=>a.mode==='offline'))
 }finally{await v.unmount()}
})

test('offline: a view larger than the memory limit settles instead of retrying',async()=>{
 const urls=pictures('v',30),b=backend([post(1,'Dense',html(urls))],{disk:urls})
 const v=await center()
 try{
  await v.open('Dense',{cached:true})
  await v.scroll(0,30)
  const before=b.calls.length
  await v.scroll(0,30);await settle()
  assert.equal(b.calls.length,before)
  assert.ok(before<100,'bounded reads: '+before)
  assert.ok(bytes(v)<=M.LIMITS.memory)
  await v.scroll(26,30)
  loaded(v,26,30,urls)
 }finally{await v.unmount()}
})

test('online: third-party pictures wait for the button, also after scrolling',async()=>{
 const urls=pictures('t',6,'cdn.other.example'),b=backend([post(1,'Third',html(urls))])
 const v=await center()
 try{
  await v.open('Third');await v.scroll(0,6);await v.scroll(3,6)
  assert.ok(b.asks().every(a=>a.mode==='offline'&&a.consent===false))
  assert.deepEqual([...v.shown().values()],urls)
  await click(button(v.host,'Load web images'))
  loaded(v,0,6,urls)
 }finally{await v.unmount()}
})

for(const cached of [true,false])test(`${cached?'offline':'online'}: switching posts while pictures load leaves nothing behind`,async()=>{
 const a=pictures('a',40),z=pictures('z',3)
 const b=backend([post(1,'First post',html(a)),post(2,'Next post',html(z))],{disk:[...a,...z]})
 const v=await center()
 try{
  await v.open('First post',{cached})
  await M.act(async()=>{observers.find(o=>o.o.root)?.fn(observers.find(o=>o.o.root).seen.map((target,n)=>({target,isIntersecting:n>35})))})
  await v.open('Next post',{cached})
  const before=b.asks().length
  await v.scroll(0,3);await settle()
  loaded(v,0,3,z)
  assert.equal(v.shown().size,3)
  assert.ok(b.asks().slice(before).every(x=>z.includes(x.url)),'the first post is not read any more')
 }finally{await v.unmount()}
})

test('previews without `web` (history) keep the empty sandbox',async()=>{
 const host=document.createElement('div'),r=M.createRoot(host)
 await M.act(async()=>{r.render(M.React.createElement(M.Preview,{html:'<p>x</p>'}))})
 assert.equal(host.querySelector('iframe').getAttribute('sandbox'),'')
 await M.act(()=>r.unmount())
})
