import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>')
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 if(!(k in globalThis)||k==='window'||k==='document')Object.defineProperty(globalThis,k,{value:k==='requestAnimationFrame'?(f=>setTimeout(f,0)):k==='cancelAnimationFrame'?clearTimeout:dom.window[k],configurable:true,writable:true})

const {Editor,generateJSON,getSchema}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const L=await import('../layout-blocks.js')
const {layoutExtensions,LAYOUT_NODE,tidyLayoutHtml,sanitizeLayoutStyle,isLayoutStyleSafe,isEditorUiDiv}=L

// trailingNode off so getHTML shows only the content under test
const extensions=[StarterKit.configure({trailingNode:false}),...layoutExtensions]
const roundtrip=html=>{
 const editor=new Editor({extensions,content:html})
 const out=tidyLayoutHtml(editor.getHTML())
 editor.destroy()
 return out
}
// ProseMirror writes style through style.cssText, so compare against the same normalization.
const norm=html=>{const d=dom.window.document.createElement('div');d.innerHTML=html;for(const e of d.querySelectorAll('[style]'))e.style.cssText=e.getAttribute('style');return d.innerHTML}
const types=json=>{const out=[];const walk=n=>{out.push(n.type);(n.content||[]).forEach(walk)};walk(json);return out}

test('contract: exports and olwDiv schema / 介面契約', ()=>{
 assert.equal(LAYOUT_NODE,'olwDiv')
 assert.ok(Array.isArray(layoutExtensions))
 const schema=getSchema(extensions)
 const node=schema.nodes.olwDiv
 assert.ok(node)
 assert.deepEqual(Object.keys(node.spec.attrs).sort(),['class','id','style'])
 assert.ok(node.isInGroup('block'))
 assert.equal(node.spec.content,'block+')
 for(const f of ['tidyLayoutHtml','sanitizeLayoutStyle','isLayoutStyleSafe','isEditorUiDiv'])assert.equal(typeof L[f],'function')
})

test('grid of cards with headings, paragraphs and lists round-trips', ()=>{
 const html='<div class="cards" style="display:grid;grid-template-columns:repeat(3, 1fr);gap:16px">'+
  '<div class="card" style="padding:12px;border:1px solid #ddd;border-radius:8px;overflow:hidden"><h3>甲</h3><p>第一張</p></div>'+
  '<div class="card" id="c2" style="display:flex;flex-direction:column;gap:var(--wp--preset--spacing--20)"><h3>乙</h3><ul><li><p>一</p></li><li><p>二</p></li></ul></div></div>'
 assert.equal(roundtrip(html),norm(html))
 const json=generateJSON(html,extensions)
 assert.deepEqual(types(json).filter(t=>t==='olwDiv').length,3)
})

test('plain inline text, br and empty divs keep their markup', ()=>{
 for(const html of [
  '<div style="display:flex;gap:8px">純文字 <strong>粗體</strong> and <em>italic</em></div>',
  '<div><h2>Title</h2>trailing text</div>',
  '<div>line one<br>line two</div>',
  '<div style="clear:both"></div>',
  '<div><div style="flex:1">a</div><div style="flex:1">b</div></div>'
 ])assert.equal(roundtrip(html),norm(html),html)
})

test('implicit paragraphs: typing stays inside, Enter makes a real paragraph', ()=>{
 const editor=new Editor({extensions,content:'<div style="display:grid">abc</div>'})
 editor.commands.setTextSelection(5) // div 0, implicit p 1, text 2..5
 editor.commands.insertContent('d')
 assert.equal(tidyLayoutHtml(editor.getHTML()),norm('<div style="display:grid">abcd</div>'))
 editor.commands.splitBlock()
 editor.commands.insertContent('e')
 assert.equal(tidyLayoutHtml(editor.getHTML()),norm('<div style="display:grid">abcd<p>e</p></div>'))
 editor.destroy()
})

test('sanitizer keeps layout styles and drops unsafe ones / 只保留安全樣式', ()=>{
 assert.equal(sanitizeLayoutStyle('display:grid; gap: 1em'),'display:grid; gap: 1em')
 assert.ok(isLayoutStyleSafe('display:flex;justify-content:space-between;background:linear-gradient(#fff, #eee)'))
 assert.ok(isLayoutStyleSafe('--wp--style--block-gap:2rem;margin:0 auto'))
 for(const bad of ['position:fixed','z-index:9999','background:url(javascript:alert(1))','width:expression(alert(1))',
  'behavior:url(x.htc)','display:none','color:red\\;position:fixed','background-image:url(x.png)','transform:translate(0,-100vh)',
  'top:0','pointer-events:none','width:attr(x)','font-family:"a'])
  assert.equal(isLayoutStyleSafe(bad),false,bad)
 assert.equal(sanitizeLayoutStyle('display:grid;position:fixed;top:0;gap:4px'),'display:grid;gap:4px')
 assert.equal(sanitizeLayoutStyle('position:absolute'),null)
 assert.equal(sanitizeLayoutStyle(null),null)
 assert.equal(sanitizeLayoutStyle('font-family:"a;b", serif;color:red'),'font-family:"a;b", serif;color:red')
})

