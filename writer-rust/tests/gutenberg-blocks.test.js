// 在 WordPress 區塊文章新增或轉換的內容要存成正式區塊；預期輸出都以官方 @wordpress/blocks 12.4 驗證過。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})
// jsdom 每解析一份 HTML 就在 window 留下 12 個焦點與滑鼠監聽，愈跑愈慢；這裡用不到，略過。
const listen=dom.window.EventTarget.prototype.addEventListener
dom.window.EventTarget.prototype.addEventListener=function(type,...rest){if(this!==dom.window||!/^(?:focus|key|mouse|click)/.test(type))return listen.call(this,type,...rest)}

const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {visualExtensions}=await import('../toolbar.js')
const {tableExtensions}=await import('../article-tools.js')
const {tableAdvancedExtensions}=await import('../table-advanced.js')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {layoutExtensions}=await import('../layout-blocks.js')
const {insertBlock}=await import('../visual-blocks.js')
const {toBlock}=await import('../gutenberg-blocks.js')
const {prepareTable,legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions((zh,en)=>en)]

function open(t,html){
 const session=prepare(html,extensions,{prepareTable})
 const editor=new Editor({extensions,content:session.content})
 t.after(()=>editor.isDestroyed||editor.destroy())
 return {editor,session,save:()=>serialize(session,editor.state.doc)}
}

const P=(text,attrs='',cls='')=>'<!-- wp:paragraph'+attrs+' -->\n<p'+cls+'>'+text+'</p>\n<!-- /wp:paragraph -->'
const LI=text=>'<!-- wp:list-item -->\n<li>'+text+'</li>\n<!-- /wp:list-item -->'
const UL=(...items)=>'<!-- wp:list -->\n<ul class="wp-block-list">'+items.map(LI).join('\n\n')+'</ul>\n<!-- /wp:list -->'
const QUOTE=(...blocks)=>'<!-- wp:quote -->\n<blockquote class="wp-block-quote">'+blocks.join('\n\n')+'</blockquote>\n<!-- /wp:quote -->'
const HTML=html=>'<!-- wp:html -->\n'+html+'\n<!-- /wp:html -->'
const HR='<!-- wp:separator -->\n<hr class="wp-block-separator has-alpha-channel-opacity"/>\n<!-- /wp:separator -->'
const FIG=(attrs,cls,inner)=>'<!-- wp:image'+attrs+' -->\n<figure class="wp-block-image'+cls+'">'+inner+'</figure>\n<!-- /wp:image -->'
const kinds=e=>e.state.doc.content.content.map(n=>n.type.name)
const atEnd=e=>{e.commands.setTextSelection(e.state.doc.content.size-1);return e.chain()}
function added(t,run){
 const p=open(t,P('one')+'\n\n'+P('two'))
 run(p.editor,p.session)
 const out=p.save()
 assert.ok(out.startsWith(P('one')+'\n\n'),out)
 const again=open(t,out)
 assert.equal(again.save(),out)
 return {out:out.slice(P('one').length+2),kinds:kinds(again.editor).slice(1),again}
}

test('new blocks in a Gutenberg post are official blocks and open for editing again',t=>{
 const cases=[
  [e=>atEnd(e).toggleBulletList().run(),UL('two'),['bulletList']],
  [e=>atEnd(e).toggleOrderedList().run(),UL('two').replace('wp:list -->','wp:list {"ordered":true} -->').replace('<ul','<ol').replace('</ul>','</ol>'),['orderedList']],
  [e=>atEnd(e).toggleBulletList().splitListItem('listItem').insertContent('sub').sinkListItem('listItem').run(),UL('two'+UL('sub')),['bulletList']],
  [e=>atEnd(e).toggleBlockquote().run(),QUOTE(P('two')),['blockquote']],
  [e=>atEnd(e).toggleCodeBlock().insertContent('[gallery]').run(),'<!-- wp:code -->\n<pre class="wp-block-code"><code>two&#91;gallery]</code></pre>\n<!-- /wp:code -->',['codeBlock']],
  [e=>atEnd(e).setHorizontalRule().run(),P('two')+'\n\n'+HR,['paragraph','horizontalRule']],
  [e=>atEnd(e).setImage({src:'https://e.com/a.jpg?a=1&b=2',alt:'"x"'}).run(),P('two')+'\n\n'+FIG('','','<img src="https://e.com/a.jpg?a=1&amp;b=2" alt="&quot;x&quot;"/>'),['paragraph','image']],
  [e=>atEnd(e).insertContent({type:'image',attrs:{src:'https://e.com/a.jpg',width:'50%'}}).run(),P('two')+'\n\n'+FIG(' {"width":"50%","height":"auto"}',' is-resized','<img src="https://e.com/a.jpg" alt="" style="width:50%;height:auto"/>'),['paragraph','image']],
  [e=>atEnd(e).insertTable({rows:1,cols:2,withHeaderRow:false}).run(),P('two')+'\n\n<!-- wp:table {"hasFixedLayout":true} -->\n<figure class="wp-block-table"><table class="has-fixed-layout"><tbody><tr><td></td><td></td></tr></tbody></table></figure>\n<!-- /wp:table -->',['paragraph','table']],
  [(e,s)=>{atEnd(e).run();insertBlock(e,s,extensions,'<h3>Tip</h3>\n<ul>\n<li>a</li>\n</ul>')},null,['paragraph','heading','bulletList']]
 ]
 for(const [run,want,types] of cases){
  const r=added(t,run)
  if(want)assert.equal(r.out,want)
  assert.doesNotMatch(r.out,/(?:^|\n\n)<(?!!--)/)
  assert.deepEqual(r.kinds.filter((k,i)=>k!=='paragraph'||i<types.length),types)
 }
})

