import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>')
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 if(!(k in globalThis)||k==='window'||k==='document')Object.defineProperty(globalThis,k,{value:k==='requestAnimationFrame'?(f=>setTimeout(f,0)):k==='cancelAnimationFrame'?clearTimeout:dom.window[k],configurable:true,writable:true})

const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {fidelityExtensions,starterKitOptions,prepare,serialize,unchanged,fidelityMessage,tidyOutput}=await import('../fidelity.js')

const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...fidelityExtensions((zh,en)=>en)]
function open(html){
 const session=prepare(html,extensions)
 const editor=new Editor({extensions,content:session.content})
 return {session,editor,save:()=>serialize(session,editor.state.doc)}
}
// position just inside the top-level node at index i
function inside(editor,i){let pos=0;for(let k=0;k<i;k++)pos+=editor.state.doc.child(k).nodeSize;return pos+1}
function textEnd(editor,i){return inside(editor,i)+editor.state.doc.child(i).content.size}

const gutenberg='<!-- wp:paragraph -->\r\n<p>第一段 <b>粗</b>&nbsp;文字</p>\r\n<!-- /wp:paragraph -->\r\n\r\n'+
 '<!-- wp:heading {"level":3} -->\r\n<h3 class="wp-block-heading" id="x">標題</h3>\r\n<!-- /wp:heading -->\r\n\r\n'+
 '<!-- wp:list -->\n<ul class="wp-block-list"><!-- wp:list-item -->\n<li>甲</li>\n<!-- /wp:list-item --></ul>\n<!-- /wp:list -->\n\n'+
 '<!-- wp:paragraph {"align":"center"} -->\n<p class="has-text-align-center" style="color:#c00">置中</p>\n<!-- /wp:paragraph -->\n\n'+
 '<!-- wp:html --><style>.x{color:red}</style><!-- /wp:html -->\n<!--more-->\n'+
 '<!-- wp:paragraph -->\n<p>最後</p>\n<!-- /wp:paragraph -->\n'

test('untouched documents round-trip byte for byte',()=>{
 const samples=[
  gutenberg,
  'Classic line one\n\nSecond <a href="https://example.com">link</a>  \n\n<pre>  keep\n\tspaces  </pre>\n',
  '<p>a</p><div class="callout" data-x="1"><p>b</p></div>\n<table><tr><td>1</td></tr></table><script>x()</script>',
  '<p>unclosed<div>broken</p></div>stray</span> & < tail',
  '  \n<ul>\n  <li>one</li>\n  <li><p>two</p></li>\n</ul>\n\n<blockquote><p>q</p></blockquote>\n<hr>\n<img src="a.png" alt="A">',
  '',
  '<!-- only a comment -->'
 ]
 for(const html of samples){
  const {editor,save,session}=open(html)
  assert.equal(save(),html,JSON.stringify(html))
  assert.ok(unchanged(session,editor.state.doc))
  editor.destroy()
 }
})

test('editing one Gutenberg paragraph keeps its wrapper and every other block',()=>{
 const {editor,save}=open(gutenberg)
 editor.chain().setTextSelection(textEnd(editor,0)).insertContent('！').run()
 const out=save()
 assert.equal(out,gutenberg.replace('<p>第一段 <b>粗</b>&nbsp;文字</p>','<p>第一段 <strong>粗</strong>&nbsp;文字！</p>'))
 editor.destroy()
})

test('styled paragraphs keep class and style when edited',()=>{
 const {editor,save}=open(gutenberg)
 const idx=[...Array(editor.state.doc.childCount).keys()].find(i=>editor.state.doc.child(i).textContent==='置中')
 editor.chain().setTextSelection(textEnd(editor,idx)).insertContent('2').run()
 const out=save()
 const edited=out.match(/<p class="has-text-align-center" style="([^"]+)">置中2<\/p>/)
 assert.ok(edited,out)
 assert.match(edited[1],/color/)
 assert.equal(out.replace(edited[0],''),gutenberg.replace('<p class="has-text-align-center" style="color:#c00">置中</p>',''))
 editor.destroy()
})

test('changing block type regenerates the Gutenberg delimiter',()=>{
 const {editor,save}=open(gutenberg)
 editor.chain().setTextSelection(inside(editor,0)).setHeading({level:2}).run()
 const out=save()
 assert.match(out,/^<!-- wp:heading -->\n<h2>第一段 <strong>粗<\/strong>&nbsp;文字<\/h2>\n<!-- \/wp:heading -->\r\n\r\n<!-- wp:heading \{"level":3\} -->/)
 assert.ok(out.endsWith(gutenberg.slice(gutenberg.indexOf('\r\n\r\n<!-- wp:heading {"level":3}'))))
 editor.destroy()
})

