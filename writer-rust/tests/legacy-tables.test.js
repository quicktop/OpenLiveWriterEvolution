// legacy-tables.js with the real Tiptap table extensions (same stack as ui.jsx), in jsdom.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 if(!(k in globalThis)||k==='window'||k==='document')Object.defineProperty(globalThis,k,{value:k==='requestAnimationFrame'?(f=>setTimeout(f,0)):k==='cancelAnimationFrame'?clearTimeout:dom.window[k],configurable:true,writable:true})

const {Editor,getHTMLFromFragment}=await import('@tiptap/core')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {visualExtensions}=await import('../toolbar.js')
const {tableExtensions,setCellBackground}=await import('../article-tools.js')
const {fidelityExtensions,starterKitOptions}=await import('../fidelity.js')
const {prepareTable,legacyTableExtensions,stripLegacyMarkers}=await import('../legacy-tables.js')

const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...fidelityExtensions((zh,en)=>en),...legacyTableExtensions]
const plain=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...fidelityExtensions((zh,en)=>en)]

function open(source,{ext=extensions,check=true}={}){
 const prep=prepareTable(source,check?{extensions:ext}:{})
 assert.ok(prep,'adapter accepts '+source.slice(0,60))
 const editor=new Editor({extensions:ext,content:prep.html})
 assert.equal(editor.state.doc.childCount,1)
 assert.equal(editor.state.doc.child(0).type.name,'table')
 const html=()=>getHTMLFromFragment(editor.state.doc.content,editor.schema)
 return {prep,editor,html,save:()=>prep.restore(html())}
}
// position inside the first paragraph of cell (row,col) of the first table
function cellPos(editor,row,col){
 let found=null,r=-1
 editor.state.doc.descendants((node,pos)=>{
  if(found!=null)return false
  if(node.type.name==='tableRow'){r++;let c=-1;node.forEach((cell,off)=>{c++;if(r===row&&c===col)found=pos+1+off+2})}
 })
 return found
}
const cellEnd=(editor,row,col)=>{const p=cellPos(editor,row,col)-1;return p+editor.state.doc.nodeAt(p).nodeSize-1}
const typeIn=(editor,row,col,text)=>editor.chain().setTextSelection(cellEnd(editor,row,col)).insertContent(text).run()

const wordpress=`<figure class="wp-block-table is-style-stripes"><table class="has-fixed-layout" style="border-collapse:collapse">
 <thead>
  <tr><th>Name</th><th style="text-align:right">Price</th></tr>
 </thead>
 <tbody>
  <tr><td>Apple <strong>red</strong></td><td style="text-align:right;background-color:#eee">1&nbsp;€</td></tr>
  <tr><td>Pear</td><td style="text-align:right;background-color:#eee">2</td></tr>
 </tbody>
</table><figcaption class="wp-element-caption">Fruit</figcaption></figure>`

const olw=`<table cellspacing="0" cellpadding="2" width="400" border="1"><tbody>
<tr>
<td valign="top" width="200">a</td>
<td valign="top" width="200" align="center">b</td></tr>
<tr>
<td valign="top" width="200">c</td>
<td valign="top" width="200">&nbsp;</td></tr></tbody></table>`

const excel=`<table border=0 cellpadding=0 cellspacing=0 width=128 style='border-collapse:collapse;width:96pt'>
 <col width=64 span=2 style='width:48pt'>
 <tr height=20 style='height:15.0pt'>
  <td height=20 class=xl65 width=64 style='height:15.0pt;width:48pt'>Q1</td>
  <td class=xl66 align=right width=64 style='width:48pt'>10</td>
 </tr>
 <tr height=20 style='height:15.0pt'>
  <td height=20 class=xl65 style='height:15.0pt'>Q2</td>
  <td class=xl66 align=right>20</td>
 </tr>
</table>`

const word=`<div align=center><table class=MsoTableGrid border=1 cellspacing=0 cellpadding=0 style='border-collapse:collapse;border:none'>
 <tr>
  <td width=295 valign=top style='width:221.4pt;border:solid windowtext 1.0pt;padding:0cm 5.4pt 0cm 5.4pt'>
  <p class=MsoNormal>Alpha</p>
  </td>
  <td width=295 valign=top style='width:221.4pt;border:solid windowtext 1.0pt;border-left:none;padding:0cm 5.4pt 0cm 5.4pt'>
  <p class=MsoNormal>Beta</p>
  </td>
 </tr>
</table></div>`

test('canonical html is one Tiptap table that renders the source cells',()=>{
 for(const src of [wordpress,olw,excel,word]){
  const {editor,save}=open(src)
  assert.equal(save(),src,'untouched table restores byte for byte')
  editor.destroy()
 }
 const {prep}=open(wordpress)
 assert.match(prep.html,/^<table data-olw-legacy="[^"]+" style="border-collapse:collapse"><tbody><tr data-olw-legacy=[^>]+><th data-olw-legacy=[^>]+>Name<\/th>/)
 assert.doesNotMatch(prep.html,/figure|figcaption|thead/)
})

