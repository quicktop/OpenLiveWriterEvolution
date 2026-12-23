// 內層表格經剪貼簿或拖放移到其他表格、表格外：原始屬性、清理、復原與重開。全部為合成資料，貼上設定與 ui.jsx 相同。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame','innerHeight','innerWidth'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.Range.prototype.getBoundingClientRect=()=>({left:0,right:0,top:0,bottom:0})
dom.window.document.elementFromPoint=()=>null

const {NodeSelection}=await import('@tiptap/pm/state')
const {default:DOMPurify}=await import('dompurify')
const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {visualExtensions}=await import('../toolbar.js')
const {tableExtensions}=await import('../article-tools.js')
const {tableAdvancedExtensions}=await import('../table-advanced.js')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {layoutExtensions}=await import('../layout-blocks.js')
const {cleanOfficePaste}=await import('../office-paste.js')
const {prepareTable,legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions((zh,en)=>en)]

function open(t,html){
 const session=prepare(html,extensions,{prepareTable})
 const editor=new Editor({extensions,content:session.content,editorProps:{
  transformPastedHTML:s=>DOMPurify.sanitize(cleanOfficePaste(s),{FORBID_TAGS:['style','iframe','object','svg','math','form']})
 }})
 t.after(()=>editor.isDestroyed||editor.destroy())
 return {editor,session,save:()=>serialize(session,editor.state.doc)}
}
function find(editor,text){
 let at=null
 editor.state.doc.descendants((n,p)=>{if(at==null&&n.isText&&n.text.includes(text))at=p+n.text.indexOf(text)})
 assert.ok(at!=null,'找得到 '+text)
 return at
}
const cellPos=(editor,text)=>{const p=editor.state.doc.resolve(find(editor,text));for(let d=p.depth;d>0;d--)if(/cell/.test(p.node(d).type.spec.tableRole||''))return p.before(d)}
const select=(editor,a,b)=>editor.commands.setCellSelection({anchorCell:cellPos(editor,a),headCell:cellPos(editor,b)})
function innerTable(editor,text){
 const p=editor.state.doc.resolve(find(editor,text))
 for(let d=p.depth;d>0;d--)if(p.node(d).type.name==='table')return {pos:p.before(d),node:p.node(d)}
}
const selectTable=(editor,text)=>editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc,innerTable(editor,text).pos)))
const caret=(editor,text)=>editor.commands.setTextSelection(find(editor,text)+text.length)
function fire(editor,type,data=new Map()){
 const event=new dom.window.Event(type,{bubbles:true,cancelable:true})
 Object.defineProperty(event,'clipboardData',{value:{files:[],items:[],types:[...data.keys()],clearData:()=>data.clear(),setData:(k,v)=>data.set(k,v),getData:k=>data.get(k)||''}})
 editor.view.dom.dispatchEvent(event)
 return data
}
// Windows 的 CF_HTML 會在剪貼簿內容外加上包裝。
const wrapped=data=>new Map(data).set('text/html','<html>\r\n<body>\r\n<!--StartFragment-->'+data.get('text/html')+'<!--EndFragment-->\r\n</body>\r\n</html>')
const undoAll=editor=>{for(let i=0;i<30&&editor.can().undo();i++)editor.commands.undo()}
const redoAll=editor=>{for(let i=0;i<30&&editor.can().redo();i++)editor.commands.redo()}
function reopens(t,html){
 assert.doesNotMatch(html,/data-olw|data-pm/)
 const again=open(t,html)
 assert.equal(again.save(),html)
 assert.equal(again.editor.view.dom.querySelector('.olw-raw'),null,'重開後仍可編輯')
}

const deep='<table border="7" cellpadding=8><tr><td nowrap>d1</td></tr></table>'
const inner=`<table border=1 cellpadding="3" cellspacing='2' class='in' data-in="1" width="90%">
   <caption>內層</caption>
   <colgroup><col width=40><col></colgroup>
   <thead class="ih"><tr data-r='1'><th scope=col>IH1</th><th>IH2</th></tr></thead>
   <tbody class="ib"><tr BGCOLOR="#eee"><td valign=top data-v='1' style='mso-x:1;color:#c00'>i1</td><td>i2&nbsp;&copy;</td></tr>
   <tr><td>i3</td><td>深${deep}</td></tr></tbody>
  </table>`
