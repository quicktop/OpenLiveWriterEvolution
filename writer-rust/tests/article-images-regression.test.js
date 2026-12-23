// Article pictures that stayed blank in the editor and previews: large posts, months under one
// CDN, evicted cache entries, offline to online, and failing pictures.
// Synthetic data only: no Tauri, no network, invoke is a fake disk cache plus a fake website.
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
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','Event','MouseEvent','KeyboardEvent','localStorage','requestAnimationFrame','cancelAnimationFrame']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:W[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const calls=[]
let handler=async()=>null
g.__invoke=async(cmd,args)=>{calls.push([cmd,args]);return handler(cmd,args)}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-article-images-regression-'))
await build({
 stdin:{contents:`export * from './ArticleImages.jsx'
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

const PIC='data:image/png;base64,iVBORw0KGgo='
const en=(_,e)=>e
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const html=list=>list.map(u=>`<p><img src="${u}"></p>`).join('')
const own=(n,from=0)=>Array.from({length:n},(_,i)=>`https://img.example/blog/2026/${String(1+(i+from)%12).padStart(2,'0')}/${i+from}.png`)
const third=n=>Array.from({length:n},(_,i)=>`https://cdn.other.example/${i}.png`)
const asks=()=>calls.filter(c=>c[0]==='article_image_cached').map(c=>c[1].ask)

/** Fake backend. December is the account's upload folder, other months are web only. */
function site({disk=[],pic=()=>PIC,route='wp'}={}){
 calls.length=0;localStorage.clear()
 const s={disk:new Set(disk),online:true,broken:new Set(),downloads:[],pic}
 handler=async(cmd,args)=>{
  if(cmd==='article_sources'){
   const mine=args.urls.filter(u=>u.startsWith('https://img.example/blog/'))
   return {accountId:'acc',route,urls:mine.filter(u=>u.includes('/2026/12/')),webOnly:mine.filter(u=>!u.includes('/2026/12/'))}
  }
  if(cmd==='article_original_policy')return null
  if(cmd!=='article_image_cached')throw Error('unexpected '+cmd)
  const {url,mode,source,consent}=args.ask
  await sleep(0)
  if(source==='original')throw 'miss'
  if(s.disk.has(url))return {src:s.pic(url),cached:true,stored:true,stale:false}
  if(mode==='offline')throw 'miss'
  assert.equal(consent,true)
  if(!s.online||s.broken.has(url))throw 'network'
  s.downloads.push(url);s.disk.add(url)
  return {src:s.pic(url),cached:false,stored:true,stale:false}
 }
 return s
}

// `visible` is reported on every new `touch`, exactly as the editor's observer does.
function Harness({value,props,visible,session='s1'}){
 const web=M.useArticleImages(value,session,en,null,'acc')
 props.web=web
 M.React.useEffect(()=>{if(visible&&(props.reports=(props.reports||0)+1)<300)web.touch(visible)},[web.touch,visible])
 return M.React.createElement('div',null,web.notice||null)
}
async function mount(value,extra={}){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host),props={}
 const draw=next=>M.act(async()=>{extra={...extra,...next};r.render(M.React.createElement(Harness,{value,props,...extra}))})
 await draw({})
 const v={host,props,draw,settle:async(ms=250)=>{await M.act(async()=>{await sleep(ms)});for(let i=0;i<100&&/Loading images/.test(host.textContent);i++)await M.act(async()=>{await sleep(20)})},
  unmount:()=>M.act(()=>r.unmount()).then(()=>host.remove())}
 await v.settle()
 return v
}
const click=async(v,label)=>{
 const b=[...v.host.querySelectorAll('button')].find(x=>x.textContent.startsWith(label))
 assert.ok(b,label+' in '+v.host.textContent)
 await M.act(async()=>{b.click()})
 await v.settle(30)
}

test('a post with 100 cached pictures from several months opens completely while offline',async()=>{
 const urls=own(100),s=site({disk:urls});s.online=false
 const v=await mount(html(urls))
 assert.equal(v.props.web.images.size,100)
 assert.equal(v.props.web.notice,false)
 await v.unmount()
})

test('automatic downloads stay at 40 per load and cached pictures do not use them up',async()=>{
 const urls=own(100),s=site({disk:urls.slice(0,30)})
 const v=await mount(html(urls))
 assert.equal(s.downloads.length,40)
 assert.equal(v.props.web.images.size,70)
 // Scrolling to the rest loads it without a click: it is the account's own site.
 await v.draw({visible:urls.slice(90)})
 await v.settle(50)
 assert.ok(urls.slice(90).every(u=>v.props.web.images.has(u)))
 await v.unmount()
})

test('pictures beyond the first 120 are read from the cache when visible, third parties never online',async()=>{
 const urls=third(150),s=site({disk:urls.slice(0,149)})
 const v=await mount(html(urls))
 assert.equal(asks().length,120)
 await v.draw({visible:urls.slice(140)})
 await v.settle(50)
 assert.ok(urls.slice(140,149).every(u=>v.props.web.images.has(u)))
 assert.ok(asks().every(a=>a.mode==='offline'&&a.consent===false))
 assert.equal(s.downloads.length,0)
 await v.unmount()
})

test('memory stays bounded; released pictures lost from the cache load again instead of looping',async()=>{
 const big='data:image/png;base64,'+'A'.repeat(4*1024*1024)
 const urls=own(20),other=third(1),s=site({disk:other,pic:u=>big+'#'+u})
 const v=await mount(html([...other,...urls]))
 const size=()=>[...v.props.web.images.values()].reduce((n,x)=>n+x.length,0)
 assert.ok(size()<=M.LIMITS.memory)
 assert.ok(v.props.web.released.has(urls[0])&&v.props.web.released.has(other[0]))
 s.disk.clear();s.downloads.length=0;calls.length=0
 await v.draw({visible:[other[0],urls[0]]})
 await v.settle(150)
 assert.ok(v.props.web.images.has(urls[0]),'own picture is downloaded again')
 assert.deepEqual(s.downloads,[urls[0]])
 assert.ok(!v.props.web.released.has(other[0]),'third-party picture is offered again, not stuck')
 assert.match(v.host.textContent,/Load web images \(1\)/)
 assert.ok(calls.length<10,'no endless retries: '+calls.length)
 assert.ok(size()<=M.LIMITS.memory)
 await v.unmount()
})

test('more visible pictures than memory allows settle without looping',async()=>{
 const big='data:image/png;base64,'+'A'.repeat(4*1024*1024)
 const urls=own(20);site({disk:urls,pic:u=>big+'#'+u})
 const v=await mount(html(urls),{visible:urls})
 await v.settle(150)
 assert.ok([...v.props.web.images.values()].reduce((n,x)=>n+x.length,0)<=M.LIMITS.memory)
 assert.ok(calls.length<60,'settles: '+calls.length)
 // Scrolling to the ones left out shows them.
 const left=urls.filter(u=>!v.props.web.images.has(u))
 assert.ok(left.length)
 await v.draw({visible:left})
 await v.settle(50)
 assert.ok(left.every(u=>v.props.web.images.has(u)))
 await v.unmount()
})

test('going online retries the account’s own pictures only',async()=>{
 const [cover,...rest]=own(3),other=third(1),s=site({route:'sftp'});s.online=false
 const v=await mount(html([cover,...rest,...other]))
 assert.equal(v.props.web.images.size,0)
 assert.match(v.host.textContent,/could not be loaded/)
 s.online=true;calls.length=0
 await M.act(async()=>{window.dispatchEvent(new window.Event('online'))})
 await v.settle(M.ONLINE_DELAY+100)
 assert.deepEqual([...v.props.web.images.keys()].sort(),[cover,...rest].sort())
 assert.ok(!asks().some(a=>a.url===other[0]),'third-party consent is untouched')
 assert.ok(!calls.some(c=>/^article_originals?$/.test(c[0])),'no transfer login')
 assert.doesNotMatch(v.host.textContent,/could not be loaded/)
 await v.unmount()
})

test('forty broken pictures do not keep the others from loading',async()=>{
 const urls=third(50),s=site();urls.slice(0,40).forEach(u=>s.broken.add(u))
 const v=await mount(html(urls))
 await click(v,'Load web images')
 assert.equal(v.props.web.images.size,0)
 await click(v,'Load web images')
 assert.deepEqual([...v.props.web.images.keys()].sort(),urls.slice(40).sort())
 // A repaired picture loads on the next click.
 s.broken.clear()
 await click(v,'Load web images')
 assert.equal(v.props.web.images.size,50)
 await v.unmount()
})

test('editing the post does not cancel a load the user asked for',async()=>{
 const urls=third(12),added=own(1);site()
 const base=handler
 let gate=true
 handler=async(cmd,args)=>{if(cmd==='article_image_cached'&&args.ask.mode!=='offline')while(gate)await sleep(5);return base(cmd,args)}
 const v=await mount(html(urls))
 const b=v.host.querySelector('.load-web-images')
 await M.act(async()=>{b.click();await sleep(20)})
 await v.draw({value:html([...urls,...added])})
 await M.act(async()=>{await sleep(220)})
 gate=false
 await v.settle(100)
 assert.deepEqual([...v.props.web.images.keys()].sort(),[...urls,...added].sort())
 await v.unmount()
})

test('another post abandons the running load',async()=>{
 const urls=own(12);site()
 const base=handler
 let gate=true
 handler=async(cmd,args)=>{if(cmd==='article_image_cached')while(gate)await sleep(5);return base(cmd,args)}
 const v=await mount(html(urls),{})
 const next=own(1,50)
 await v.draw({value:html(next),session:'s2'})
 gate=false
 await v.settle(250)
 assert.deepEqual([...v.props.web.images.keys()],next)
 await v.unmount()
})

test('previews show pictures in place, report visible ones and never put a remote address back in the post',async()=>{
 const [a,b,c]=own(3),doc=document.implementation.createHTMLDocument('')
 doc.body.innerHTML=html([a,b,c])
 const observers=[],native=g.IntersectionObserver
 g.IntersectionObserver=class{constructor(fn,o){this.fn=fn;this.o=o;this.seen=[];observers.push(this)}observe(e){this.seen.push(e)}disconnect(){this.off=true}}
 const reported=[],frame={contentDocument:doc}
 function Frame(web){const bind=M.usePreviewImages(web);M.React.useEffect(()=>bind(frame),[]);return null}
 const host=document.createElement('div'),r=M.createRoot(host),touch=list=>reported.push(list)
 const draw=web=>M.act(async()=>{r.render(M.React.createElement(Frame,{touch,...web}))})
 const srcs=()=>[...doc.querySelectorAll('img')].map(i=>i.getAttribute('src'))
 try{
  await draw({images:new Map([[a,PIC]]),released:new Set([b])})
  assert.deepEqual(srcs(),[PIC,M.PLACEHOLDER,c])
  const io=observers.at(-1),imgs=[...doc.querySelectorAll('img')]
  assert.equal(io.o.root,doc)
  assert.deepEqual(io.seen,imgs)
  io.fn([{isIntersecting:true,target:imgs[1]},{isIntersecting:true,target:imgs[2]}])
  await sleep(150)
  assert.deepEqual(reported,[[b,c]])
  await draw({images:new Map([[b,PIC],[c,PIC]]),released:new Set([a])})
  assert.deepEqual(srcs(),[M.PLACEHOLDER,PIC,PIC])
  assert.equal(doc.querySelectorAll('img')[0],imgs[0],'the frame is not rebuilt')
  // The split preview replaces its body while typing.
  doc.body.innerHTML=html([c,a])
  await sleep(10)
  assert.deepEqual(srcs(),[PIC,M.PLACEHOLDER])
 }finally{await M.act(()=>r.unmount());g.IntersectionObserver=native}
})

test('editor pictures are marked before they load and hidden block pictures are watched by row',()=>{
 const [a,b]=own(2),img=document.createElement('img'),raw=document.createElement('div'),rootEl=document.createElement('div')
 rootEl.append(img,raw)
 const nodes=[{type:{name:'image'},attrs:{src:a}},{type:{name:'olwRaw'},attrs:{source:`<img src="${b}">`}}]
 M.showWebImages({state:{doc:{descendants:fn=>nodes.forEach((n,i)=>fn(n,i))}},view:{nodeDOM:i=>i?raw:img}},undefined,en)
 assert.equal(img.getAttribute('data-olw-src'),a)
 assert.equal(img.getAttribute('src'),null)
 const seen=[],native=g.IntersectionObserver
 g.IntersectionObserver=class{observe(e){seen.push(e)}disconnect(){}}
 try{M.observeImages(rootEl,()=>{})();assert.deepEqual(seen,[img,raw.querySelector('.existing-picture')])}
 finally{g.IntersectionObserver=native}
})
