import {Extension,commands as coreCommands,getSchema,generateJSON,getHTMLFromFragment} from '@tiptap/core'
import {Plugin} from '@tiptap/pm/state'
import {Fragment,Slice} from '@tiptap/pm/model'
import {Decoration,DecorationSet} from '@tiptap/pm/view'
import {CellSelection,TableMap,isInTable,mergeCells,selectedRect,splitCell,tableNodeTypes} from '@tiptap/pm/tables'
import {parseFragment} from 'parse5'
import DOMPurify from 'dompurify'

// Legacy table adapter for fidelity.js.
// prepareTable(source) turns one existing table block (bare <table>, or a figure/div wrapper such as
// Gutenberg's figure.wp-block-table) into a single canonical Tiptap table and returns
// {html, restore(editedHtml)}. restore() writes the edit back into the ORIGINAL source: wrapper,
// caption, colgroup, thead/tbody/tfoot, every untouched attribute, inline style, whitespace and
// cell byte stays as it was; only edited cells, changed styles/alignment/spans and structural
// changes (rows/columns added, removed, merged, split, header toggled) are rewritten.
// Tables that cannot be edited without loss (comments, unknown cell markup, overlapping cells, rowspans
// crossing sections, unclosed markup ...) return null: keep them raw. explainTable() tells why.
//
// Nested tables: a table that is a direct child of a cell gets a model of its own (its source is its
// slice of the outer source) and is restored through it, so its attributes, sections and whitespace
// survive like those of the outer table. The text around it is compared and rewritten per piece.
// Every inner table must itself be regular, and an outer table with inner ones is accepted only when
// a render of the untouched editor content restores the source byte for byte.
//
// Irregular tables: Tiptap needs a full grid, so places where a row has no cell are shown as placeholder
// cells (id "<prefix>-p"). They always follow the row's own cells. restore() leaves them out again while
// they are empty and nothing real comes after them; filled ones are written as new cells. A colspan
// that reaches past the last column where any cell starts is shown cut off there, as browsers draw it,
// and keeps its source value until the columns change.
//
// Hidden identities: rows and cells carry data-olw-legacy ids so restore() can match edited rows
// and cells to the source after rows/columns are inserted or deleted. Add legacyTableExtensions to
// the editor so Tiptap keeps them; without them matching falls back to position.
// Use stripLegacyMarkers(html) on HTML of tables that were NOT restored (e.g. a legacy table copied
// and pasted as a new table) so the ids never reach the published post.
//
// A table that is copied or moved elsewhere, also to another post, is restored from its own source too
// (restoreCopiedTable, restoreInnerTables, and restore() with a lookup), minus what cleaning a paste
// would remove. Ids in pasted HTML count only when it is what an editor of this app copied; see markerGuard().
//
// Sections: Tiptap has one flat list of rows, so "below the last header row" and "above the first
// body row" are the same place. The rules for a new row (see destination()):
//  - inside a section it joins that section;
//  - next to a tbody it joins the tbody, never the neighbouring thead or tfoot;
//  - between two tbodies it joins the one that held the selection when it was inserted;
//  - above the first header row it is a header row, below the last footer row a footer row;
//  - below a header or above a footer without a tbody there, a tbody is created.
// The extension stamps the outcome on the row when it is inserted; restore() derives it from the
// neighbouring rows when the stamp is missing or no longer fits.
// Ids: table "<prefix>.<one letter per section>", source row "<prefix>-r<n>.<slot>", new row
// "<prefix>-n.<slot>". Slot 2*i is source section i, 2*i+1 a new tbody right after it (-1: before all).

const ATTR='data-olw-legacy'

const LETTER={thead:'h',tbody:'b',tfoot:'f'}
const TABLE_ID=/^(\w+)\.([hbf]+)$/
const isPad=(id,prefix)=>id===prefix+'-p'
const slotOf=(id,prefix)=>{
 const m=/^(\w+)-(?:r\d+|n)\.(-?\d+)$/.exec(id||'')
 return m&&m[1]===prefix?Number(m[2]):null
}
const kindOf=(tags,slot)=>slot==null?null:slot%2?'b':tags[slot/2]

// Slot for a new row between rows of slots a and b (null at the table's edge); anchor is the slot of
// the selected row it was inserted next to, when known.
function destination(tags,a,b,anchor){
 if(a!=null&&a===b)return a
 const A=kindOf(tags,a),B=kindOf(tags,b)
 if(anchor!=null&&(anchor===a||anchor===b)&&kindOf(tags,anchor)==='b')return anchor
 if(A==='b')return a
 if(B==='b')return b
 if(A==='f')return a
 if(B==='h')return A==='h'?a:b
 // below the header and/or above the footer: a tbody without rows, else a new one
 for(let i=0;i<tags.length;i++)if(tags[i]==='b'&&2*i>(a??-2)&&2*i<(b??Infinity))return 2*i
 if(a!=null)return a+1
 return b!=null?b-1:0
}

// Outer tables before the tables in their cells.
const eachLegacyTable=(doc,fn)=>doc.descendants((node,pos)=>{
 if(node.type.spec.tableRole==='table'){
  const m=TABLE_ID.exec(node.attrs.olwLegacy||'')
  if(m)fn(node,pos,m[1],m[2])
 }
 return !node.isTextblock
})
function selectedEnds(state){
 if(!isInTable(state))return null
 const {table,top,bottom}=selectedRect(state)
 return {top:table.child(top).attrs.olwLegacy,bottom:table.child(bottom-1).attrs.olwLegacy}
}
// Stamps inserted rows with their section.
function stampRows(oldState,state){
 const tr=state.tr
 let ends
 eachLegacyTable(state.doc,(table,pos,prefix,tags)=>{
  const rows=[]
  table.forEach((node,off)=>rows.push({node,pos:pos+1+off,slot:slotOf(node.attrs.olwLegacy,prefix)}))
  for(let i=0;i<rows.length;i++){
   if(rows[i].slot!=null)continue
   let end=i
   while(end<rows.length&&rows[end].slot==null)end++
   const prev=rows[i-1],next=rows[end]
   // the selection stays on the row the command was given for; a paste may move it, so look at the old one too
   ends??=[state,oldState].map(selectedEnds).filter(Boolean)
   let anchor=null
   for(const e of ends){
    if(e.bottom&&prev?.node.attrs.olwLegacy===e.bottom)anchor=prev.slot
    else if(e.top&&next?.node.attrs.olwLegacy===e.top)anchor=next.slot
    if(anchor!=null)break
   }
   const slot=destination(tags,prev?.slot??null,next?.slot??null,anchor)
   for(let k=i;k<end;k++){
    tr.setNodeMarkup(rows[k].pos,null,{...rows[k].node.attrs,olwLegacy:`${prefix}-n.${slot}`})
    // prosemirror-tables copies the cell types of the row above; a body row must not take them from the header
    if(kindOf(tags,prev?.slot)==='h'&&slot!==prev.slot)bodyCells(tr,state.schema,table,pos,k,slot===next?.slot?end:null)
   }
   i=end-1
  }
 })
 return tr.docChanged?tr:null
}
function bodyCells(tr,schema,table,pos,row,ref){
 const map=TableMap.get(table),types=tableNodeTypes(schema),seen=new Set()
 for(let col=0;col<map.width;col++){
  const at=map.map[row*map.width+col],cell=table.nodeAt(at)
  if(seen.has(at)||!cell||cell.textContent||cell.childCount>1||map.findCell(at).top!==row)continue
  seen.add(at)
  const type=ref==null?types.cell:table.nodeAt(map.map[ref*map.width+col]).type
  if(cell.type!==type)tr.setNodeMarkup(pos+1+at,type,cell.attrs)
 }
}
// HTML has no cell that spans two sections: browsers cut it off and the grid falls apart.
function crossesSections(doc){
 let crosses=false
 eachLegacyTable(doc,(table,pos,prefix)=>{
  const slots=[]
  table.forEach(row=>slots.push(slotOf(row.attrs.olwLegacy,prefix)))
  table.forEach((row,off,r)=>row.forEach(cell=>{
   for(let k=r+1;k<r+cell.attrs.rowspan&&k<slots.length;k++)if(slots[r]!=null&&slots[k]!=null&&slots[k]!==slots[r])crosses=true
  }))
 })
 return crosses
}