test('unsafe styles and unknown attributes are dropped on parse', ()=>{
 const out=roundtrip('<div onclick="alert(1)" data-x="1" style="display:flex;position:fixed;z-index:9" class="row 9bad" id="olwHack"><p>x</p></div>')
 assert.equal(out,norm('<div class="row" style="display:flex"><p>x</p></div>'))
})

test('editor UI divs never become layout blocks / 不吃編輯器介面 div', ()=>{
 const ui=[
  '<div class="olw-raw" data-olw-raw="" contenteditable="false"><span>label</span></div>',
  '<div data-node-view-wrapper=""><p>x</p></div>',
  '<div class="tableWrapper"><p>x</p></div>',
  '<div class="ProseMirror"><p>x</p></div>',
  '<div class="existing-picture"><p>x</p></div>'
 ]
 for(const html of ui)assert.ok(!types(generateJSON(html,extensions)).includes('olwDiv'),html)
 const el=dom.window.document.createElement('div')
 el.className='wp-block-group is-layout-flex'
 assert.equal(isEditorUiDiv(el),false)
 el.setAttribute('contenteditable','false')
 assert.equal(isEditorUiDiv(el),true)
})

test('JSON content with unsafe attrs is sanitized on render', ()=>{
 const editor=new Editor({extensions,content:{type:'doc',content:[{type:'olwDiv',attrs:{style:'display:grid;position:fixed',class:'a olw-x',id:'"bad'},content:[{type:'paragraph',content:[{type:'text',text:'t'}]}]}]}})
 assert.equal(editor.getHTML(),norm('<div class="a" style="display:grid"><p>t</p></div>'))
 const view=editor.view.dom.querySelector('[data-olw-layout]')
 assert.equal(view.getAttribute('style'),'display:grid')
 assert.equal(view.getAttribute('class'),'a')
 editor.destroy()
})

test('node view: div is its own contentDOM, marker only in the editor', ()=>{
 const editor=new Editor({extensions,content:'<div style="display:grid;grid-template-columns:1fr 1fr"><div><p>a</p></div><div><p>b</p></div></div>'})
 const grid=editor.view.dom.querySelector('[data-olw-layout]')
 assert.equal(grid.getAttribute('style'),'display:grid;grid-template-columns:1fr 1fr')
 assert.equal(grid.children.length,2)
 for(const c of grid.children){assert.equal(c.tagName,'DIV');assert.ok(c.hasAttribute('data-olw-layout'))}
 assert.ok(!editor.getHTML().includes('data-olw-layout'))
 editor.commands.command(({tr})=>{tr.setNodeMarkup(0,undefined,{...editor.state.doc.child(0).attrs,style:'display:flex'});return true})
 assert.equal(editor.view.dom.querySelector('[data-olw-layout]').getAttribute('style'),'display:flex')
 editor.destroy()
})

test('tidyLayoutHtml unwraps implicit paragraphs only', ()=>{
 assert.equal(tidyLayoutHtml('<div><p data-olw-implicit="">a <b>b</b></p><p>c</p></div>'),'<div>a <b>b</b><p>c</p></div>')
 assert.equal(tidyLayoutHtml('<div><p data-olw-implicit=""></p></div>'),'<div></div>')
 assert.equal(tidyLayoutHtml('<p style="text-align: center" data-olw-implicit="">x</p>'),'<p style="text-align: center">x</p>')
 assert.equal(tidyLayoutHtml('<p>plain</p>'),'<p>plain</p>')
})

test('stylesheet provides subtle hover outlines and implicit paragraph spacing', ()=>{
 const css=readFileSync(new URL('../layout-blocks.css',import.meta.url),'utf8')
 assert.match(css,/\[data-olw-layout\]:hover\{outline-color:rgba\(/)
 assert.match(css,/p\[data-olw-implicit\]\{margin:0\}/)
 assert.match(css,/\[data-theme=dark\]\) \.ProseMirror \[data-olw-layout\]:hover/)
})
