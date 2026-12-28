import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})

const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {visualExtensions}=await import('../toolbar.js')
const {tableExtensions}=await import('../article-tools.js')
const {tableAdvancedExtensions}=await import('../table-advanced.js')
const {layoutExtensions}=await import('../layout-blocks.js')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {prepareTable,legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions((zh,en)=>en)]

function open(t,html){
 const session=prepare(html,extensions,{prepareTable})
 const editor=new Editor({extensions,content:session.content})
 t.after(()=>editor.isDestroyed||editor.destroy())
 return {session,editor,save:()=>serialize(session,editor.state.doc)}
}
const at=(editor,text)=>{
 let pos=null
 editor.state.doc.descendants((n,p)=>{if(pos==null&&n.isText&&n.text.includes(text))pos=p+n.text.indexOf(text)})
 assert.ok(pos!=null,text)
 return pos
}
const block=(name,body,attrs='')=>'<!-- wp:'+name+attrs+' -->\r\n'+body+'\r\n<!-- /wp:'+name+' -->'
const wrap=body=>block('acme/card',body,' {"anchor":"widget"}')
const list='<ul><li>neighbor</li></ul>'
for(const [name,body,command,expected] of [
 ['quote','<p>target</p>','toggleBlockquote','<blockquote><p>target</p></blockquote>'],
 ['unquote','<blockquote><p>target</p></blockquote>','toggleBlockquote','<p>target</p>'],
 ['code','<p>target</p>','toggleCodeBlock','<pre><code>target</code></pre>'],
 ['uncode','<pre><code>target</code></pre>','toggleCodeBlock','<p>target</p>'],
 ['adjacent',list+wrap('<p>target</p>'),'toggleBulletList'],
 ['next',wrap('<p>target</p>')+list,'toggleBulletList'],
 ['multiple','<ul id="once"><li>target</li><li>second</li></ul>','toggleBulletList'],
 ['merge',wrap('<p>target</p>')+wrap('<p>second</p>'),'toggleBulletList']
])test(name,t=>{
 const source=body.includes('<!--')?body:wrap(body)
 const {editor,save}=open(t,source)
 const pos=at(editor,'target')
 editor.chain().setTextSelection(name==='merge'?{from:pos,to:at(editor,'second')+2}:pos)[command]().run()
 const result=expected?wrap(expected):source
 assert.equal(save(),result)
 assert.equal(open(t,result).save(),result)
 if(expected){
  assert.ok(editor.commands.undo())
  assert.equal(save(),source)
  assert.ok(editor.commands.redo())
  assert.equal(save(),result)
 }
})
const {pasteTableText}=await import('../table-clipboard.js')
test('pasting TSV preserves protected content',t=>{
 const {editor,save}=open(t,'<table><tbody><tr><td>target</td><td>other</td></tr></tbody></table>')
 const raw='<aside id="protected">private</aside>'
 editor.commands.insertContentAt(at(editor,'other')+5,{type:'olwRaw',attrs:{source:raw}})
 const source=save()
 assert.ok(source.includes(raw))
 editor.commands.setTextSelection(at(editor,'target'))
 pasteTableText(editor.state,[['new','replacement']],tr=>editor.view.dispatch(tr))
 assert.ok(save().includes(raw))
})
for(const mode of ['Office TSV','Office HTML only','inner table'])test(mode+' paste keeps nested table and raw atom',t=>{
 const inner='<table id="inner"><tbody><tr><td>deep</td><td>inside</td></tr></tbody></table>'
 const {editor,save}=open(t,'<table><tbody><tr><td>target</td><td><p>other</p>'+inner+'</td></tr></tbody></table>')
 const nested=mode==='inner table'
 const raw='<aside id="protected">private</aside>'
 editor.commands.insertContentAt(at(editor,nested?'inside':'other')+(nested?6:5),{type:'olwRaw',attrs:{source:raw}})
 const source=save()
 assert.ok(source.includes(raw))
 editor.commands.setTextSelection(at(editor,nested?'deep':'target'))
 const html='<table class="MsoTableGrid"><tr><td>Alpha</td><td>Beta</td></tr></table>'
 const event=new dom.window.Event('paste',{bubbles:true,cancelable:true})
 Object.defineProperty(event,'clipboardData',{value:{files:[],items:[],getData:k=>k==='text/html'?html:k==='text/plain'&&mode!=='Office HTML only'?'Alpha\tBeta':''}})
 editor.view.dom.dispatchEvent(event)
 const result=save()
 assert.equal(result.split(raw).length,2)
 assert.equal(result.split('id="inner"').length,2)
 assert.equal(open(t,result).save(),result)
 if(mode==='Office HTML only')return assert.equal(result,source)
 assert.ok(result.includes('Alpha')&&result.includes('Beta'))
 assert.ok(result.includes(nested?'other':'deep'))
 assert.ok(editor.commands.undo())
 assert.equal(save(),source)
 assert.ok(editor.commands.redo())
 assert.equal(save(),result)
})
for(const [label,body,edit] of [
 ['split paragraph','<p id="once">target</p>',(c,p)=>c.setTextSelection(p+2).splitBlock()],
 ['lift entire list','<ul id="once"><li>target</li><li>second</li></ul>',(c,p,e)=>c.setTextSelection({from:p,to:at(e,'second')+1}).toggleBulletList()],
 ['lift middle item','<ul id="once"><li>first</li><li>target</li><li>last</li></ul>',(c,p)=>c.setTextSelection(p).toggleBulletList()],
 ['merge with next paragraph','<p id="once">target</p>',(c,p)=>c.setTextSelection(p+6).joinForward()]
])test('reject ambiguous edit: '+label,t=>{
 const source=wrap(body)+'<p>after</p>'
 const {editor,save}=open(t,source)
 edit(editor.chain(),at(editor,'target'),editor).run()
 assert.equal(save(),source)
 assert.equal(editor.can().undo(),false)
})
test('splitting a list item never duplicates the anchor',t=>{
 const source=wrap('<ul><li id="once">target</li></ul>')
 const {editor,save}=open(t,source)
 editor.chain().setTextSelection(at(editor,'target')+2).splitListItem('listItem').run()
 const result=save()
 assert.equal(result.split('<li').length,3)
 assert.equal(open(t,result).save(),result)
 assert.ok(editor.commands.undo())
 assert.equal(save(),source)
 assert.ok(editor.commands.redo())
 assert.equal(save(),result)
 assert.equal(save().split('id="once"').length,2)
 assert.equal(save().split('<!-- wp:acme/card').length,2)
})
for(const side of ['left','right'])test('protect adjacent custom list on the '+side,t=>{
 const target='<p>target</p>'
 const source=side==='left'?wrap(list)+target:target+wrap(list)
 const {editor,save}=open(t,source)
 editor.chain().setTextSelection(at(editor,'target')).toggleBulletList().run()
 assert.equal(save(),source)
})
test('native split retains the color metadata without repeating the anchor',t=>{
 const source=block('paragraph','<p id="once" class="has-red-color">target</p>',' {"anchor":"once","textColor":"red"}')
 const {editor,save}=open(t,source)
 editor.chain().setTextSelection(at(editor,'target')+2).splitBlock().run()
 assert.equal(save().split('"textColor":"red"').length,3)
 assert.equal(save().split('id="once"').length,2)
})
