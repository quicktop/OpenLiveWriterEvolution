// 合成的 Word、Excel、Gutenberg 舊文章：開啟 → 編輯 → 復原 → 存檔 → 重開。沒有真實文章，也不連網。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})

const {Editor}=await import('@tiptap/react')
const {TextSelection}=await import('@tiptap/pm/state')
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
const at=(editor,text)=>{
 let pos=null
 editor.state.doc.descendants((n,p)=>{if(pos==null&&n.isText&&n.text.includes(text))pos=p+n.text.indexOf(text)})
 assert.ok(pos!=null,text)
 return pos
}
const select=(editor,text)=>{const p=at(editor,text);return editor.chain().setTextSelection({from:p,to:p+text.length})}
const type=(editor,after,text)=>editor.view.dispatch(editor.state.tr.insertText(text,at(editor,after)+after.length))
const kinds=editor=>editor.state.doc.content.content.map(n=>n.type.name)

const dir=mkdtempSync(join(tmpdir(),'olw-legacy-articles-'))
test.after(()=>rmSync(dir,{recursive:true,force:true}))
let files=0
// Saves to a file of its own and opens it again: nothing may change by itself.
function reopen(t,html){
 const file=join(dir,++files+'.html')
 writeFileSync(file,html)
 const again=open(t,readFileSync(file,'utf8'))
 assert.equal(again.save(),html,'reopened article is unchanged')
 return again
}
function undone(editor,save,html){
 assert.ok(editor.commands.undo())
 assert.equal(save(),html,'undo restores the source')
}
const delimiters=html=>[...html.matchAll(/<!-- wp:\S+ (\{.*?\}) \/?-->/g)].map(m=>JSON.parse(m[1]))
const article=(name,eol)=>readFileSync(new URL('fixtures/legacy-articles/'+name+'.html',import.meta.url),'utf8').replace(/\r?\n/g,eol)

// [text to edit, protected blocks]
const articles={
 word:[['合成標題','折行','左右對齊','前段','後段','項目二','邊框段落'],['</div>','<?xml:namespace','<![if !supportLists]>','mso-fareast-font-family','<style>','<body lang=ZH-TW','</body>']],
 excel:[['金額','全形空白','裸文字','第二段'],['<!--StartFragment-->','x:ExcelWorkbook','<br style=','x:publishsource']],
 gutenberg:[['置中','標題','新版對齊','一般'],['wp-block-group','wp:latest-posts']],
 'word-notes':[['第二頁筆記','確認結論'],['<style>','<body lang=ZH-TW','</body>','會議摘要','保留備註']],
 'gutenberg-mixed':[['抵達資訊與交通','行程補充'],['wp-block-columns','wp:shortcode']]
}

for(const [label,eol] of [['LF','\n'],['CRLF','\r\n']]){
 test(`Excel nested article (${label}): edit a merged table and its nested table independently`,t=>{
  const html=article('excel-nested',eol),{editor,save}=open(t,html)
  assert.equal(save(),html)
  const table=editor.state.doc.content.content.find(node=>node.type.name==='table')
  assert.ok(table,'the outer table is editable')
  for(const word of ['季度報表','營運組','18.50','內層金額','報表附註']){
   type(editor,word,'改')
   const expected=html.replace(word,word+'改')
   assert.equal(save(),expected)
   reopen(t,expected)
   undone(editor,save,html)
  }
 })
 test(`Gutenberg mixed article (${label}): boundary deletion keeps the linked destination on reopen`,t=>{
  const html=article('gutenberg-mixed',eol),{editor,save}=open(t,html)
  const {tr,doc}=editor.state
  editor.view.dispatch(tr.setSelection(TextSelection.create(doc,at(editor,'抵達資訊與交通'))))
  let refused=0
  editor.on('olwProtected',()=>refused++)
  editor.view.dom.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Backspace',keyCode:8,bubbles:true,cancelable:true}))
  assert.equal(refused,1)
  assert.equal(save(),html)
  const again=reopen(t,save())
  assert.equal(again.editor.view.dom.querySelector('a[href="#arrival"]').textContent,'跳到抵達資訊')
  assert.equal(again.editor.view.dom.querySelector('#arrival').textContent,'抵達資訊與交通')
 })
}
for(const [name,[words,isolated]] of Object.entries(articles))for(const [label,eol] of [['LF','\n'],['CRLF','\r\n']]){
 test(`${name} article (${label}): open, type, undo, save and reopen keep every other byte`,t=>{
  const html=article(name,eol)
  const {editor,save}=open(t,html)
  assert.equal(save(),html)
  for(const text of isolated)assert.ok(editor.state.doc.content.content.some(n=>n.type.name==='olwRaw'&&n.attrs.source.includes(text)),text+' stays protected')
  assert.ok(!editor.state.doc.content.content.some(n=>n.type.name!=='olwRaw'&&!n.textContent),'no protected source shows up as an empty paragraph')
  assert.equal(editor.view.dom.querySelector('script,style,xml'),null)
  for(const word of words){
   type(editor,word,'改')
   const want=html.replace(word,word+'改')
   assert.equal(save(),want)
   reopen(t,want)
   undone(editor,save,html)
  }
 })
 test(`${name} article (${label}): alignment and formatting keep Office styles and metadata`,t=>{
  const html=article(name,eol)
  const {editor,save}=open(t,html)
  const office=s=>(s.match(/mso-[a-z-]+:/g)||[]).sort()
  for(const word of words)for(const change of [c=>c.toggleBold(),c=>c.setTextAlign(word==='左右對齊'?'right':'justify')]){
   change(select(editor,word)).run()
   const out=save()
   assert.notEqual(out,html)
   assert.deepEqual(office(out),office(html),word)
   assert.deepEqual(delimiters(out).map(a=>a.metadata).filter(Boolean),delimiters(html).map(a=>a.metadata).filter(Boolean))
   assert.equal(reopen(t,out).editor.state.doc.textContent,editor.state.doc.textContent)
   undone(editor,save,html)
  }
 })
}

