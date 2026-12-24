// 表格區段（thead / 多個 tbody / tfoot）的插入語意、rowspan 與儲存重開；擴充組合與 ui.jsx 相同，全部為合成資料。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})

const {closeHistory}=await import('@tiptap/pm/history')
const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {visualExtensions}=await import('../toolbar.js')
const {tableExtensions}=await import('../article-tools.js')
const {tableAdvancedExtensions}=await import('../table-advanced.js')
const {insertTableEdge}=await import('../table-edges.js')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {prepareTable,legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...fidelityExtensions((zh,en)=>en)]

function open(t,html){
 const session=prepare(html,extensions,{prepareTable})
 const editor=new Editor({extensions,content:session.content})
 t.after(()=>editor.destroy())
 return {editor,save:()=>serialize(session,editor.state.doc)}
}
function find(editor,text){
 let at=null
 editor.state.doc.descendants((n,p)=>{if(at==null&&n.isText&&n.text===text)at=p})
 assert.ok(at!=null,'找得到 '+text)
 return at
}
const at=(editor,text)=>editor.chain().setTextSelection(find(editor,text))
const cellPos=(editor,text)=>{const p=editor.state.doc.resolve(find(editor,text));return p.before(p.depth-1)}
const select=(editor,a,b)=>editor.commands.setCellSelection({anchorCell:cellPos(editor,a),headCell:cellPos(editor,b)})
const parse=html=>new dom.window.DOMParser().parseFromString(html,'text/html').querySelector('table')
/** 每個區段一個字串，例如 'tbody.one: a|b / |'；th 以 * 標示。 */
const shape=html=>[...parse(html).children].filter(s=>/^T(HEAD|BODY|FOOT)$/.test(s.tagName)).map(s=>
 s.tagName.toLowerCase()+(s.className?'.'+s.className:'')+': '+[...s.rows].map(r=>[...r.cells].map(c=>(c.tagName==='TH'?'*':'')+c.textContent).join('|')).join(' / '))
// 儲存結果不得外洩內部識別，重開後仍可編輯，且未編輯時逐位元組相同。
function reopens(t,html){
 assert.doesNotMatch(html,/data-olw/)
 const again=open(t,html)
 assert.equal(again.editor.state.doc.firstChild.type.name,'table','重開後仍是可編輯表格')
 assert.equal(again.save(),html)
 return again
}

const full=`<table class="t" data-k="1">
<caption>合成</caption>
<thead class="head">
<tr class="hr"><th scope="col" class="hc">H1</th><th scope="col" class="hc">H2</th></tr>
</thead>
<tbody class="one" data-g="1">
<tr class="r1"><td class="c1" data-v="1">a1</td><td class="c2">a2</td></tr>
<tr class="r2"><td class="c1">b1</td><td class="c2">b2</td></tr>
</tbody>
<tbody class="two" id="g2">
<tr class="r3"><td class="d1">c1</td><td class="d2">c2</td></tr>
</tbody>
<tfoot class="foot">
<tr class="fr"><td class="f1">F1</td><td class="f2">F2</td></tr>
</tfoot>
</table>`
const HEAD='thead.head: *H1|*H2',ONE='tbody.one: a1|a2 / b1|b2',TWO='tbody.two: c1|c2',FOOT='tfoot.foot: F1|F2'
const newRow=(cls,a,b)=>`<tr class="${cls}"><td class="${a}"></td><td class="${b}"></td></tr>\n`

test('第一個 tbody 列上方插入：新列屬於 tbody 並沿用 tbody 列的標記',t=>{
 const {editor,save}=open(t,full)
 at(editor,'a1').addRowBefore().run()
 const out=save()
 assert.equal(out,full.replace('<tr class="r1">','<tr class="r1"><td class="c1" data-v="1"></td><td class="c2"></td></tr>\n<tr class="r1">'))
 reopens(t,out)
})

