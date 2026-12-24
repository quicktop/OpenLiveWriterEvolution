// 規則巢狀表格的局部編輯：未改動部分、屬性、復原與儲存重開的保真；擴充組合與 ui.jsx 相同，全部為合成資料。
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
const {tableExtensions,setCellBackground,applyTablePreset}=await import('../article-tools.js')
const {tableAdvancedExtensions,editTableHtml}=await import('../table-advanced.js')
const {insertTableEdge}=await import('../table-edges.js')
const {fidelityExtensions,starterKitOptions,prepare,serialize}=await import('../fidelity.js')
const {layoutExtensions}=await import('../layout-blocks.js')
const {blockAt,replaceBlock}=await import('../visual-blocks.js')
const {prepareTable,explainTable,legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions((zh,en)=>en)]

function open(t,html){
 const session=prepare(html,extensions,{prepareTable})
 const editor=new Editor({extensions,content:session.content})
 t.after(()=>editor.isDestroyed||editor.destroy())
 return {editor,session,save:()=>serialize(session,editor.state.doc)}
}
function find(editor,text){
 let at=null
 editor.state.doc.descendants((n,p)=>{if(at==null&&n.isText&&n.text.trim()===text)at=p})
 assert.ok(at!=null,'找得到 '+text)
 return at
}
const at=(editor,text)=>editor.chain().setTextSelection(find(editor,text))
const cellPos=(editor,text)=>{const p=editor.state.doc.resolve(find(editor,text));for(let d=p.depth;d>0;d--)if(/cell/.test(p.node(d).type.spec.tableRole||''))return p.before(d)}
const select=(editor,a,b)=>editor.commands.setCellSelection({anchorCell:cellPos(editor,a),headCell:cellPos(editor,b)})
// 儲存結果不得外洩內部識別，重開後仍可編輯，且未編輯時逐位元組相同。
test('protected HTML in a cell saves the full source, never the editor preview',async t=>{
 const {insertProtectedHtml}=await import('../fidelity.js')
 const {editor,save}=open(t,'<table><tr><td>A</td></tr></table>')
 editor.commands.setTextSelection(find(editor,'A')+1)
 const raw='<aside data-note="x">'+ '字'.repeat(200) +' &amp; $&</aside>'
 assert.ok(insertProtectedHtml(editor,raw))
 const html=save()
 assert.ok(html.includes(raw))
 assert.doesNotMatch(html,/olw-raw|data-olw/)
 assert.equal(open(t,html).save(),html)
})

test('a full-width merge reopens and can be split again',t=>{
 const {editor,save}=open(t,'<table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>')
 select(editor,'A','D')
 assert.ok(editor.commands.mergeCells())
 const again=reopens(t,save())
 assert.ok(at(again.editor,'A').splitCell().run())
 reopens(t,again.save())
 assert.equal(open(t,'<table><tr><td>A</td></tr><tr></tr></table>').editor.state.doc.firstChild.childCount,2)
})

function reopens(t,html,index=0){
 assert.doesNotMatch(html,/data-olw/)
 const again=open(t,html)
 assert.equal(again.editor.state.doc.child(index).type.name,'table','重開後仍是可編輯表格')
 assert.equal(again.save(),html)
 return again
}

const inner=`<table border=1 cellpadding="3" class='in' data-in="1" width="90%">
   <caption>內層</caption>
   <colgroup><col width=40><col></colgroup>
   <thead class="ih"><tr data-r='1'><th scope=col>IH1</th><th>IH2</th></tr></thead>
   <tbody class="ib"><tr BGCOLOR="#eee"><td valign=top data-v='1' style='mso-x:1;color:#c00'>i1</td><td>i2&nbsp;&copy;</td></tr>
   <tr><td>i3</td><td><b>i4</b></td></tr></tbody>
  </table>`
const nested=`<figure class="wp-block-table"><table class="out" data-k="1" cellspacing=0>
 <thead><tr><th>O1</th><th>O2</th></tr></thead>
 <tbody data-g="1">
 <tr class="r1"><td class='c1' data-c="1" width=50>前文 &amp; 字
  ${inner}
  後文</td><td class="c2">o2</td></tr>
 <tr class="r2"><td>o3</td><td>o4</td></tr>
 </tbody>
</table><figcaption>說明</figcaption></figure>`
const article='<p>首</p>\n\n'+nested+'\n<p>尾</p>'
const bold=(editor,text)=>{const p=find(editor,text);return editor.chain().setTextSelection({from:p,to:p+text.length}).toggleBold().run()}