test('editing a WordPress cell keeps figure, caption, sections, classes and other cells',()=>{
 const {editor,save}=open(wordpress)
 typeIn(editor,1,0,'!')
 assert.equal(save(),wordpress.replace('<td>Apple <strong>red</strong></td>','<td>Apple <strong>red!</strong></td>'))
 editor.destroy()
})

test('edited inline cells stay inline; paragraph cells keep paragraphs and their whitespace',()=>{
 const a=open(olw)
 typeIn(a.editor,0,0,'1')
 assert.equal(a.save(),olw.replace('>a</td>','>a1</td>'))
 a.editor.destroy()
 const w=open(word)
 typeIn(w.editor,0,1,'2')
 assert.equal(w.save(),word.replace('<p class=MsoNormal>Beta</p>','<p class="MsoNormal">Beta2</p>'))
 w.editor.destroy()
})

test('Excel table: colgroup, legacy attributes and row heights survive a cell edit',()=>{
 const {editor,save}=open(excel)
 typeIn(editor,1,1,'5')
 assert.equal(save(),excel.replace('>20</td>','>205</td>'))
 editor.destroy()
})

test('cell background change patches only that cell style',()=>{
 const {editor,save}=open(wordpress)
 editor.chain().setTextSelection(cellPos(editor,2,0)).run()
 assert.ok(setCellBackground(editor,'#ffcc00'))
 assert.equal(save(),wordpress.replace('<tr><td>Pear</td>','<tr><td style="background-color: rgb(255, 204, 0)">Pear</td>'))
 editor.destroy()
})

test('Word cell style edit keeps shorthands and declarations the browser does not know',()=>{
 const src=`<table style='border-collapse:collapse'><tr><td style='border:solid windowtext 1.0pt;mso-border-alt:solid windowtext .5pt;padding:0cm 5.4pt 0cm 5.4pt'><p class=MsoNormal>x</p></td><td>y</td></tr></table>`
 const {editor,save}=open(src)
 editor.chain().setTextSelection(cellPos(editor,0,0)).run()
 assert.ok(setCellBackground(editor,'#00ff00'))
 assert.equal(save(),src.replace(`style='border:solid windowtext 1.0pt;mso-border-alt:solid windowtext .5pt;padding:0cm 5.4pt 0cm 5.4pt'`,'style="border:solid windowtext 1.0pt;mso-border-alt:solid windowtext .5pt;padding:0cm 5.4pt 0cm 5.4pt;background-color: rgb(0, 255, 0)"'))
 editor.destroy()
})

test('alignment edits write back to the align attribute or the style that held them',()=>{
 const o=open(olw)
 o.editor.chain().setTextSelection(cellPos(o.editor,0,1)).setCellAttribute('align','right').run()
 assert.equal(o.save(),olw.replace('align="center">b','align="right">b'))
 o.editor.destroy()
 const w=open(wordpress)
 w.editor.chain().setTextSelection(cellPos(w.editor,0,1)).setCellAttribute('align','center').run()
 assert.equal(w.save(),wordpress.replace('<th style="text-align:right">','<th style="text-align:center">'))
 w.editor.destroy()
})

test('adding a row copies the neighbouring row and cell markup into the right section',()=>{
 const {editor,save}=open(wordpress)
 editor.chain().setTextSelection(cellPos(editor,1,0)).addRowAfter().run()
 typeIn(editor,2,0,'Kiwi')
 const out=save()
 assert.equal(out,wordpress.replace('  <tr><td>Pear</td>','  <tr><td>Kiwi</td><td style="text-align:right;background-color:#eee"></td></tr>\n  <tr><td>Pear</td>'))
 assert.doesNotMatch(out,/data-olw-legacy/)
 editor.destroy()
})

test('deleting a row and a column; colgroup is dropped when the column count changes',()=>{
 const r=open(olw)
 r.editor.chain().setTextSelection(cellPos(r.editor,0,0)).deleteRow().run()
 assert.equal(r.save(),olw.replace(/<tbody>\n<tr>\n<td valign="top" width="200">a<\/td>\n<td valign="top" width="200" align="center">b<\/td><\/tr>\n/,'<tbody>\n'))
 r.editor.destroy()
 const c=open(excel)
 c.editor.chain().setTextSelection(cellPos(c.editor,0,1)).deleteColumn().run()
 const out=c.save()
 assert.doesNotMatch(out,/<col /)
 assert.doesNotMatch(out,/>10<|>20</)
 assert.match(out,/<tr height=20 style='height:15.0pt'>\n  <td height=20 class=xl65 width=64 style='height:15.0pt;width:48pt'>Q1<\/td>\n <\/tr>/)
 c.editor.destroy()
})