const article=`<p>首</p>\n<table class="a"><tr><td>a1${inner}尾</td><td>a2</td></tr></table>\n<p>中</p>\n<table class="b" border="5"><tr><td>b1</td><td>b2</td></tr></table>\n<p>末</p>`
const times=(html,part=inner)=>html.split(part).length-1

for(const [name,target] of [['表格外','中'],['另一表格',null]])test('複製內層表格到'+name+'：原文完整，復原與重開一致',t=>{
 const {editor,save}=open(t,article)
 if(target){selectTable(editor,'i3');const data=fire(editor,'copy');caret(editor,target);fire(editor,'paste',wrapped(data))}
 else{select(editor,'a1','a1');const data=fire(editor,'copy');select(editor,'b1','b1');fire(editor,'paste',wrapped(data))}
 const out=save()
 assert.equal(times(out),2,out)
 assert.equal(times(out,deep),2)
 assert.ok(out.includes(article.slice(0,article.indexOf('\n<p>中'))),'來源表格不變')
 reopens(t,out)
 undoAll(editor);assert.equal(save(),article)
 redoAll(editor);assert.equal(save(),out)
})

test('剪下內層表格貼到表格外與另一表格',t=>{
 for(const target of ['中','b2']){
  const {editor,save}=open(t,article)
  if(target==='中'){selectTable(editor,'i3');const data=fire(editor,'cut');assert.equal(times(save()),0);caret(editor,target);fire(editor,'paste',data)}
  else{select(editor,'a1','a1');const data=fire(editor,'cut');assert.equal(times(save()),0);select(editor,target,target);fire(editor,'paste',data)}
  const out=save()
  assert.equal(times(out),1,out)
  reopens(t,out)
  undoAll(editor);assert.equal(save(),article)
  redoAll(editor);assert.equal(save(),out)
 }
})

test('貼上後編輯複本：只改動該儲存格，來源不變',t=>{
 const {editor,save}=open(t,article)
 selectTable(editor,'i3');const data=fire(editor,'copy');caret(editor,'中');fire(editor,'paste',data)
 let last
 editor.state.doc.descendants((n,p)=>{if(n.isText&&n.text==='i3')last=p})
 editor.view.dispatch(editor.state.tr.insertText('改',last))
 assert.equal(times(save()),1)
 assert.equal(times(save(),inner.replace('<td>i3','<td>改i3')),1)
 reopens(t,save())
})

test('連續貼上、後來另有複製或拖曳時，較早的複本仍可辨認',t=>{
 const {editor,save}=open(t,article)
 selectTable(editor,'i3');const data=fire(editor,'copy')
 select(editor,'b1','b1');fire(editor,'copy')
 for(const target of ['中','末']){caret(editor,target);fire(editor,'paste',data)}
 assert.equal(times(save()),3)
 reopens(t,save())
})

test('移動節點（拖放）到另一表格：原文完整',t=>{
 const {editor,save}=open(t,article)
 const {pos,node}=innerTable(editor,'i3')
 const {slice}=editor.view.serializeForClipboard(NodeSelection.create(editor.state.doc,pos).content())
 let dropped=slice
 editor.view.someProp('transformPasted',f=>{dropped=f(dropped,editor.view,false)})
 const tr=editor.state.tr.delete(pos,pos+node.nodeSize)
 editor.view.dispatch(tr.insert(tr.mapping.map(find(editor,'b1'))-1,dropped.content))
 assert.equal(times(save()),1)
 assert.match(save(),/<table class="b" border="5"><tr><td><table border=1/)
 reopens(t,save())
 undoAll(editor);assert.equal(save(),article)
})

