import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {JSDOM} from 'jsdom'

async function load(){
 const {outputFiles}=await build({
  stdin:{contents:`export {HtmlBlockEditor} from './HtmlBlockEditor.jsx'
   export {createElement, act} from 'react'
   export {createRoot} from 'react-dom/client'`,resolveDir:fileURLToPath(new URL('../',import.meta.url))},
  bundle:true,write:false,format:'esm',loader:{'.css':'empty'},
  plugins:[{name:'externals',setup(b){
   b.onResolve({filter:/^(react|react-dom\/client|parse5)$/},a=>({path:import.meta.resolve(a.path),external:true}))
  }}],
 })
 return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
}
const mod=load()

function setup(){
 const dom=new JSDOM('<main></main>',{url:'https://localhost/'})
 const {window}=dom
 globalThis.window=window
 globalThis.document=window.document
 globalThis.IS_REACT_ACT_ENVIRONMENT=true
 window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
 window.HTMLDialogElement.prototype.close=function(){this.open=false}
 return dom
}
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const button=label=>[...document.querySelectorAll('button')].find(b=>b.textContent===label)
const en=(_,e)=>e,zh=z=>z
const NESTED='<table border="1"><tr><td>Outer<table><tr><td>Inner</td></tr></table></td></tr></table>'

async function mount(props){
 const dom=setup()
 const {HtmlBlockEditor,createElement,act,createRoot}=await mod
 const root=createRoot(document.querySelector('main'))
 const calls={apply:[],close:0}
 const all={t:en,html:NESTED,delay:5,apply:async s=>{calls.apply.push(s);return true},close:()=>calls.close++,...props}
 await act(async()=>root.render(createElement(HtmlBlockEditor,all)))
 const area=()=>document.querySelector('textarea')
 async function type(value){
  await act(async()=>{
   const set=Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype,'value').set
   set.call(area(),value)
   area().dispatchEvent(new dom.window.Event('input',{bubbles:true}))
  })
 }
 async function click(label){await act(async()=>{button(label).dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))})}
 async function key(k,opts={}){await act(async()=>{area().dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...opts}))})}
 async function settle(){await act(async()=>{await wait(30)})}
 return {dom,act,root,calls,area,type,click,key,settle,unmount:()=>act(async()=>root.unmount())}
}

test('opens modal with source left and sandboxed no-network preview right',async()=>{
 const m=await mount({})
 try{
  const dlg=document.querySelector('dialog.hblock')
  assert.ok(dlg.open)
  assert.equal(m.area().value,NESTED)
  const frame=document.querySelector('iframe.hblock-preview')
  assert.equal(frame.getAttribute('sandbox'),'')
  assert.equal(frame.getAttribute('referrerpolicy'),'no-referrer')
  const doc=frame.getAttribute('srcdoc')
  assert.match(doc,/default-src 'none'/)
  assert.match(doc,/Outer<table><tbody><tr><td>Inner/)
  assert.ok(button('Apply').disabled,'nothing to apply yet')
  assert.ok(button('Undo').disabled)
 }finally{await m.unmount()}
})

test('live preview follows edits, stays inert, and shows an empty state when nothing visual',async()=>{
 const m=await mount({})
 try{
  await m.type('<p onclick="x()">Hi <img src="https://cdn.test/a.png" alt="Cat"></p><script>bad()</script>')
  await m.settle()
  const doc=document.querySelector('iframe.hblock-preview').getAttribute('srcdoc')
  assert.match(doc,/<p>Hi <span class="olw-ph" data-kind="image">Cat<\/span><\/p>/)
  assert.doesNotMatch(doc,/cdn\.test|onclick|bad\(\)/)
  const notes=[...document.querySelectorAll('.hblock-findings li')].map(li=>li.textContent).join('\n')
  assert.match(notes,/<script>/)
  assert.match(notes,/on\* event attributes/)
  assert.match(notes,/remote resources/)
  await m.type('<script>only()</script>')
  await m.settle()
  assert.equal(document.querySelector('iframe'),null)
  assert.match(document.querySelector('.hblock-empty').textContent,/Nothing visual/)
 }finally{await m.unmount()}
})

test('undo, redo and revert through buttons and keyboard; original always reachable',async()=>{
 const m=await mount({})
 try{
  await m.type('<p>one</p>')
  await m.act(async()=>{await wait(800)}) // separate history entries
  await m.type('<p>two</p>')
  assert.equal(m.area().value,'<p>two</p>')
  await m.click('Undo')
  assert.equal(m.area().value,'<p>one</p>')
  await m.key('z',{ctrlKey:true})
  assert.equal(m.area().value,NESTED)
  assert.ok(button('Undo').disabled)
  await m.key('y',{ctrlKey:true})
  assert.equal(m.area().value,'<p>one</p>')
  await m.key('Z',{ctrlKey:true,shiftKey:true})
  assert.equal(m.area().value,'<p>two</p>')
  await m.click('Revert to original')
  assert.equal(m.area().value,NESTED)
  assert.ok(button('Apply').disabled)
  await m.click('Undo')
  assert.equal(m.area().value,'<p>two</p>','revert itself is undoable')
 }finally{await m.unmount()}
})