test('規則巢狀表格可編輯，未修改時逐位元組相同',t=>{
 const {editor,save}=open(t,article)
 assert.equal(editor.state.doc.child(1).type.name,'table')
 assert.equal(save(),article)
 assert.equal(editor.view.dom.querySelectorAll('table table').length,1)
})

test('內層文字與格式：只有該儲存格改變',t=>{
 const {editor,save}=open(t,article)
 editor.view.dispatch(editor.state.tr.insertText('改',find(editor,'i3')))
 assert.equal(save(),article.replace('<td>i3','<td>改i3'))
 editor.commands.undo()
 bold(editor,'i1')
 const want=article.replace('>i1<','><strong>i1</strong><')
 assert.equal(save(),want)
 reopens(t,save(),1)
 editor.commands.undo()
 assert.equal(save(),article)
 editor.commands.redo()
 assert.equal(save(),want)
})

test('外層文字與格式：內層原文不變，同格其他文字也不變',t=>{
 for(const [text,want] of [['o2',article.replace('>o2<','><strong>o2</strong><')],['後文',article.replace('後文','<strong>後文</strong>')]]){
  const {editor,save}=open(t,article)
  bold(editor,text)
  assert.equal(save(),want)
  reopens(t,want,1)
  editor.commands.undo()
  assert.equal(save(),article)
 }
})

test('內層列欄增刪沿用區段規則，外層不變',t=>{
 const a=open(t,article)
 at(a.editor,'IH1').addRowAfter().run()
 assert.equal(a.save(),article.replace('<tbody class="ib">',`<tbody class="ib"><tr BGCOLOR="#eee"><td valign=top data-v='1' style='mso-x:1;color:#c00'></td><td></td></tr>\n   `))
 reopens(t,a.save(),1)
 a.editor.commands.undo()
 assert.equal(a.save(),article)
 const b=open(t,article)
 at(b.editor,'i3').deleteRow().run()
 assert.equal(b.save(),article.replace('\n   <tr><td>i3</td><td><b>i4</b></td></tr>',''))
 reopens(t,b.save(),1)
 const c=open(t,article)
 at(c.editor,'i1').addColumnAfter().run()
 assert.match(c.save(),/<th scope=col>IH1<\/th><th scope=col><\/th><th>IH2<\/th>/)
 assert.equal(c.save().replace(/<table border[\s\S]*?<\/table>/,'#'),article.replace(inner,'#'))
 reopens(t,c.save(),1)
})

test('外層列欄增刪、樣式：內層原文整段保留',t=>{
 for(const act of [
  e=>at(e,'o2').addRowAfter().run(),e=>at(e,'o2').addColumnAfter().run(),e=>at(e,'o3').deleteRow().run(),e=>at(e,'o2').deleteColumn().run(),
  e=>at(e,'O1').toggleHeaderRow().run(),e=>{at(e,'o2').run();assert.ok(applyTablePreset(e,'striped'))},e=>{at(e,'o2').run();assert.ok(setCellBackground(e,'#ffcc00'))}
 ]){
  const {editor,save}=open(t,article)
  act(editor)
  assert.notEqual(save(),article)
  assert.ok(save().includes('前文 &amp; 字\n  '+inner+'\n  後文'))
  reopens(t,save(),1)
  for(let i=0;i<20&&editor.can().undo();i++)editor.commands.undo()
  assert.equal(save(),article)
 }
})

test('含內層表格的儲存格合併後，內層原文仍完整',t=>{
 const {editor,save}=open(t,article)
 select(editor,'前文 & 字','o2')
 assert.ok(editor.commands.mergeCells())
 assert.ok(save().includes(inner))
 assert.match(save(),/<td class='c1' data-c="1" width=50 colspan="2">/)
 reopens(t,save(),1)
 const b=open(t,article)
 select(b.editor,'o2','前文 & 字')
 b.editor.commands.mergeCells()
 b.editor.commands.undo()
 assert.equal(b.save(),article)
})

test('內層表格移入其他儲存格、引用或複製後，屬性不遺失',t=>{
 const {editor,save}=open(t,article)
 let pos,node
 editor.state.doc.descendants((n,p)=>{if(n.type.name==='table'){pos=p;node=n}})
 const tr=editor.state.tr.delete(pos,pos+node.nodeSize)
 editor.view.dispatch(tr.insert(tr.mapping.map(find(editor,'o4'))-1,node))
 assert.equal(save().split(inner).length,2)
 assert.match(save(),/<td><table border=1/)
 assert.ok(save().includes('<td class="c2">o2</td>'))
 reopens(t,save(),1)
 editor.commands.undo()
 assert.equal(save(),article)
 editor.view.dispatch(editor.state.tr.insert(pos+node.nodeSize,node))
 assert.equal(save().split(inner).length,3)
 assert.doesNotMatch(save(),/data-olw/)
})