/** True when the selected cells lie in more than one thead/tbody/tfoot, so they cannot be merged. */
export function mergeCrossesSections(state){
 if(!(state.selection instanceof CellSelection))return false
 const {table,top,bottom}=selectedRect(state)
 const prefix=TABLE_ID.exec(table.attrs.olwLegacy||'')?.[1]
 if(!prefix)return false
 const slots=new Set()
 for(let i=top;i<bottom;i++){
  const slot=slotOf(table.child(i).attrs.olwLegacy,prefix)
  if(slot!=null)slots.add(slot)
 }
 return slots.size>1
}

// filterTransaction only drops the finished merge; can() never dispatches, so every button, menu item
// and dry run asks the command itself. Runs after the Table extension (priority 100) to replace its commands.
const TableMerge=Extension.create({
 name:'olwTableMerge',
 priority:50,
 addCommands:()=>({
  mergeCells:()=>({state,dispatch})=>!mergeCrossesSections(state)&&mergeCells(state,dispatch),
  mergeOrSplit:()=>({state,dispatch})=>!mergeCrossesSections(state)&&(mergeCells(state,dispatch)||splitCell(state,dispatch)),
  // HTML inserted as a string (e.g. the paste options dialog) does not pass markerGuard()
  insertContentAt:(position,value,options)=>coreCommands.insertContentAt(position,
   typeof value==='string'&&MARKED.test(value)?dropAttributes(value,(node,name)=>name===ATTR):value,options)
 })
})

// ---- hidden ids in pasted HTML -------------------------------------------------------------------
const MARKED=new RegExp(ATTR,'i')
function marked(fragment){
 let found=false
 fragment.descendants(node=>{if(node.attrs.olwLegacy)found=true;return !found})
 return found
}
function unmark(fragment){
 const nodes=[]
 fragment.forEach(node=>{
  const copy=node.isText?node:node.copy(unmark(node.content))
  nodes.push(node.attrs.olwLegacy?node.type.create({...node.attrs,olwLegacy:null},copy.content,node.marks):copy)
 })
 return Fragment.fromArray(nodes)
}
// Parsed HTML without comments and outer whitespace, which the clipboard adds, and without image
// addresses, which change when an embedded picture is stored.
function outline(html){
 const walk=nodes=>{
  const out=[]
  for(const n of nodes){
   if(n.nodeName==='#text')typeof out.at(-1)==='string'?out.push(out.pop()+n.value):out.push(n.value)
   else if(n.tagName)out.push([n.tagName,n.attrs.filter(a=>n.tagName!=='img'||!/^src(?:set)?$/.test(a.name)).map(a=>a.name+'='+a.value).sort(),walk(kids(n))])
  }
  return out
 }
 return JSON.stringify(walk(parseFragment(html).childNodes).filter(n=>typeof n!=='string'||!WS.test(n)))
}
// Models of the tables in open posts by id prefix; their session keeps them alive.
const live=new Map()
const gone=new FinalizationRegistry(prefix=>{if(!live.get(prefix)?.deref())live.delete(prefix)})
const everyModel=model=>[model,...model.cells.flatMap(c=>c.tables.flatMap(everyModel))]
// Tables pasted from another post. Kept while the app runs: undo and redo can bring a paste back at any time.
const adopted=new Map()
/** Model of a table that was pasted into this post from another one. */
export const adoptedTable=prefix=>adopted.get(prefix)

// The latest copies with existing tables, shared by all posts: {slice (JSON), tables: [{source,names,wrap}]}.
const copies=[]
const keep=copy=>{copies.unshift(copy);copies.length=Math.min(copies.length,4)}
let channel
// Posts in a window of their own have a memory of their own.
function connect(){
 if(channel!==undefined)return
 channel=null
 if(typeof BroadcastChannel!=='function')return
 channel=new BroadcastChannel('olw-table-copies')
 channel.onmessage=({data})=>{if(data?.slice&&Array.isArray(data.tables))keep(data)}
 channel.unref?.()
}
function remember(slice){
 const tables=[],known=new Set()
 slice.content.descendants(node=>{
  const prefix=node.type.spec.tableRole==='table'&&TABLE_ID.exec(node.attrs.olwLegacy||'')?.[1]
  const model=prefix&&!known.has(prefix)&&(live.get(prefix)?.deref()||adopted.get(prefix))
  if(!model)return
  const names=everyModel(model).map(m=>m.prefix)
  names.forEach(name=>known.add(name))
  tables.push({source:model.source,names,wrap:model.wrap||null})
 })
 const copy={slice:slice.toJSON(),tables}
 keep(copy)
 try{channel?.postMessage(copy)}catch{}
}
// Rebuilt from its source under the same ids, so it does not depend on the post it came from.
function adopt({tables},extensions){
 for(const {source,names,wrap} of tables){
  if(names.every(name=>adopted.has(name)))continue
  try{
   const {model}=build(source,extensions,names)
   model.wrap=wrap
   for(const m of everyModel(model))if(!adopted.has(m.prefix))adopted.set(m.prefix,m)
  }catch{}
 }
}
// The clipboard is open to every program, so ids in it prove nothing. They are kept only when the HTML
// equals one of the latest copies from this app after the same cleaning.
function markerGuard(extensions){
 connect()
 let probing=false,cleaned='',trusted=true
 const copied=(slice,view)=>{
  probing=true
  try{
   let html=view.serializeForClipboard(Slice.fromJSON(view.state.schema,slice)).dom.innerHTML
   view.someProp('transformPastedHTML',f=>{html=f(html,view)})
   return cleaned
  }catch{return null}finally{probing=false}
 }
 return new Plugin({props:{
  transformCopied(slice){
   if(!probing&&marked(slice.content))remember(slice) // a drag also counts as a copy
   return slice
  },
  transformPastedHTML(html,view){
   if(probing)cleaned=html
   else{
    trusted=true
    if(MARKED.test(html)){const pasted=outline(html);const copy=copies.find(({slice})=>{const own=copied(slice,view);return own!=null&&outline(own)===pasted});trusted=!!copy;if(copy)adopt(copy,extensions)}
   }
   return html
  },
  transformPasted(slice){
   const keep=trusted
   trusted=true
   return keep?slice:new Slice(unmark(slice.content),slice.openStart,slice.openEnd)
  }
 }})
}

// ---- messages in the editor ----------------------------------------------------------------------
function tr(zh,en){
 let lang='zh'
 try{lang=globalThis.localStorage?.getItem('lang')||lang}catch{}
 return lang.startsWith('zh')?zh:en
}
const REASONS={
 wrapper:['表格外層還有其他內容','there is other content around the table'],
 comment:['表格內有 HTML 註解','the table contains an HTML comment'],
 unclosed:['有未關閉的標籤','a tag is not closed'],
 structure:['表格結構不完整或夾雜其他元素','the table structure is incomplete or mixed with other elements'],
 span:['colspan 或 rowspan 的值無效','a colspan or rowspan value is invalid'],
 section:['rowspan 超出所在的表頭、內文或表尾','a rowspan leaves its header, body or footer'],
 grid:['儲存格互相重疊','cells overlap each other'],
 markup:['儲存格內有編輯器無法完整保留的標記','a cell contains markup the editor cannot keep exactly'],
 nesting:['內層表格不是直接放在儲存格內','an inner table is not placed directly in a cell'],
 depth:['巢狀層數過多','the tables are nested too deeply'],
 roundtrip:['無法逐位元組還原原始碼','the source cannot be restored byte for byte']
}
export function tableReasonText(reason,t=tr){
 if(!reason)return ''
 const [zh,en]=REASONS[reason.code]||REASONS.structure
 return t(`無法直接編輯此表格：${reason.inner?'內層表格的問題：':''}${zh}。原始碼已保留；雙擊，或選取後按 Shift+F10，可編輯 HTML。`,
  `This table cannot be edited directly: ${reason.inner?'inner table: ':''}${en}. Its source is kept; double-click it, or select it and press Shift+F10, to edit the HTML.`)
}