test('rapid typing merges into one undo step',async()=>{
 const m=await mount({})
 try{
  await m.type('<p>a</p>');await m.type('<p>ab</p>');await m.type('<p>abc</p>')
  await m.click('Undo')
  assert.equal(m.area().value,NESTED)
 }finally{await m.unmount()}
})

test('apply passes the exact source and closes; false keeps the dialog open',async()=>{
 let answer=false; const m_calls=[]
 const m=await mount({apply:async s=>{m_calls.push(s);return answer}})
 try{
  const edited='  <table><tr><td>x</td></tr></table>\n'
  await m.type(edited)
  await m.click('Apply')
  assert.deepEqual(m_calls,[edited])
  assert.equal(m.calls.close,0)
  assert.match(document.querySelector('.hblock-status').textContent,/Not applied/)
  assert.equal(m.area().value,edited)
  answer=true
  await m.key('Enter',{ctrlKey:true})
  assert.deepEqual(m_calls,[edited,edited])
  assert.equal(m.calls.close,1)
 }finally{await m.unmount()}
})

test('apply that throws keeps the dialog open with the reason',async()=>{
 const m=await mount({apply:async()=>{throw new Error('locked')}})
 try{
  await m.type('<p>x</p>')
  await m.click('Apply')
  assert.equal(m.calls.close,0)
  assert.match(document.querySelector('.hblock-status').textContent,/Could not apply: locked/)
  assert.equal(button('Apply').disabled,false)
 }finally{await m.unmount()}
})

test('empty source requires explicit deletion and editing resets the confirmation',async()=>{
 const m=await mount({t:zh})
 try{
  await m.type('')
  await m.click('套用')
  assert.ok(button('刪除此區塊'))
  assert.equal(m.calls.apply.length,0)
  await m.type('<p>keep</p>')
  assert.equal(button('刪除此區塊'),undefined)
  await m.type('  ')
  await m.click('套用')
  await m.click('刪除此區塊')
  assert.deepEqual(m.calls.apply,['  '])
  assert.equal(m.calls.close,1)
 }finally{await m.unmount()}
})

test('structural errors need a second explicit confirmation',async()=>{
 const m=await mount({})
 try{
  await m.type('<table><tr><td><div>x</td></tr></table>')
  await m.settle()
  await m.click('Apply')
  assert.deepEqual(m.calls.apply,[])
  assert.match(document.querySelector('.hblock-ask').textContent,/structural problems/)
  assert.ok(button('Apply anyway'))
  await m.click('Apply anyway')
  assert.deepEqual(m.calls.apply,['<table><tr><td><div>x</td></tr></table>'])
  assert.equal(m.calls.close,1)
 }finally{await m.unmount()}
})

test('cancel closes when clean; with edits it asks to discard (also on Escape)',async()=>{
 let m=await mount({})
 try{await m.click('Cancel');assert.equal(m.calls.close,1)}finally{await m.unmount()}
 m=await mount({})
 try{
  await m.type('<p>changed</p>')
  await m.act(async()=>{document.querySelector('dialog').dispatchEvent(new m.dom.window.Event('cancel',{cancelable:true}))})
  assert.equal(m.calls.close,0)
  assert.match(document.querySelector('.hblock-ask').textContent,/not applied/)
  await m.type('<p>changed again</p>')
  assert.equal(document.querySelector('.hblock-ask'),null,'editing dismisses the prompt')
  await m.click('Cancel')
  await m.click('Discard changes')
  assert.equal(m.calls.close,1)
  assert.deepEqual(m.calls.apply,[])
 }finally{await m.unmount()}
})

test('busy apply locks the editor; Traditional Chinese labels',async()=>{
 let release
 const m=await mount({t:zh,apply:()=>new Promise(r=>{release=r})})
 try{
  assert.ok(document.querySelector('h2').textContent==='編輯 HTML 區塊')
  await m.type('<p>中文</p>')
  await m.click('套用')
  assert.ok(button('套用').disabled&&button('取消').disabled)
  assert.equal(m.area().readOnly,true)
  assert.equal(document.querySelector('.hblock-status').textContent,'套用中…')
  await m.act(async()=>{release(undefined);await wait(0)})
  assert.equal(m.calls.close,1)
 }finally{await m.unmount()}
})
