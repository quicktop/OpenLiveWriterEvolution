// Advanced table properties for the table panel: nine-point cell alignment, text direction,
// individual cell borders, row height distribution, table alignment / percentage width,
// id / class, sanitized inline CSS and "Edit HTML" for the whole table.
//
// Works on the Table/TableRow/TableCell/TableHeader nodes from toolbar.js and the style
// attributes from article-tools.js (TableFormatting). New HTML attributes (table id, class and
// dir; cell dir) need `tableAdvancedExtensions` next to `tableExtensions`; without it the
// commands that need them return false and the panel hides their fields.
import {Extension} from '@tiptap/core'
import {selectedRect,isInTable} from '@tiptap/pm/tables'
import {setStyle,styleValue,parseStyle,styleString,safeColor,ROW_MIN,ROW_MAX} from './article-tools.js'

/** Editor event asking the parent to open the HTML editor for the node at {pos}. */
export const TABLE_EDIT_HTML_EVENT='olwEditHtml'
export const TABLE_DIRS=['ltr','rtl','auto']
export const TABLE_ALIGNS=['left','center','right']
export const CELL_H=['left','center','right'], CELL_V=['top','middle','bottom']
export const BORDER_SIDES=['all','outside','inside','top','bottom','left','right','horizontal','vertical','none']
export const BORDER_STYLES=['solid','dashed','dotted','double','groove','ridge','inset','outset']
export const PERCENT_MIN=10, PERCENT_MAX=100

// ---- attributes ----------------------------------------------------------------------------
const ID_RE=/^[A-Za-z][\w:.-]{0,63}$/
const CLASS_RE=/^-?[A-Za-z_][\w-]{0,63}$/
const cleanDir=v=>TABLE_DIRS.includes(String(v||'').toLowerCase())?String(v).toLowerCase():null
const cleanClass=v=>{const list=[...new Set(String(v||'').trim().split(/\s+/).filter(Boolean))];return list.length?list.join(' '):null}
const attr=(name,parse)=>({default:null,parseHTML:el=>parse(el.getAttribute(name)),renderHTML:a=>a[name]?{[name]:a[name]}:{}})

export const TableAdvancedAttributes=Extension.create({
 name:'olwTableAdvanced',
 addGlobalAttributes:()=>[
  {types:['table'],attributes:{
   id:attr('id',v=>v&&v.trim()?v.trim():null),
   class:attr('class',cleanClass),
   dir:attr('dir',cleanDir)
  }},
  {types:['tableCell','tableHeader'],attributes:{dir:attr('dir',cleanDir)}}
 ]
})
/** Append alongside tableExtensions from article-tools.js. */
export const tableAdvancedExtensions=[TableAdvancedAttributes]

/** Whether the schema carries the attributes from tableAdvancedExtensions. */
export function tableAdvancedSupported(editor){
 const t=editor?.schema?.nodes?.table, c=editor?.schema?.nodes?.tableCell
 return !!(t&&c&&['id','class','dir'].every(k=>k in t.attrs)&&'dir' in c.attrs)
}

// ---- helpers -------------------------------------------------------------------------------
function rect(editor){
 const state=editor?.state
 if(!state||!isInTable(state))return null
 try{return selectedRect(state)}catch{return null}
}
const writable=editor=>{const r=rect(editor);return r&&editor.isEditable?r:null}
const selBox=r=>({left:r.left,right:r.right,top:r.top,bottom:r.bottom})
const cellsIn=(r,box)=>[...new Set(r.map.cellsInRect(box))]
const rowPositions=r=>{const out=[];r.table.forEach((_,off)=>out.push(r.tableStart+off));return out}
const tablePos=r=>r.tableStart-1
const dispatch=(editor,tr)=>{if(!tr.docChanged)return false;editor.view.dispatch(tr);return true}
function setTableAttrs(editor,fn){
 const r=writable(editor)
 if(!r)return false
 const node=editor.state.doc.nodeAt(tablePos(r))
 const attrs=fn(node.attrs)
 if(!attrs)return false
 if(Object.keys(attrs).every(k=>(node.attrs[k]??null)===(attrs[k]??null)))return false
 return dispatch(editor,editor.state.tr.setNodeMarkup(tablePos(r),null,{...node.attrs,...attrs}))
}
// Rewrites every cell of `box` with fn(node,cellRect) -> new attrs | undefined.
function updateCells(editor,box,fn){
 const r=writable(editor)
 if(!r)return false
 const tr=editor.state.tr
 for(const pos of cellsIn(r,box(r))){
  const node=tr.doc.nodeAt(r.tableStart+pos)
  const next=fn(node,r.map.findCell(pos),r)
  if(!next)continue
  if(Object.keys(next).some(k=>(node.attrs[k]??null)!==(next[k]??null)))tr.setNodeMarkup(r.tableStart+pos,null,{...node.attrs,...next})
 }
 return dispatch(editor,tr)
}
const pxNum=v=>Number(/^(\d+(?:\.\d+)?)px$/i.exec(String(v||'').trim())?.[1])||0