test('表頭列下方插入：與上一案例同一位置，同樣進入 tbody',t=>{
 for(const insert of [e=>at(e,'H1').addRowAfter().run(),e=>{at(e,'H1').run();assert.ok(insertTableEdge(e.view,'row'))}]){
  const {editor,save}=open(t,full)
  insert(editor)
  assert.deepEqual(shape(save()),[HEAD,'tbody.one: | / a1|a2 / b1|b2',TWO,FOOT])
  reopens(t,save())
 }
})

test('表頭列上方仍是表頭，表尾列下方仍是表尾',t=>{
 const h=open(t,full)
 at(h.editor,'H1').addRowBefore().run()
 assert.match(shape(h.save())[0],/^thead\.head: \*?\|\*? \/ \*H1\|\*H2$/)
 assert.deepEqual(shape(h.save()).slice(1),[ONE,TWO,FOOT])
 reopens(t,h.save())
 const f=open(t,full)
 at(f.editor,'F1').addRowAfter().run()
 assert.deepEqual(shape(f.save()),[HEAD,ONE,TWO,'tfoot.foot: F1|F2 / |'])
 reopens(t,f.save())
})

test('兩個 tbody 的交界依游標所在列決定，屬性取自同一區段',t=>{
 const a=open(t,full)
 at(a.editor,'b1').addRowAfter().run()
 assert.equal(a.save(),full.replace('</tbody>\n<tbody class="two"',newRow('r2','c1','c2')+'</tbody>\n<tbody class="two"'))
 reopens(t,a.save())
 const b=open(t,full)
 at(b.editor,'c1').addRowBefore().run()
 assert.equal(b.save(),full.replace('<tr class="r3">',newRow('r3','d1','d2')+'<tr class="r3">'))
 reopens(t,b.save())
})

test('tfoot 列上方與最後一個 tbody 列下方都進入最後的 tbody',t=>{
 for(const act of [e=>at(e,'F1').addRowBefore().run(),e=>at(e,'c1').addRowAfter().run()]){
  const {editor,save}=open(t,full)
  act(editor)
  assert.deepEqual(shape(save()),[HEAD,ONE,'tbody.two: c1|c2 / |',FOOT])
  reopens(t,save())
 }
})

test('連續插入、刪除原列、復原與重做後區段不變',t=>{
 const {editor,save}=open(t,full)
 at(editor,'c1').addRowBefore().run()
 editor.commands.addRowBefore()
 editor.commands.addRowAfter()
 assert.equal(shape(save())[1],ONE)
 assert.equal(shape(save())[2],'tbody.two: | / | / c1|c2 / |')
 const before=save()
 editor.view.dispatch(closeHistory(editor.state.tr)) // 500 ms 內的相鄰操作原本就會併成一個復原步驟
 at(editor,'c1').deleteRow().run()
 assert.deepEqual(shape(save()),[HEAD,ONE,'tbody.two: | / | / |',FOOT],'原列刪光後仍留在自己的 tbody')
 assert.match(save(),/<tbody class="two" id="g2">/)
 editor.commands.undo()
 assert.equal(save(),before)
 while(editor.can().undo())editor.commands.undo()
 assert.equal(save(),full)
 while(editor.can().redo())editor.commands.redo()
 assert.deepEqual(shape(save()),[HEAD,ONE,'tbody.two: | / | / |',FOOT])
 reopens(t,save())
})

test('插入一列只佔一個復原步驟',t=>{
 const {editor,save}=open(t,full)
 at(editor,'c1').addRowBefore().run()
 editor.commands.undo()
 assert.equal(save(),full)
 assert.equal(editor.can().undo(),false)
})

test('表頭有空白 td 角格時，新列不沿用表頭的 th',t=>{
 const src='<table><thead><tr><td></td><th scope="col">H</th></tr></thead><tbody><tr><th scope="row" class="k">r</th><td class="v">1</td></tr></tbody></table>'
 for(const [text,cmd] of [['H','addRowAfter'],['1','addRowBefore']]){
  const {editor,save}=open(t,src)
  at(editor,text)[cmd]().run()
  assert.equal(save(),src.replace('<tbody>','<tbody><tr><th scope="row" class="k"></th><td class="v"></td></tr>'))
  reopens(t,save())
 }
})