test('new paragraphs in Gutenberg posts get delimiters; split keeps the original wrapper',()=>{
 const {editor,save}=open(gutenberg)
 editor.chain().setTextSelection(textEnd(editor,0)).splitBlock().insertContent('新段落').run()
 const out=save()
 assert.ok(out.startsWith('<!-- wp:paragraph -->\r\n<p>第一段 <b>粗</b>&nbsp;文字</p>\r\n<!-- /wp:paragraph -->\r\n\r\n<!-- wp:paragraph -->\n<p>新段落</p>\n<!-- /wp:paragraph -->'),out)
 assert.ok(out.endsWith(gutenberg.slice(gutenberg.indexOf('\r\n\r\n<!-- wp:heading'))))
 editor.destroy()
})

test('unsafe blocks are protected, reported, and survive edits elsewhere',()=>{
 const html='<p>edit me</p>\n<div class="callout"><p>keep</p></div>\n<!-- note -->\n<p onclick="x()">handler</p>\n<ul><li><b>a</b><!-- c --></li></ul>'
 const {editor,save,session}=open(html)
 assert.equal(session.report.protected,3)
 assert.equal(session.report.comments,1)
 assert.equal(editor.state.doc.childCount,5)
 assert.match(fidelityMessage(session.report,(zh,en)=>en),/3 block/)
 editor.chain().setTextSelection(textEnd(editor,0)).insertContent('!').run()
 assert.equal(save(),html.replace('edit me','edit me!'))
 editor.destroy()
})

test('classic bare paragraphs stay unwrapped and whitespace between blocks is kept',()=>{
 const html='First classic paragraph\r\n\r\nSecond one with <em>style</em>\r\n\r\nline one\nline two\n\n<pre>  a\n    b</pre>\n'
 const {editor,save}=open(html)
 editor.chain().setTextSelection(textEnd(editor,1)).insertContent(' more').run()
 assert.equal(save(),html.replace('</em>',' more</em>'))
 editor.destroy()
})

test('deleting a block removes only that block and its leading whitespace',()=>{
 const html='<p>a</p>\n\n<p>b</p>\n<!-- x -->\n<p>c</p>\n'
 const {editor,save}=open(html)
 const from=inside(editor,1)-1
 editor.chain().deleteRange({from,to:from+editor.state.doc.child(1).nodeSize}).run()
 assert.equal(save(),'<p>a</p>\n<!-- x -->\n<p>c</p>\n')
 editor.destroy()
})

test('pasted HTML cannot forge protected source or block identity',()=>{
 const {editor,save}=open('<p>a</p>')
 editor.chain().setTextSelection(textEnd(editor,0)).insertContent('<div data-olw-raw data-olw-source="&lt;script&gt;bad()&lt;/script&gt;">x</div><p data-olw-key="k1">y</p>').run()
 const out=save()
 assert.doesNotMatch(out,/script|olw/)
 editor.destroy()
})

test('list output uses plain list items',()=>{
 assert.equal(tidyOutput('<ul><li><p>a</p></li><li><p>b</p><ul><li><p>c</p></li></ul></li></ul>'),'<ul><li>a</li><li><p>b</p><ul><li>c</li></ul></li></ul>')
})

test('works with the toolbar extensions: alignment, tables and text styles',async t=>{
 let visualExtensions
 try{({visualExtensions}=await import('../toolbar.js'))}catch{t.skip('toolbar.js not available');return}
 const all=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...fidelityExtensions((zh,en)=>en)]
 const html='<p style="text-align: center; color: red">中</p>\n<table><tbody><tr><td><p>1</p></td></tr></tbody></table>\n<p><span style="color: #2980b9">藍</span> x</p>\n<!--more-->'
 const session=prepare(html,all)
 const editor=new Editor({extensions:all,content:session.content})
 assert.equal(serialize(session,editor.state.doc),html)
 assert.equal(session.report.protected,1) // Tiptap tables add colgroup/min-width: kept as source
 editor.chain().setTextSelection(1).setTextAlign('right').run()
 const out=serialize(session,editor.state.doc)
 assert.match(out,/^<p style="[^"]*text-align: right[^"]*">中<\/p>\n<table>/)
 assert.doesNotMatch(out.split('\n')[0],/center/)
 assert.ok(out.endsWith(html.slice(html.indexOf('\n'))))
 editor.destroy()
})
