// alpha.36 #1: ExistingDetails / ResponsiveConsent in jsdom, plus fidelity media labels.
import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><main></main>',{url:'https://localhost/'})
const {window}=dom
for(const k of ['window','document','navigator','Node','HTMLElement','Element','getComputedStyle','MutationObserver','Event'])
 if(!(k in globalThis)||['window','document','navigator','Event'].includes(k))Object.defineProperty(globalThis,k,{value:window[k],configurable:true,writable:true})
globalThis.IS_REACT_ACT_ENVIRONMENT=true
window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
window.HTMLDialogElement.prototype.close=function(){this.open=false}

const {outputFiles}=await build({
 stdin:{contents:`export {ExistingDetails,ResponsiveConsent} from './ExistingDetails.jsx'
  export {createElement, act} from 'react'
  export {createRoot} from 'react-dom/client'`,resolveDir:fileURLToPath(new URL('../',import.meta.url))},
 bundle:true,write:false,format:'esm',loader:{'.css':'empty'},
 plugins:[{name:'external',setup(b){b.onResolve({filter:/^(react|react-dom\/client|parse5|@tiptap\/pm\/history)$/},a=>({path:import.meta.resolve(a.path),external:true}))}}],
})
const {ExistingDetails,ResponsiveConsent,createElement,act,createRoot}=await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
const {blockPictures}=await import('../existing-images.js')

const url='https://example.org/a.jpg'
const wpImage=`<!-- wp:image {"id":12,"linkDestination":"none"} -->\n<figure class="wp-block-image"><img src="${url}" alt="舊"/><figcaption class="wp-element-caption">說明</figcaption></figure>\n<!-- /wp:image -->`
const t=(_,en)=>en
const flush=()=>new Promise(r=>setTimeout(r,0))
const button=label=>[...document.querySelectorAll('button')].find(b=>b.textContent===label)
const field=name=>document.querySelector(`[name="${name}"]`)
function type(el,value){
 const proto=el.tagName==='TEXTAREA'?window.HTMLTextAreaElement.prototype:window.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value)
 el.dispatchEvent(new window.Event('input',{bubbles:true}))
}
const targetOf=(source,index=0)=>({pos:7,index,source,...blockPictures(source)[index]})

async function mount(Component,props){
 const root=createRoot(document.querySelector('main'))
 await act(async()=>root.render(createElement(Component,props)))
 return root
}

test('edit alt, caption and link and receive the complete patched block',async()=>{
 const applied=[];let closed=0
 const root=await mount(ExistingDetails,{t,target:targetOf(wpImage),close:()=>closed++,apply:s=>{applied.push(s)}})
 try{
  assert.equal(document.querySelector('dialog').open,true)
  assert.equal(field('alt').value,'舊')
  assert.equal(field('caption').value,'說明')
  assert.equal(button('Apply').disabled,true)
  await act(async()=>{type(field('alt'),'新');type(field('caption'),'新說明');type(field('href'),'https://l.test/p')})
  assert.match(document.querySelector('.ed-summary').textContent,/Alt text.*Caption.*Link/)
  await act(async()=>{button('Apply').click();await flush()})
  assert.equal(applied.length,1)
  assert.equal(applied[0],wpImage
   .replace('"linkDestination":"none"','"linkDestination":"custom"')
   .replace(`<img src="${url}" alt="舊"/>`,`<a href="https://l.test/p"><img src="${url}" alt="新"/></a>`)
   .replace('>說明<','>新說明<'))
  assert.equal(closed,1)
 }finally{await act(async()=>root.unmount())}
})

test('invalid link blocks apply; a refused apply keeps the dialog open',async()=>{
 let closed=0
 const root=await mount(ExistingDetails,{t,target:targetOf(wpImage),close:()=>closed++,apply:async()=>false})
 try{
  await act(async()=>type(field('href'),'javascript:alert(1)'))
  assert.match(document.querySelector('[role=alert]').textContent,/Invalid link/)
  assert.equal(button('Apply').disabled,true)
  await act(async()=>type(field('href'),'/ok'))
  await act(async()=>{button('Apply').click();await flush()})
  assert.match(document.querySelector('[role=alert]').textContent,/block changed/)
  assert.equal(closed,0)
 }finally{await act(async()=>root.unmount())}
})

