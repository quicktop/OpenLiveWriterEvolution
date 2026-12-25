// 巢狀表格的合併拆分，以及 Excel 跨表貼上：內容與儲存格屬性不得遺失。全部為合成資料。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame','innerHeight','innerWidth'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.Range.prototype.getBoundingClientRect=()=>({left:0,right:0,top:0,bottom:0})
dom.window.document.elementFromPoint=()=>null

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
const caret=(editor,text)=>editor.commands.setTextSelection(find(editor,text)+text.length)
function fire(editor,type,data=new Map()){
 const event=new dom.window.Event(type,{bubbles:true,cancelable:true})
 Object.defineProperty(event,'clipboardData',{value:{files:[],items:[],types:[...data.keys()],clearData:()=>data.clear(),setData:(k,v)=>data.set(k,v),getData:k=>data.get(k)||''}})
 editor.view.dom.dispatchEvent(event)
 return data
}
const undoAll=editor=>{for(let i=0;i<30&&editor.can().undo();i++)editor.commands.undo()}
function reopens(t,html){
 assert.doesNotMatch(html,/data-olw|data-pm/)
 const again=open(t,html)
 assert.equal(again.save(),html)
 assert.equal(again.editor.view.dom.querySelector('.olw-raw'),null,'重開後仍可編輯')
 return again
}

const inner=`<table border=1 cellpadding="3" class='in' data-in="1"><tbody><tr><td valign=top data-v='1' style='color:#c00'>i1</td><td>i2</td></tr><tr><td>i3</td><td>i4</td></tr></tbody></table>`
const nested=`<table class="out" data-k="1"><tbody>
<tr><td class='c1' data-c="1" width=50 bgcolor="#ff0">前文 ${inner} 後文</td><td class="c2" valign="middle">o2</td></tr>
<tr><td class="c3">o3</td><td class="c4" style="background-color:#0f0">o4</td></tr>
</tbody></table>`
const excel=(plain,html)=>new Map([['text/plain',plain],['text/html',html||('<html xmlns:x="urn:schemas-microsoft-com:office:excel"><table><tr><td>'+plain+'</td></tr></table></html>')]])

test('含內層表格的儲存格合併再拆分：內層原文、屬性與另一格文字都在',t=>{
 const {editor,save}=open(t,nested)
 select(editor,'前文','o2')
 assert.ok(editor.commands.mergeCells())
 const merged=save()
 assert.ok(merged.includes(inner),merged)
 assert.match(merged,/<td class='c1' data-c="1" width=50 bgcolor="#ff0" colspan="2">/)
 assert.ok(merged.includes('o2')&&merged.includes('前文')&&merged.includes('後文'))
 const again=reopens(t,merged)
 again.editor.commands.setTextSelection(find(again.editor,'前文'))
 assert.ok(again.editor.commands.splitCell())
 const split=again.save()
 assert.ok(split.includes(inner),split)
 assert.ok(split.includes('o2'))
 assert.match(split,/class='c1'/)
 assert.match(split,/data-v='1'/)
 reopens(t,split)
})

test('內層儲存格合併拆分只改內層跨距，外層與內層屬性保留',t=>{
 const {editor,save}=open(t,nested)
 select(editor,'i1','i2')
 assert.ok(editor.commands.mergeCells())
 const merged=save()
 assert.match(merged,/<td valign=top data-v='1' style='color:#c00' colspan="2">/)
 assert.ok(merged.includes('i2'))
 assert.ok(merged.includes(`class='c1' data-c="1" width=50 bgcolor="#ff0"`))
 const again=reopens(t,merged)
 again.editor.commands.setTextSelection(find(again.editor,'i1'))
 assert.ok(again.editor.commands.splitCell())
 const split=again.save()
 assert.match(split,/data-v='1'/)
 assert.match(split,/style='color:#c00'/)
 assert.ok(split.includes('i1'))
 reopens(t,split)
})