// Says on a protected table block why it is protected.
function protectedTables(extensions){
 const reasons=new WeakMap()
 const decorate=doc=>{
  const found=[]
  doc.descendants((node,pos)=>{
   if(node.type.name==='olwRaw'){
    if(!reasons.has(node))reasons.set(node,/<table[\s>]/i.test(node.attrs.source)?explainTable(node.attrs.source,{extensions}):null)
    const text=tableReasonText(reasons.get(node))
    if(text)found.push(Decoration.node(pos,pos+node.nodeSize,{title:text,'data-olw-table-reason':text}))
   }
   return !node.isTextblock&&node.type.spec.tableRole!=='table'
  })
  return found.length?DecorationSet.create(doc,found):DecorationSet.empty
 }
 return new Plugin({
  state:{init:(_,state)=>decorate(state.doc),apply:(tr,set)=>tr.docChanged?decorate(tr.doc):set},
  props:{decorations(state){return this.getState(state)}}
 })
}

// Marks the places of an irregular table where its source has no cell.
function placeholders(){
 const decorate=doc=>{
  const found=[],title=tr('原始 HTML 在這裡沒有儲存格。輸入內容後才會加入。','The HTML has no cell here. One is added when you type.')
  eachLegacyTable(doc,(table,pos,prefix)=>table.descendants((node,off)=>{
   if(node.type.spec.tableRole==='row')return true
   if(isPad(node.attrs.olwLegacy,prefix)&&node.childCount===1&&node.firstChild.isTextblock&&!node.firstChild.childCount&&node.attrs.colspan===1&&node.attrs.rowspan===1&&!node.attrs.style)
    found.push(Decoration.node(pos+1+off,pos+1+off+node.nodeSize,{class:'olw-table-gap',title}))
   return false
  }))
  return found.length?DecorationSet.create(doc,found):DecorationSet.empty
 }
 return new Plugin({
  state:{init:(_,state)=>decorate(state.doc),apply:(tr,set)=>tr.docChanged?decorate(tr.doc):set},
  props:{decorations(state){return this.getState(state)}}
 })
}

// Says why "merge cells" is unavailable while the selected cells span sections.
function mergeHint(){
 return new Plugin({view(view){
  const doc=view.dom.ownerDocument,win=doc.defaultView
  const box=doc.createElement('div')
  box.className='olw-table-hint'
  box.setAttribute('role','status')
  doc.body.append(box)
  const place=()=>{
   const show=view.editable&&mergeCrossesSections(view.state)
   const text=show?tr('選取範圍跨越表頭、內文或表尾，無法合併。請只選取同一區段的儲存格。','The selection spans the header, body or footer, so the cells cannot be merged. Select cells in one section.'):''
   if(box.textContent!==text)box.textContent=text
   box.classList.toggle('is-visible',show)
   if(!show)return
   const cell=view.nodeDOM(view.state.selection.$headCell.pos)?.getBoundingClientRect?.()
   if(!cell)return
   const gap=8,below=cell.bottom+gap
   const top=below+box.offsetHeight+gap<=win.innerHeight?below:cell.top-gap-box.offsetHeight
   box.style.left=Math.max(gap,Math.min(cell.left,win.innerWidth-box.offsetWidth-gap))+'px'
   box.style.top=Math.max(gap,Math.min(top,win.innerHeight-box.offsetHeight-gap))+'px'
  }
  win.addEventListener('scroll',place,true)
  win.addEventListener('resize',place)
  place()
  return {update:place,destroy(){
   win.removeEventListener('scroll',place,true)
   win.removeEventListener('resize',place)
   box.remove()
  }}
 }})
}

/** Position of the outermost table around (or at) pos. */
function outerTable(doc,pos){
 const $pos=doc.resolve(pos)
 for(let d=1;d<=$pos.depth;d++)if($pos.node(d).type.spec.tableRole==='table')return $pos.before(d)
 return pos
}

/**
 * Keeps the hidden row/cell identities on Table, TableRow, TableCell and TableHeader and the section of
 * new rows, refuses merges across sections, and explains both refused merges and protected tables.
 */
export const legacyTableExtensions=[Extension.create({
 name:'olwLegacyTable',
 // "Edit HTML" on an inner table opens the outer one: only top-level blocks have their exact source, and
 // an edit that is no longer regular can only be protected there. Registered before the host's listener,
 // which gets the same payload object.
 onBeforeCreate(){
  this.editor.on('olwEditHtml',target=>{
   const {doc}=this.editor.state
   if(Number.isInteger(target?.pos)&&target.pos>=0&&target.pos<doc.content.size)target.pos=outerTable(doc,target.pos)
  })
 },
 addProseMirrorPlugins(){
  return [new Plugin({
   filterTransaction:tr=>!tr.docChanged||!crossesSections(tr.doc),
   appendTransaction:(trs,oldState,state)=>trs.some(tr=>tr.docChanged)?stampRows(oldState,state):null
  }),markerGuard(this.editor.options.extensions),mergeHint(),placeholders(),protectedTables(this.editor.options.extensions)]
 },
 addGlobalAttributes:()=>[{
  types:['table','tableRow','tableCell','tableHeader'],
  attributes:{olwLegacy:{default:null,parseHTML:e=>e.getAttribute(ATTR),renderHTML:a=>a.olwLegacy?{[ATTR]:a.olwLegacy}:{}}}
 }]
}),TableMerge]

/** Removes data-olw-legacy attributes (only inside tags). */
export const stripLegacyMarkers=html=>String(html??'').replace(/<[a-z][^<>]*>/gi,tag=>tag.replace(/\s+data-olw-legacy\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,''))

// ---- helpers -----------------------------------------------------------------------------------
let seq=0
const WS=/^[ \t\n\r\f]*$/
const isWs=n=>n.nodeName==='#text'&&WS.test(n.value)
const kids=n=>(n.content||n).childNodes||[]
const attrOf=(n,name)=>n.attrs?.find(a=>a.name===name)?.value
const loc=n=>n.sourceCodeLocation
const esc=s=>String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
const at=(name,v)=>v==null?'':` ${name}="${esc(v)}"`
const VOID=new Set('area base br col embed hr img input link meta source track wbr'.split(' '))
const BLOCK=new Set('address article aside blockquote details dialog dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p pre section table ul img'.split(' '))
const ALIASES={b:'strong',i:'em',strike:'s',del:'s'}
const SECTION=new Set(['thead','tbody','tfoot'])
const ALIGNS=new Set(['left','center','right','justify'])

function innerRange(n){const l=loc(n);return [l.startTag.endOffset,l.endTag?l.endTag.startOffset:l.endOffset]}
function splice(text,base,edits){
 let out=text
 for(const e of [...edits].sort((a,b)=>b.start-a.start))out=out.slice(0,e.start-base)+e.text+out.slice(e.end-base)
 return out
}
function span(v){
 if(v==null)return 1
 const m=/^\s*(\d+)\s*$/.exec(v)
 const n=m?Number(m[1]):0
 return n>=1&&n<=1000?n:null
}

// Ordered [[prop,value,raw]] from a style attribute; quotes and parentheses respected.
function decls(style){
 const out=[],parts=[]
 let cur='',q=null,depth=0
 for(const ch of String(style??'')){
  if(q){if(ch===q)q=null}
  else if(ch==='"'||ch==="'")q=ch
  else if(ch==='(')depth++
  else if(ch===')')depth=Math.max(0,depth-1)
  else if(ch===';'&&!depth){parts.push(cur);cur='';continue}
  cur+=ch
 }
 parts.push(cur)
 for(const raw of parts){
  const i=raw.indexOf(':')
  if(i<0||!raw.trim())continue
  const p=raw.slice(0,i).trim().toLowerCase(),v=raw.slice(i+1).trim()
  if(p&&v)out.push([p,v,raw])
 }
 return out
}
const normValue=v=>String(v??'').trim().replace(/\s+/g,' ').toLowerCase()
const canonStyle=s=>decls(s).map(([p,v])=>p+':'+normValue(v)).sort().join(';')

// Applies {prop:value|null} to the original style text, keeping untouched declarations byte for byte.
function editStyle(style,changes){
 const list=decls(style).map(d=>[...d])
 const sep=/;\s/.test(style||'')||!style?'; ':';'
 for(const [p,v] of Object.entries(changes)){
  const i=list.findIndex(d=>d[0]===p)
  if(v==null){if(i>=0)list.splice(i,1)}
  else if(i>=0)list[i]=[p,v,`${list[i][2].slice(0,list[i][2].indexOf(':')+1)}${/:\s/.test(list[i][2])?' ':''}${v}`]
  else list.push([p,v,`${p}: ${v}`])
 }
 return list.map(d=>d[2].trim()).join(sep)||null
}