test('只有表頭、或表頭直接接表尾時建立新的 tbody；空的 tbody 會被沿用',t=>{
 const head='<table>\n<thead>\n<tr class="h"><th>H</th></tr>\n</thead>'
 const cases=[
  [head+'\n</table>','H','addRowAfter',head+'\n<tbody>\n<tr><td></td></tr>\n</tbody>\n</table>'],
  [head+'\n<tfoot><tr><td>F</td></tr></tfoot>\n</table>','F','addRowBefore',head+'\n<tbody>\n<tr><td></td></tr>\n</tbody>\n<tfoot><tr><td>F</td></tr></tfoot>\n</table>'],
  [head+'\n<tbody class="e"></tbody>\n</table>','H','addRowAfter',head+'\n<tbody class="e"><tr><td></td></tr></tbody>\n</table>'],
  ['<table><tfoot><tr><td>F</td></tr></tfoot></table>','F','addRowBefore','<table><tbody><tr><td></td></tr></tbody><tfoot><tr><td>F</td></tr></tfoot></table>']
 ]
 for(const [src,text,cmd,want] of cases){
  const {editor,save}=open(t,src)
  assert.equal(save(),src)
  at(editor,text)[cmd]().run()
  assert.equal(save(),want)
  reopens(t,want)
 }
})

test('舊式 thead、tfoot、tbody 原始順序保留',t=>{
 const src='<table><thead><tr><th>H</th></tr></thead><tfoot><tr><td>F</td></tr></tfoot><tbody class="b"><tr><td>x</td></tr></tbody></table>'
 const {editor,save}=open(t,src)
 at(editor,'x').addRowBefore().run()
 assert.deepEqual(shape(save()),['thead: *H','tfoot: F','tbody.b:  / x'])
 reopens(t,save())
})

test('沒有明寫 tbody 的表格不加入標籤',t=>{
 const src='<table>\n<thead><tr><th>H</th></tr></thead>\n<tr class="x"><td>1</td></tr>\n<tr><td>2</td></tr>\n</table>'
 const {editor,save}=open(t,src)
 at(editor,'1').addRowBefore().run()
 assert.equal(save(),src.replace('<tr class="x">','<tr class="x"><td></td></tr>\n<tr class="x">'))
 reopens(t,save())
})

const spans=`<table>
<thead><tr><th>H1</th><th>H2</th><th>H3</th></tr></thead>
<tbody class="one"><tr><td class="g" rowspan="2">g</td><td class="p">p1</td><td class="q">q1</td></tr><tr class="s"><td class="p">p2</td><td class="q">q2</td></tr></tbody>
<tbody class="two"><tr><td class="x">x</td><td class="y" colspan="2">y</td></tr></tbody>
</table>`

test('rowspan 中間插入只延長跨列，新格依實際欄位取樣式',t=>{
 const {editor,save}=open(t,spans)
 at(editor,'p1').addRowAfter().run()
 assert.equal(save(),spans.replace('rowspan="2"','rowspan="3"').replace('<tr class="s">','<tr><td class="p"></td><td class="q"></td></tr><tr class="s">'))
 reopens(t,save())
})

test('rowspan 群組上下緣插入不跨出區段，欄位樣式不錯位',t=>{
 const top=open(t,spans)
 at(top.editor,'p1').addRowBefore().run()
 assert.equal(top.save(),spans.replace('<tbody class="one">','<tbody class="one"><tr><td class="g"></td><td class="p"></td><td class="q"></td></tr>'))
 reopens(t,top.save())
 const end=open(t,spans)
 at(end.editor,'p2').addRowAfter().run()
 assert.equal(end.save(),spans.replace('q2</td></tr>','q2</td></tr><tr class="s"><td class="g"></td><td class="p"></td><td class="q"></td></tr>'))
 reopens(t,end.save())
})

