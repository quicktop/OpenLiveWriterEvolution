// 不規則表格（欄數不一致、空列、過寬的 colspan）的局部編輯與保真；擴充組合與 ui.jsx 相同，全部為合成資料。
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {parseFragment} from 'parse5'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})
// jsdom 每解析一份 HTML 就在 window 留下 12 個焦點與滑鼠監聽，愈跑愈慢；這裡用不到，略過。
const listen=dom.window.EventTarget.prototype.addEventListener
dom.window.EventTarget.prototype.addEventListener=function(type,...rest){if(this!==dom.window||!/^(?:focus|key|mouse|click)/.test(type))return listen.call(this,type,...rest)}

const {TableMap}=await import('@tiptap/pm/tables')
const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {visualExtensions}=await import('../toolbar.js')
const {tableExtensions,setCellBackground}=await import('../article-tools.js')
const {tableAdvancedExtensions}=await import('../table-advanced.js')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {layoutExtensions}=await import('../layout-blocks.js')
const {prepareTable,explainTable,legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions((zh,en)=>en)]

function open(t,html){
 const session=prepare(html,extensions,{prepareTable})
 const editor=new Editor({extensions,content:session.content})
 t.after(()=>editor.isDestroyed||editor.destroy())
 return {editor,session,save:()=>serialize(session,editor.state.doc)}
}
function tableOf(editor){
 let found=null
 editor.state.doc.descendants((node,pos)=>{if(!found&&node.type.name==='table')found={node,start:pos+1,map:TableMap.get(node)};return !found})
 return found
}
const inCell=(editor,row,col)=>{const {start,map}=tableOf(editor);return editor.commands.setTextSelection(start+map.map[row*map.width+col]+2)}
const type=(editor,text)=>editor.view.dispatch(editor.state.tr.insertText(text))
const gaps=editor=>editor.view.dom.querySelectorAll('.olw-table-gap').length
function reopens(t,html){
 assert.doesNotMatch(html,/data-olw|olw-table-gap/)
 const again=open(t,html)
 assert.ok(tableOf(again.editor),'重開後仍可編輯')
 assert.equal(again.save(),html)
 return again
}

const ragged=`<p>前</p>
<table border=1 class='old'>
  <tr BGCOLOR=#eee><td width="30%">A1</td><td>A2</td><td nowrap>A3</td></tr>
  <tr><td colspan='1'>B1&nbsp;&copy;</td></tr>
  <tr></tr>
  <tr><td>D1</td><td>D2</td></tr>
</table>
<p>後</p>`

test('欄數不一致的表格可直接編輯，未改動時逐位元組相同',t=>{
 const {editor,save}=open(t,ragged)
 assert.equal(explainTable(/<table[\s\S]*<\/table>/.exec(ragged)[0],{extensions}),null)
 assert.equal(tableOf(editor).map.width,3)
 assert.equal(gaps(editor),2+3+1)
 assert.match(editor.view.dom.querySelector('.olw-table-gap').title,/HTML/)
 assert.equal(save(),ragged)
 inCell(editor,3,1)
 type(editor,'改')
 assert.equal(save(),ragged.replace('D2','改D2'))
 assert.equal(gaps(editor),6)
 reopens(t,save())
})

test('在空位輸入才加入儲存格；中間的空位一併補上，清空或復原後還原',t=>{
 const {editor,save}=open(t,ragged)
 inCell(editor,3,2)
 type(editor,'新')
 assert.equal(save(),ragged.replace('<td>D2</td>','<td>D2</td><td>新</td>'))
 assert.equal(gaps(editor),5)
 editor.commands.undo()
 assert.equal(save(),ragged)
 inCell(editor,1,2)
 type(editor,'遠')
 const out=save()
 assert.equal(out,ragged.replace("&copy;</td>","&copy;</td><td></td><td>遠</td>"))
 reopens(t,out)
 const {start,map}=tableOf(editor),from=start+map.map[map.width+2]+2
 editor.commands.deleteRange({from,to:from+1})
 assert.equal(save(),ragged)
})

test('空列可以填入內容',t=>{
 const {editor,save}=open(t,ragged)
 inCell(editor,2,0)
 type(editor,'列')
 assert.match(save(),/<tr><td[^>]*>列<\/td><\/tr>/)
 reopens(t,save())
})

test('增刪欄列後，其他儲存格仍在原來的位置',t=>{
 const {editor,save}=open(t,ragged)
 inCell(editor,0,2)
 editor.commands.addColumnAfter()
 let out=save()
 assert.match(out,/B1&nbsp;&copy;<\/td><td[^>]*><\/td><td[^>]*><\/td><td[^>]*><\/td><\/tr>/)
 reopens(t,out)
 editor.commands.undo()
 assert.equal(save(),ragged)
 inCell(editor,0,0)
 editor.commands.deleteColumn()
 out=save()
 assert.doesNotMatch(out,/A1|B1|D1/)
 assert.match(out,/<td>D2<\/td><\/tr>/)
 reopens(t,out)
 editor.commands.undo()
 inCell(editor,1,0)
 editor.commands.deleteRow()
 assert.equal(save(),ragged.replace(/  <tr><td colspan='1'>.*\n/,''))
})