// ---- info ----------------------------------------------------------------------------------
const SIDES=['top','right','bottom','left']
/** The effective line of each side of a cell style ('' = none set), honoring declaration order. */
export function borderSides(style){
 const out={top:'',right:'',bottom:'',left:''}
 for(const [p,v] of parseStyle(style)){
  if(p==='border')for(const s of SIDES)out[s]=v
  else if(SIDES.includes(p.slice(7))&&p.startsWith('border-'))out[p.slice(7)]=v
 }
 return out
}
function tableAlignOf(style){
 const l=styleValue(style,'margin-left'), r=styleValue(style,'margin-right')
 if(l==='auto'&&r==='auto')return 'center'
 if(l==='auto')return 'right'
 if(r==='auto')return 'left'
 return ''
}

/** Snapshot of the advanced properties, or null outside a table. */
export function tableAdvancedInfo(editor){
 const r=rect(editor)
 if(!r)return null
 const table=r.table, ts=table.attrs.style||''
 const cell=table.nodeAt(r.map.map[r.top*r.map.width+r.left])
 const cs=cell?.attrs.style||''
 const width=styleValue(ts,'width')
 return {
  pos:tablePos(r),supported:tableAdvancedSupported(editor),
  id:table.attrs.id||'',className:table.attrs.class||'',dir:table.attrs.dir||'',cellDir:cell?.attrs.dir||'',
  align:tableAlignOf(ts),widthPercent:Number(/^(\d+(?:\.\d+)?)%$/.exec(width)?.[1])||0,
  css:ts,h:cell?.attrs.align||'',v:styleValue(cs,'vertical-align'),
  borders:borderSides(cs),selectedRows:r.bottom-r.top
 }
}

// ---- nine-point alignment ------------------------------------------------------------------
/** Horizontal + vertical alignment of the selected cells in one undoable step; '' resets an axis. */
export function setCellPosition(editor,{h='',v=''}={}){
 if((h&&!CELL_H.includes(h))||(v&&!CELL_V.includes(v)))return false
 return updateCells(editor,selBox,node=>{
  if(!('align' in node.attrs))return undefined
  return {align:h||null,style:setStyle(node.attrs.style,{'vertical-align':v||null})}
 })
}

// ---- direction -----------------------------------------------------------------------------
/** dir attribute of the table ('table') or the selected cells ('cells'); '' removes it. */
export function setTableDirection(editor,dir,scope='table'){
 if(!tableAdvancedSupported(editor)||(dir&&!TABLE_DIRS.includes(dir)))return false
 if(scope==='cells')return updateCells(editor,selBox,()=>({dir:dir||null}))
 return setTableAttrs(editor,()=>({dir:dir||null}))
}

// ---- individual borders --------------------------------------------------------------------
const BORDER_PROPS=['border',...SIDES.map(s=>'border-'+s),'border-width','border-style','border-color',
 ...SIDES.flatMap(s=>['width','style','color'].map(k=>`border-${s}-${k}`))]
function withSides(style,lines){
 const cleared=Object.fromEntries(BORDER_PROPS.map(p=>[p,null]))
 const vals=SIDES.map(s=>lines[s])
 if(vals.every(v=>v&&v===vals[0]))return setStyle(setStyle(style,cleared),{border:vals[0]})
 return setStyle(setStyle(style,cleared),Object.fromEntries(SIDES.map(s=>['border-'+s,lines[s]||null])))
}
// Which edges of a cell (rect c) a side choice touches inside the selection box b.
function edgesFor(side,c,b){
 const outer={top:c.top===b.top,bottom:c.bottom===b.bottom,left:c.left===b.left,right:c.right===b.right}
 switch(side){
  case 'all':case 'none':return SIDES
  case 'outside':return SIDES.filter(s=>outer[s])
  case 'inside':return SIDES.filter(s=>!outer[s])
  case 'horizontal':return ['top','bottom'].filter(s=>!outer[s])
  case 'vertical':return ['left','right'].filter(s=>!outer[s])
  default:return outer[side]?[side]:[]
 }
}
/**
 * Borders of the selected cells (the selection box acts as one block): side is one of
 * BORDER_SIDES, `style` one of BORDER_STYLES. 'none' clears every cell border in the selection.
 */