test('刪除內層表格只移除該表格，復原後逐位元組相同',t=>{
 const {editor,save}=open(t,article)
 at(editor,'i1').deleteTable().run()
 assert.ok(!save().includes('IH1'))
 assert.match(save(),/前文 &amp; 字/)
 assert.match(save(),/後文/)
 assert.match(save(),/<figcaption>說明<\/figcaption>/)
 reopens(t,save(),1)
 editor.commands.undo()
 assert.equal(save(),article)
})

test('內層表格的「編輯 HTML」開啟外層完整原文，套用與復原皆保真',t=>{
 const {editor,session,save}=open(t,article)
 let target
 editor.on('olwEditHtml',({pos})=>{target=blockAt(editor,session,pos)})
 at(editor,'i1').run()
 assert.ok(editTableHtml(editor))
 assert.equal(target.html,nested)
 const changed=nested.replace('cellpadding="3"','cellpadding="9"')
 assert.ok(replaceBlock(editor,session,extensions,target,changed))
 assert.equal(save(),article.replace(nested,changed))
 editor.commands.undo()
 assert.equal(save(),article)
})

test('內層同樣拒絕跨區段合併',t=>{
 const {editor,save}=open(t,article)
 select(editor,'IH1','i1')
 assert.equal(editor.can().mergeCells(),false)
 assert.equal(editor.commands.mergeCells(),false)
 assert.equal(save(),article)
 select(editor,'i1','i3')
 assert.equal(editor.can().mergeCells(),true)
})

test('無法保真的表格維持隔離，並說明原因與原始碼入口',t=>{
 const wrap=x=>'<table><tr><td>'+x+'</td></tr></table>'
 const cases=[
  ['comment',true,wrap('<table><tr><td>a<!-- n --></td></tr></table>')],
  ['grid',true,wrap('<table><tr><td>a</td><td rowspan="2">b</td></tr><tr><td colspan="2">c</td></tr></table>')],
  ['section',true,wrap('<table><thead><tr><td rowspan=2>a</td></tr></thead><tbody><tr><td>b</td></tr></tbody></table>')],
  ['markup',true,wrap('<table><tr><td><span class="x">a</span></td></tr></table>')],
  ['unclosed',true,wrap('<table><tr><td><b>a</td></tr></table>')],
  ['nesting',false,wrap('<blockquote><table><tr><td>a</td></tr></table></blockquote>')],
  ['nesting',false,'<table><caption><table><tr><td>c</td></tr></table></caption><tr><td>a</td></tr></table>'],
  ['depth',true,Array(9).fill().reduce(wrap,'a')],
  ['span',false,'<table><tr><td colspan="0">a</td></tr></table>'],
  ['comment',false,'<!-- wp:table -->\n<figure class="wp-block-table"><table><tbody><!-- x --><tr><td>a</td></tr></tbody></table></figure>\n<!-- /wp:table -->']
 ]
 for(const [code,isInner,src] of cases){
  assert.deepEqual(explainTable(src,{extensions}),{code,inner:isInner},src)
  const {editor,session,save}=open(t,src+'\n<p>後</p>')
  assert.equal(editor.state.doc.firstChild.type.name,'olwRaw')
  const raw=editor.view.dom.querySelector('.olw-raw')
  assert.match(raw.getAttribute('data-olw-table-reason'),/^無法直接編輯此表格：.+Shift\+F10/)
  assert.equal(raw.title,raw.getAttribute('data-olw-table-reason'))
  assert.equal(blockAt(editor,session,0).html,src)
  bold(editor,'後')
  assert.equal(save(),src+'\n<p><strong>後</strong></p>')
 }
 assert.equal(explainTable(nested,{extensions}),null)
})

test('儲存格開頭的字面不換行空白在改格式後不重複',t=>{
 const {editor,save}=open(t,'<table><tr><td>\u00a0甲</td></tr></table>')
 const p=find(editor,'甲')
 editor.chain().setTextSelection({from:p+1,to:p+2}).toggleBold().run()
 assert.equal(save(),'<table><tr><td>&nbsp;<strong>甲</strong></td></tr></table>')
})

