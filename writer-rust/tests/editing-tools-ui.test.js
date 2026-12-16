// EditingTools (α40 #1) in jsdom: undo/redo across real CodeMirror remounts (native history
// first, then the draft timeline through apply), Ctrl+Z fallback keymap, find/replace panel with
// highlights and one-step undo, and the format painter on a real TipTap editor. In-memory bundle.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','Event','MouseEvent','KeyboardEvent','InputEvent','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','localStorage','DOMRect','Range','Text','CustomEvent','Window','HTMLSelectElement','DocumentFragment','Selection','ClipboardEvent','DragEvent','FocusEvent'])
 if(!(k in g)||['navigator','localStorage'].includes(k))Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
g.IS_REACT_ACT_ENVIRONMENT=true
dom.window.Range.prototype.getClientRects=()=>[];dom.window.Range.prototype.getBoundingClientRect=()=>({left:0,right:0,top:0,bottom:0,width:0,height:0})
dom.window.HTMLElement.prototype.getClientRects=function(){return []}
dom.window.document.elementFromPoint=()=>null
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=await build({
 stdin:{contents:`export {EditingTools,useEditingStatus} from './EditingTools.jsx'
export {editing} from './editing-tools.js'
export {sourceExtensions} from './editor-experience.js'
export {EditorView,basicSetup} from 'codemirror'
export {html} from '@codemirror/lang-html'
export {Editor} from '@tiptap/core'
export {default as StarterKit} from '@tiptap/starter-kit'
export {TextSelection} from '@tiptap/pm/state'
export {default as React,act} from 'react'
export {createRoot} from 'react-dom/client'`,resolveDir:root,loader:'jsx'},
 bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].text).toString('base64'))
test.after(()=>{M.editing.history.clear();dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const en=(_,e)=>e
const wait=ms=>M.act(async()=>{await new Promise(r=>setTimeout(r,ms))})
const click=el=>M.act(async()=>{assert.ok(el,'element exists');el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))})
const byLabel=(box,label)=>[...box.querySelectorAll('[aria-label]')].find(e=>e.getAttribute('aria-label')===label)??null
function typeInto(input,value){
 const set=Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set
 return M.act(async()=>{set.call(input,value);input.dispatchEvent(new dom.window.Event('input',{bubbles:true}))})
}

// A tiny host imitating ui.jsx: draft state, mode, keyed remounts and apply().
function host(initial){
 const box=document.createElement('div');document.body.append(box)
 const r=M.createRoot(box)
 const app={html:initial,key:0,mode:1,view:null,editor:null,applied:[]}
 const sourceHost=document.createElement('div');document.body.append(sourceHost)
 function mountSource(){
  app.view?.destroy()
  app.view=new M.EditorView({parent:sourceHost,doc:app.html,extensions:[M.basicSetup,...M.sourceExtensions,M.html(),
   M.EditorView.updateListener.of(u=>{if(u.docChanged)app.html=u.state.doc.toString()})]})
 }
 const apply=h=>{app.applied.push(h);app.html=h;app.key++;if(app.mode!==0)mountSource();else app.editor?.commands.setContent(h,{emitUpdate:false})}
 function render(){
  return M.act(async()=>r.render(M.React.createElement(M.EditingTools,{t:en,mode:app.mode,editor:app.editor,draftId:'d1',html:app.html,apply,toolbar:true})))
 }
 return {app,box,render,mountSource,unmount:()=>M.act(()=>{app.view?.destroy();r.unmount();box.remove();sourceHost.remove()})}
}
let current=null
const run=async fn=>{await M.act(async()=>{fn()});await current.render()}
const typeCM=(view,text)=>{view.dispatch({changes:{from:view.state.doc.length,insert:text},userEvent:'input.type'});return current.render()}

test('undo spans remounts: native first, then the draft timeline; Ctrl+Z falls through',async()=>{
 const h=host('<p>one</p>');current=h
 await h.render();h.mountSource();await h.render()
 await typeCM(h.app.view,' two');await wait(650)                     // snapshot after idle
 await typeCM(h.app.view,' three');await wait(650)
 // Remount (mode switch): native history is gone, the timeline still has the steps.
 h.mountSource();await h.render()
 assert.equal(M.editing.status().canUndo,true)
 await run(()=>M.editing.undo())
 assert.equal(h.app.html,'<p>one</p> two')
 assert.equal(h.app.applied.length,1)
 // Native edit after a timeline step: native undo first, no remount.
 await typeCM(h.app.view,'!');await wait(10)
 await run(()=>M.editing.undo())
 assert.equal(h.app.html,'<p>one</p> two');assert.equal(h.app.applied.length,1)
 // Ctrl+Z in the editor with empty native history uses the timeline.
 await wait(650)
 await run(()=>{h.app.view.contentDOM.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'z',code:'KeyZ',keyCode:90,ctrlKey:true,bubbles:true,cancelable:true}))})
 assert.equal(h.app.html,'<p>one</p>')
 await run(()=>M.editing.redo());assert.equal(h.app.html,'<p>one</p> two')
 await run(()=>M.editing.redo());assert.equal(h.app.html,'<p>one</p> two three')
 // Toolbar buttons reflect status.
 await wait(5)
 assert.equal(byLabel(h.box,'Redo').disabled,true);assert.equal(byLabel(h.box,'Undo').disabled,false)
 await h.unmount()
 M.editing.history.clear()
})