test('content no block can hold becomes a Custom HTML block',t=>{
 assert.equal(toBlock('<table><tbody><tr><td style="background-color: red;">a</td></tr></tbody></table>'),HTML('<table><tbody><tr><td style="background-color: red;">a</td></tr></tbody></table>'))
 assert.equal(toBlock('<ul><li><p>a</p><!-- wp:separator -->\n<hr class="wp-block-separator"/>\n<!-- /wp:separator --></li></ul>'),HTML('<ul><li><p>a</p><hr class="wp-block-separator"/></li></ul>'))
 // 需要自己標記才能運作的區塊：保留原樣，不拆掉標記
 assert.equal(toBlock('<ul><li><p>a</p><!-- wp:latest-posts /--></li></ul>'),null)
 const embed='<!-- wp:embed {"url":"https://e.com"} -->\n<figure>https://e.com</figure>\n<!-- /wp:embed -->'
 assert.equal(toBlock('<blockquote><p>a</p>'+embed+'</blockquote>'),QUOTE(P('a'),embed))
})

test('official lists, quotes and pictures can be edited and keep their format',t=>{
 const source=[UL('a','b <strong>c</strong>'+UL('d')),QUOTE(P('q'),P('r',' {"align":"center"}',' class="has-text-align-center"')),FIG(' {"width":"300px","height":"auto"}',' is-resized','<img src="https://e.com/a.jpg" alt="x" style="width:300px;height:auto"/>'),P('end')].join('\n\n')
 const {editor,save}=open(t,source)
 assert.equal(save(),source)
 assert.deepEqual(kinds(editor),['bulletList','blockquote','image','paragraph'])
 const at=text=>{let p;editor.state.doc.descendants((n,pos)=>{if(n.isText&&n.text===text)p=pos});return p}
 editor.chain().setTextSelection(at('d')+1).splitListItem('listItem').insertContent('e').run()
 assert.equal(save(),source.replace(UL('d'),UL('d','e')))
 editor.chain().setTextSelection(at('q')+1).insertContent('!').run()
 assert.equal(save(),source.replace(UL('d'),UL('d','e')).replace('<p>q</p>','<p>q!</p>'))
})

test('blocks with settings the editor does not know stay protected byte for byte',t=>{
 for(const source of [
  FIG(' {"id":5,"sizeSlug":"large"}',' size-large','<img src="https://e.com/a.jpg" alt="" class="wp-image-5"/>'),
  UL('a').replace('wp:list -->','wp:list {"className":"is-style-x"} -->').replace('wp-block-list','wp-block-list is-style-x'),
  QUOTE(P('q')).replace('</blockquote>','<cite>who</cite></blockquote>')
 ]){
  const p=open(t,source)
  assert.deepEqual(kinds(p.editor).slice(0,1),['olwRaw'],source)
  assert.equal(p.save(),source)
 }
})

test('classic posts stay classic',t=>{
 const {editor,save}=open(t,'<p>one</p>\n<p>two</p>')
 atEnd(editor).toggleBulletList().run()
 assert.doesNotMatch(save(),/wp:|wp-block/)
})

test('a converted code block does not leave its look on the new block',t=>{
 const {editor,save}=open(t,'<!-- wp:code -->\n<pre class="wp-block-code"><code>a</code></pre>\n<!-- /wp:code -->')
 editor.chain().setTextSelection(1).setHeading({level:2}).run()
 assert.equal(save(),'<!-- wp:heading -->\n<h2>a</h2>\n<!-- /wp:heading -->')
})

test('a paragraph that starts with a formatted space stays editable',t=>{
 const {editor}=open(t,P('<strong> </strong>d'))
 assert.deepEqual(kinds(editor),['paragraph'])
})