test('rich captions are edited as HTML, inline images cannot gain a caption',async()=>{
 const rich=`<figure><img src="${url}"><figcaption>由 <em>我</em></figcaption></figure>`
 let got=null
 let root=await mount(ExistingDetails,{t,target:targetOf(rich),close:()=>{},apply:s=>{got=s}})
 try{
  assert.equal(field('caption').tagName,'TEXTAREA')
  await act(async()=>type(field('caption'),'由 <div>x</div>'))
  assert.match(document.querySelector('[role=alert]').textContent,/inline markup/)
  await act(async()=>type(field('caption'),'由 <strong>我</strong>'))
  await act(async()=>{button('Apply').click();await flush()})
  assert.equal(got,rich.replace('<em>我</em>','<strong>我</strong>'))
 }finally{await act(async()=>root.unmount())}
 root=await mount(ExistingDetails,{t,target:targetOf(`<p>x <img src="${url}"> y</p>`),close:()=>{},apply:()=>{}})
 try{
  assert.equal(field('caption').disabled,true)
  assert.equal(field('href').disabled,false)
 }finally{await act(async()=>root.unmount())}
})

test('stale target shows an error instead of fields',async()=>{
 const target={...targetOf(wpImage),src:'https://other.test/x.png'}
 const root=await mount(ExistingDetails,{t,target,close:()=>{},apply:()=>{throw Error('never')}})
 try{
  assert.equal(field('alt'),null)
  assert.match(document.querySelector('[role=alert]').textContent,/changed elsewhere/)
 }finally{await act(async()=>root.unmount())}
})

const picture=`<figure><picture><source type="image/avif" srcset="${url}.avif"><img src="${url}" srcset="${url} 1x, ${url}.2x 2x" alt="H"></picture><figcaption>C</figcaption></figure>`
test('responsive pictures: details list alternatives, replacement needs a checked consent',async()=>{
 let root=await mount(ExistingDetails,{t,target:targetOf(picture),close:()=>{},apply:()=>{}})
 try{
  assert.match(document.querySelector('.ed-responsive').textContent,/Responsive sources（2）/)
 }finally{await act(async()=>root.unmount())}
 const accepted=[]
 root=await mount(ResponsiveConsent,{t,target:targetOf(picture),close:()=>{},accept:x=>accepted.push(x)})
 try{
  assert.equal(button('Continue editing').disabled,true)
  await act(async()=>document.querySelector('input[type=checkbox]').click())
  await act(async()=>button('Continue editing').click())
  assert.equal(accepted.length,1)
  assert.equal(accepted[0].consent,true)
  assert.equal(accepted[0].index,0)
 }finally{await act(async()=>root.unmount())}
})

test('fidelity labels picture-only protected blocks without changing their source',async()=>{
 window.requestAnimationFrame=f=>setTimeout(f,0);globalThis.requestAnimationFrame=window.requestAnimationFrame
 globalThis.cancelAnimationFrame=clearTimeout
 const {Editor}=await import('@tiptap/react')
 const {default:StarterKit}=await import('@tiptap/starter-kit')
 const {fidelityExtensions,starterKitOptions,prepare,serialize,rawMedia}=await import('../fidelity.js')
 assert.deepEqual(rawMedia(wpImage),{kind:'image',images:1,caption:true})
 assert.equal(rawMedia(picture).kind,'image')
 assert.equal(rawMedia('<!-- wp:gallery --><figure><figure><img src="a"></figure><figure><img src="b"></figure></figure><!-- /wp:gallery -->').kind,'gallery')
 assert.equal(rawMedia('<div><img src="a"> text</div>'),null)
 assert.equal(rawMedia('<!-- wp:html --><script>x</script><!-- /wp:html -->'),null)
 const extensions=[StarterKit.configure(starterKitOptions),...fidelityExtensions(t)]
 const html=wpImage+'\n\n<!-- wp:paragraph -->\n<p>x</p>\n<!-- /wp:paragraph -->\n'
 const session=prepare(html,extensions)
 const editor=new Editor({extensions,content:session.content})
 try{
  const raw=editor.view.dom.querySelector('.olw-raw')
  assert.equal(raw.dataset.olwMedia,'image')
  assert.match(raw.querySelector('.olw-raw-label').textContent,/^Image：edit picture, caption, link and alt text/)
  assert.equal(serialize(session,editor.state.doc),html)
 }finally{editor.destroy()}
})
