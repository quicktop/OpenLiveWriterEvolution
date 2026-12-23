// 舊文章往返保真：開啟 → 編輯 → 儲存 → 重開，使用與 ui.jsx 相同的擴充組合。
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
const {blockPreview}=await import('../html-block-preview.js')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {prepareTable,legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions((zh,en)=>en,blockPreview)]

function open(t,html){
 const session=prepare(html,extensions,{prepareTable})
 const editor=new Editor({extensions,content:session.content})
 t.after(()=>editor.destroy())
 return {session,editor,save:()=>serialize(session,editor.state.doc)}
}
function find(editor,text){
 let at=null
 editor.state.doc.descendants((n,p)=>{if(at==null&&n.isText&&n.text.includes(text))at=p+n.text.indexOf(text)})
 return at
}
const type=(editor,after,text)=>{const p=find(editor,after);assert.ok(p!=null,after);editor.view.dispatch(editor.state.tr.insertText(text,p+after.length))}
function removeBlock(editor,i){
 let p=0
 for(let k=0;k<i;k++)p+=editor.state.doc.child(k).nodeSize
 editor.view.dispatch(editor.state.tr.delete(p,p+editor.state.doc.child(i).nodeSize))
}
const types=editor=>editor.state.doc.content.content.map(n=>n.type.name)
test('typing next to literal delimiters cannot turn text into HTML or an entity',t=>{
 for(const [source,after,added] of [['A < B','<','br'],['A & B','&','copy;']]){
  const {editor,save}=open(t,'<p>'+source+'</p>')
  type(editor,after,added)
  assert.equal(reopens(t,save()).editor.state.doc.textContent,source.replace(after,after+added))
 }
})
function reopens(t,html){
 const again=open(t,html)
 assert.equal(again.save(),html,'reopened article is unchanged')
 return again
}

const table=`<!-- wp:table {"className":"k"} -->
<figure class="wp-block-table k"><table data-x="1" border=1 style='mso-table-lspace:9pt;width:100%'>
<caption>標 <i>題</i></caption>
<colgroup><col style="width:30%"><col span="2"></colgroup>
<thead>
<tr data-r="h"><th scope="col" data-a="1">H</th><th colspan="2" abbr="x">I</th></tr>
</thead>
<tbody class="b1">
<tr class="odd"><td rowspan="2" headers="q" bgcolor="#eeeeee">編輯 <b>b</b> it&#8217;s</td><td nowrap>1<br />一</td><td>&nbsp;</td></tr>
<tr><td colspan="2" style="mso-number-format:'0';color:red"><ul>
<li>u</li>
</ul></td></tr>
</tbody>
<tfoot><tr><td colspan="3">F &copy;</td></tr></tfoot>
</table><figcaption>c <b>d</b></figcaption></figure>
<!-- /wp:table -->`

const editable={
 inline:'<p>前 <b>粗</b> <i>斜</i> it&#8217;s A&nbsp;B&hellip;<br />\n編輯</p>',
 link:"<p>編輯 <a href='https://example.com/?a=1&b=2' rel='nofollow' title='t'>連</a></p>",
 styled:'<p class="b a" style="color:#c00;margin:0 0 1em">編輯 字</p>',
 office:'<p style="mso-line-height-rule:exactly;color:red">編輯 字</p>',
 uppercase:'<P CLASS=k>編輯 <B>b</B></P>',
 bare:'編輯 it&#8217;s <b>粗</b><br />尾\n\n第二段',
 list:'<ol start="3" class="z">\n\t<li><p>編輯</p></li>\n\t<li><b>乙</b></li>\n</ol>',
 quote:'<blockquote class="q">\n<p>編輯 <b>q</b></p>\n<p>二&hellip;</p>\n</blockquote>',
 heading:'<h2 id="a" class="k">編輯 <em>e</em> &mdash;</h2>',
 code:'<pre class="wp-block-code"><code>編輯 &lt;b&gt;\r\n&#160; y</code></pre>',
 gutenberg:'<!-- wp:paragraph {"dropCap":true,"metadata":{"name":"x"}} -->\r\n<p class="has-drop-cap">編輯 <b>q</b> &#8211; r</p>\r\n<!-- /wp:paragraph -->',
 table
}
for(const [name,html] of Object.entries(editable))test('typing next to legacy markup changes only the typed text: '+name,t=>{
 const {editor,save}=open(t,html)
 assert.ok(!types(editor).includes('olwRaw'),'stays editable')
 assert.equal(save(),html)
 type(editor,'編輯','改\u00a0<')
 const saved=save()
 assert.equal(saved,html.replace('編輯','編輯改&nbsp;&lt;'))
 const again=reopens(t,saved)
 type(again.editor,'編輯','再')
 assert.equal(again.save(),saved.replace('編輯','編輯再'))
})