test('alignment changes only the alignment of an Office paragraph',t=>{
 const html=`<p class=MsoNormal style='mso-pagination:none;text-align:center;font-family:"A;B"' lang=EN-US>甲&hellip;\n乙</o:p></p>`
 const {editor,save}=open(t,html)
 editor.chain().setTextSelection(1).setTextAlign('right').run()
 assert.equal(save(),html.replace('text-align:center','text-align: right'))
 editor.commands.unsetTextAlign()
 assert.equal(save(),html.replace('text-align:center;',''))
 editor.commands.setHeading({level:2})
 assert.match(save(),/^<h2 class=MsoNormal style='mso-pagination:none;font-family:"A;B"' lang=EN-US>/)
})

test('a paragraph is editable wherever its style puts text-align',t=>{
 const html='<p style="color:red;text-align:center">甲</p>'
 const {editor,save}=open(t,html)
 assert.deepEqual(kinds(editor),['paragraph'])
 assert.equal(editor.state.doc.firstChild.attrs.textAlign,'center')
 type(editor,'甲','乙')
 assert.equal(save(),html.replace('甲','甲乙'))
})

test('the second half of a split Office paragraph keeps the Office styles',t=>{
 const start=`<p class=MsoNormal style='mso-line-height-rule:exactly;color:#c00'>`
 const {editor,save}=open(t,start+'甲乙</p>')
 editor.chain().setTextSelection(2).splitBlock().run()
 assert.equal(save(),start+'甲</p>\n'+start+'乙</p>')
 undone(editor,save,start+'甲乙</p>')
})

test('changing other attributes keeps unknown style declarations',t=>{
 const {editor,save}=open(t,`<p style='mso-pagination:none;color:red'>甲</p>`)
 editor.commands.updateAttributes('paragraph',{class:'k'})
 assert.match(save(),/class="k"/)
 assert.match(save(),/mso-pagination:none/)
 editor.commands.updateAttributes('paragraph',{style:'color:blue'})
 assert.doesNotMatch(save(),/mso-/,'a declaration the user removed stays removed')
})

test('Gutenberg alignment updates delimiter and class together and survives reopening',t=>{
 const {editor,save}=open(t,'<!-- wp:paragraph {"align":"center","metadata":{"name":"C:\\\\"}} -->\r\n<p class="has-text-align-center k">甲&hellip;</p>\r\n<!-- /wp:paragraph -->')
 assert.equal(editor.state.doc.firstChild.attrs.textAlign,'center','the toolbar sees the alignment')
 editor.chain().setTextSelection(1).setTextAlign('right').run()
 const saved=save()
 assert.equal(saved,'<!-- wp:paragraph {"align":"right","metadata":{"name":"C:\\u005c"}} -->\r\n<p class="k has-text-align-right">甲&hellip;</p>\r\n<!-- /wp:paragraph -->')
 assert.equal(reopen(t,saved).editor.state.doc.firstChild.attrs.textAlign,'right')
 editor.commands.unsetTextAlign()
 assert.equal(save(),saved.replace('"align":"right",','').replace(' has-text-align-right',''))
 editor.commands.updateAttributes('paragraph',{id:'n',class:'has-text-align-center k'})
 assert.doesNotMatch(save(),/has-text-align|"align"/,'also when other attributes changed')
})

