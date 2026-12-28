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
const keys=editor=>editor.state.doc.content.content.map(n=>n.type.name+':'+n.attrs.olwKey)
const count=(text,part)=>text.split(part).length-1
const card='<!-- wp:acme/card --><p>aa bb</p><!-- /wp:acme/card -->'
const near='\n\n<!-- wp:acme/card {"anchor":"near"} --><p id="near">near</p><!-- /wp:acme/card -->\n\n<!-- keep -->\n\n<p>last</p>'

// One history group: everything within newGroupDelay (500 ms) of the previous step.
// The clock is mocked so grouping never depends on how fast the machine is.
for(const [command,open_,close] of [
 ['toggleBulletList','<ul><li>','</li></ul>'],
 ['toggleOrderedList','<ol><li>','</li></ol>'],
 ['toggleBlockquote','<blockquote><p>','</p></blockquote>'],
 ['toggleCodeBlock','<pre><code>','</code></pre>']
])for(const half of ['aa','bb'])for(const [place,after] of [['alone',''],['with neighbours',near]])for(const gap of [100,600])
 test(`${command} on "${half}" ${gap} ms after a mid-paragraph rule, ${place}: undo and redo walk the whole history`,t=>{
  t.mock.timers.enable({apis:['Date'],now:1e12})
  const source=card+after
  const {editor,save}=open(t,source)
  const states=[]
  const note=()=>states.push({doc:editor.state.doc.toJSON(),keys:keys(editor),html:save()})
  note()
  // earlier history, in a group of its own
  editor.commands.insertContentAt(at(editor,'aa'),'x')
  assert.equal(save(),source.replace('aa bb','xaa bb'));note()
  t.mock.timers.tick(2000)
  editor.chain().setTextSelection(at(editor,'aa')+2).setHorizontalRule().run()
  if(gap>500)note()
  t.mock.timers.tick(gap)
  assert.ok(editor.chain().setTextSelection(at(editor,half))[command]().run())
  note()

  const last=states.at(-1)
  assert.equal(count(last.html,'<!-- wp:acme/card -->'),1)
  assert.equal(count(last.html,'<hr'),1)
  assert.ok(last.html.endsWith(after))
  if(half==='aa')assert.ok(last.html.startsWith('<!-- wp:acme/card -->'+open_+'xaa'+close+'<!-- /wp:acme/card -->'),last.html)
  else assert.ok(last.html.startsWith('<!-- wp:acme/card --><p>xaa</p><!-- /wp:acme/card -->'),last.html)
  assert.equal(open(t,last.html).save(),last.html)

  const check=state=>{
   assert.equal(save(),state.html)
   assert.deepEqual(keys(editor),state.keys)
   assert.deepEqual(editor.state.doc.toJSON(),state.doc)
  }
  for(let round=0;round<2;round++){
   for(const state of states.slice(0,-1).reverse()){assert.ok(editor.commands.undo());check(state)}
   assert.equal(editor.can().undo(),false)
   for(const state of states.slice(1)){assert.ok(editor.commands.redo());check(state)}
   assert.equal(editor.can().redo(),false)
  }
  // the restored block still owns its wrapper
  while(editor.can().undo())editor.commands.undo()
  assert.equal(save(),source)
  t.mock.timers.tick(2000)
  editor.chain().setTextSelection(at(editor,'aa')).toggleBlockquote().run()
  assert.equal(save(),source.replace('<p>aa bb</p>','<blockquote><p>aa bb</p></blockquote>'))
 })

test('an ambiguous edit is still rejected after undo and redo',t=>{
 t.mock.timers.enable({apis:['Date'],now:1e12})
 const source=card+'\n\n<!-- wp:html --><p>after</p><!-- /wp:html -->'
 const {editor,save}=open(t,source)
 editor.chain().setTextSelection(at(editor,'aa')).toggleBlockquote().run()
 editor.commands.undo();editor.commands.redo();editor.commands.undo()
 let refused=false
 editor.on('olwProtected',()=>{refused=true})
 editor.view.dispatch(editor.state.tr.join(at(editor,'after')-1))
 assert.equal(refused,true)
 assert.equal(save(),source)
})