test('外部貼上的內部標記不被信任',t=>{
 const base=open(t,article)
 selectTable(base.editor,'i3')
 const real=fire(base.editor,'copy')
 const forged=[
  h=>h.replace('i3','外部'), // 內容在外部改過
  h=>h.replace(/ class="in"/,''), // 只改格式
  h=>'<p>x</p>'+h,
  h=>h.replace(/ data-pm-slice='[^']*'| data-pm-slice="[^"]*"/,'')
 ]
 for(const change of forged){
  const data=new Map(real),html=change(real.get('text/html'))
  assert.notEqual(html,real.get('text/html'))
  data.set('text/html',html)
  for(const target of ['中','b1']){
   caret(base.editor,target);fire(base.editor,'paste',data)
   const out=base.save()
   assert.notEqual(out,article)
   assert.equal(times(out,'cellpadding="3"'),1,out)
   assert.doesNotMatch(out,/data-olw/)
   undoAll(base.editor)
  }
  // 「貼上選項」以字串插入，不經貼上流程
  base.editor.chain().setTextSelection(find(base.editor,'中')+1).insertContent(html.replace('<table','<table title="a>b"').replace('data-olw-legacy=','DATA-OLW-LEGACY=x data-olw-legacy=')).run()
  assert.equal(times(base.save(),'cellpadding="3"'),1)
  undoAll(base.editor)
 }
 assert.equal(base.save(),article)
})

test('貼到其他文章不帶入內部標記',t=>{
 const a=open(t,article),b=open(t,'<p>他文</p>')
 selectTable(a.editor,'i3');const data=fire(a.editor,'copy')
 caret(b.editor,'他文');fire(b.editor,'paste',data)
 assert.match(b.save(),/IH1/)
 assert.doesNotMatch(b.save(),/data-olw/)
})

test('還原的原文仍受貼上清理：事件、危險連結與表格說明內的腳本不隨複本出現',t=>{
 const evil=`<table border=1 onclick="a()" ONCLICK='b()' cellpadding=3 background="javascript:c()"><caption onmouseover=d()>說<b>明</b><img src=x onerror=e()><script>f()</script><!-- 註 --></caption><tbody onfocus=g()><tr onclick=h() bgcolor=red><td onclick=i() valign=top>e1</td></tr></tbody></table>`
 const src=article.replace(inner,evil)
 const {editor,save}=open(t,src)
 selectTable(editor,'e1');let data=fire(editor,'copy');caret(editor,'中');fire(editor,'paste',data)
 select(editor,'a1','a1');data=fire(editor,'copy');select(editor,'b1','b1');fire(editor,'paste',data)
 const out=save(),safe='<table border=1 cellpadding=3><caption>說<b>明</b><img src="x"></caption><tbody><tr bgcolor=red><td valign=top>e1</td></tr></tbody></table>'
 assert.equal(times(out,evil),1,'來源不變')
 assert.equal(times(out,safe),2,out)
 reopens(t,out)
 undoAll(editor);assert.equal(save(),src)
})

test('含內嵌圖片的複本在圖片改存附件後仍可辨認',t=>{
 const pic='data:image/png;base64,iVBORw0KGgo='
 const src=article.replace('>i3<',`>i3<img src="${pic}" alt="圖"><`)
 const {editor,save}=open(t,src)
 selectTable(editor,'IH2')
 const html=fire(editor,'copy').get('text/html')
 assert.ok(html.includes(pic))
 caret(editor,'中')
 // ui.jsx 的 insertEmbedded：清理後把圖片換成附件，再交給 pasteHTML
 const event=new dom.window.Event('paste')
 Object.defineProperty(event,'clipboardData',{value:{files:[],getData:()=>''}})
 editor.view.pasteHTML(html.replace(pic,'attachments/'+'a'.repeat(64)+'.png'),event)
 assert.equal(times(save(),'<table border=1 cellpadding="3" cellspacing=\'2\''),2)
 assert.match(save(),/<img[^>]*attachments\/a{64}\.png/)
 reopens(t,save())
})