// ---- canonical comparison of cell content -------------------------------------------------------
function canonNodes(nodes,inPre){
 const out=[]
 for(const n of nodes){
  if(n.nodeName==='#text'){
   if(out.at(-1)?.t!=null)out.at(-1).t+=n.value
   else out.push({t:n.value})
  }else if(n.nodeName==='#comment')out.push({comment:n.data})
  else if(n.tagName){
   const tag=ALIASES[n.tagName]||n.tagName
   const attrs=n.attrs.filter(a=>a.name!==ATTR&&!(a.name==='class'&&!a.value.trim())&&!(a.name==='style'&&!decls(a.value).length))
    .map(a=>a.name+'='+(a.name==='class'?a.value.trim().split(/\s+/).sort().join(' '):a.name==='style'?canonStyle(a.value):a.value)).sort()
   out.push({tag,attrs,c:canonNodes(kids(n),inPre||tag==='pre'||tag==='code')})
  }
 }
 const res=[]
 for(const n of out){
  if(n.t!=null){const t=inPre?n.t:n.t.replace(/[ \t\n\r\f]+/g,' ');if(t)res.push({t})}
  else{
   if(n.tag==='li'){
    const real=n.c.filter(c=>!(c.t!=null&&!c.t.trim()))
    if(real.length===1&&real[0].tag==='p'&&!real[0].attrs.length)n.c=real[0].c
   }
   res.push(n)
  }
 }
 if(inPre)return res
 const isBlock=n=>n?.tag&&(BLOCK.has(n.tag)||n.tag==='br')
 for(let i=0;i<res.length;i++){
  const n=res[i]
  if(n.t==null)continue
  if(i===0||isBlock(res[i-1]))n.t=n.t.replace(/^ /,'')
  if(i===res.length-1||isBlock(res[i+1]))n.t=n.t.replace(/ $/,'')
 }
 return res.filter(n=>n.t==null||n.t)
}
// Cell content as Tiptap sees it: inline runs become paragraphs, an empty cell is one empty paragraph.
function canonCell(html){
 const nodes=canonNodes(parseFragment(html||'').childNodes,false)
 const out=[]
 let run=null
 for(const n of nodes){
  if(n.tag&&BLOCK.has(n.tag)){run=null;out.push(n);continue}
  if(!run){run={tag:'p',attrs:[],c:[]};out.push(run)}
  run.c.push(n)
 }
 if(!out.length)out.push({tag:'p',attrs:[],c:[]})
 return JSON.stringify(out)
}

// ---- cell content safety ------------------------------------------------------------------------
const PRES=['class','style','id','dir','lang']
const CELL_BLOCKS={p:PRES,h1:PRES,h2:PRES,h3:PRES,h4:PRES,h5:PRES,h6:PRES,ul:PRES,ol:[...PRES,'start'],li:PRES,blockquote:PRES}
const CELL_INLINE={strong:[],b:[],em:[],i:[],u:[],s:[],strike:[],del:[],code:[],br:[],sub:[],sup:[],a:['href','title','target','rel'],span:['style']}
const SPAN_PROPS=new Set(['color','font-family','font-size','line-height'])

// Markup checks that hold for every editor configuration; tables in the cell are checked on their own.
function checkStructure(cell){
 const walk=(nodes,top)=>{
  for(const n of nodes){
   if(n.nodeName==='#text')continue
   if(!n.tagName)refuse('comment') // or doctype
   const l=loc(n)
   if(!l||(!VOID.has(n.tagName)&&!l.endTag))refuse('unclosed') // implied or unclosed markup
   if(n.tagName==='table'){if(top)continue;refuse('nesting')}
   if(['tr','td','th','thead','tbody','tfoot','caption','colgroup','col','template','script','style','svg','math','iframe','object','embed','form','input','textarea','select','button'].includes(n.tagName))refuse('markup')
   walk(kids(n),false)
  }
 }
 walk(kids(cell),true)
}
// Conservative whitelist used when no editor extensions are given.
function whitelistOk(cell){
 const walk=(nodes,ctx)=>{
  for(const n of nodes){
   if(n.nodeName==='#text')continue
   const tag=n.tagName
   const block=CELL_BLOCKS[tag],inline=CELL_INLINE[tag]
   if(!block&&!inline)return false
   if(block&&ctx==='inline')return false
   if(tag==='li'&&ctx!=='list')return false
   if((ctx==='list')!==(tag==='li'))return false
   const allowed=block||inline
   for(const a of n.attrs){
    if(!allowed.includes(a.name))return false
    if(tag==='span'&&decls(a.value).some(([p])=>!SPAN_PROPS.has(p)))return false
   }
   if(tag==='span'&&!n.attrs.length)return false
   const next=tag==='ul'||tag==='ol'?'list':tag==='li'||tag==='blockquote'?'flow':block?'inline':'inline'
   if(!walk(kids(n),next))return false
  }
  return true
 }
 return walk(kids(cell),'flow')
}
const schemas=new WeakMap()
function exactOk(html,extensions){
 let schema=schemas.get(extensions)
 if(!schema){schema=getSchema(extensions);schemas.set(extensions,schema)}
 const doc=schema.nodeFromJSON(generateJSON(html,extensions))
 return canonCell(getHTMLFromFragment(doc.content,schema))===canonCell(html)
}

// Splits HTML at its top-level tables: parts has one entry more than tables.
function pieces(html){
 const parts=[],tables=[]
 let at=0
 for(const n of parseFragment(html||'',{sourceCodeLocationInfo:true}).childNodes){
  if(n.tagName!=='table'||!loc(n))continue
  const {startOffset,endOffset}=loc(n)
  parts.push(html.slice(at,startOffset))
  tables.push({html:html.slice(startOffset,endOffset),id:attrOf(n,ATTR)})
  at=endOffset
 }
 parts.push((html||'').slice(at))
 return {parts,tables}
}
// Unlike in a cell, no content and an empty paragraph next to a table are different things.
const canonPart=html=>canonNodes(parseFragment(html).childNodes,false).length?canonCell(html):''
const isInlineHtml=html=>!parseFragment(html).childNodes.some(n=>n.tagName&&BLOCK.has(n.tagName))

// ---- prepare ------------------------------------------------------------------------------------
const MAX_DEPTH=8
class Unsupported extends Error{constructor(code,inner=false){super(code);this.code=code;this.inner=inner}}
const refuse=code=>{throw new Unsupported(code)}
const countTables=nodes=>nodes.reduce((sum,n)=>sum+(n.tagName==='table')+(n.tagName?countTables(kids(n)):0),0)