export function setCellBorders(editor,{side='all',width=1,style='solid',color='#cccccc'}={}){
 const w=Math.round(Number(width)), c=safeColor(color)
 if(!BORDER_SIDES.includes(side)||!BORDER_STYLES.includes(style)||!Number.isFinite(w)||w<0||w>10||!c)return false
 const line=w===0?'none':`${w}px ${style} ${c}`
 const r=writable(editor)
 if(!r)return false
 const tr=editor.state.tr, b=selBox(r)
 for(const pos of cellsIn(r,b)){
  const node=tr.doc.nodeAt(r.tableStart+pos)
  const edges=edgesFor(side,r.map.findCell(pos),b)
  if(!edges.length)continue
  const lines=borderSides(node.attrs.style)
  for(const e of edges)lines[e]=side==='none'?'':line
  const next=withSides(node.attrs.style,lines)
  if(next!==node.attrs.style)tr.setNodeMarkup(r.tableStart+pos,null,{...node.attrs,style:next})
 }
 if(side!=='none'){
  const t=tr.doc.nodeAt(tablePos(r))
  if(!styleValue(t.attrs.style,'border-collapse'))tr.setNodeMarkup(tablePos(r),null,{...t.attrs,style:setStyle(t.attrs.style,{'border-collapse':'collapse'})})
 }
 return dispatch(editor,tr)
}

// ---- rows ----------------------------------------------------------------------------------
/**
 * Gives rows the same height: the selected rows when more than one is selected, otherwise every
 * row. The height is `height` when given, else the average of stored or rendered heights.
 */
export function distributeRows(editor,{height}={}){
 const r=writable(editor)
 if(!r)return false
 const rows=rowPositions(r)
 const [from,to]=r.bottom-r.top>1?[r.top,r.bottom]:[0,rows.length]
 let h=height==null||height===''?null:Math.round(Number(height))
 if(h!=null&&!(h>=ROW_MIN&&h<=ROW_MAX))return false
 if(h==null){
  const seen=[]
  for(let i=from;i<to;i++){
   const node=editor.state.doc.nodeAt(rows[i])
   let v=pxNum(styleValue(node.attrs.style,'height'))
   if(!v)try{v=Math.round(editor.view.nodeDOM(rows[i])?.getBoundingClientRect?.().height||0)}catch{v=0}
   if(v)seen.push(v)
  }
  if(!seen.length)return false
  h=Math.min(ROW_MAX,Math.max(ROW_MIN,Math.round(seen.reduce((a,b)=>a+b,0)/seen.length)))
 }
 const tr=editor.state.tr
 for(let i=from;i<to;i++){
  const node=tr.doc.nodeAt(rows[i])
  const style=setStyle(node.attrs.style,{height:h+'px','min-height':null})
  if(style!==node.attrs.style)tr.setNodeMarkup(rows[i],null,{...node.attrs,style})
 }
 return dispatch(editor,tr)
}

// ---- table layout --------------------------------------------------------------------------
function restyleTable(editor,fn){
 return setTableAttrs(editor,a=>{const style=fn(a.style);return style===undefined?null:{style:style||null}})
}
/** Table alignment through auto margins: left | center | right; '' removes it. */
export function setTableAlign(editor,align){
 if(align&&!TABLE_ALIGNS.includes(align))return false
 return restyleTable(editor,s=>{
  const m={left:['','auto'],center:['auto','auto'],right:['auto','']}[align]
  const cur=[styleValue(s,'margin-left'),styleValue(s,'margin-right')]
  // only auto margins belong to the alignment; other margins are kept when it is removed
  const keep=v=>v==='auto'?null:v||null
  return setStyle(s,m?{'margin-left':m[0]||keep(cur[0]),'margin-right':m[1]||keep(cur[1])}:{'margin-left':keep(cur[0]),'margin-right':keep(cur[1])})
 })
}
/** Table width as a percentage (10-100); 0 / '' removes a percentage width. */
export function setTableWidthPercent(editor,value){
 const clear=value===''||value==null||Number(value)===0
 const n=Math.round(Number(value))
 if(!clear&&!(n>=PERCENT_MIN&&n<=PERCENT_MAX))return false
 return restyleTable(editor,s=>{
  if(clear)return /%$/.test(styleValue(s,'width'))?setStyle(s,{width:null}):undefined
  return setStyle(s,{width:n+'%'})
 })
}

