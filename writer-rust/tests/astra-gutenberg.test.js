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
const group=block('group','<div class="wp-block-group">'+block('paragraph','<p>group</p>')+'</div>')
const list=block('list','<ul class="wp-block-list">'+block('list-item','<li>unchanged</li>')+'</ul>')
const tail='\r\n\r\n'+[group,list,block('html','<i>one</i><p>two</p>'),'<!-- wp:demo/card /-->'].join('\r\n\r\n')

function roundtrip(t,before,after,edit){
 const source=before+tail, expected=after+tail
 const {editor,save}=open(t,source)
 assert.equal(save(),source)
 const pos=at(editor,'target')
 assert.ok(edit(editor.chain().setTextSelection(pos)).run())
 assert.equal(save(),expected)
 const again=open(t,expected)
 assert.equal(again.save(),expected)
 again.editor.chain().setTextSelection(at(again.editor,'target')).insertContent('x').run()
 assert.equal(again.save(),expected.replace('target','xtarget'))
 assert.ok(editor.commands.undo())
 assert.equal(save(),source)
 assert.equal(open(t,save()).save(),source)
 assert.ok(editor.commands.redo())
 assert.equal(save(),expected)
}

for(const name of ['html','acme/heading','acme/paragraph','freeform']){
 const wrap=body=>block(name,body,' {"metadata":{"name":"A"}}')
 for(const [label,before,after,edit] of [
  ['paragraph to heading','<p>target</p>','<h4>target</h4>',c=>c.setHeading({level:4})],
  ['heading to paragraph','<h3>target</h3>','<p>target</p>',c=>c.setParagraph()],
  ['unordered to ordered','<ul><li>target</li></ul>','<ol><li>target</li></ol>',c=>c.toggleOrderedList()],
  ['paragraph to list','<p>target</p>','<ul><li>target</li></ul>',c=>c.toggleBulletList()],
  ['heading to list','<h3>target</h3>','<ul><li>target</li></ul>',c=>c.toggleBulletList()],
  ['list to heading','<ul><li>target</li></ul>','<h3>target</h3>',c=>c.setHeading({level:3})],
  ['list to paragraph','<ul><li>target</li></ul>','<p>target</p>',c=>c.toggleBulletList()]
 ])test(name+' '+label,t=>roundtrip(t,wrap(before),wrap(after),edit))
}

test('a list conversion in the middle keeps the original gap and both neighbours',t=>{
 const lead=block('paragraph','<p>before</p>')+'\r\n\t'
 roundtrip(t,lead+block('html','<p>target</p>'),lead+block('html','<ul><li>target</li></ul>'),c=>c.toggleBulletList())
})

test('editing an official list preserves item delimiters and untouched siblings',t=>{
 const before=block('list','<ul class="wp-block-list">'+block('list-item','<li>target</li>')+'\r\n\r\n'+block('list-item','<li>other</li>')+'</ul>')
 roundtrip(t,before,before.replace('target','!target'),c=>c.insertContent('!'))
})

test('consecutive list commands keep a single plugin wrapper through a return to prose',t=>{
 const wrap=body=>block('acme/list',body,' {"mode":"custom"}')+tail
 const {editor,save}=open(t,wrap('<p>target</p>'))
 for(const [command,body] of [
  ['toggleBulletList','<ul><li>target</li></ul>'],
  ['toggleOrderedList','<ol><li>target</li></ol>'],
  ['toggleOrderedList','<p>target</p>']
 ]){
  assert.ok(editor.chain().setTextSelection(at(editor,'target'))[command]().run())
  assert.equal(save(),wrap(body))
 }
})

test('native paragraph conversion still emits native list and item delimiters',t=>{
 const expected='<!-- wp:list -->\n<ul class="wp-block-list"><!-- wp:list-item -->\n<li>target</li>\n<!-- /wp:list-item --></ul>\n<!-- /wp:list -->'
 roundtrip(t,block('paragraph','<p>target</p>'),expected,c=>c.toggleBulletList())
})
