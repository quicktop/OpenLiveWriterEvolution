// Gutenberg 舊文保真：合成文章開啟 → 改一段 → 復原 → 重開。不含表格與圖片，也不連網。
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
const type=(editor,after,text)=>editor.view.dispatch(editor.state.tr.insertText(text,at(editor,after)+after.length))
function reopen(t,html){
 const again=open(t,html)
 assert.equal(again.save(),html,'reopened article is unchanged')
 return again
}
function comments(html){return [...html.matchAll(/<!--[\s\S]*?-->/g)].map(m=>m[0])}

const P=(text,attrs='',cls='')=>'<!-- wp:paragraph'+attrs+' -->\n<p'+cls+'>'+text+'</p>\n<!-- /wp:paragraph -->'
const article=eol=>[
 '<!-- wp:paragraph {"align":"center","metadata":{"name":"intro"}} -->',
 '<p class="has-text-align-center">置中段落</p>',
 '<!-- /wp:paragraph -->',
 '',
 '<!-- wp:heading {"level":3,"anchor":"sec"} -->',
 '<h3 class="wp-block-heading" id="sec">標題文字</h3>',
 '<!-- /wp:heading -->',
 '',
 '<!-- wp:list -->',
 '<ul class="wp-block-list"><!-- wp:list-item -->',
 '<li>清單甲</li>',
 '<!-- /wp:list-item -->',
 '',
 '<!-- wp:list-item -->',
 '<li>清單乙</li>',
 '<!-- /wp:list-item --></ul>',
 '<!-- /wp:list -->',
 '',
 '<!-- wp:quote -->',
 '<blockquote class="wp-block-quote"><!-- wp:paragraph -->',
 '<p>引言段落</p>',
 '<!-- /wp:paragraph --></blockquote>',
 '<!-- /wp:quote -->',
 '',
 '<!-- wp:code -->',
 '<pre class="wp-block-code"><code>code &lt; x</code></pre>',
 '<!-- /wp:code -->',
 '',
 '<!-- wp:separator -->',
 '<hr class="wp-block-separator has-alpha-channel-opacity"/>',
 '<!-- /wp:separator -->',
 '',
 '<!-- wp:html -->',
 '<div class="note">自訂 HTML</div>',
 '<!-- /wp:html -->',
 '',
 '<!-- wp:group {"layout":{"type":"constrained"}} -->',
 '<div class="wp-block-group"><!-- wp:paragraph -->',
 '<p>群組內</p>',
 '<!-- /wp:paragraph --></div>',
 '<!-- /wp:group -->',
 '',
 '<!-- wp:latest-posts {"postsToShow":3} /-->',
 '',
 '<!--more-->',
 '',
 '<!-- keep-me -->',
 '',
 '<!-- wp:acme/note {"tone":"info"} -->',
 '<p>自訂段落</p>',
 '<!-- /wp:acme/note -->',
 '',
 P('一般段落')
].join(eol)

for(const [label,eol] of [['LF','\n'],['CRLF','\r\n']]){
 test(`synthetic Gutenberg article (${label}): open, edit one paragraph, undo and reopen keep other blocks and comments`,t=>{
  const html=article(eol)
  const {editor,save}=open(t,html)
  assert.equal(save(),html)
  type(editor,'一般段落','改')
  const edited=save()
  assert.equal(edited,html.replace('一般段落','一般段落改'))
  for(const c of comments(html))assert.ok(edited.includes(c),c)
  for(const piece of ['清單甲','引言段落','code &lt; x','自訂 HTML','群組內','wp:latest-posts','<!--more-->','<!-- keep-me -->','wp:acme/note','置中段落','標題文字'])
   assert.ok(edited.includes(piece),piece)
  reopen(t,edited)
  assert.ok(editor.commands.undo())
  assert.equal(save(),html)
  reopen(t,html)
 })
}

test('editing a paragraph leaves neighbouring list, quote and classic comments byte-identical',t=>{
 const html=P('前文')+'\n\n<!-- wp:list -->\n<ul class="wp-block-list"><!-- wp:list-item -->\n<li>甲</li>\n<!-- /wp:list-item --></ul>\n<!-- /wp:list -->\n\n<!-- wp:quote -->\n<blockquote class="wp-block-quote"><p>引</p></blockquote>\n<!-- /wp:quote -->\n\n<!--more-->\n\n'+P('後段')
 const {editor,save}=open(t,html)
 type(editor,'前文','改')
 assert.equal(save(),html.replace('前文','前文改'))
 reopen(t,save())
 assert.ok(editor.commands.undo())
 assert.equal(save(),html)
})

test('official paragraph alignment still rewrites matching delimiters',t=>{
 const html=P('置中',' {"align":"center"}',' class="has-text-align-center"')+'\n\n<!-- keep -->'
 const {editor,save}=open(t,html)
 editor.chain().setTextSelection(1).setTextAlign('right').run()
 assert.equal(save(),P('置中',' {"align":"right"}',' class="has-text-align-right"')+'\n\n<!-- keep -->')
})

const foreign=[
 ['html','<!-- wp:html -->\n<p>內文段落</p>\n<!-- /wp:html -->'],
 ['html-attrs','<!-- wp:html {"lock":true} -->\n<p>內文段落</p>\n<!-- /wp:html -->'],
 ['custom','<!-- wp:acme/note {"tone":"info"} -->\n<p>內文段落</p>\n<!-- /wp:acme/note -->'],
 ['freeform','<!-- wp:freeform -->\n<p>內文段落</p>\n<!-- /wp:freeform -->'],
 ['more','<!-- wp:more -->\n<p>內文段落</p>\n<!-- /wp:more -->']
]
for(const [name,block] of foreign){
 test(`foreign ${name} wrapper survives paragraph text edit, undo and reopen`,t=>{
  const html=block+'\n\n<!-- keep -->\n\n'+P('尾段')
  const {editor,save}=open(t,html)
  assert.equal(save(),html)
  type(editor,'內文段落','改')
  const edited=save()
  assert.equal(edited,html.replace('內文段落','內文段落改'))
  assert.ok(edited.startsWith(block.slice(0,block.indexOf('內文段落'))))
  reopen(t,edited)
  assert.ok(editor.commands.undo())
  assert.equal(save(),html)
 })
 test(`foreign ${name} wrapper survives alignment without rewriting block comments`,t=>{
  const html=block+'\n\n<!-- keep -->\n\n'+P('尾段')
  const {editor,save}=open(t,html)
  editor.chain().setTextSelection(1).setTextAlign('center').run()
  const edited=save()
  assert.equal(edited,block.replace('<p>內文段落</p>','<p class="has-text-align-center">內文段落</p>')+'\n\n<!-- keep -->\n\n'+P('尾段'))
  assert.equal(reopen(t,edited).editor.state.doc.firstChild.attrs.textAlign,'center')
  assert.ok(editor.commands.undo())
  assert.equal(save(),html)
 })
}

test('html wrapper around a heading keeps its comments when the level changes',t=>{
 const html='<!-- wp:html -->\n<h2>標題字</h2>\n<!-- /wp:html -->\n\n<!-- keep -->'
 const {editor,save}=open(t,html)
 editor.chain().setTextSelection(1).setHeading({level:3}).run()
 const edited=save()
 assert.match(edited,/^<!-- wp:html -->\n<h3>標題字<\/h3>\n<!-- \/wp:html -->/)
 assert.ok(edited.includes('<!-- keep -->'))
 reopen(t,edited)
 assert.ok(editor.commands.undo())
 assert.equal(save(),html)
})
