import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame','innerHeight','innerWidth'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.Range.prototype.getBoundingClientRect=()=>({left:0,right:0,top:0,bottom:0})
dom.window.document.elementFromPoint=()=>null

const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {visualExtensions}=await import('../toolbar.js')
const {tableExtensions}=await import('../article-tools.js')
const {tableAdvancedExtensions}=await import('../table-advanced.js')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {layoutExtensions}=await import('../layout-blocks.js')
const {prepareTable,legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions((zh,en)=>en)]

function open(t,html,native=false){
 const session=prepare(native?'':html,extensions,{prepareTable})
 const editor=new Editor({extensions,content:native?html:session.content})
 t.after(()=>editor.isDestroyed||editor.destroy())
 return {editor,save:()=>serialize(session,editor.state.doc)}
}
function find(editor,text){
 let at=null
 editor.state.doc.descendants((n,p)=>{if(at==null&&n.isText&&n.text.includes(text))at=p+n.text.indexOf(text)})
 assert.ok(at!=null,'找得到 '+text)
 return at
}
const cellPos=(editor,text)=>{const p=editor.state.doc.resolve(find(editor,text));for(let d=p.depth;d>0;d--)if(/cell/.test(p.node(d).type.spec.tableRole||''))return p.before(d)}
const select=(editor,a,b)=>editor.commands.setCellSelection({anchorCell:cellPos(editor,a),headCell:cellPos(editor,b)})
function paste(editor,text){
 const event=new dom.window.Event('paste',{bubbles:true,cancelable:true})
 Object.defineProperty(event,'clipboardData',{value:{
  files:[],items:[],types:['text/plain'],getData:key=>key==='text/plain'?text:''
 }})
 editor.view.dom.dispatchEvent(event)
 assert.ok(event.defaultPrevented)
}
function reopens(t,html){
 assert.doesNotMatch(html,/data-olw|data-pm/)
 const again=open(t,html)
 assert.equal(again.save(),html)
 assert.equal(again.editor.view.dom.querySelector('.olw-raw'),null,'重開後仍可編輯')
 return again
}

const inner='<table border=1><tr><td>inside</td></tr></table>'
const guard='<td class="keep">outside</td>'
const wrap=rows=>'<p>before</p><table><tbody>'+rows+'</tbody></table><p>after</p>'
const cases=[
 ...[
  ['全空白 TSV 清除四格','\t\r\n\t\r\n',['','','outside','','','tail']],
  ['單列 TSV 重複填入兩列','A\tB',['A','B','outside','A','B','tail']]
 ].map(([name,text,values])=>({
  name,text,values,range:['old4','old1'],
  rows:`<tr><td>old1</td><td>old2</td>${guard}</tr><tr><td>old3</td><td>old4</td><td>tail</td></tr>`
 })),
 {
  name:'反向選取的上界穿過跨列格，不覆寫上方起始格',
  rows:`<tr>${guard}<td rowspan="2">tall</td><td>right</td></tr><tr><td>old1</td><td>old2</td></tr>`,
  range:['old2','old1'],text:'A\tB\tC',values:['outside','tall','right','A','C']
 },
 ...['ul','ol'].map(tag=>({
  name:tag+' 清單內只保留內層表格',
  rows:`<tr><td><${tag}><li><p>old1</p></li><li><p>old2</p>${inner}<p>old3</p></li></${tag}></td>${guard}</tr>`,
  range:['old2','old2'],text:'new',values:['newinside','outside'],tag
 })),
 {
  name:'反向選取跨列跨欄，合併格只套用左上值',
  rows:`<tr><td rowspan="2" colspan="2">old1</td><td>old2</td>${guard}</tr><tr><td>old3</td><td>tail</td></tr>`,
  range:['old3','old1'],text:'A\tB\tC\r\nD\tE\tF',values:['A','C','outside','F','tail']
 },
 {
  name:'反向選取清空空白欄並保留引號內的多行與雙引號',
  rows:`<tr><td>old1</td><td>old2</td>${guard}</tr><tr><td>old3</td><td>old4</td><td>tail</td></tr>`,
  range:['old4','old1'],text:'\t"one\r\ntwo"\r\n"a""b"\t\r\n',values:['','one\ntwo','outside','a"b','','tail']
 },
 {
  name:'反向選取的左界穿過跨欄格，不覆寫左側起始格',
  rows:`<tr><td>left</td><td>old1</td>${guard}</tr><tr><td colspan="2">wide</td><td>right</td></tr><tr><td>bottom</td><td>old2</td><td>tail</td></tr>`,
  range:['old2','old1'],text:'A\nB\nC',values:['left','A','outside','wide','right','bottom','C','tail']
 }
]
for(const {name,rows,range,text,values,tag} of cases)test(name,t=>{
 const src=wrap(rows)
 // Legacy import keeps tables inside list items as raw HTML. Build these in the live editor.
 const {editor,save}=open(t,src,!!tag)
 const before=save()
 select(editor,...range)
 paste(editor,text)
 function check(ed){
  ed.state.doc.check()
  const table=ed.view.dom.querySelector('table')
  const actual=Array.from(table.rows).flatMap(row=>Array.from(row.cells,cell=>{
   const copy=cell.cloneNode(true)
   copy.querySelectorAll('br:not(.ProseMirror-trailingBreak)').forEach(br=>br.replaceWith('\n'))
   return copy.textContent
  }))
  assert.deepEqual(actual,values)
  if(tag)assert.ok(table.querySelector(tag+' li table'))
 }
 check(editor)
 const out=save()
 if(tag){
  assert.equal(open(t,out).save(),out)
  assert.equal((out.match(/<table\b/g)||[]).length,2)
 }else assert.ok(out.includes(guard),out)
 assert.equal(editor.commands.undo(),true)
 assert.equal(save(),before)
 assert.equal(editor.commands.redo(),true)
 assert.equal(save(),out)
 check(editor)
 check((tag?open(t,out,true):reopens(t,out)).editor)
})