test('空位可與儲存格合併；設定底色會變成真的儲存格',t=>{
 const {editor,save}=open(t,ragged)
 const {start,map}=tableOf(editor)
 editor.commands.setCellSelection({anchorCell:start+map.map[3],headCell:start+map.map[5]})
 assert.ok(editor.commands.mergeCells())
 assert.match(save(),/<td colspan="3">B1&nbsp;&copy;<\/td><\/tr>/)
 reopens(t,save())
 editor.commands.undo()
 inCell(editor,3,2)
 setCellBackground(editor,'#ffcc00')
 assert.match(save(),/<td>D2<\/td><td style="background-color:[^"]+"><\/td><\/tr>/)
 reopens(t,save())
})

test('過寬的 colspan 依瀏覽器的樣子顯示，欄數改變前保留原值',t=>{
 const src='<table><tr><td colspan="9">標題</td></tr><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>'
 const {editor,save}=open(t,src)
 assert.equal(tableOf(editor).map.width,2)
 assert.equal(save(),src)
 inCell(editor,2,1)
 type(editor,'d')
 assert.equal(save(),src.replace('<td>c</td>','<td>c</td><td>d</td>'))
 inCell(editor,1,1)
 editor.commands.addColumnAfter()
 assert.match(save(),/<td colspan="2">標題<\/td><td><\/td>/)
 reopens(t,save())
})

test('規則表格的 colspan 不受影響',t=>{
 const {editor,save}=open(t,'<table><tr><td colspan="3">a</td></tr></table>')
 assert.equal(tableOf(editor).map.width,3)
 assert.equal(gaps(editor),0)
 reopens(t,save())
})

test('表頭與內文欄數不同、WordPress 表格與內層不規則表格',t=>{
 const wp='<!-- wp:table -->\n<figure class="wp-block-table"><table><thead><tr><th>H</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table></figure>\n<!-- /wp:table -->'
 const one=open(t,wp)
 assert.equal(tableOf(one.editor).node.firstChild.lastChild.type.name,'tableHeader')
 inCell(one.editor,0,1)
 type(one.editor,'標')
 assert.equal(one.save(),wp.replace('<th>H</th>','<th>H</th><th>標</th>'))
 reopens(t,one.save())
 const nested='<table border=1><tr><td>外<table data-x=1><tr><td>n1</td><td>n2</td></tr><tr><td>n3</td></tr></table></td></tr></table>'
 const two=open(t,nested)
 assert.equal(two.save(),nested)
 assert.equal(gaps(two.editor),1)
 let at=null
 two.editor.state.doc.descendants((n,p)=>{if(n.isText&&n.text==='n3')at=p})
 two.editor.view.dispatch(two.editor.state.tr.insertText('改',at))
 assert.equal(two.save(),nested.replace('n3','改n3'))
})

test('WordPress 表格增刪欄列後仍是表格區塊',t=>{
 const wp='<!-- wp:table {"hasFixedLayout":true} -->\n<figure class="wp-block-table"><table class="has-fixed-layout"><tbody><tr><td>a</td><td>b</td></tr></tbody></table></figure>\n<!-- /wp:table -->'
 const {editor,save}=open(t,wp+'\n\n<!-- wp:paragraph -->\n<p>後</p>\n<!-- /wp:paragraph -->')
 inCell(editor,0,1)
 editor.commands.addColumnAfter()
 editor.commands.addRowAfter()
 assert.equal(save(),wp.replace('<td>b</td></tr>','<td>b</td><td></td></tr><tr><td></td><td></td><td></td></tr>')+'\n\n<!-- wp:paragraph -->\n<p>後</p>\n<!-- /wp:paragraph -->')
 reopens(t,save())
})

test('互相重疊的儲存格仍以原始碼保護',t=>{
 const src='<table><tr><td>a</td><td rowspan="2">b</td></tr><tr><td colspan="2">c</td></tr></table>'
 assert.deepEqual(explainTable(src,{extensions}),{code:'grid',inner:false})
 assert.equal(open(t,src).save(),src)
})

