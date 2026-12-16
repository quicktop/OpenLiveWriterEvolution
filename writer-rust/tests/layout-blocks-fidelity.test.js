import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

// Integration with fidelity.js as the parent wires it: layoutExtensions before fidelityExtensions.
// Divs with only block children are editable without parent changes; divs with bare inline
// text need the parent's serializeNode to apply tidyLayoutHtml (checked separately below).
const dom=new JSDOM('<!doctype html><body></body>')
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 if(!(k in globalThis)||k==='window'||k==='document')Object.defineProperty(globalThis,k,{value:k==='requestAnimationFrame'?(f=>setTimeout(f,0)):k==='cancelAnimationFrame'?clearTimeout:dom.window[k],configurable:true,writable:true})

const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {layoutExtensions}=await import('../layout-blocks.js')

const extensions=[StarterKit.configure(starterKitOptions),...layoutExtensions,...fidelityExtensions((zh,en)=>en)]
function open(html){
 const session=prepare(html,extensions)
 const editor=new Editor({extensions,content:session.content})
 return {session,editor,save:()=>serialize(session,editor.state.doc)}
}

const cards='<p>前言</p>\n\n<div class="cards" style="display:grid;grid-template-columns:repeat(2,1fr);gap:12px">\n'+
 ' <div class="card" style="padding:8px;border:1px solid #ccc"><h3>甲</h3><p>第一</p></div>\n'+
 ' <div class="card" style="padding:8px;border:1px solid #ccc"><h3>乙</h3><ul><li>一</li><li>二</li></ul></div>\n</div>\n\n<p>結尾</p>\n'

test('block-only layout divs are editable and untouched source stays byte-identical', ()=>{
 const {session,editor,save}=open(cards)
 assert.equal(session.report.protected,0)
 assert.equal(editor.state.doc.child(1).type.name,'olwDiv')
 assert.equal(save(),cards)
 editor.destroy()
})

test('editing text inside a card keeps the grid and card styles', ()=>{
 const {editor,save}=open(cards)
 let at=-1
 editor.state.doc.descendants((n,pos)=>{if(at<0&&n.isText&&n.text==='第一')at=pos+n.nodeSize})
 editor.commands.setTextSelection(at)
 editor.commands.insertContent('段')
 const out=save()
 // edited blocks are regenerated; ProseMirror writes style via style.cssText
 const d=dom.window.document.createElement('div');d.innerHTML=out
 const grid=d.querySelector('div.cards')
 assert.equal(grid.style.display,'grid')
 assert.equal(grid.style.gap,'12px')
 assert.equal(grid.style.gridTemplateColumns,'repeat(2,1fr)')
 const card=grid.querySelector('div.card')
 assert.equal(card.style.padding,'8px')
 assert.equal(card.innerHTML,'<h3>甲</h3><p>第一段</p>')
 assert.equal(grid.querySelectorAll('div.card').length,2)
 assert.ok(out.startsWith('<p>前言</p>\n\n'))
 assert.ok(out.endsWith('\n\n<p>結尾</p>\n'))
 editor.destroy()
})

test('divs with unsafe styles or editor-only attributes stay protected source', ()=>{
 for(const html of ['<div style="position:fixed;top:0"><p>x</p></div>','<div onclick="x()"><p>x</p></div>','<div data-olw-raw=""><p>x</p></div>']){
  const {session,editor,save}=open(html)
  assert.equal(session.report.protected,1,html)
  assert.equal(save(),html)
  editor.destroy()
 }
})