// Throws Unsupported when the table cannot be edited without loss.
function analyse(source,extensions,depth=0){
 if(typeof source!=='string'||!/<table[\s>]/i.test(source))refuse('structure')
 if(depth>=MAX_DEPTH)refuse('depth')
 const els=parseFragment(source,{sourceCodeLocationInfo:true}).childNodes.filter(n=>!isWs(n))
 if(els.length!==1||!els[0].tagName||!loc(els[0]))refuse('wrapper')

 let el=els[0],wrappers=0
 while(el.tagName==='figure'||el.tagName==='div'){
  if(++wrappers>3)refuse('wrapper')
  if(!loc(el).endTag)refuse('unclosed')
  const inner=kids(el).filter(n=>!isWs(n))
  const main=inner.filter(n=>n.tagName!=='figcaption')
  if(main.length!==1||!main[0].tagName||!loc(main[0]))refuse('wrapper')
  if(inner.some(n=>n.tagName==='figcaption'&&(el.tagName!=='figure'||!loc(n)?.endTag)))refuse('wrapper')
  el=main[0]
 }
 if(el.tagName!=='table')refuse('wrapper')
 if(!loc(el).endTag)refuse('unclosed')

 const stray=n=>refuse(n.nodeName==='#comment'?'comment':'structure')
 const sections=[],rows=[],cells=[]
 let nested=0
 for(const n of kids(el)){
  if(isWs(n))continue
  if(!n.tagName)stray(n)
  if(n.tagName==='caption'){if(!loc(n)?.endTag)refuse('unclosed');continue}
  if(n.tagName==='colgroup'){
   // a bare <col> (Excel) gets an implied colgroup without source location
   for(const c of kids(n))if(!isWs(c)&&(c.tagName!=='col'||!loc(c)))stray(c)
   if(!loc(n)&&!kids(n).some(c=>c.tagName==='col'))refuse('structure')
   continue
  }
  if(!SECTION.has(n.tagName))stray(n)
  const implied=!loc(n)
  const sec={node:n,implied,rows:[],index:sections.length,tag:n.tagName}
  for(const r of kids(n)){
   if(isWs(r))continue
   if(r.tagName!=='tr'||!loc(r)?.startTag)stray(r)
   const row={id:null,node:r,section:sec,cells:[],style:attrOf(r,'style')??null}
   for(const c of kids(r)){
    if(isWs(c))continue
    if((c.tagName!=='td'&&c.tagName!=='th')||!loc(c)?.startTag)stray(c)
    const colspan=span(attrOf(c,'colspan')),rowspan=span(attrOf(c,'rowspan'))
    if(colspan==null||rowspan==null)refuse('span')
    checkStructure(c)
    const [s,e]=innerRange(c),inner=source.slice(s,e),{parts,tables}=pieces(inner)
    // without the editor's schema nothing proves that a table survives inside a cell
    if(tables.length&&!extensions)refuse('nesting')
    if(extensions?!exactOk(parts.join('<hr>'),extensions):!whitelistOk(c))refuse('markup')
    const cell={id:null,node:c,tag:c.tagName,colspan,rowspan,style:attrOf(c,'style')??null,align:attrOf(c,'align')??null,
     inner:[s,e],parts,tables:tables.map(t=>{
      try{return analyse(t.html,extensions,depth+1)}
      catch(err){throw err instanceof Unsupported?new Unsupported(err.code,true):err}
     }),canon:canonCell(inner),inline:!kids(c).some(k=>k.tagName&&BLOCK.has(k.tagName)),row}
    nested+=cell.tables.reduce((sum,t)=>sum+1+t.nested,0)
    row.cells.push(cell);cells.push(cell)
   }
   sec.rows.push(row);rows.push(row)
  }
  if(implied&&!sec.rows.length)refuse('structure')
  sections.push(sec)
 }
 if(!rows.length)refuse('structure')
 if(countTables(els)!==1+nested)refuse('nesting') // e.g. in a caption

 // cells may not overlap and no rowspan may leave its section (Tiptap has one grid)
 let width=0
 for(const sec of sections){
  const filled=sec.grid=[]
  sec.rows.forEach((row,r)=>{
   row.index=r
   filled[r]||=[]
   let col=0
   for(const c of row.cells){
    while(filled[r]?.[col])col++
    c.col=col
    if(r+c.rowspan>sec.rows.length)refuse('section')
    for(let dr=0;dr<c.rowspan;dr++)for(let dc=0;dc<c.colspan;dc++){
     const line=filled[r+dr]||(filled[r+dr]=[])
     if(line[col+dc])refuse('grid')
     line[col+dc]=c
    }
    col+=c.colspan
   }
  })
  for(const line of filled)width=Math.max(width,line.length)
 }
 if(!width)refuse('structure')
 const lines=sections.flatMap(sec=>sec.grid),starts=new Set(cells.map(c=>c.col))
 while(!starts.has(width-1)&&lines.some(line=>!line[width-1]))width--
 for(const c of cells)c.shown=Math.min(c.colspan,width-c.col)
 let irregular=cells.some(c=>c.shown!==c.colspan)
 for(const row of rows){
  row.gaps=0
  for(let i=0;i<width;i++)if(!row.section.grid[row.index][i])row.gaps++
  if(row.gaps)irregular=true
 }
 return {source,table:el,sections,rows,cells,width,nested,irregular}
}

// Numbers the rows and cells of a model and its inner tables. family: prefix -> inner table model.
// names: ids to use again, in the order of everyModel().
function identify(model,schema,family,names){
 const prefix=model.prefix=names?.shift()||'L'+(++seq).toString(36)+Math.random().toString(36).slice(2,6)
 model.family=family
 model.advanced=!!schema?.nodes.table.spec.attrs?.dir
 model.formatting=!!schema?.nodes.tableCell.spec.attrs?.style
 model.tags=model.sections.map(s=>LETTER[s.tag]).join('')
 model.rows.forEach((r,i)=>{r.id=`${prefix}-r${i}.${2*r.section.index}`})
 model.cells.forEach((c,i)=>{
  c.id=`${prefix}-c${i}`
  for(const t of c.tables){identify(t,schema,family,names);family.set(t.prefix,t)}
 })
}
// The table as the editor gets it.
function present(model){
 const carry=(node,keys)=>keys.map(k=>at(k,attrOf(node,k))).join('')
 const gap=r=>{const tag=(r.cells.length?r.cells.every(c=>c.tag==='th'):r.section.tag==='thead')?'th':'td';return `<${tag}${at(ATTR,model.prefix+'-p')}></${tag}>`}
 return `<table${at(ATTR,model.prefix+'.'+model.tags)}${carry(model.table,model.advanced?['id','class','dir']:[])}${at('style',attrOf(model.table,'style'))}><tbody>`+
  model.rows.map(r=>`<tr${at(ATTR,r.id)}${at('style',r.style)}>`+r.cells.map(c=>
   `<${c.tag}${at(ATTR,c.id)}${carry(c.node,['dir','colwidth'])}${c.shown>1?at('colspan',c.shown):''}${c.rowspan>1?at('rowspan',c.rowspan):''}${at('style',c.style)}${at('align',c.align)}>`+
   // the parser keeps a space next to a table that the page does not show; rewrite() puts the source's back
   c.parts.map((part,i)=>(c.tables.length?part.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g,''):part)+(c.tables[i]?present(c.tables[i]):'')).join('')+`</${c.tag}>`
  ).join('')+gap(r).repeat(r.gaps)+'</tr>').join('')+'</tbody></table>'
}
function build(source,extensions,names){
 const model=analyse(source,extensions),schema=extensions&&getSchema(extensions)
 identify(model,schema,new Map(),names&&[...names])
 const html=present(model)
 if(schema&&(model.nested||model.irregular)){
  const doc=schema.nodeFromJSON(generateJSON(html,extensions))
  if(restoreTable(model,getHTMLFromFragment(doc.content,schema))!==source)refuse('roundtrip')
 }
 return {html,restore:(edited,find)=>restoreTable(model,edited,find),inner:model.family,model}
}

/**
 * prepareTable(source, {extensions, wrap}?) -> null | {html, restore(editedHtml, find?), inner, model}.
 * wrap: the Gutenberg delimiters {prefix, suffix} around the source. inner maps the id prefixes of the inner tables to their models; find(prefix) looks up those of other tables.
 * Pass the editor's extensions to check each cell for an exact round trip (allows more markup);
 * without them a conservative whitelist of cell markup is accepted.
 */
export function prepareTable(source,options={}){
 try{
  const table=build(source,options?.extensions)
  table.model.wrap=options?.wrap||null
  for(const m of everyModel(table.model)){live.set(m.prefix,new WeakRef(m));gone.register(m,m.prefix)}
  return table
 }catch{return null}
}

/**
 * Why prepareTable() refuses a source: {code, inner} (inner: the problem is in a nested table), or null
 * when it does not. A Gutenberg block's delimiters may be part of the source.
 */
export function explainTable(source,options={}){
 const block=/^\s*<!--\s*wp:[^>]*?-->([\s\S]*)<!--\s*\/wp:\S+\s*-->\s*$/i.exec(source||'')
 try{build(block?block[1]:source,options?.extensions);return null}
 catch(err){return err instanceof Unsupported?{code:err.code,inner:err.inner}:{code:'structure',inner:false}}
}