test('a formatting change keeps the start tag of the block as written',t=>{
 const html=`<p style='mso-line-height-rule:exactly;color:#c00' class="b a">編輯 字</p>`
 const {editor,save}=open(t,html)
 const p=find(editor,'編輯')
 editor.chain().setTextSelection({from:p,to:p+2}).toggleBold().run()
 assert.equal(save(),html.replace('編輯','<strong>編輯</strong>'))
 reopens(t,save())
 editor.commands.setTextAlign('right')
 assert.match(save(),/^<p [^>]*text-align: right/,'a changed attribute is still written')
})

const isolated={
 dataAttribute:'<p data-track="1">x</p>',
 linkAttribute:'<p>x <a href="a" data-id="3">l</a></p>',
 inlineOffice:'<p>x <span style="color:red;mso-fareast-font-family:A">y</span></p>',
 misnested:'<p><b>x</p>\n<p>y</b> z</p>',
 innerComment:'<p>x<!-- note -->y</p>',
 nestedTable:'<table><tr><td>a<table><tr><td>b<!-- n --></td></tr></table></td></tr></table>',
 cellComment:'<table><tr><td>a<!-- c --></td><td data-q=1>b</td></tr></table>',
 dynamic:'<!-- wp:latest-posts {"postsToShow":3} /-->',
 nestedBlocks:'<!-- wp:group {"layout":{"type":"flex"}} -->\n<div class="wp-block-group"><!-- wp:paragraph -->\n<p>x</p>\n<!-- /wp:paragraph --></div>\n<!-- /wp:group -->',
 active:`<div onclick="bad()"><script>bad()</script><img src=x onerror='bad()'></div>`
}
for(const [name,source] of Object.entries(isolated))test('unsupported markup stays isolated and exact: '+name,t=>{
 const html='<p>編輯</p>\r\n\r\n'+source+'\r\n\r\n<p>尾</p>'
 const {editor,save}=open(t,html)
 assert.equal(save(),html)
 const kinds=types(editor)
 assert.deepEqual([kinds[0],kinds.at(-1)],['paragraph','paragraph'])
 assert.ok(kinds.slice(1,-1).every(k=>k==='olwRaw'),kinds.join())
 assert.equal(editor.view.dom.querySelector('script,[onclick],[onerror]'),null)
 for(const frame of editor.view.dom.querySelectorAll('iframe'))assert.equal(frame.getAttribute('sandbox'),'')
 type(editor,'編輯','改')
 assert.equal(save(),html.replace('編輯','編輯改'))
 reopens(t,save())
})

test('classic paragraphs do not run together when the block between them is removed or moved',t=>{
 for(const [html,want] of [['甲<!-- c -->乙','甲\n\n乙'],['甲\r\n\r\n<p>中</p>乙\r\n\r\n丙','甲\r\n\r\n乙\r\n\r\n丙']]){
  const {editor,save}=open(t,html)
  removeBlock(editor,1)
  assert.equal(save(),want)
  assert.equal(reopens(t,want).editor.state.doc.childCount,editor.state.doc.childCount)
 }
 const {editor,save}=open(t,'甲\n\n乙')
 const first=editor.state.doc.firstChild,tr=editor.state.tr.delete(0,first.nodeSize)
 editor.view.dispatch(tr.insert(tr.doc.content.size,first))
 assert.equal(save().trim(),'乙\n\n甲')
})

test('changing a heading level or type keeps the other Gutenberg attributes',t=>{
 const html='<!-- wp:heading {"level":3,"textColor":"red","metadata":{"name":"a\\u002d\\u002d\\u003e \\u0022b\\u0022"}} -->\n<h3 class="has-red-color">標</h3>\n<!-- /wp:heading -->'
 const {editor,save}=open(t,html)
 editor.chain().setTextSelection(1).setHeading({level:4}).run()
 assert.equal(save(),html.replace('"level":3','"level":4').replaceAll('h3','h4'))
 reopens(t,save())
 editor.commands.setHeading({level:2})
 assert.equal(save(),html.replace('"level":3,','').replaceAll('h3','h2'))
 const p=open(t,'<!-- wp:paragraph {"align":"center","dropCap":true,"textColor":"red"} -->\n<p class="has-red-color">段</p>\n<!-- /wp:paragraph -->')
 p.editor.chain().setTextSelection(1).setHeading({level:2}).run()
 assert.equal(p.save(),'<!-- wp:heading {"textColor":"red","textAlign":"center"} -->\n<h2 class="has-red-color">段</h2>\n<!-- /wp:heading -->')
})
