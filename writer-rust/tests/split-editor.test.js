// Split editor (#08): preview pipeline, scroll mapping and the component contract that the
// source is the only thing written back (hydrated preview HTML never reaches change()).
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import createPurifier from 'dompurify'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','HTMLIFrameElement','Node','Element','MutationObserver','getComputedStyle','DOMParser','Event','KeyboardEvent','MouseEvent','InputEvent','FocusEvent','Range','Selection','requestAnimationFrame','cancelAnimationFrame','localStorage','Window','Document','ShadowRoot','DocumentFragment','Text'])
 if(!(k in g)||k==='navigator'||k==='Event')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
dom.window.document.elementFromPoint=()=>null
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.Range.prototype.getBoundingClientRect=()=>({top:0,left:0,right:0,bottom:0,width:0,height:0})
dom.window.HTMLElement.prototype.getClientRects=function(){return [{}]}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-split-test-'))
await build({
 stdin:{contents:`export * from './split-editor.js'
export {SplitEditor} from './SplitEditor.jsx'
export {EditorView} from 'codemirror'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const purifier=createPurifier(dom.window)
const clean=(s,c)=>purifier.sanitize(s,c)
const en=(_,e)=>e, zh=z=>z
const sha='9f'.repeat(32), rel=`attachments/${sha}.png`
const pixel='data:image/png;base64,iVBORw0KGgo='
const hydrate=html=>html.replaceAll(rel,pixel)
const wait=ms=>new Promise(r=>setTimeout(r,ms))

test('annotateLines marks block start tags with CodeMirror line numbers only',()=>{
 const src='<!-- wp:paragraph -->\n<p>一</p>\n<!-- /wp:paragraph -->\n<ul>\n <li>a</li>\n</ul>\n<IMG src="x.png" />\n<span>inline</span>\n<script>"<p>"</script><template><p>t</p></template>\n<p data-olw-line="9">forged</p>'
 const out=M.annotateLines(src)
 assert.match(out,/<p data-olw-line="2">一<\/p>/)
 assert.match(out,/<ul data-olw-line="4">\n <li data-olw-line="5">a<\/li>/)
 assert.match(out,/<IMG data-olw-line="7" src="x.png" \/>/)
 assert.match(out,/<span>inline<\/span>/)
 assert.match(out,/<script>"<p>"<\/script><template><p>t<\/p><\/template>/)
 assert.match(out,/<p data-olw-line="9">forged<\/p>$/) // no duplicate attribute
 assert.equal(out.replace(/ data-olw-line="\d+"/g,''),src.replace(' data-olw-line="9"',''))
 assert.equal(M.annotateLines(''),'')
})

test('renderPreview hydrates and sanitizes a copy and never changes the source',async()=>{
 const source=`<p>前</p>\r\n<img src="${rel}" alt="a" onerror="bad()">\r\n<script>bad()</script><a href="https://example.com">連結</a><iframe src="https://example.com"></iframe>`
 const copy=source
 const seen=[]
 const r=await M.renderPreview(source,{clean,resolveHtml:async h=>{seen.push(h);return hydrate(h)}})
 assert.equal(source,copy)
 assert.equal(seen.length,1)
 assert.doesNotMatch(seen[0],/\r/) // resolver sees the editor's LF text with line anchors
 assert.match(seen[0],new RegExp(`<img data-olw-line="2" src="${rel}"`))
 assert.ok(r.html.includes(pixel))
 assert.ok(!r.html.includes(rel))
 assert.match(r.html,/data-olw-line="1"/)
 assert.doesNotMatch(r.html,/bad\(|href=|<iframe|<script/)
 assert.equal(r.error,null)
})

test('renderPreview falls back to the unresolved copy when resolveHtml fails',async()=>{
 const src=`<p><img src="${rel}"></p>`
 const thrown=await M.renderPreview(src,{clean,resolveHtml:async()=>{throw Error('missing attachment')}})
 assert.ok(thrown.error); assert.ok(thrown.html.includes(rel))
 const wrong=await M.renderPreview(src,{clean,resolveHtml:()=>null})
 assert.equal(wrong.error,'resolve'); assert.ok(wrong.html.includes(rel))
 const none=await M.renderPreview(src,{clean})
 assert.equal(none.error,null); assert.ok(none.html.includes(rel))
})

test('preview queue debounces and drops results overtaken by newer edits',async()=>{
 const applied=[], timers=[]
 let release=[]
 const q=M.createPreviewQueue({
  render:v=>new Promise(r=>release.push(()=>r(v.toUpperCase()))),
  apply:(r,v)=>applied.push([r,v]),
  setTimer:(f)=>{timers.push(f);return timers.length},clearTimer:id=>{timers[id-1]=null}
 })
 q.schedule('a',{immediate:true})
 q.schedule('b'); q.schedule('c')
 for(const f of timers)f?.()
 assert.equal(release.length,2) // 'a' immediately, 'b' was debounced away, 'c' after the delay
 release[1](); await wait(0)
 release[0](); await wait(0) // the slow, older render resolves last and is ignored
 assert.deepEqual(applied,[['C','c']])
 q.close(); q.schedule('d',{immediate:true}); await wait(0)
 assert.equal(release.length,2)
})

test('scroll mapping interpolates between anchors in both directions',()=>{
 const anchors=[{line:3,top:100},{line:10,top:400},{line:10,top:500},{line:20,top:350},{line:30,top:900}]
 const pts=M.scrollPoints(anchors,40,800)
 assert.deepEqual(pts,[[1,0],[3,100],[10,400],[30,800],[41,800]])
 assert.equal(M.lineToPreview(pts,1),0)
 assert.equal(M.lineToPreview(pts,6.5),250)
 assert.equal(M.lineToPreview(pts,20),600)
 assert.equal(M.lineToPreview(pts,99),800)
 assert.equal(M.previewToLine(pts,250),6.5)
 assert.equal(M.previewToLine(pts,800),30)
 assert.equal(M.previewToLine(pts,-5),1)
 assert.deepEqual(M.scrollPoints([],5,0),[[1,0],[6,0]])
 assert.equal(M.previewToLine(M.scrollPoints([],5,0),0),1)
 assert.equal(M.interpolate([],3),0)
})

test('preview document helpers: shell, write, anchors, highlight and click target',()=>{
 const shell=M.previewShell(en)
 assert.match(shell,/default-src 'none'; img-src data: blob:/)
 assert.match(shell,/name="olw-split"/)
 assert.doesNotMatch(shell,/<script/)
 const d=new JSDOM(shell).window.document
 assert.equal(M.writePreview(new JSDOM('<p>x</p>').window.document,'<p>y</p>'),false) // not our shell
 assert.ok(M.writePreview(d,'<ul data-olw-line="1"><li data-olw-line="2">a</li><li data-olw-line="3"><b>b</b></li></ul><p data-olw-line="5">c</p>',3))
 assert.equal(d.querySelector('.olw-active').textContent,'b')
 assert.equal(M.highlightLine(d,4).getAttribute('data-olw-line'),'3')
 assert.equal(M.highlightLine(d,2).textContent,'a')
 assert.equal(d.querySelectorAll('.olw-active').length,1)
 assert.equal(M.lineOf(d.querySelector('b')),3)
 assert.equal(M.lineOf(d.body),null)
 assert.deepEqual(M.previewAnchors(d).map(a=>a.line),[1,2,3,5]) // sorted by line; jsdom reports every top as 0
 assert.equal(M.clampRatio('0.05'),.2); assert.equal(M.clampRatio('x'),.5); assert.equal(M.clampRatio(.6),.6)
})

test('strings are bilingual',()=>{
 for(const [id,v] of Object.entries(M.splitStrings)){assert.ok(v[0]&&v[1]&&v[0]!==v[1],id)}
 assert.equal(M.say(zh,'preview'),'即時預覽')
 assert.equal(M.say(en,'sync'),'Sync scrolling')
})

test('SplitEditor writes only source text back, never the hydrated preview',async()=>{
 const host=document.createElement('div'); document.body.append(host)
 const r=M.createRoot(host)
 const changes=[], resolved=[]
 const source=`<p>開頭</p>\r\n<img src="${rel}" alt="圖">\r\n<p>結尾</p>`
 const resolveHtml=async h=>{resolved.push(h);return hydrate(h)}
 await M.act(async()=>r.render(M.React.createElement(M.SplitEditor,{t:en,value:source,change:h=>changes.push(h),resolveHtml})))
 await M.act(async()=>{await wait(10)})
 assert.equal(changes.length,0) // mounting and previewing never writes
 assert.ok(resolved.length>=1)
 const frame=host.querySelector('iframe')
 assert.equal(frame.getAttribute('sandbox'),'allow-same-origin')
 assert.match(frame.getAttribute('srcdoc'),/Content-Security-Policy/)
 assert.equal(host.querySelector('[role=separator]').getAttribute('aria-valuenow'),'50')
 assert.ok(host.textContent.includes('Live preview'))

 const view=M.EditorView.findFromDOM(host.querySelector('.cm-editor'))
 assert.equal(view.state.doc.toString(),source.replace(/\r\n/g,'\n'))
 const at=view.state.doc.toString().indexOf('結尾')+2
 await M.act(async()=>{view.dispatch({changes:{from:at,insert:'！'}});await wait(200)})
 assert.deepEqual(changes,[source.replace('結尾','結尾！')]) // CRLF and relative path preserved
 assert.ok(changes.every(h=>!h.includes('data:')))
 assert.ok(resolved.at(-1).includes('結尾！'))

 // an external replacement updates the editor without echoing through change()
 await M.act(async()=>r.render(M.React.createElement(M.SplitEditor,{t:en,value:'<p>新的</p>',change:h=>changes.push(h),resolveHtml})))
 assert.equal(view.state.doc.toString(),'<p>新的</p>')
 assert.equal(changes.length,1)

 // keyboard resize is clamped and persisted
 const sep=host.querySelector('[role=separator]')
 await M.act(async()=>{sep.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'End',bubbles:true}))})
 assert.equal(sep.getAttribute('aria-valuenow'),'80')
 assert.equal(localStorage.getItem('olw.split.ratio'),'0.8')
 await M.act(async()=>r.unmount())
 host.remove()
})

test('SplitEditor works without resolveHtml and reports resolver failures',async()=>{
 for(const resolveHtml of [undefined,async()=>{throw Error('x')}]){
  const host=document.createElement('div'); document.body.append(host)
  const r=M.createRoot(host)
  await M.act(async()=>r.render(M.React.createElement(M.SplitEditor,{t:zh,value:`<img src="${rel}">`,change:()=>assert.fail('no write'),resolveHtml})))
  await M.act(async()=>{await wait(10)})
  assert.equal(!!host.querySelector('.split-warn'),!!resolveHtml)
  assert.ok(host.textContent.includes('即時預覽'))
  await M.act(async()=>r.unmount())
  host.remove()
 }
})

// ---- Long multi-picture posts: late pictures, repaints and clean-up -------------------------
// jsdom has no layout, so both scrollers and the picture heights are simulated: 40 paragraphs
// each followed by a picture whose height the test controls.
const nextFrame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
function fakeScroll(el,extra={}){
 let top=0
 Object.defineProperty(el,'scrollTop',{configurable:true,get:()=>top,set:v=>{top=v}})
 for(const [k,get] of Object.entries(extra))Object.defineProperty(el,k,{configurable:true,get})
}
const long=Array.from({length:40},(_,i)=>`<p>段落 ${i}</p>\n<img src="https://img.example/${i}.png">`).join('\n')
async function mountLong(){
 localStorage.setItem('olw.split.sync','1')
 const host=document.createElement('div'); document.body.append(host)
 const root=M.createRoot(host), changes=[]
 const render=value=>M.act(async()=>root.render(M.React.createElement(M.SplitEditor,{t:en,value,change:h=>changes.push(h)})))
 await render(long)
 const frame=host.querySelector('iframe'), doc=frame.contentDocument
 const view=M.EditorView.findFromDOM(host.querySelector('.cm-editor'))
 fakeScroll(view.scrollDOM)
 const layout={image:0}
 doc.open(); doc.write(frame.getAttribute('srcdoc')); doc.close()
 const sc=doc.scrollingElement||doc.documentElement
 fakeScroll(sc,{scrollHeight:()=>40*(30+layout.image)+200,clientHeight:()=>200})
 frame.contentWindow.HTMLElement.prototype.getBoundingClientRect=function(){
  const line=Number(this.getAttribute('data-olw-line')||1), block=Math.floor((line-1)/2)
  return {top:block*(30+layout.image)+(line%2?0:30)-sc.scrollTop}
 }
 await M.act(async()=>{await wait(10);frame.dispatchEvent(new dom.window.Event('load'));await nextFrame()})
 assert.equal(doc.querySelectorAll('img').length,40)
 const fire=(target,type)=>target.dispatchEvent(new (target.ownerDocument||target).defaultView.Event(type))
 const scrollEditor=async top=>{view.scrollDOM.scrollTop=top;fire(view.scrollDOM,'scroll');await nextFrame()}
 const picturesArrive=async(height,type='load')=>{
  layout.image=height
  for(const img of doc.querySelectorAll('img'))fire(img,type)
  await nextFrame()
 }
 const close=async()=>{await M.act(async()=>root.unmount());host.remove()}
 return {host,frame,doc,sc,view,changes,render,fire,scrollEditor,picturesArrive,close,layout}
}

test('late pictures realign the preview with the source line being read',async()=>{
 const x=await mountLong()
 await x.scrollEditor(400)
 const before=x.sc.scrollTop
 assert.ok(before>0)
 await x.picturesArrive(300)
 const after=x.sc.scrollTop
 assert.ok(after>before*5,`preview followed the pictures: ${before} -> ${after}`)
 assert.equal(x.view.scrollDOM.scrollTop,400,'the pane in use stays put')
 await x.picturesArrive(0,'error')
 assert.equal(x.sc.scrollTop,before)
 assert.equal(x.changes.length,0)
 await x.close()
})

test('a layout shift scrolling the preview does not take over; real preview input does',async()=>{
 const x=await mountLong()
 await x.scrollEditor(400)
 x.layout.image=300
 x.fire(x.doc.querySelector('img'),'load')
 x.sc.scrollTop=5 // scroll anchoring / clamping, not the reader
 x.fire(x.doc,'scroll'); await nextFrame()
 assert.equal(x.view.scrollDOM.scrollTop,400)
 assert.ok(x.sc.scrollTop>5)
 x.fire(x.doc,'wheel'); x.sc.scrollTop=2000; x.fire(x.doc,'scroll'); await nextFrame()
 const followed=x.view.scrollDOM.scrollTop
 assert.notEqual(followed,400)
 await x.picturesArrive(600)
 assert.equal(x.sc.scrollTop,2000,'the preview now leads')
 assert.notEqual(x.view.scrollDOM.scrollTop,followed)
 await x.close()
})

test('pictures do not move anything while sync is off',async()=>{
 const x=await mountLong()
 await x.scrollEditor(400)
 const top=x.sc.scrollTop
 await M.act(async()=>x.host.querySelector('.split-sync input').click())
 await x.picturesArrive(300)
 assert.deepEqual([x.view.scrollDOM.scrollTop,x.sc.scrollTop],[400,top])
 localStorage.setItem('olw.split.sync','1')
 await x.close()
})

test('repaints reserve the size of loaded pictures in the preview only',async()=>{
 const x=await mountLong()
 const [first,second]=x.doc.querySelectorAll('img')
 for(const [img,w,h] of [[first,800,600],[second,1,1]]){
  Object.defineProperties(img,{naturalWidth:{value:w},naturalHeight:{value:h}})
  x.fire(img,'load')
 }
 // the displayed src was swapped by the picture cache; the article URL stays the key
 first.setAttribute('data-olw-src',first.getAttribute('src')); first.setAttribute('src',pixel)
 await M.act(async()=>{x.view.dispatch({changes:{from:x.view.state.doc.length,insert:'<p>末</p>'}});await wait(200)})
 const [a,b]=x.doc.querySelectorAll('img')
 assert.deepEqual([a.getAttribute('width'),a.getAttribute('height')],['800','600'])
 assert.equal(b.hasAttribute('width'),false) // placeholder sized
 assert.equal(x.changes.length,1)
 assert.doesNotMatch(x.changes[0],/width=|height=|data:/)
 await x.close()
})

test('a replaced draft drops the pending preview and unmounting removes every listener',async()=>{
 const x=await mountLong()
 await M.act(async()=>{x.view.dispatch({changes:{from:0,insert:'<p>舊稿</p>'}})})
 await x.render('<p>另一篇</p>')
 await M.act(async()=>{await wait(200)})
 assert.equal(x.doc.body.textContent,'另一篇')
 assert.equal(x.doc.querySelector('.olw-active')?.textContent,'另一篇')
 const removed=[]
 for(const [name,target] of [['preview',x.doc],['editor',x.view.dom],['scroller',x.view.scrollDOM]]){
  const native=target.removeEventListener.bind(target)
  target.removeEventListener=(type,...rest)=>{removed.push(`${name}:${type}`);native(type,...rest)}
 }
 await x.close()
 for(const key of ['scroll','load','error','click','wheel','pointerdown','touchstart','keydown'])assert.ok(removed.includes('preview:'+key),key)
 for(const key of ['wheel','pointerdown','touchstart','keydown'])assert.ok(removed.includes('editor:'+key),key)
 assert.ok(removed.includes('scroller:scroll'))
 assert.equal(x.doc.__olwSplit,undefined)
})
