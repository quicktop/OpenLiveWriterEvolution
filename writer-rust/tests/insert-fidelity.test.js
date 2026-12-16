import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const {window}=new JSDOM('<!doctype html><body></body>')
for(const key of ['window','document','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver']){
 globalThis[key]=window[key]
}
globalThis.requestAnimationFrame=callback=>setTimeout(callback,0)
globalThis.cancelAnimationFrame=clearTimeout

const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {fidelityExtensions,insertProtectedHtml,prepare,serialize,starterKitOptions}=await import('../fidelity.js')
const extensions=[StarterKit.configure(starterKitOptions),...fidelityExtensions((zh,en)=>en)]

test('Gutenberg sibling payload and nested comments stay together as one atomic block',()=>{
 const group='<!-- wp:my_plugin/group -->\r\n<!-- wp:paragraph -->\r\n<p>one</p>\r\n<!-- /wp:paragraph -->\r\n<p>two</p>\r\n<!-- /wp:my_plugin/group -->'
 const html=group+'\r\n\r\n<p>outside</p>'
 const session=prepare(html,extensions)
 const editor=new Editor({extensions,content:session.content})
 try{
  assert.equal(editor.state.doc.firstChild.type.name,'olwRaw')
  assert.equal(editor.state.doc.firstChild.attrs.source,group)
  const end=editor.state.doc.content.size-1
  editor.commands.insertContentAt(end,'!')
  assert.equal(serialize(session,editor.state.doc),html.replace('outside','outside!'))
 }finally{editor.destroy()}
})

test('editing a simple Gutenberg block keeps namespaced delimiters and attributes',()=>{
 const html='<!-- wp:my_plugin/message {"tone":"info"} -->\r\n<p>one</p>\r\n<!-- /wp:my_plugin/message -->'
 const session=prepare(html,extensions)
 const editor=new Editor({extensions,content:session.content})
 try{
  editor.commands.insertContentAt(4,'!')
  assert.equal(serialize(session,editor.state.doc),html.replace('one</p>','one!</p>'))
 }finally{editor.destroy()}
})

test('the generated more marker survives visual insertion',()=>{
 const session=prepare('<p>Intro</p>',extensions)
 const editor=new Editor({extensions,content:session.content})
 try{
  editor.commands.setTextSelection(6)
  assert.equal(insertProtectedHtml(editor,'<!--more-->'),true)
  assert.match(serialize(session,editor.state.doc),/<p>Intro<\/p>\n<!--more-->/)
 }finally{editor.destroy()}
})