test('find/replace panel: regex across lines, highlights, replace all as one undo step',async()=>{
 const h=host('<p>貓 cat</p>\n<p>Cat 貓</p>');current=h
 await h.render();h.mountSource();await h.render()
 await M.act(async()=>{M.editing.openFind({replace:true})})
 const find=byLabel(h.box,'Find'),repl=byLabel(h.box,'Replace with')
 assert.ok(find&&repl)
 await typeInto(find,'cat');await wait(160)
 assert.match(h.box.querySelector('.olw-find-count').textContent,/of 2/)
 assert.equal(h.app.view.dom.querySelectorAll('.olw-find-hit').length,2)
 await click(byLabel(h.box,'Use regular expression'))
 await typeInto(find,'</p>\\n<p>');await wait(160)
 assert.match(h.box.querySelector('.olw-find-count').textContent,/1 of 1/)
 await click(byLabel(h.box,'Match across paragraphs (paragraph break = \\n)'))
 await wait(160)
 assert.equal(h.box.querySelector('.olw-find-count').textContent,'No results')
 await click(byLabel(h.box,'Match across paragraphs (paragraph break = \\n)'))
 await typeInto(find,'(c)at');await wait(160)
 await typeInto(repl,'$1og');await click([...h.box.querySelectorAll('button')].find(b=>b.textContent==='Replace all'));await h.render()
 assert.equal(h.app.html,'<p>貓 cog</p>\n<p>Cog 貓</p>')
 assert.match(h.box.querySelector('.olw-find-note').textContent,/Replaced 2/)
 await run(()=>M.editing.undo())
 assert.equal(h.app.html,'<p>貓 cat</p>\n<p>Cat 貓</p>')
 // Invalid regex reports instead of throwing; Escape closes and clears highlights.
 await typeInto(find,'(');await wait(160)
 assert.equal(find.getAttribute('aria-invalid'),'true')
 await typeInto(find,'貓');await wait(160)
 await M.act(async()=>{find.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}))})
 assert.equal(h.box.querySelector('.olw-find'),null)
 assert.equal(h.app.view.dom.querySelectorAll('.olw-find-hit').length,0)
 await h.unmount()
 M.editing.history.clear()
})

test('visual editor: painter once/sticky, find across paragraphs and fallback registration',async()=>{
 const el=document.createElement('div');document.body.append(el)
 const editor=new M.Editor({element:el,extensions:[M.StarterKit],content:'<p><strong><em>粗斜</em></strong> 一般</p><p>第二段 一般</p>'})
 const h=host('<p>x</p>');current=h;h.app.mode=0;h.app.editor=editor
 await h.render()
 const sel=(a,b)=>editor.view.dispatch(editor.state.tr.setSelection(M.TextSelection.create(editor.state.doc,a,b)))
 sel(1,3)
 await M.act(async()=>{M.editing.painter('once')})
 assert.equal(M.editing.status().painter,'once')
 assert.ok(h.box.querySelector('.olw-painter-hint'))
 assert.ok(editor.view.dom.classList.contains('olw-painting'))
 sel(4,6);await M.act(async()=>{M.editing.paint()})
 assert.match(editor.getHTML(),/<strong><em>一般<\/em><\/strong><\/p><p>第二段/)
 await wait(5)
 assert.equal(M.editing.status().painter,'off')
 // Sticky stays armed until Escape.
 sel(1,3);await M.act(async()=>{M.editing.painter('sticky')})
 const second=editor.state.doc.firstChild.nodeSize
 sel(second+1,second+4);await M.act(async()=>{M.editing.paint()})
 assert.equal(M.editing.status().painter,'sticky')
 await M.act(async()=>{editor.view.dom.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))})
 await wait(5)
 assert.equal(M.editing.status().painter,'off')
 // Find across paragraphs in the visual editor, then replace one.
 await M.act(async()=>{M.editing.openFind({replace:true})})
 const find=byLabel(h.box,'Find')
 await click(byLabel(h.box,'Use regular expression'))
 await typeInto(find,'一般\\n第二');await wait(160)
 assert.match(h.box.querySelector('.olw-find-count').textContent,/1 of 1/)
 assert.ok(editor.view.dom.querySelector('.olw-find-hit'))
 await typeInto(byLabel(h.box,'Replace with'),'一般，第二');await click([...h.box.querySelectorAll('button')].find(b=>b.textContent==='Replace'))
 await wait(5)
 assert.equal(editor.state.doc.childCount,1);assert.match(editor.state.doc.textContent,/一般，第二段/)
 // Native undo restores both paragraphs in one step.
 await run(()=>M.editing.undo())
 assert.equal(editor.state.doc.childCount,2)
 await M.act(async()=>{M.editing.closeFind()})
 await h.unmount();editor.destroy();el.remove()
})