test('不允許合併跨區段儲存格；同區段合併照常',t=>{
 for(const [a,b] of [['H1','a1'],['b1','c1'],['c1','F1']]){
  const {editor,save}=open(t,full)
  select(editor,a,b)
  editor.commands.mergeCells()
  assert.equal(save(),full)
 }
 const {editor,save}=open(t,full)
 select(editor,'a1','b1')
 editor.commands.mergeCells()
 assert.match(save(),/<td class="c1" data-v="1" rowspan="2">/)
 reopens(t,save())
})

test('重開後再插入一次，語意相同',t=>{
 const a=open(t,full)
 at(a.editor,'a1').addRowBefore().run()
 const b=reopens(t,a.save())
 at(b.editor,'c1').addRowBefore().run()
 at(b.editor,'H2').addRowAfter().run()
 assert.deepEqual(shape(b.save()),[HEAD,'tbody.one: | / | / a1|a2 / b1|b2','tbody.two: | / c1|c2',FOOT])
 reopens(t,b.save())
})

test('儲存格重疊的巢狀、註解與跨區段 rowspan 的複雜表格維持原文隔離',t=>{
 for(const src of [
  '<table><thead><tr><th>H</th></tr></thead><tbody><tr><td><table><tr><td>a</td><td rowspan="2">b</td></tr><tr><td colspan="2">c</td></tr></table></td></tr></tbody></table>',
  '<table><tbody><!-- g --><tr><td>1</td></tr></tbody></table>',
  '<table><thead><tr><td rowspan="2">a</td></tr></thead><tbody><tr><td>b</td></tr></tbody></table>'
 ]){
  const {editor,save}=open(t,src+'\n<p>後</p>')
  assert.equal(editor.state.doc.firstChild.type.name,'olwRaw')
  editor.view.dispatch(editor.state.tr.insertText('改',find(editor,'後')))
  assert.equal(save(),src+'\n<p>改後</p>')
 }
})

test('分開設定游標再插入，以及用下緣按鈕插入，結果與單一步驟相同',t=>{
 for(const [text,act,want] of [
  ['c1',e=>e.commands.addRowBefore(),[HEAD,ONE,'tbody.two: | / c1|c2',FOOT]],
  ['b1',e=>insertTableEdge(e.view,'row'),[HEAD,ONE+' / |',TWO,FOOT]],
  ['F1',e=>insertTableEdge(e.view,'row'),[HEAD,ONE,TWO,'tfoot.foot: F1|F2 / |']]
 ]){
  const {editor,save}=open(t,full)
  at(editor,text).run()
  act(editor)
  assert.deepEqual(shape(save()),want)
  reopens(t,save())
 }
})

test('刪除表頭或表尾後，已插入的列仍留在 tbody',t=>{
 const {editor,save}=open(t,full)
 at(editor,'a1').addRowBefore().run()
 at(editor,'F1').addRowBefore().run()
 at(editor,'H1').deleteRow().run()
 at(editor,'F1').deleteRow().run()
 assert.deepEqual(shape(save()),['tbody.one: | / a1|a2 / b1|b2','tbody.two: c1|c2 / |'])
 reopens(t,save())
})

test('新增 tbody 後再刪除原有表頭或表尾，新列不遺失',t=>{
 for(const [src,text,cmd] of [
  ['<table>\n<tfoot><tr><td>F</td></tr></tfoot>\n</table>','F','addRowBefore'],
  ['<table>\n<thead><tr><th>F</th></tr></thead>\n</table>','F','addRowAfter']
 ]){
  const {editor,save}=open(t,src)
  at(editor,text)[cmd]().run()
  at(editor,text).deleteRow().run()
  assert.deepEqual(shape(save()),['tbody: '])
  reopens(t,save())
 }
})