// ---- restore ------------------------------------------------------------------------------------
function readEdited(html){
 const find=nodes=>{for(const n of nodes){if(n.tagName==='table')return n;if(n.tagName){const t=find(kids(n));if(t)return t}}return null}
 const table=find(parseFragment(html,{sourceCodeLocationInfo:true}).childNodes)
 if(!table)throw Error('legacy table: edited HTML contains no table')
 const rows=[]
 const readRow=r=>{
  const row={id:attrOf(r,ATTR)??null,style:attrOf(r,'style')??null,cells:[]}
  for(const c of kids(r)){
   if(c.tagName!=='td'&&c.tagName!=='th')continue
   const [s,e]=innerRange(c)
   row.cells.push({node:c,id:attrOf(c,ATTR)??null,tag:c.tagName,colspan:span(attrOf(c,'colspan'))||1,rowspan:span(attrOf(c,'rowspan'))||1,style:attrOf(c,'style')??null,inner:html.slice(s,e)})
  }
  rows.push(row)
 }
 for(const n of kids(table)){
  if(n.tagName==='tr')readRow(n)
  else if(SECTION.has(n.tagName))for(const r of kids(n))if(r.tagName==='tr')readRow(r)
 }
 return {node:table,style:attrOf(table,'style')??null,rows}
}

// Column count of the edited rows; also sets the starting column of every cell.
function gridWidth(rows){
 const filled=[]
 let w=0
 rows.forEach((row,r)=>{
  let col=0
  for(const c of row.cells){
   while(filled[r]?.[col])col++
   c.col=col
   for(let dr=0;dr<c.rowspan;dr++)for(let dc=0;dc<c.colspan;dc++)(filled[r+dr]||(filled[r+dr]=[]))[col+dc]=true
   col+=c.colspan
  }
 })
 for(const l of filled)w=Math.max(w,l?.length||0)
 return w
}

// Rewrites attributes of a start tag (text starts at offset base); changes: {name: value|null}.
function patchTag(text,base,node,changes,rename){
 const l=loc(node),edits=[]
 for(const [name,value] of Object.entries(changes)){
  const a=l.attrs?.[name]
  if(a){
   if(value==null){
    let s=a.startOffset
    while(s>base&&/\s/.test(text[s-1-base]))s--
    edits.push({start:s,end:a.endOffset,text:''})
   }else edits.push({start:a.startOffset,end:a.endOffset,text:`${name}="${esc(value)}"`})
  }else if(value!=null){
   const end=base+text.length-(text.match(/\s*\/?>$/)?.[0].length??1)
   edits.push({start:end,end,text:` ${name}="${esc(value)}"`})
  }
 }
 if(rename)edits.push({start:base+1,end:base+1+node.tagName.length,text:rename})
 return splice(text,base,edits)
}

// Longhand property -> {n: normalized value, v: value} as the browser sees a style attribute.
// Editors hand styles back through the DOM (#eee -> rgb(238, 238, 238), border -> longhands),
// so both sides are compared after the same normalization.
function cssMap(style){
 const m=new Map()
 if(typeof document==='undefined'){for(const [p,v] of decls(style))m.set(p,{n:normValue(v),v});return m}
 const el=document.createElement('div')
 el.setAttribute('style',style||'')
 for(let i=0;i<el.style.length;i++){
  const p=el.style[i],v=el.style.getPropertyValue(p)+(el.style.getPropertyPriority(p)?' !important':'')
  m.set(p,{n:normValue(v),v})
 }
 return m
}
function wholeValue(style,prop){
 if(typeof document==='undefined')return decls(style).find(([p])=>p===prop)?.[1]||''
 const el=document.createElement('div')
 el.setAttribute('style',style||'')
 return el.style.getPropertyValue(prop)
}
// New style for `orig` carrying the changes between what the editor was given (presented) and
// what it returned (edited); undefined when nothing changed. Untouched declarations, including
// ones the browser does not know (mso-*), keep their exact text.
function restyle(orig,presented,edited,drop=()=>false){
 const P=cssMap(presented),E=cssMap(edited),changed=new Set()
 for(const [p,{n}] of E)if(!drop(p,P.get(p)?.n,n)&&P.get(p)?.n!==n)changed.add(p)
 for(const [p,{n}] of P)if(!E.has(p)&&!drop(p,n,undefined))changed.add(p)
 if(!changed.size)return undefined
 const out=[],covered=new Set()
 for(const [p,v,raw] of decls(orig)){
  const longs=[...cssMap(`${p}: ${v}`).keys()]
  if(!longs.length)longs.push(p)
  longs.forEach(l=>covered.add(l))
  if(!longs.some(l=>changed.has(l))){out.push(raw.trim());continue}
  const whole=longs.length>1||longs[0]!==p?wholeValue(edited,p):E.get(p)?.v
  if(whole){out.push(`${p}: ${whole}`);continue}
  for(const l of longs)if(E.has(l))out.push(`${l}: ${E.get(l).v}`)
 }
 for(const l of changed)if(!covered.has(l)&&E.has(l))out.push(`${l}: ${E.get(l).v}`)
 return out.join(/;\s/.test(orig||'')||!orig?'; ':';')||null
}
const tidyList=html=>html.replace(/<li([^>]*)><p>((?:(?!<\/?p[\s>]|<\/?li[\s>]).)*?)<\/p><\/li>/gs,'<li$1>$2</li>')

// ---- inner tables away from their outer table ------------------------------------------------------
// Removes attributes from start tags and keeps every other byte. Repeats because removing an attribute
// brings a duplicate of it, which the parser ignored, into effect.
function dropAttributes(html,drop){
 for(;;){
  const edits=[]
  const walk=nodes=>{for(const n of nodes){
   if(!n.tagName)continue
   const tag=loc(n)?.startTag||loc(n)
   const names=tag?n.attrs.filter(a=>loc(n).attrs?.[a.name]&&drop(n,a.name,a.value)).map(a=>a.name):[]
   if(names.length)edits.push({start:tag.startOffset,end:tag.endOffset,text:patchTag(html.slice(tag.startOffset,tag.endOffset),tag.startOffset,n,Object.fromEntries(names.map(name=>[name,null])))})
   walk(kids(n))
  }}
  walk(parseFragment(html,{sourceCodeLocationInfo:true}).childNodes)
  if(!edits.length)return html
  html=splice(html,0,edits)
 }
}
const PARTS=new Set(['figure','div','figcaption','table','caption','colgroup','col','thead','tbody','tfoot','tr','th','td'])
let purifier,purifierWindow
function purify(){
 const win=globalThis.window
 // an instance of its own: the shared one keeps the options of its last caller
 if(win&&win!==purifierWindow){purifier=DOMPurify(win);purifierWindow=win}
 return win&&purifier.isSupported?purifier:null
}
// Pasted HTML is sanitized, but the source put back in its place is not. Cell content was compared with
// the paste; this cleans the rest: the tags of the table's parts and wrappers, and captions.
function safeTable(html,cleaner){
 const edits=[]
 const walk=nodes=>{for(const n of nodes){
  if(!n.tagName)continue
  if(!/caption$/.test(n.tagName)||!loc(n)){walk(kids(n));continue}
  const [start,end]=innerRange(n),text=html.slice(start,end)
  const clean=cleaner.sanitize(text,{FORBID_TAGS:['style','iframe','object','svg','math','form']})
  if(outline(clean)!==outline(text)||/<!--/.test(text))edits.push({start,end,text:clean})
 }}
 walk(parseFragment(html,{sourceCodeLocationInfo:true}).childNodes)
 return dropAttributes(splice(html,0,edits),(n,name,value)=>PARTS.has(n.tagName)&&!cleaner.isValidAttribute(n.tagName,name,value))
}
// Without the wrapper of its source: a table in a cell or quote stands on its own.
function restoreBare(model,edited,find){
 const text=restoreTable(model,edited,find),{startOffset,endOffset}=loc(model.table)
 return text.slice(startOffset,text.length-(model.source.length-endOffset))
}
// Editor HTML without hidden ids. Inner tables get their own source back wherever they are now (merged or
// moved to another cell, duplicated, put in a quote): those in own as they are, others found by find() cleaned.
function restoreInner(html,own,find){
 const found=[],cleaner=find&&purify()
 const walk=nodes=>{for(const n of nodes){
  const prefix=n.tagName==='table'&&loc(n)&&TABLE_ID.exec(attrOf(n,ATTR)||'')?.[1]
  const mine=prefix&&own?.get(prefix),inner=mine||(prefix&&cleaner&&find(prefix))
  if(inner)found.push({start:loc(n).startOffset,end:loc(n).endOffset,inner,mine})
  else if(n.tagName)walk(kids(n))
 }}
 if((own?.size||cleaner)&&html.includes(ATTR))walk(parseFragment(html,{sourceCodeLocationInfo:true}).childNodes)
 let out='',from=0
 for(const {start,end,inner,mine} of found){
  const text=restoreBare(inner,html.slice(start,end),find)
  out+=stripLegacyMarkers(tidyList(html.slice(from,start)))+(mine?text:safeTable(text,cleaner))
  from=end
 }
 return out+stripLegacyMarkers(tidyList(html.slice(from)))
}
/** Editor HTML outside existing tables: restores inner tables copied or moved there and removes hidden ids. */
export const restoreInnerTables=(html,find)=>restoreInner(html,null,find)
/** Editor HTML of a new top-level table: a copy gets its source back with its wrapper and, for Gutenberg, its delimiters. */
export function restoreCopiedTable(html,find,gutenberg){
 const prefix=TABLE_ID.exec(readEdited(html).node.attrs.find(a=>a.name===ATTR)?.value||'')?.[1]
 const model=prefix&&find(prefix),cleaner=model&&purify()
 if(!cleaner)return restoreInnerTables(html,find)
 const text=safeTable(restoreTable(model,html,find),cleaner)
 return gutenberg&&model.wrap?model.wrap.prefix+text+model.wrap.suffix:text
}