// 隨機規則巢狀表格與操作（固定種子）：未涉及的表格、儲存格與標籤必須逐位元組存在。
test('隨機操作：未改動部分逐位元組保留，復原與重開一致',t=>{
 let seed=Number(process.env.OLW_TABLE_SEED)||20260
 const rnd=n=>{seed=(seed*1103515245+12345)%2147483648;return Math.floor(seed/65536)%n}
 const pick=list=>list[rnd(list.length)]
 for(let round=0;round<25;round++){
  const tables=[]
  let n=0
  const make=(depth,parent)=>{
   const T={id:'t'+tables.length,parent,cells:[]}
   tables.push(T)
   const cols=1+rnd(3),ws=pick(['','\n','\r\n  '])
   const row=tag=>{
    let out=pick(['<tr>','<tr class=r>',"<tr data-r='1' >"])
    for(let c=0;c<cols;c++){
     const text='x'+(n++)+'x'
     const start=pick([`<${tag}>`,`<${tag} valign=top>`,`<${tag} data-q='a&amp;b' style='mso-a:1;color:#c00'>`,`<${tag} width="5" class="k  j">`])
     const hasTable=tag==='td'&&depth<2&&rnd(5)===0
     const lead=pick(['','<p class=z>',''])
     const content=lead+text+pick(['','&nbsp;','&copy;'])+(lead?'</p>':'')
     const cell=start+(hasTable?content+ws+make(depth+1,T)+ws+pick(['','尾'+text]):content)+`</${tag}>`
     if(!hasTable)T.cells.push({text,src:cell})
     out+=ws+cell
    }
    return out+ws+'</tr>'
   }
   const body=(tag,k)=>`<${tag} data-s='${k}'>`+Array.from({length:1+rnd(2)},()=>ws+row(tag==='thead'?'th':'td')).join('')+ws+`</${tag}>`
   T.start=pick([`<table data-t='${T.id}' border=1>`,`<table class="a" data-t=${T.id} style="border-collapse:collapse">`])
   T.src=T.start+pick(['','<caption>c</caption>'])+ws+(rnd(2)?body('thead',0)+ws:'')+body('tbody',1)+ws+(rnd(3)?'':body('tbody',2)+ws)+(rnd(3)?'':body('tfoot',3))+'</table>'
   return T.src
  }
  const src='<p>首</p>\n'+make(0,null)+'\n<p>尾</p>'
  const {editor,save}=open(t,src)
  assert.equal(editor.state.doc.child(1).type.name,'table',src)
  assert.equal(save(),src)
  const target=pick(tables.filter(x=>x.cells.length))
  if(!target){editor.destroy();continue}
  const text=pick(target.cells).text
  let p=null
  editor.state.doc.descendants((node,pos)=>{if(p==null&&node.isText&&node.text.startsWith(text))p=pos})
  editor.commands.setTextSelection(p)
  const op=pick(['bold','addRowBefore','addRowAfter','addColumnAfter','addColumnBefore','deleteRow','deleteColumn','toggleHeaderRow','fill','insertTable'])
  if(op==='bold')editor.chain().setTextSelection({from:p,to:p+2}).toggleBold().run()
  else if(op==='fill')setCellBackground(editor,'#ffcc00')
  else if(op==='insertTable')editor.commands.insertTable({rows:2,cols:2})
  else editor.commands[op]()
  const out=save(),label=round+' '+op+' '+target.id+'\n'+src+'\n'+out
  const above=new Set();for(let x=target;x;x=x.parent)above.add(x)
  for(const T of tables){
   if(!out.includes("data-t='"+T.id+"'")&&!out.includes('data-t='+T.id+' ')){assert.match(op,/^delete/,label);continue}
   if(!above.has(T))assert.ok(out.includes(T.src),label)
   assert.ok(out.includes(T.start),label)
   for(const c of T.cells){
    if(T===target&&(c.text===text||op==='toggleHeaderRow'))continue
    if(out.includes(c.text))assert.ok(out.includes(c.src),label+'\n'+c.src)
    else assert.match(op,/^delete/,label)
   }
  }
  assert.doesNotMatch(out,/data-olw/,label)
  const again=open(t,out)
  assert.equal(again.save(),out,label)
  if(/<table/.test(out))assert.equal(again.editor.state.doc.child(1).type.name,'table',label)
  again.editor.destroy()
  for(let i=0;i<20&&editor.can().undo();i++)editor.commands.undo()
  assert.equal(save(),src,label)
  for(let i=0;i<20&&editor.can().redo();i++)editor.commands.redo()
  assert.equal(save(),out,label)
  editor.destroy()
 }
})