test('splitting a plain paragraph saves its id only once',t=>{
 const html='<p id="intro">甲乙</p>'
 const {editor,save}=open(t,html)
 editor.chain().setTextSelection(2).splitBlock().run()
 assert.equal(save().match(/id="intro"/g)?.length,1)
 undone(editor,save,html)
})

test('splitting a Gutenberg paragraph keeps its anchor only on the first half',t=>{
 const html='<!-- wp:paragraph {"anchor":"intro","textColor":"red"} -->\n<p id="intro" class="has-red-color">甲乙</p>\n<!-- /wp:paragraph -->'
 const {editor,save}=open(t,html)
 editor.chain().setTextSelection(2).splitBlock().run()
 const result=save()
 assert.equal(result.match(/id="intro"/g)?.length,1)
 assert.match(result,/<p id="intro" class="has-red-color">甲<\/p>/)
 assert.match(result,/<p class="has-red-color">乙<\/p>/)
 assert.equal(open(t,result).save(),result)
 undone(editor,save,html)
})

test('new, split and converted Gutenberg blocks have matching attributes',t=>{
 const {editor,save}=open(t,'<!-- wp:paragraph {"textColor":"red","metadata":{"name":"n"}} -->\n<p class="has-red-color">甲乙</p>\n<!-- /wp:paragraph -->')
 editor.chain().setTextSelection(2).splitBlock().run()
 assert.match(save(),/<!-- wp:paragraph \{"textColor":"red"\} -->\n<p class="has-red-color">乙<\/p>/)
 const fresh=open(t,'<!-- wp:paragraph -->\n<p>甲</p>\n<!-- /wp:paragraph -->')
 fresh.editor.chain().setTextSelection(2).splitBlock().insertContent('乙').setTextAlign('center').run()
 assert.match(fresh.save(),/<!-- wp:paragraph \{"align":"center"\} -->\n<p class="has-text-align-center">乙<\/p>/)
 const path=open(t,'<!-- wp:heading {"metadata":{"name":"C:\\\\"}} -->\n<h2>標</h2>\n<!-- /wp:heading -->')
 path.editor.chain().setTextSelection(1).setHeading({level:3}).run()
 assert.deepEqual(delimiters(path.save()),[{metadata:{name:'C:\\'},level:3}])
})

test('stray end tags survive text edits; those that can close a wrapper are protected',t=>{
 for(const [html,kind] of [['<p>甲</div>乙</p>','olwRaw'],['</div>','olwRaw'],['</span>','olwRaw'],['<p>甲</span>乙</p>','paragraph'],['甲</o:p>乙','paragraph']]){
  const {editor,save}=open(t,html)
  assert.equal(kinds(editor)[0],kind,html)
  assert.equal(save(),html)
 }
 const {editor,save}=open(t,'<p>甲乙</span>丙 A < B</p>')
 editor.view.dispatch(editor.state.tr.insertText('丁',2,4))
 assert.equal(save(),'<p>甲丁</span> A < B</p>','replacing across the tag keeps it')
 type(editor,'<','br')
 assert.equal(reopen(t,save()).editor.state.doc.textContent,'甲丁 A <br B')
 assert.match(save(),/<\/span>/)
})

test('special characters next to an edit keep their spelling',t=>{
 const html='<p>&nbsp&copy &#150; &zwj;&shy;&#8203;&ensp;\u3000&NotEqualTilde;&#x1F600;甲 &quot;\n &#160;尾</p>'
 const {editor,save}=open(t,html)
 type(editor,'甲','😀')
 assert.equal(save(),html.replace('甲','甲😀'))
 undone(editor,save,html)
 const p=at(editor,'😀')
 editor.view.dispatch(editor.state.tr.insertText('😁',p,p+2))
 assert.equal(save(),html.replace('&#x1F600;','😁'))
})