test('兩格各含內層表格時合併拆分，兩份內層原文都保留',t=>{
 const other=inner.replace('class=\'in\'','class=\'jn\'').replace('data-in="1"','data-in="2"').replaceAll('i1','j1').replaceAll('i2','j2').replaceAll('i3','j3').replaceAll('i4','j4')
 const src=`<table><tr><td class="l" bgcolor="#eee">左${inner}</td><td class="r" valign="top">右${other}</td></tr></table>`
 const {editor,save}=open(t,src)
 select(editor,'左','右')
 assert.ok(editor.commands.mergeCells())
 const merged=save()
 assert.ok(merged.includes(inner)&&merged.includes(other),merged)
 assert.match(merged,/class="l" bgcolor="#eee" colspan="2"/)
 const again=reopens(t,merged)
 again.editor.commands.setTextSelection(find(again.editor,'左'))
 assert.ok(again.editor.commands.splitCell())
 const split=again.save()
 assert.ok(split.includes(inner)&&split.includes(other),split)
 reopens(t,split)
})

test('Excel 貼上一般儲存格時取代舊段落與清單文字',t=>{
 const {editor}=open(t,'<table><tbody><tr><td><p>Before</p><ul><li>Old item</li></ul></td><td>Other</td></tr></tbody></table>')
 caret(editor,'Before')
 fire(editor,'paste',excel('EX'))
 assert.equal(editor.view.dom.querySelector('td').textContent,'EX')
})

test('Excel 單格貼上含內層表格的儲存格：內層原文與外層屬性保留',t=>{
 const {editor,save}=open(t,nested)
 caret(editor,'前文')
 fire(editor,'paste',excel('EX'))
 const out=save()
 assert.ok(out.includes('EX'),out)
 assert.ok(out.includes(inner),out)
 assert.match(out,/class='c1' data-c="1" width=50 bgcolor="#ff0"/)
 assert.match(out,/data-v='1'/)
 assert.ok(out.includes('o2')&&out.includes('o4'))
 reopens(t,out)
 undoAll(editor)
 assert.equal(save(),nested)
})

test('Excel 多格貼上覆寫含內層表格的範圍：內層表格不消失，目標格屬性保留',t=>{
 const {editor,save}=open(t,nested)
 caret(editor,'前文')
 fire(editor,'paste',excel('P1\tP2\r\nP3\tP4','<table><tr><td>P1</td><td>P2</td></tr><tr><td>P3</td><td>P4</td></tr></table>'))
 const out=save()
 assert.ok(out.includes(inner),out)
 assert.ok(out.includes('P1')&&out.includes('P2')&&out.includes('P3')&&out.includes('P4'),out)
 assert.match(out,/class='c1'/)
 assert.match(out,/class="c2" valign="middle"/)
 assert.match(out,/class="c4" style="background-color:#0f0"/)
 reopens(t,out)
})

test('儲存格選取後貼上 Excel：內層表格與屬性仍在',t=>{
 const {editor,save}=open(t,nested)
 select(editor,'前文','o2')
 fire(editor,'paste',new Map([['text/plain','P1\tP2']]))
 const out=save()
 assert.ok(out.includes(inner),out)
 assert.ok(out.includes('P1')&&out.includes('P2'))
 assert.match(out,/bgcolor="#ff0"/)
 reopens(t,out)
})

test('合併後再貼上 Excel：跨距、底色與內層表格都保留',t=>{
 const {editor,save}=open(t,nested)
 select(editor,'前文','o2')
 assert.ok(editor.commands.mergeCells())
 caret(editor,'前文')
 fire(editor,'paste',excel('EX'))
 const out=save()
 assert.ok(out.includes(inner),out)
 assert.match(out,/colspan="2"/)
 assert.match(out,/bgcolor="#ff0"/)
 reopens(t,out)
})

test('三層巢狀：貼上 Excel 到中層含更深表格的儲存格，深層原文保留',t=>{
 const deep=`<table border=2><tr><td class="d" bgcolor="#abc">d1</td></tr></table>`
 const mid=`<table border=1 class="in"><tr><td class="m" valign="top">m1${deep}</td><td>m2</td></tr></table>`
 const src=`<table class="out"><tr><td class="o" width=80>o1${mid}</td></tr></table>`
 const {editor,save}=open(t,src)
 caret(editor,'m1')
 fire(editor,'paste',excel('Z'))
 const out=save()
 assert.ok(out.includes(deep),out)
 assert.ok(out.includes('Z'))
 assert.match(out,/class="m" valign="top"/)
 assert.match(out,/class="in"/)
 assert.match(out,/class="o" width=80/)
 reopens(t,out)
})