// 依 HTML 規則排版：每個有文字的儲存格的起始欄列與跨距。
function layout(html){
 const out={},rows=[],filled=[],walk=n=>{if(n.tagName==='tr')rows.push(n);else n.childNodes?.forEach(walk)}
 const text=n=>n.value??(n.childNodes||[]).map(text).join(''),num=(n,k)=>Number(n.attrs.find(a=>a.name===k)?.value||1)
 walk(parseFragment(html))
 let width=0
 rows.forEach((row,r)=>{
  let col=0
  for(const c of row.childNodes.filter(n=>n.tagName)){
   const colSpan=num(c,'colspan'),rowSpan=num(c,'rowspan'),value=text(c)
   while(filled[r]?.[col])col++
   for(let y=0;y<rowSpan;y++)for(let x=0;x<colSpan;x++)(filled[r+y]||=[])[col+x]=true
   if(value)out[value]=[r,col,rowSpan,colSpan]
   width=Math.max(width,col+1)
   col+=colSpan
  }
 })
 for(const v of Object.values(out))v[3]=Math.min(v[3],Math.max(width-v[1],1))
 return out
}
function shown(editor){
 const {node,map}=tableOf(editor),out={}
 for(const pos of new Set(map.map)){
  const c=node.nodeAt(pos),{top,left}=map.findCell(pos)
  if(c.textContent)out[c.textContent]=[top,left,c.attrs.rowspan,c.attrs.colspan]
 }
 return out
}
// 隨機不規則表格與操作（固定種子）：存檔後的排版必須與編輯器所見相同，未涉及的儲存格逐位元組存在。
test('隨機操作：所見即存檔，未改動的儲存格逐位元組保留',t=>{
 let seed=Number(process.env.OLW_TABLE_SEED)||73
 const rnd=n=>{seed=(seed*1103515245+12345)%2147483648;return Math.floor(seed/65536)%n}
 const pick=list=>list[rnd(list.length)]
 let edited=0
 for(let round=0;round<Number(process.env.OLW_TABLE_ROUNDS||25);round++){
  const rows=2+rnd(4),cells=[],ws=pick(['','\n','\r\n  '])
  let src=pick(['<table border=1>','<table class="a" style="border-collapse:collapse">'])+ws
  for(let r=0;r<rows;r++){
   src+=pick(['<tr>','<tr class=r>'])
   for(let c=rnd(5);c>0;c--){
    const text='x'+cells.length+'x'
    const span=(rnd(5)?'':` colspan='${2+rnd(4)}'`)+(rnd(6)||r===rows-1?'':' rowspan=2')
    const cell=pick(['<td',"<td data-q='a&amp;b'",'<td valign=top'])+span+'>'+text+'</td>'
    cells.push({text,src:cell,span});src+=ws+cell
   }
   src+=ws+'</tr>'+ws
  }
  src+='</table>'
  if(!cells.length)continue
  const {editor,save}=open(t,src)
  assert.equal(save(),src)
  if(!tableOf(editor)){assert.equal(explainTable(src,{extensions}).code,'grid',src);editor.destroy();continue}
  edited++
  const same=()=>{
   const out=save(),label=src+'\n'+out,saved=layout(out),seen=shown(editor)
   for(const [text,at] of Object.entries(seen))assert.deepEqual(saved[text]?.slice(0,3),at.slice(0,3),text+'\n'+label)
   assert.equal(Object.keys(saved).length,Object.keys(seen).length,label)
   return out
  }
  same()
  for(let step=0;step<3&&tableOf(editor);step++){
   const {map}=tableOf(editor)
   inCell(editor,rnd(map.height),rnd(map.width))
   const op=pick(['type','type','addRowBefore','addRowAfter','addColumnAfter','addColumnBefore','deleteRow','deleteColumn','fill','merge'])
   if(op==='type')type(editor,'y'+step)
   else if(op==='fill')setCellBackground(editor,'#ffcc00')
   else if(op==='merge'){
    const {start,map}=tableOf(editor),cell=()=>start+map.map[rnd(map.map.length)]
    editor.commands.setCellSelection({anchorCell:cell(),headCell:cell()})
    editor.commands.mergeCells()
   }else editor.commands[op]()
   if(!tableOf(editor))break
   const out=same()
   if(step===0&&op==='type')for(const c of cells)if(!out.includes(c.src))assert.ok(out.includes('y0'),c.src+'\n'+out)
   assert.doesNotMatch(out,/data-olw/)
   const again=open(t,out)
   assert.equal(again.save(),out)
   if(/x|y/.test(tableOf(editor).node.textContent)){
    assert.ok(tableOf(again.editor),op+'\n'+src+'\n'+out+'\n'+JSON.stringify(explainTable(out,{extensions})))
    const a=shown(again.editor),b=shown(editor)
    for(const k in b)assert.deepEqual(a[k]?.slice(0,3),b[k].slice(0,3),op+' '+k+'\n'+src+'\n'+out)
   }
   again.editor.destroy()
  }
  for(let i=0;i<30&&editor.can().undo();i++)editor.commands.undo()
  assert.equal(save(),src)
  editor.destroy()
 }
 assert.ok(edited>12,'可編輯的樣本數 '+edited)
})