test('merging and splitting cells rewrites colspan and keeps the cell markup',()=>{
 const m=open(olw)
 const a=cellPos(m.editor,1,0),b=cellPos(m.editor,1,1)
 m.editor.commands.setCellSelection({anchorCell:a-2,headCell:b-2})
 assert.ok(m.editor.commands.mergeCells())
 assert.equal(m.save(),olw.replace('<td valign="top" width="200">c</td>\n<td valign="top" width="200">&nbsp;</td>','<td valign="top" width="200" colspan="2"><p>c</p><p>&nbsp;</p></td>'))
 m.editor.destroy()
 const merged='<table class="t">\n<tr><td class="x" colspan="2">ab</td></tr>\n<tr><td class="x">c</td><td class="y">d</td></tr>\n</table>'
 const s=open(merged)
 s.editor.chain().setTextSelection(cellPos(s.editor,0,0)).splitCell().run()
 assert.equal(s.save(),merged.replace('<td class="x" colspan="2">ab</td>','<td class="x">ab</td><td class="x"></td>'))
 s.editor.destroy()
})

test('toggling the header row renames cells and keeps their attributes',()=>{
 const {editor,save}=open(olw)
 editor.chain().setTextSelection(cellPos(editor,0,0)).toggleHeaderRow().run()
 assert.equal(save(),olw.replace('<td valign="top" width="200">a</td>\n<td valign="top" width="200" align="center">b</td>','<th valign="top" width="200">a</th>\n<th valign="top" width="200" align="center">b</th>'))
 editor.destroy()
})

test('without legacyTableExtensions or TableFormatting, cell edits still map by position',()=>{
 const {editor,save}=open(wordpress,{ext:plain})
 typeIn(editor,2,0,'s')
 assert.equal(save(),wordpress.replace('<td>Pear</td>','<td>Pears</td>'))
 editor.destroy()
})

test('whitelist mode (no extensions passed) accepts simple tables and refuses unknown markup',()=>{
 const {editor,save}=open(wordpress,{check:false})
 typeIn(editor,1,0,'?')
 assert.equal(save(),wordpress.replace('<strong>red</strong>','<strong>red?</strong>'))
 editor.destroy()
 assert.ok(prepareTable(word))
 assert.equal(prepareTable('<table><tr><td><span class="x">a</span></td></tr></table>'),null)
 assert.equal(prepareTable('<table><tr><td><span style="mso-x:1">a</span></td></tr></table>'),null)
})

test('unsafe or lossy tables are refused',()=>{
 const refuse=[
  '<table><tr><td><table><tr><td>a</td><td rowspan="2">b</td></tr><tr><td colspan="2">c</td></tr></table></td></tr></table>',
  '<table><tr><td><blockquote><table><tr><td>x</td></tr></table></blockquote></td></tr></table>',
  '<table><tr><td>a<!-- note --></td></tr></table>',
  '<table><tr><td><p class=MsoNormal>a<o:p></o:p></p></td></tr></table>',
  '<table><tr><td>a</td><td rowspan="2">b</td></tr><tr><td colspan="2">c</td></tr></table>',
  '<table><tr><td rowspan="3">a</td></tr><tr></tr></table>',
  '<table><thead><tr><td rowspan="2">a</td></tr></thead><tbody><tr><td>b</td></tr></tbody></table>',
  '<table><tr><td>a</td></tr>',
  '<table><!-- x --><tr><td>a</td></tr></table>',
  '<table><tr><td><script>x()</script></td></tr></table>',
  '<table><tr><td><b>open</td></tr></table>',
  '<div><table><tr><td>a</td></tr></table><p>more</p></div>',
  '<table><tr><td>a</td></tr></table><table><tr><td>b</td></tr></table>',
  '<table><tr><td colspan="0">a</td></tr></table>',
  '<table></table>',
  '<p>no table</p>'
 ]
 for(const src of refuse)assert.equal(prepareTable(src,{extensions}),null,src)
})

test('Word tables with paragraph classes pass the exact check; stripLegacyMarkers cleans pasted copies',()=>{
 assert.ok(prepareTable(word,{extensions}))
 assert.equal(stripLegacyMarkers('<table data-olw-legacy="L1"><tr data-olw-legacy=\'x\'><td data-olw-legacy=a>data-olw-legacy="keep"</td></tr></table>'),'<table><tr><td>data-olw-legacy="keep"</td></tr></table>')
})

test('restore throws when the edited html has no table',()=>{
 const {prep}=open(olw)
 assert.throws(()=>prep.restore('<p>gone</p>'))
})