test('Excel 跨表貼上只改目標表，來源表的內層表格與屬性不變',t=>{
 const a=`<table class="a" border="5"><tr><td class="x" valign="top" bgcolor="#abc">a1${inner}</td><td class="y" width="40">a2</td></tr></table>`
 const b=`<table class="b" border="2"><tr><td class="p" bgcolor="#111">b1</td><td class="q">b2</td></tr><tr><td class="p">b3</td><td class="q">b4</td></tr></table>`
 const src=`<p>首</p>\n${a}\n<p>中</p>\n${b}\n<p>末</p>`
 const {editor,save}=open(t,src)
 caret(editor,'b1')
 fire(editor,'paste',excel('X\tY\r\nZ\tW','<table><tr><td>X</td><td>Y</td></tr><tr><td>Z</td><td>W</td></tr></table>'))
 const out=save()
 assert.ok(out.includes(a),out)
 assert.ok(out.includes('>X<')||out.includes('X'))
 assert.ok(out.includes('W'))
 assert.match(out,/class="p" bgcolor="#111"/)
 assert.match(out,/class="q"/)
 assert.ok(!out.includes('b1')||out.indexOf(a)<out.indexOf('class="b"'))
 reopens(t,out)
 undoAll(editor)
 assert.equal(save(),src)
})

test('從甲表複製 TSV 貼到乙表：乙表屬性保留，甲表不變',t=>{
 const a=`<table class="a"><tr><td class="x" bgcolor="#abc">a1</td><td class="y">a2</td></tr><tr><td class="x">a3</td><td class="y">a4</td></tr></table>`
 const b=`<table class="b"><tr><td class="p" bgcolor="#111">b1</td><td class="q">b2</td></tr><tr><td class="p">b3</td><td class="q">b4</td></tr></table>`
 const src=a+'\n'+b
 const {editor,save}=open(t,src)
 select(editor,'a1','a4')
 const tsv=fire(editor,'copy').get('text/plain')
 caret(editor,'b1')
 fire(editor,'paste',new Map([['text/plain',tsv]]))
 const out=save()
 assert.ok(out.includes(a),out)
 assert.ok(out.includes('a1')&&out.includes('a4'))
 assert.match(out,/class="p" bgcolor="#111"/)
 reopens(t,out)
})

test('Excel 貼上擴充欄列時，未覆寫的內層表格不複製也不消失',t=>{
 const src=`<table><tr><td class="a" valign="top">a1</td><td class="b">a2</td></tr><tr><td class="a">b1</td><td class="b" bgcolor="#0f0">b2${inner}</td></tr></table>`
 const {editor,save}=open(t,src)
 caret(editor,'a1')
 fire(editor,'paste',excel('X\tY\tZ','<table><tr><td>X</td><td>Y</td><td>Z</td></tr></table>'))
 const out=save()
 assert.equal(out.split(inner).length-1,1,out)
 assert.match(out,/class="b" bgcolor="#0f0"/)
 assert.ok(out.includes('X')&&out.includes('Z'))
 reopens(t,out)
})

test('貼上範圍外的 rowspan 與儲存格屬性不被 Excel 跨表資料改寫',t=>{
 const src=`<table><tr><td class="a" rowspan="2" bgcolor="#abc">A</td><td class="b">B</td></tr><tr><td class="c" valign="top">C</td></tr></table>`
 const {editor,save}=open(t,src)
 caret(editor,'C')
 fire(editor,'paste',excel('P\tQ','<table><tr><td>P</td><td>Q</td></tr></table>'))
 const out=save()
 assert.match(out,/rowspan="2"/)
 assert.match(out,/class="a" rowspan="2" bgcolor="#abc"/)
 assert.ok(out.includes('A'))
 reopens(t,out)
})
