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


const {prepareTable,legacyTableExtensions}=await import('../legacy-tables.js')
const {visualExtensions}=await import('../toolbar.js')
const {layoutExtensions}=await import('../layout-blocks.js')
const {tableExtensions}=await import('../article-tools.js')
const {tableAdvancedExtensions}=await import('../table-advanced.js')
const {blockPreview}=await import('../html-block-preview.js')
const {blockAt,replaceBlock,insertBlock}=await import('../visual-blocks.js')
const {blockTemplateHtml}=await import('../block-templates.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions(undefined,blockPreview)]
function open(t,html,adapters={prepareTable}){
 const session=prepare(html,extensions,adapters)
 const editor=new Editor({extensions,content:session.content})
 t.after(()=>editor.destroy())
 assert.equal(serialize(session,editor.state.doc),html)
 return {session,editor,save:()=>serialize(session,editor.state.doc)}
}
const grid='<!-- wp:html -->\r\n<div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin:12px 0 16px;">\r\n<div style="background-color:#e8f5e9; border-left:4px solid #4caf50;"><p style="margin:0 0 6px 0;">優點 &amp; 缺點</p></div><div>總結</div></div>\r\n<!-- /wp:html -->'
test('edit a word in a grid without changing HTML entities, CSS, bare text or WordPress comments',t=>{
 const {editor,save,session}=open(t,grid)
 assert.equal(session.report.protected,0)
 assert.equal(editor.state.doc.firstChild.type.name,'olwDiv')
 editor.view.dispatch(editor.state.tr.insertText('好',3,4))
 assert.equal(save(),grid.replace('優','好'))
 editor.commands.undo()
 assert.equal(save(),grid)
})
test('HTML modal edits one atomic block, rejects stale changes and restores on undo',t=>{
 const html='<section data-author="x"><p>custom</p></section>'
 const {editor,session,save}=open(t,html)
 assert.equal(editor.view.dom.querySelector('iframe')?.getAttribute('sandbox'),'')
 const target=blockAt(editor,session,0)
 assert.equal(replaceBlock(editor,session,extensions,target,grid),true)
 assert.equal(save(),grid)
 assert.equal(replaceBlock(editor,session,extensions,target,html+'!'),false)
 editor.commands.undo()
 assert.equal(save(),html)
})
for(const block of ['<section data-x="1">raw</section>',grid,'<table><tbody><tr><td>A</td></tr></tbody></table>']){
 test('empty source deletes only the target and supports undo/redo: '+block.slice(0,16),t=>{
  const before='<p>前文</p>',after='<p>後文</p>',html=before+block+after
  const {editor,session,save}=open(t,html)
  const target=blockAt(editor,session,editor.state.doc.firstChild.nodeSize)
  assert.ok(replaceBlock(editor,session,extensions,target,' \n '))
  assert.equal(save(),before+after)
  assert.equal(replaceBlock(editor,session,extensions,target,''),false)
  editor.commands.undo()
  assert.equal(save(),html)
  editor.commands.redo()
  assert.equal(save(),before+after)
 })
}
test('deleting the only block leaves an editable document',t=>{
 const {editor,session,save}=open(t,grid)
 assert.ok(replaceBlock(editor,session,extensions,blockAt(editor,session,0),''))
 assert.equal(save(),'')
 assert.equal(editor.state.doc.firstChild.type.name,'paragraph')
 editor.commands.undo()
 assert.equal(save(),grid)
})
for(const kind of ['tip','warning','summary','pros-cons','two-columns','download'])test('editable template '+kind,t=>{
 const html=blockTemplateHtml(kind,{title:'標題',body:'文字',left:'甲',right:'乙',url:'https://example.org/',linkText:'下載'},{headings:['優點','缺點']})
 const {editor,session,save}=open(t,'')
 assert.ok(insertBlock(editor,session,extensions,html))
 assert.equal(editor.state.doc.firstChild.type.name,'olwDiv')
 assert.equal(save(),html)
})

const table='<!-- wp:table -->\r\n<figure class="wp-block-table"><table style="width:100%"><tbody><tr><td>一</td><td>二</td></tr></tbody></table><figcaption>說明</figcaption></figure>\r\n<!-- /wp:table -->'
test('legacy Gutenberg table accepts text and column edits, reopens with no internal IDs',t=>{
 const {editor,save}=open(t,table)
 assert.equal(editor.state.doc.firstChild.type.name,'table')
 editor.view.dispatch(editor.state.tr.insertText('甲',4,5))
 assert.equal(save(),table.replace('一','甲'))
 assert.ok(editor.commands.addColumnAfter())
 const html=save()
 assert.doesNotMatch(html,/data-olw-legacy/)
 assert.match(html,/<figcaption>說明<\/figcaption>/)
 const again=open(t,html)
 assert.equal(again.editor.state.doc.firstChild.firstChild.childCount,3)
})
test('nested table with overlapping cells remains intact in sandbox preview',t=>{
 const {editor}=open(t,'<table><tr><td><table><tr><td>a</td><td rowspan="2">b</td></tr><tr><td colspan="2">c</td></tr></table></td></tr></table>')
 assert.equal(editor.state.doc.firstChild.type.name,'olwRaw')
 assert.equal(editor.view.dom.querySelector('iframe').getAttribute('sandbox'),'')
})

test('edited table settings and column widths persist across reopening',t=>{
 const {editor,save}=open(t,table)
 editor.commands.setTextSelection(4)
 editor.commands.updateAttributes('table',{id:'stats',class:'compact',dir:'rtl'})
 editor.commands.updateAttributes('tableCell',{colwidth:[130],dir:'ltr'})
 const node=open(t,save()).editor.state.doc.firstChild
 assert.equal(node.attrs.id,'stats')
 assert.equal(node.attrs.class,'compact')
 assert.equal(node.attrs.dir,'rtl')
 assert.equal(node.firstChild.firstChild.attrs.dir,'ltr')
 assert.deepEqual(node.firstChild.firstChild.attrs.colwidth,[130])
})