function restoreTable(model,edited,find){
 const src=model.source
 const ed=readEdited(String(edited??''))
 const width=gridWidth(ed.rows)
 const rowById=new Map(model.rows.map(r=>[r.id,r])),cellById=new Map(model.cells.map(c=>[c.id,c]))

 // identities: hidden ids when the editor kept them, else position
 const anyIds=ed.rows.some(r=>r.id||r.cells.some(c=>c.id))
 const usedRows=new Set(),usedCells=new Set()
 ed.rows.forEach((r,i)=>{
  let o=anyIds?rowById.get(r.id):model.rows[i]
  if(o&&usedRows.has(o.id))o=null
  if(o)usedRows.add(o.id)
  r.orig=o||null
  r.cells.forEach((c,j)=>{
   let oc=anyIds?cellById.get(c.id):model.rows[i]?.cells[j]
   if(oc&&usedCells.has(oc.id))oc=null
   if(oc)usedCells.add(oc.id)
   c.orig=oc||null
  })
 })

 // Placeholders that are still empty are left out while no cell of the row follows them. A row that lost
 // all its own cells keeps one, so that it does not collapse.
 const meaningful=s=>decls(s).some(([p])=>p!=='text-align')
 const blank=model.irregular&&canonCell('')
 if(model.irregular)for(const r of ed.rows){
  const own=r.orig?.cells.length??0
  const empty=(c,j)=>(anyIds?isPad(c.id,model.prefix):r.orig&&j>=own&&j<own+r.orig.gaps)&&
   c.colspan===1&&c.rowspan===1&&!meaningful(c.style)&&canonCell(c.inner)===blank
  let n=r.cells.length
  while(n&&empty(r.cells[n-1],n-1))n--
  r.cells.length=n||(own&&r.cells.length?1:0)
 }

 // inline styles only count when the editor carries them (TableFormatting); otherwise ignore them
 const styled=model.formatting||ed.rows.some(r=>meaningful(r.style)||r.cells.some(c=>meaningful(c.style)))||
  !model.rows.some(r=>meaningful(r.style)||r.cells.some(c=>meaningful(c.style)))
 const total=model.cells.length,inlineCells=model.cells.filter(c=>c.inline).length
 const mostlyInline=inlineCells*2>=total

 const startText=n=>src.slice(loc(n).startTag.startOffset,loc(n).startTag.endOffset)
 const endText=n=>loc(n).endTag?src.slice(loc(n).endTag.startOffset,loc(n).endTag.endOffset):''

 function cellChanges(c,o,presentedStyle,presentedAlignAttr,origStyle,fresh){
  const changes={}
  for(const k of model.advanced?['dir','colwidth']:['colwidth']){
   const value=attrOf(c.node,k)
   if(value!==attrOf(o?.node||{},k))changes[k]=value??null
  }
  // a colspan shown cut off is written only when the columns changed
  const kept=o&&o.shown!==o.colspan&&c.colspan===o.shown&&c.col===o.col&&width===model.width
  if(!kept&&c.colspan!==(o?.colspan??1))changes.colspan=c.colspan>1?String(c.colspan):null
  if(c.rowspan!==(o?.rowspan??1))changes.rowspan=c.rowspan>1?String(c.rowspan):null
  const edAlign=decls(c.style).find(([p])=>p==='text-align')?.[1]?.trim().toLowerCase()||null
  const styleAlign=decls(presentedStyle).find(([p])=>p==='text-align')?.[1]?.trim().toLowerCase()
  const shownAlign=(styleAlign||presentedAlignAttr||'').trim().toLowerCase()
  const shown=ALIGNS.has(shownAlign)?shownAlign:null
  let style=origStyle,touched=false
  if(styled&&!(fresh&&!meaningful(c.style))){
   const next=restyle(origStyle,presentedStyle,c.style,p=>p==='text-align')
   if(next!==undefined){style=next;touched=true}
  }
  // a new cell without styles of its own (inserted row/column) inherits its template's look
  if(edAlign!==shown&&!(edAlign==null&&shownAlign&&!shown)&&!(fresh&&!c.style)){
   if(styleAlign!=null||presentedAlignAttr==null){style=editStyle(style,{'text-align':edAlign});touched=true}
   else changes.align=edAlign
  }
  if(touched)changes.style=style
  return changes
 }
 const clean=html=>restoreInner(html,model.family,find)
 function rewrite(edited,inline,old=''){
  let html=clean(edited)
  if(inline){
   const m=/^<p>((?:(?!<\/?p[\s>]).)*)<\/p>$/s.exec(html)
   if(m&&!/<table[\s>]/i.test(m[1]))html=m[1]
  }
  return WS.test(old)?html:old.match(/^[ \t\n\r\f]*/)[0]+html+old.match(/[ \t\n\r\f]*$/)[0]
 }
 const newInner=(c,o)=>rewrite(c.inner,o?o.inline:mostlyInline,o?src.slice(...o.inner):'')
 function innerOut(c,o){
  if(!o.tables.length)return canonCell(c.inner)===o.canon?src.slice(...o.inner):newInner(c,o)
  const ed=pieces(c.inner)
  const same=ed.tables.length===o.tables.length&&ed.tables.every((t,i)=>TABLE_ID.exec(t.id||'')?.[1]===o.tables[i].prefix)
  // with tables added, removed or moved, text that still reads the same keeps its bytes
  const left=o.parts.map(html=>({html,canon:canonPart(html)}))
  return ed.parts.map((part,i)=>{
   const canon=canonPart(part)
   const at=same?i:left.findIndex(p=>p&&p.canon&&p.canon===canon)
   const old=left[at]
   if(at>=0)left[at]=null
   const text=old?.canon===canon?old.html:rewrite(part,!!old?.canon&&isInlineHtml(old.html),old?.html)
   return text+(ed.tables[i]?clean(ed.tables[i].html):'')
  }).join('')
 }
 function cellOut(c,template){
  const o=c.orig
  if(o){
   const st=loc(o.node).startTag
   const start=patchTag(startText(o.node),st.startOffset,o.node,cellChanges(c,o,o.style,o.align,o.style,false),c.tag!==o.tag?c.tag:null)
   const inner=innerOut(c,o)
   const end=loc(o.node).endTag?(c.tag!==o.tag?`</${c.tag}>`:endText(o.node)):''
   return start+inner+end
  }
  if(template){
   const t=template,st=loc(t.node).startTag
   const changes=cellChanges(c,null,t.style,t.align,t.style,true)
   // spans come from the edit, not from the template
   changes.colspan=c.colspan>1?String(c.colspan):null
   changes.rowspan=c.rowspan>1?String(c.rowspan):null
   for(const a of c.tag==='td'?['id','headers','scope']:['id','headers'])if(attrOf(t.node,a)!=null)changes[a]=null
   return patchTag(startText(t.node),st.startOffset,t.node,changes,c.tag!==t.tag?c.tag:null)+newInner(c,null)+`</${c.tag}>`
  }
  return `<${c.tag}${c.colspan>1?at('colspan',c.colspan):''}${c.rowspan>1?at('rowspan',c.rowspan):''}${styled&&c.style?at('style',c.style):''}>${newInner(c,null)}</${c.tag}>`
 }
 const gaps=(text,ranges,start,end)=>{
  // leading, between and trailing whitespace of a list of children inside [start,end)
  if(!ranges.length)return {lead:'',between:'',trail:''}
  const lead=text.slice(start,ranges[0][0]),trail=text.slice(ranges.at(-1)[1],end)
  const between=ranges.length>1?text.slice(ranges[0][1],ranges[1][0]):lead
  return {lead:WS.test(lead)?lead:'',between:WS.test(between)?between:'',trail:WS.test(trail)?trail:''}
 }
 const rangeOf=n=>[loc(n).startOffset,loc(n).endOffset]
 function rowOut(r,template,prevRowCells){
  const o=r.orig
  const tpl=c=>{
   // template for a new cell: a matched neighbour in this row, else the source cell in the same column of the template row
   const i=r.cells.indexOf(c)
   for(let k=i-1;k>=0;k--)if(r.cells[k].orig)return r.cells[k].orig
   for(let k=i+1;k<r.cells.length;k++)if(r.cells[k].orig)return r.cells[k].orig
   const base=o||template
   const above=base&&width===model.width&&base.section.grid[base.index][c.col]
   if(above)return above
   return base?.cells[Math.min(i,base.cells.length-1)]||prevRowCells?.[0]||null
  }
  if(o){
   const st=loc(o.node).startTag
   const rs=styled?restyle(o.style,o.style,r.style):undefined
   const start=patchTag(startText(o.node),st.startOffset,o.node,rs!==undefined?{style:rs}:{})
   const [is,ie]=innerRange(o.node)
   const same=r.cells.length===o.cells.length&&r.cells.every((c,i)=>c.orig===o.cells[i])
   let inner
   if(same)inner=splice(src.slice(is,ie),is,r.cells.map((c,i)=>{const [s,e]=rangeOf(o.cells[i].node);return {start:s,end:e,text:cellOut(c,null)}}))
   else{
    const g=gaps(src,o.cells.map(c=>rangeOf(c.node)),is,ie)
    inner=g.lead+r.cells.map(c=>cellOut(c,c.orig?null:tpl(c))).join(g.between)+g.trail
   }
   return start+inner+(loc(o.node).endTag?endText(o.node):'')
  }
  const t=template
  let start='<tr>',g={lead:'',between:'',trail:''}
  if(t){
   const st=loc(t.node).startTag
   start=patchTag(startText(t.node),st.startOffset,t.node,{id:null,...(styled&&meaningful(r.style)?{style:r.style}:{})})
   const [is,ie]=innerRange(t.node)
   g=gaps(src,t.cells.map(c=>rangeOf(c.node)),is,ie)
  }else if(styled&&r.style)start=`<tr${at('style',r.style)}>`
  return start+g.lead+r.cells.map(c=>cellOut(c,tpl(c))).join(g.between)+g.trail+'</tr>'
 }

 // source rows go to their own section (order is kept), new rows to their stamped section when it
 // still fits between their neighbours, else to the one destination() derives
 const secs=model.sections
 const slots=[]
 let last=null
 ed.rows.forEach((r,i)=>{if(r.orig)slots[i]=last=Math.max(last??0,2*r.orig.section.index)})
 last=null
 const assigned=new Map()
 ed.rows.forEach((r,i)=>{
  if(!r.orig){
   const next=slots.slice(i).find(s=>s!=null)??null
   const stamp=/-n\./.test(r.id||'')?slotOf(r.id,model.prefix):null
   const fits=stamp!=null&&stamp>=(last??-1)&&stamp<=(next??2*secs.length-1)
   slots[i]=fits?stamp:destination(model.tags,last,next,null)
  }
  last=slots[i]
  if(!assigned.has(last))assigned.set(last,[])
  assigned.get(last).push(r)
 })

 const tableStart=loc(model.table).startTag
 const edits=[]
 // table start tag: style (Tiptap recomputes width/min-width in px, those are not written back)
 const tableChanges={}
 if(model.advanced)for(const k of ['id','class','dir']){
  const before=attrOf(model.table,k),after=attrOf(ed.node,k)
  if(before!==after)tableChanges[k]=after??null
 }
 if(styled){
  const ts=attrOf(model.table,'style')
  const next=restyle(ts,ts,ed.style,(p,pv,ev)=>p==='min-width'||(p==='width'&&(/px\s*$/i.test(pv||'')||/px\s*$/i.test(ev||''))))
  if(next!==undefined)tableChanges.style=next
 }
 if(Object.keys(tableChanges).length){
  const text=patchTag(startText(model.table),tableStart.startOffset,model.table,tableChanges)
  edits.push({start:tableStart.startOffset,end:tableStart.endOffset,text})
 }
 const prevWs=n=>{
  const list=kids(model.table),i=list.indexOf(n)
  const p=list[i-1]
  return p&&isWs(p)&&loc(p)?loc(p).startOffset:null
 }
 secs.forEach((sec,si)=>{
  const rows=assigned.get(2*si)||[]
  if(!sec.rows.length){ // empty in the source: untouched unless rows were added
   if(!rows.length)return
   const [s,e]=innerRange(sec.node)
   edits.push({start:s,end:e,text:rows.map(r=>rowOut(r,null,null)).join('')})
   return
  }
  const ranges=sec.rows.map(r=>rangeOf(r.node))
  if(!rows.length){
   // section emptied: drop it (an implied tbody only has its rows)
   if(sec.implied)edits.push({start:ranges[0][0],end:ranges.at(-1)[1],text:''})
   else edits.push({start:prevWs(sec.node)??loc(sec.node).startOffset,end:loc(sec.node).endOffset,text:''})
   return
  }
  const same=rows.length===sec.rows.length&&rows.every((r,i)=>r.orig===sec.rows[i])
  // new rows look like the nearest source row of their own section
  let prevCells=null,lastTemplate=null
  const out=rows.map((r,i)=>{
   const t=r.orig||lastTemplate||rows.slice(i).find(x=>x.orig?.section===sec)?.orig||sec.rows[0]
   const text=rowOut(r,r.orig?null:t,prevCells)
   if(r.orig?.section===sec)lastTemplate=r.orig
   prevCells=r.orig?.cells||prevCells
   return {r,text}
  })
  if(same)out.forEach(({text},i)=>edits.push({start:ranges[i][0],end:ranges[i][1],text}))
  else{
   const [s,e]=sec.implied?[ranges[0][0],ranges.at(-1)[1]]:innerRange(sec.node)
   const g=gaps(src,ranges,s,e)
   edits.push({start:s,end:e,text:g.lead+out.map(x=>x.text).join(g.between)+g.trail})
  }
 })
 // new tbodies, laid out like the section next to them; after the section edits, which may share an offset
 for(const [slot,rows] of assigned){
  if(!(slot%2))continue
  const near=secs[Math.max(0,(slot-1)/2)]
  const ranges=near.rows.map(r=>rangeOf(r.node))
  const [s,e]=near.implied?[ranges[0][0],ranges.at(-1)[1]]:rangeOf(near.node)
  const before=near.implied?null:prevWs(near.node),ws=before==null?'':src.slice(before,loc(near.node).startOffset)
  const g=near.implied||!ranges.length?{lead:'',between:'',trail:''}:gaps(src,ranges,...innerRange(near.node))
  const pos=slot<0?before??s:e
  edits.push({start:pos,end:pos,text:ws+'<tbody>'+g.lead+rows.map(r=>rowOut(r,null,null)).join(g.between)+g.trail+'</tbody>'})
 }
 // colgroup widths no longer match when the column count changes
 if(width!==model.width){
  for(const n of kids(model.table)){
   if(n.tagName!=='colgroup')continue
   const cols=kids(n).filter(c=>c.tagName==='col')
   const [s,e]=loc(n)?[loc(n).startOffset,loc(n).endOffset]:[loc(cols[0]).startOffset,loc(cols.at(-1)).endOffset]
   edits.push({start:prevWs(n)??s,end:e,text:''})
  }
 }
 return splice(src,0,edits)
}