// ---- id / class ----------------------------------------------------------------------------
export const validTableId=v=>!v||ID_RE.test(String(v).trim())
export const validTableClass=v=>String(v||'').trim().split(/\s+/).filter(Boolean).every(c=>CLASS_RE.test(c))
/** Table id; refused when invalid or used by another table of the document. '' removes it. */
export function setTableId(editor,value){
 const id=String(value??'').trim()
 if(!tableAdvancedSupported(editor)||!validTableId(id))return false
 const r=rect(editor)
 if(!r)return false
 let taken=false
 if(id)editor.state.doc.descendants((n,p)=>{if(taken)return false;if(n.attrs?.id===id&&p!==tablePos(r))taken=true})
 if(taken)return false
 return setTableAttrs(editor,()=>({id:id||null}))
}
/** Space-separated class names; duplicates are dropped. '' removes the attribute. */
export function setTableClass(editor,value){
 if(!tableAdvancedSupported(editor)||!validTableClass(value))return false
 return setTableAttrs(editor,()=>({class:cleanClass(value)}))
}

// ---- safe CSS ------------------------------------------------------------------------------
const CSS_PROPS=new Set(('background-color color font-size font-family font-weight font-style line-height text-align vertical-align '+
 'width max-width min-width height table-layout caption-side empty-cells border-collapse border-spacing border-radius '+
 'letter-spacing word-break overflow-wrap white-space box-shadow opacity text-transform text-decoration float clear').split(' '))
const CSS_BOX=/^(?:border|padding|margin)(?:-(?:top|right|bottom|left))?(?:-(?:width|style|color))?$/
const CSS_FUNCS=new Set(['rgb','rgba','hsl','hsla','calc','min','max','clamp'])
function safeValue(v){
 if(v.length>200||!/^[#a-z0-9\s.,%()'"/+*-]*$/i.test(v))return false
 if(/url|expression|javascript|behavior|binding|import/i.test(v))return false
 for(const m of v.matchAll(/([a-z-]+)\s*\(/gi))if(!CSS_FUNCS.has(m[1].toLowerCase()))return false
 return true
}
/**
 * Keeps only safe declarations: known layout/typography properties, no url(), expression(),
 * at-rules, escapes or !important. Returns {style, rejected:[property…]}.
 */
export function sanitizeTableCss(text,{scope='table'}={}){
 const kept=[], rejected=[]
 for(const [p,v] of parseStyle(String(text??'').replace(/[\r\n]+/g,' '))){
  const ok=(CSS_PROPS.has(p)||CSS_BOX.test(p))&&safeValue(v)
   // the parser drops these on reload, so refuse them instead of losing them silently
   &&!(scope==='table'&&(p==='min-width'||(p==='width'&&/px\s*$/i.test(v))))
   &&!(scope==='cells'&&p==='text-align')
  ;(ok?kept:rejected).push(ok?[p,v]:p)
 }
 return {style:styleString(kept)||null,rejected}
}
/**
 * Inline CSS: scope 'table' replaces the table's style; 'cells' merges the declarations into the
 * selected cells. Refused (false) when any declaration is unsafe.
 */
export function setTableCss(editor,text,scope='table'){
 const {style,rejected}=sanitizeTableCss(text,{scope})
 if(rejected.length)return false
 if(scope==='cells'){
  if(!style)return false
  const changes=Object.fromEntries(parseStyle(style))
  return updateCells(editor,selBox,node=>({style:setStyle(node.attrs.style,changes)}))
 }
 return restyleTable(editor,()=>style)
}

// ---- edit HTML -----------------------------------------------------------------------------
/** Asks the parent to open the HTML editor for the whole table (payload {pos}). */
export function editTableHtml(editor){
 const r=rect(editor)
 if(!r||!editor.isEditable)return false
 editor.emit(TABLE_EDIT_HTML_EVENT,{pos:tablePos(r)})
 return true
}
