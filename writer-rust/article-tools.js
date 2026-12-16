// Article tools (#09): table of contents, macros, snippets and table formatting.
//
// Article-level tools work on the full HTML string and only splice the exact ranges they
// change (located with parse5 source offsets), so everything else, including relative image
// paths, comments, Gutenberg markup and attribute quoting, stays byte for byte.
//
// Table tools add style attributes, a column-resizing plugin and row-height / table-width
// dragging to the Table/TableRow/TableCell/TableHeader nodes that toolbar.js already
// registers; this file never registers TableKit.
import {Extension} from '@tiptap/core'
import {parseFragment} from 'parse5'
import {tableClipboard} from './table-clipboard.js'
import {tableEdgeHandles} from './table-edges.js'
import {Plugin,PluginKey} from '@tiptap/pm/state'
import {closeHistory} from '@tiptap/pm/history'
import {columnResizing,moveTableColumn,selectedRect,isInTable,TableMap} from '@tiptap/pm/tables'

// ---- shared helpers ------------------------------------------------------------------------
export const escapeText=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
export const escapeAttr=s=>escapeText(s).replace(/"/g,'&quot;')

/** Applies non-overlapping [{start,end,text}] edits to a string. */
export function splice(src,edits){
 const list=[...edits].sort((a,b)=>b.start-a.start||b.end-a.end)
 let out=src,limit=Infinity
 for(const e of list){
  if(e.end>limit)continue // overlapping edit: keep the earlier (outer) one only
  out=out.slice(0,e.start)+e.text+out.slice(e.end)
  limit=e.start
 }
 return out
}

const SKIP_TEXT=new Set(['script','style','pre','code','textarea','template','noscript','svg','math','kbd','samp'])
const children=n=>n.content?n.content.childNodes:n.childNodes||[]
const attr=(n,name)=>n.attrs?.find(a=>a.name===name)?.value
const hasClass=(n,c)=>(attr(n,'class')||'').split(/\s+/).includes(c)

function tree(html){ return parseFragment(html||'',{sourceCodeLocationInfo:true}) }
// Depth-first walk; visit(node, ancestors) may return false to skip a subtree.
function walk(root,visit,stack=[]){
 for(const n of children(root)){
  if(visit(n,stack)===false)continue
  if(n.tagName&&n.tagName!=='template')walk(n,visit,[...stack,n])
 }
}
const NO_TEXT=new Set(['script','style','template','noscript','textarea','svg','math'])
function textOf(n){
 if(n.nodeName==='#text')return n.value
 if(n.tagName&&NO_TEXT.has(n.tagName))return ''
 return children(n).map(textOf).join('')
}
const usesGutenberg=html=>/<!--\s*wp:/.test(html||'')
const wrapHtmlBlock=(html,markup)=>usesGutenberg(html)&&!/^\s*<!--\s*wp:/.test(markup)?`<!-- wp:html -->\n${markup}\n<!-- /wp:html -->`:markup
// Extends [start,end) over a directly surrounding <!-- wp:NAME --> ... <!-- /wp:NAME --> pair.
function blockRange(html,start,end,name){
 const before=html.slice(0,start).match(new RegExp(`<!--\\s*wp:${name}(?:\\s[^>]*?)?\\s*-->\\s*$`))
 const after=html.slice(end).match(new RegExp(`^\\s*<!--\\s*/wp:${name}\\s*-->`))
 return before&&after?[start-before[0].length,end+after[0].length]:[start,end]
}
// Grows a removal range over one trailing line break so no blank line is left behind.
function eatLine(html,end){ const m=html.slice(end).match(/^[ \t]*\r?\n/); return end+(m?m[0].length:0) }

// ---- table of contents ---------------------------------------------------------------------
/** Readable, unique-friendly anchor. Keeps CJK and other letters; falls back to "section". */
export function slugify(text){
 const s=String(text??'').normalize('NFKC').toLowerCase().trim()
  .replace(/[^\p{L}\p{N}\p{M}_-]+/gu,'-').replace(/-{2,}/g,'-').replace(/^-+|-+$/g,'')
 return (s||'section').slice(0,80).replace(/-+$/,'')
}

/** Headings in document order: [{level,text,id,hasId,at}] (at: the range that receives a new id). */
export function headings(html,{min=2,max=4}={}){
 const out=[]
 walk(tree(html),n=>{
  if(!n.tagName)return
  if(n.tagName==='nav'&&hasClass(n,'olw-toc'))return false
  if(SKIP_TEXT.has(n.tagName))return false
  const m=/^h([1-6])$/.exec(n.tagName)
  if(!m)return
  const level=Number(m[1])
  if(level<min||level>max)return false
  const text=textOf(n).replace(/\s+/g,' ').trim()
  const loc=n.sourceCodeLocation?.startTag
  const id=(attr(n,'id')||'').trim(), blank=n.sourceCodeLocation.attrs?.id
  // An empty id="" is replaced in place; otherwise a new attribute goes right after the tag name.
  if(text&&loc)out.push({level,text,id,hasId:!!id,at:!id&&blank?{start:blank.startOffset,end:blank.endOffset}:{start:loc.startOffset+1+n.tagName.length,end:loc.startOffset+1+n.tagName.length}})
  return false
 })
 return out
}

function allIds(html){
 const ids=new Set()
 walk(tree(html),n=>{const id=n.tagName&&attr(n,'id');if(id)ids.add(id)})
 return ids
}

/** Existing generated TOC: {start,end} including a Gutenberg wp:html wrapper, or null. */
export function findToc(html){
 let found=null
 walk(tree(html),n=>{
  if(found)return false
  if(n.tagName==='nav'&&hasClass(n,'olw-toc')&&n.sourceCodeLocation?.endTag){
   const [start,end]=blockRange(html,n.sourceCodeLocation.startOffset,n.sourceCodeLocation.endOffset,'html')
   found={start,end};return false
  }
 })
 return found
}

function tocMarkup(items,{title,ordered}){
 const tag=ordered?'ol':'ul'
 let out='',stack=[]
 for(const h of items){
  if(!stack.length){out+=`<${tag}>`;stack.push(h.level)}
  else if(h.level>stack.at(-1)){out+=`<${tag}>`;stack.push(h.level)}
  else{
   out+='</li>'
   while(stack.length>1&&h.level<stack.at(-1)){out+=`</${tag}></li>`;stack.pop()}
  }
  out+=`<li><a href="#${escapeAttr(h.id)}">${escapeText(h.text)}</a>`
 }
 while(stack.length){out+=`</li></${tag}>`;stack.pop()}
 return `<nav class="olw-toc" aria-label="${escapeAttr(title)}"><p class="olw-toc-title">${escapeText(title)}</p>${out}</nav>`
}

/**
 * Inserts or refreshes a table of contents.
 * opts: {min,max,title,ordered,position:'top'|'more'} — an existing TOC is always replaced in place.
 * Headings without an id get one; existing ids are never changed.
 * Returns {html,count,added,replaced}.
 */
export function buildToc(html,opts={}){
 html=html||''
 const {min=2,max=4,title='Contents',ordered=false,position='top'}=opts
 const list=headings(html,{min,max})
 const used=allIds(html), edits=[]
 let added=0
 for(const h of list){
  if(h.hasId)continue
  let base=slugify(h.text),id=base,i=2
  while(used.has(id))id=`${base}-${i++}`
  used.add(id);h.id=id;added++
  edits.push({...h.at,text:(h.at.start===h.at.end?' ':'')+`id="${escapeAttr(id)}"`})
 }
 const old=findToc(html)
 if(!list.length){
  // Nothing to list: drop a stale TOC, otherwise leave the article untouched.
  return {html:old?splice(html,[{start:old.start,end:eatLine(html,old.end),text:''}]):html,count:0,added:0,replaced:!!old}
 }
 const markup=wrapHtmlBlock(html,tocMarkup(list,{title,ordered}))
 if(old)edits.push({start:old.start,end:old.end,text:markup})
 else{
  const more=position==='more'&&/<!--\s*more\b[^>]*-->/.exec(html)
  if(more){const at=more.index+more[0].length;edits.push({start:at,end:at,text:'\n'+markup})}
  else edits.push({start:0,end:0,text:markup+(html?'\n':'')})
 }
 return {html:splice(html,edits),count:list.length,added,replaced:!!old}
}

export function removeToc(html){
 const old=findToc(html||'')
 return old?splice(html,[{start:old.start,end:eatLine(html,old.end),text:''}]):html
}

// ---- macros --------------------------------------------------------------------------------
const pad=n=>String(n).padStart(2,'0')
export function builtinValues(now=new Date()){
 const date=`${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`, time=`${pad(now.getHours())}:${pad(now.getMinutes())}`
 return {date,time,datetime:`${date} ${time}`,year:String(now.getFullYear())}
}
export const BUILTIN_MACROS=[['date','日期','Date'],['time','時間','Time'],['datetime','日期時間','Date and time'],['year','年份','Year']]
export const validMacroName=name=>/^[\p{L}\p{N}_.-]{1,40}$/u.test(String(name??''))&&!/^snippet:/i.test(name)
const TOKEN=/\{\{\s*([^{}\s:]+|snippet:[^{}]+?)\s*\}\}/g

/** Text-node ranges outside code/script/style/comments/attributes (where tokens may expand). */
function textRanges(html){
 const out=[]
 walk(tree(html),(n,stack)=>{
  if(n.tagName&&SKIP_TEXT.has(n.tagName))return false
  if(n.nodeName==='#text'&&n.sourceCodeLocation)out.push({start:n.sourceCodeLocation.startOffset,end:n.sourceCodeLocation.endOffset,parent:stack.at(-1)})
 })
 return out
}

/**
 * Expands {{name}} tokens in visible text with user macros [{name,value}] and the built-ins.
 * Values are inserted as text (escaped). Unknown tokens and tokens in code, scripts, comments and
 * attributes are left alone. Returns {html,count}.
 */
export function expandMacros(html,macros=[],now=new Date()){
 html=html||''
 const values={...builtinValues(now)}
 for(const m of macros)if(validMacroName(m?.name))values[m.name]=String(m.value??'')
 const edits=[]
 let count=0
 for(const r of textRanges(html)){
  const raw=html.slice(r.start,r.end)
  let changed=false
  const text=raw.replace(TOKEN,(all,name)=>{
   if(!Object.prototype.hasOwnProperty.call(values,name))return all
   changed=true;count++
   return escapeText(values[name])
  })
  if(changed)edits.push({start:r.start,end:r.end,text})
 }
 return {html:splice(html,edits),count}
}

/** Removes empty paragraphs (only whitespace, &nbsp; or <br>), with their Gutenberg wrapper. */
export function removeEmptyParagraphs(html){
 html=html||''
 const edits=[]
 walk(tree(html),n=>{
  if(!n.tagName)return
  if(SKIP_TEXT.has(n.tagName))return false
  if(n.tagName!=='p'||!n.sourceCodeLocation?.endTag)return
  const empty=children(n).every(c=>(c.nodeName==='#text'&&!c.value.replace(/[\s ]/g,''))||c.tagName==='br')
  if(!empty)return false
  const [start,end]=blockRange(html,n.sourceCodeLocation.startOffset,n.sourceCodeLocation.endOffset,'paragraph')
  edits.push({start,end:eatLine(html,end),text:''})
  return false
 })
 return {html:splice(html,edits),count:edits.length}
}

/** Adds target="_blank" rel="noopener" to absolute http(s) links that have no target, except links to `host`. */
export function externalLinksNewTab(html,host=''){
 html=html||''
 const edits=[], own=String(host||'').toLowerCase().replace(/^www\./,'')
 walk(tree(html),n=>{
  if(n.tagName!=='a')return
  const href=attr(n,'href')||'', loc=n.sourceCodeLocation?.startTag
  const m=/^https?:\/\/([^/?#:]+)/i.exec(href.trim())
  if(!m||!loc||attr(n,'target')!=null)return
  if(own&&m[1].toLowerCase().replace(/^www\./,'')===own)return
  const tag=html.slice(loc.startOffset,loc.endOffset)
  const at=loc.endOffset-(tag.endsWith('/>')?2:1)
  edits.push({start:at,end:at,text:' target="_blank"'+(attr(n,'rel')==null?' rel="noopener"':'')})
 })
 return {html:splice(html,edits),count:edits.length}
}

// ---- snippets ------------------------------------------------------------------------------
export const SNIPPET_LIMIT=200000
export const snippetToken=name=>`{{snippet:${name}}}`

/**
 * Inserts snippet HTML verbatim. where: 'top' | 'bottom' | 'more' | 'placeholder'.
 * 'placeholder' replaces {{snippet:NAME}} in visible text; a placeholder that is the whole
 * content of a paragraph replaces that paragraph so block markup is not nested in <p>.
 * Returns {html,count}.
 */
export function insertSnippet(html,snippet,where='bottom'){
 html=html||''
 const body=String(snippet?.html??'')
 if(!body.trim())return {html,count:0}
 if(where==='placeholder'){
  const want=String(snippet.name??'').trim(), edits=[]
  for(const r of textRanges(html)){
   const raw=html.slice(r.start,r.end)
   const hits=[...raw.matchAll(TOKEN)].filter(m=>/^snippet:/i.test(m[1])&&m[1].slice(8).trim()===want)
   if(!hits.length)continue
   const p=r.parent
   if(p?.tagName==='p'&&p.sourceCodeLocation?.endTag&&children(p).length===1&&hits.length===1&&!raw.replace(hits[0][0],'').trim()){
    const [start,end]=blockRange(html,p.sourceCodeLocation.startOffset,p.sourceCodeLocation.endOffset,'paragraph')
    edits.push({start,end,text:wrapHtmlBlock(html,body)})
   }else{
    let text=raw
    for(const h of hits)text=text.replace(h[0],()=>body)
    edits.push({start:r.start,end:r.end,text})
   }
  }
  return {html:splice(html,edits),count:edits.length}
 }
 const markup=wrapHtmlBlock(html,body)
 if(!html.trim())return {html:markup,count:1}
 if(where==='top')return {html:markup+'\n'+html,count:1}
 if(where==='more'){
  const more=/<!--\s*more\b[^>]*-->/.exec(html)
  if(more){const at=more.index+more[0].length;return {html:html.slice(0,at)+'\n'+markup+html.slice(at),count:1}}
 }
 const body2=html.replace(/\s+$/,''), tail=html.slice(body2.length)
 return {html:body2+'\n'+markup+tail,count:1}
}

// ---- persistence (localStorage, failures tolerated) -----------------------------------------
const KEYS={snippets:'olw.articleTools.snippets.v1',macros:'olw.articleTools.macros.v1'}
const storage=s=>s===undefined?(typeof localStorage!=='undefined'?localStorage:null):s
function read(key,s){ try{const v=JSON.parse(storage(s)?.getItem(key)||'[]');return Array.isArray(v)?v:[]}catch{return []} }
function write(key,list,s){ try{storage(s)?.setItem(key,JSON.stringify(list));return true}catch{return false} }
const newId=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7)

export function loadSnippets(s){ return read(KEYS.snippets,s).filter(x=>x&&typeof x.name==='string'&&typeof x.html==='string') }
export function saveSnippet(snippet,s){
 const name=String(snippet?.name??'').trim(), html=String(snippet?.html??'')
 if(!name||name.length>60||/[{}]/.test(name))return {error:'name'}
 if(!html.trim()||html.length>SNIPPET_LIMIT)return {error:'html'}
 const list=loadSnippets(s), id=snippet.id||newId()
 const next=[...list.filter(x=>x.id!==id&&x.name!==name),{id,name,html}].sort((a,b)=>a.name.localeCompare(b.name))
 return write(KEYS.snippets,next,s)?{list:next,id}:{error:'storage'}
}
export function deleteSnippet(id,s){ const next=loadSnippets(s).filter(x=>x.id!==id);write(KEYS.snippets,next,s);return next }

export function loadMacros(s){ return read(KEYS.macros,s).filter(x=>x&&validMacroName(x.name)&&typeof x.value==='string') }
export function saveMacro(macro,s){
 const name=String(macro?.name??'').trim(), value=String(macro?.value??'')
 if(!validMacroName(name)||BUILTIN_MACROS.some(([b])=>b===name))return {error:'name'}
 if(value.length>5000)return {error:'value'}
 const next=[...loadMacros(s).filter(x=>x.name!==name),{name,value}].sort((a,b)=>a.name.localeCompare(b.name))
 return write(KEYS.macros,next,s)?{list:next}:{error:'storage'}
}
export function deleteMacro(name,s){ const next=loadMacros(s).filter(x=>x.name!==name);write(KEYS.macros,next,s);return next }

// ---- inline style helpers -------------------------------------------------------------------
/** Ordered [[property,value]] from a style attribute; quotes and parentheses respected. */
export function parseStyle(style){
 const out=[]
 let cur='',q='',depth=0
 const push=()=>{const i=cur.indexOf(':');if(i>0){const p=cur.slice(0,i).trim().toLowerCase(),v=cur.slice(i+1).trim();if(p&&v)out.push([p,v])}cur=''}
 for(const ch of String(style??'')){
  if(q){if(ch===q)q='';cur+=ch;continue}
  if(ch==='"'||ch==="'"){q=ch;cur+=ch;continue}
  if(ch==='(')depth++
  if(ch===')'&&depth)depth--
  if(ch===';'&&!depth){push();continue}
  cur+=ch
 }
 push()
 return out
}
export const styleString=entries=>entries.map(([p,v])=>`${p}: ${v}`).join('; ')
/** Sets (string) or removes (null) properties; a key ending in "*" removes every property with that prefix. */
export function setStyle(style,changes){
 let entries=parseStyle(style)
 for(const [k,v] of Object.entries(changes)){
  if(k.endsWith('*')){const pre=k.slice(0,-1);entries=entries.filter(([p])=>!p.startsWith(pre));continue}
  const i=entries.findIndex(([p])=>p===k)
  if(v==null||v===''){if(i>=0)entries.splice(i,1)}
  else if(i>=0)entries[i]=[k,v]
  else entries.push([k,v])
 }
 return styleString(entries)||null
}
export const styleValue=(style,prop)=>parseStyle(style).find(([p])=>p===prop)?.[1]||''
export const safeColor=c=>/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(c??'').trim())?String(c).trim().toLowerCase():null
const safePx=(n,min,max)=>{const v=Math.round(Number(n));return Number.isFinite(v)&&v>=min&&v<=max?v:null}

// ---- table extension -----------------------------------------------------------------------
// Table width/min-width in px are recomputed by Tiptap from column widths; keep only user styles.
const tableStyle=el=>{
 const kept=parseStyle(el.getAttribute('style')).filter(([p,v])=>p!=='min-width'&&!(p==='width'&&/px\s*$/i.test(v)))
 return styleString(kept)||null
}
// TableCell's `align` attribute owns text-align; the rest of the inline style is kept.
const cellStyle=el=>styleString(parseStyle(el.getAttribute('style')).filter(([p])=>p!=='text-align'))||null
// Rows keep their whole inline style (row height lives here as `height: Npx`).
const rowStyle=el=>styleString(parseStyle(el.getAttribute('style')))||null
const styleAttr=parse=>({style:{default:null,parseHTML:parse,renderHTML:a=>a.style?{style:a.style}:{}}})

/** Editor event that asks the parent to show the table panel: payload {section}. */
export const TABLE_PROPERTIES_EVENT='olwTableProperties'
export const ROW_MIN=16, ROW_MAX=2000, TABLE_MIN=50, TABLE_MAX=10000, COL_MIN=25

/**
 * Which table edge a pointer at (x,y) grabs, given client rects of the row under it and its table:
 * 'table' (bottom-right corner: table width), 'row' (a row's bottom border: row height) or null.
 */
export function edgeHit({row,table}={},x,y,grip=5){
 if(table&&x>=table.right-2*grip&&x<=table.right+grip&&y>=table.bottom-2*grip&&y<=table.bottom+grip)return 'table'
 if(row&&x>=row.left&&x<=row.right&&Math.abs(y-row.bottom)<=grip)return 'row'
 return null
}
/** start+delta rounded and clamped to [min,max]. */
export const dragSize=(start,delta,min,max)=>Math.round(Math.min(max,Math.max(min,(Number(start)||0)+(Number(delta)||0))))

/**
 * Column widths scaled to add up to `total` px. Unknown (0) widths take the average of the known
 * ones, so proportions survive; every column keeps at least `min` px.
 */
export function scaleWidths(widths,total,min=COL_MIN){
 const n=widths.length
 if(!n)return []
 const known=widths.filter(w=>w>0)
 const fill=known.length?known.reduce((a,b)=>a+b,0)/known.length:1
 const base=widths.map(w=>w>0?w:fill), sum=base.reduce((a,b)=>a+b,0)
 const want=Math.max(Math.round(total),min*n)
 const out=base.map(w=>Math.max(min,Math.round(w*want/sum)))
 const diff=want-out.reduce((a,b)=>a+b,0)
 if(diff){const i=out.indexOf(Math.max(...out));out[i]=Math.max(min,out[i]+diff)}
 return out
}

// ---- table drag: row height and table width ------------------------------------------------
const dragKey=new PluginKey('olwTableDrag')

// Table and row node positions for a rendered table element.
function nodeAtDOM(view,el,role){
 try{
  const $p=view.state.doc.resolve(view.posAtDOM(el,0))
  for(let d=$p.depth;d>0;d--)if($p.node(d).type.spec.tableRole===role)return {pos:$p.before(d),node:$p.node(d)}
 }catch{}
 return null
}
function hitAt(view,ev){
 const target=ev.target?.closest?.('td,th,tr,table')
 const table=target?.closest('table')
 if(!table||!view.dom.contains(table))return null
 const row=target.closest('tr')
 const kind=edgeHit({row:row?.getBoundingClientRect(),table:table.getBoundingClientRect()},ev.clientX,ev.clientY)
 return kind?{kind,row,table}:null
}
function guideBox(doc){
 const el=doc.createElement('div'), label=doc.createElement('span')
 el.className='olw-table-guide'
 el.setAttribute('aria-hidden','true')
 Object.assign(el.style,{position:'fixed',zIndex:'70',pointerEvents:'none',background:'#15877a'})
 Object.assign(label.style,{position:'absolute',font:'600 11px/1.4 system-ui,sans-serif',color:'#fff',background:'#15877a',padding:'1px 6px',borderRadius:'3px',whiteSpace:'nowrap'})
 el.append(label)
 doc.body.append(el)
 return el
}
// Rendered width of each column (for columns that have no stored width).
function renderedWidths(table,map){
 const out=Array(map.width).fill(0)
 const row=table.querySelector('tr')
 let col=0
 for(const cell of row?.children||[]){
  const span=Number(cell.getAttribute('colspan'))||1, w=(cell.getBoundingClientRect?.().width||0)/span
  for(let i=0;i<span&&col<map.width;i++)out[col++]=Math.round(w)
 }
 return out
}
function storedWidths(t){
 const out=Array(t.map.width).fill(0)
 for(let row=0;row<t.map.height;row++)for(let col=0;col<t.map.width;col++){
  if(out[col])continue
  const pos=t.map.map[row*t.map.width+col], node=t.table.nodeAt(pos)
  const w=node?.attrs.colwidth?.[col-t.map.colCount(pos)]
  if(w)out[col]=w
 }
 return out
}

function tableDrag(){
 let drag=null
 const stop=()=>{
  if(!drag)return
  const {win,guide,listeners}=drag
  for(const [type,fn] of listeners)win.removeEventListener(type,fn,true)
  guide.remove()
  drag.view.dom.classList.remove('olw-table-dragging')
  drag=null
 }
 const cursor=(view,kind)=>{
  view.dom.classList.toggle('olw-row-resize',kind==='row')
  view.dom.classList.toggle('olw-table-resize',kind==='table')
 }
 const place=(d,x,y)=>{
  const {guide,rect,kind}=d
  if(kind==='row'){
   d.value=dragSize(rect.row.height,y-d.y,ROW_MIN,ROW_MAX)
   Object.assign(guide.style,{left:rect.table.left+'px',top:(rect.row.top+d.value-1)+'px',width:rect.table.width+'px',height:'2px'})
  }else{
   d.value=dragSize(rect.table.width,x-d.x,TABLE_MIN,TABLE_MAX)
   Object.assign(guide.style,{left:(rect.table.left+d.value-1)+'px',top:rect.table.top+'px',width:'2px',height:rect.table.height+'px'})
  }
  const label=guide.firstChild
  label.textContent=d.value+' px'
  Object.assign(label.style,kind==='row'?{left:'4px',top:'4px'}:{left:'6px',top:'4px'})
 }
 const commit=d=>{
  const {view,kind,value}=d
  if(view.isDestroyed||!view.editable||value==null)return
  if(kind==='row'){
   const r=nodeAtDOM(view,d.row,'row')
   if(!r)return
   const style=setStyle(r.node.attrs.style,{height:value+'px','min-height':null})
   if(style!==r.node.attrs.style)view.dispatch(closeHistory(view.state.tr.setNodeMarkup(r.pos,null,{...r.node.attrs,style}).setMeta('uiEvent','resize')))
   return
  }
  const t=nodeAtDOM(view,d.table,'table')
  if(!t)return
  const ctx={table:t.node,tableStart:t.pos+1,map:TableMap.get(t.node)}
  const stored=storedWidths(ctx), seen=renderedWidths(d.table,ctx.map)
  const widths=scaleWidths(stored.map((w,i)=>w||seen[i]||0),value)
  const tr=view.state.tr
  columnWidthsTr(tr,ctx,Object.fromEntries(widths.map((w,i)=>[i,w])))
  restyleTableTr(tr,ctx,s=>setStyle(s,{width:null}))
  if(tr.docChanged)view.dispatch(closeHistory(tr.setMeta('uiEvent','resize')))
 }
 return new Plugin({
  key:dragKey,
  props:{handleDOMEvents:{
   mousemove(view,ev){ if(!drag&&!ev.buttons)cursor(view,view.editable?hitAt(view,ev)?.kind:null);return false },
   mouseleave(view){ if(!drag)cursor(view,null);return false },
   mousedown(view,ev){
    if(drag||ev.button!==0||!view.editable)return false
    const hit=hitAt(view,ev)
    if(!hit)return false
    ev.preventDefault()
    const doc=view.dom.ownerDocument, win=doc.defaultView
    const d={view,win,kind:hit.kind,row:hit.row,table:hit.table,x:ev.clientX,y:ev.clientY,value:null,
     rect:{row:hit.row?.getBoundingClientRect(),table:hit.table.getBoundingClientRect()},guide:guideBox(doc),listeners:[]}
    const move=e=>{ if(drag!==d)return; if(!e.buttons&&e.type==='mousemove'){end(e);return} place(d,e.clientX,e.clientY) }
    const end=e=>{ if(drag!==d)return; place(d,e.clientX,e.clientY); stop(); commit(d) }
    const key=e=>{ if(e.key==='Escape'&&drag===d){e.preventDefault();e.stopPropagation();stop()} }
    d.listeners=[['mousemove',move],['mouseup',end],['keydown',key]]
    for(const [type,fn] of d.listeners)win.addEventListener(type,fn,true)
    drag=d
    view.dom.classList.add('olw-table-dragging')
    d.value=hit.kind==='row'?Math.round(d.rect.row.height):Math.round(d.rect.table.width)
    place(d,ev.clientX,ev.clientY)
    return true
   }
  }},
  view:()=>({destroy:stop})
 })
}

export const TableFormatting=Extension.create({
 name:'olwTableFormatting',
 priority:150, // column resizing must see mousedown before tableEditing
 addGlobalAttributes:()=>[
  {types:['table'],attributes:styleAttr(tableStyle)},
  {types:['tableRow'],attributes:styleAttr(rowStyle)},
  {types:['tableCell','tableHeader'],attributes:styleAttr(cellStyle)}
 ],
 addProseMirrorPlugins(){
  const table=this.editor.extensionManager.extensions.find(e=>e.name==='table')
  if(!table||!this.editor.isEditable)return []
  // Row/table drag comes first so its corner grip wins over the last column's border.
  const plugins=[tableClipboard(),tableEdgeHandles(),tableDrag()]
  if(table.options.resizable)return plugins
  const min=table.options.cellMinWidth??COL_MIN
  return [...plugins,columnResizing({handleWidth:table.options.handleWidth??5,cellMinWidth:min,defaultCellMinWidth:min,View:null,lastColumnResizable:true})]
 }
})

/** Append alongside visualExtensions (which already provide Table, TableRow, TableHeader, TableCell). */
export const tableExtensions=[TableFormatting]

// ---- table commands ------------------------------------------------------------------------
function rect(editor){
 const state=editor?.state
 if(!state||!isInTable(state))return null
 try{return selectedRect(state)}catch{return null}
}
const cellsIn=(r,box)=>[...new Set(r.map.cellsInRect(box))]
const fullBox=r=>({left:0,right:r.map.width,top:0,bottom:r.map.height})
// Absolute position of every row of the table, in order.
const rowPositions=r=>{const out=[];r.table.forEach((_,off)=>out.push(r.tableStart+off));return out}
const px=v=>/^(\d+(?:\.\d+)?)px$/i.exec(String(v||'').trim())?.[1]

/** Snapshot for the table panel, or null outside a table. */
export function tableInfo(editor){
 const r=rect(editor)
 if(!r)return null
 const cell=r.table.nodeAt(r.map.map[r.top*r.map.width+r.left])
 const col=r.left
 const widths=storedWidths(r)
 const ts=r.table.attrs.style||'', cs=cell?.attrs.style||''
 const row=r.table.child(r.top)
 const border=styleValue(cs,'border')||styleValue(cs,'border-bottom')||styleValue(ts,'border')
 return {
  rows:r.map.height,cols:r.map.width,col,row:r.top,colwidth:widths[col]||0,
  background:styleValue(cs,'background-color'),valign:styleValue(cs,'vertical-align'),padding:styleValue(cs,'padding'),
  align:cell?.attrs.align||'',color:styleValue(cs,'color'),
  rowHeight:Math.round(Number(px(styleValue(row.attrs.style||'','height')))||0),
  tableWidth:widths.every(w=>w>0)?widths.reduce((a,b)=>a+b,0):0,
  width:/^100%$/.test(styleValue(ts,'width'))?'100%':'',
  header:row.childCount>0&&[...Array(row.childCount).keys()].every(i=>row.child(i).type.name==='tableHeader')&&r.top===0,
  borderColor:/#[0-9a-f]{3,8}/i.exec(border)?.[0]||'',borderWidth:/(\d+)px/.exec(border)?.[1]||''
 }
}

// Body row number (header-only rows excluded) for every table row, used by stripes.
function bodyRows(table){
 const out=[]
 let body=-1
 table.forEach(row=>{let head=true;row.forEach(c=>{if(c.type.name!=='tableHeader')head=false});out.push(head?-1:++body)})
 return out
}
// Rewrites, inside `tr`, the style of cells in `box` with `fn(style,{row,col,header,bodyIndex,node})`
// (undefined = leave the cell alone). Returns whether anything changed.
function restyleTr(tr,r,box,fn){
 const bodyIndex=bodyRows(r.table)
 let changed=false
 for(const pos of cellsIn(r,box)){
  const node=tr.doc.nodeAt(r.tableStart+pos)
  const {top:row,left:col}=r.map.findCell(pos)
  const next=fn(node.attrs.style,{row,col,header:node.type.name==='tableHeader',bodyIndex:bodyIndex[row],node})
  if(next===undefined)continue
  const style=next||null
  if(style!==node.attrs.style){tr.setNodeMarkup(r.tableStart+pos,null,{...node.attrs,style});changed=true}
 }
 return changed
}
function restyleTableTr(tr,r,fn){
 const node=tr.doc.nodeAt(r.tableStart-1)
 const style=fn(node.attrs.style)||null
 if(style===node.attrs.style)return false
 tr.setNodeMarkup(r.tableStart-1,null,{...node.attrs,style})
 return true
}
function restyle(editor,scope,fn){
 const r=rect(editor)
 if(!r||!editor.isEditable)return false
 const tr=editor.state.tr
 const changed=restyleTr(tr,r,scope==='selection'?{left:r.left,right:r.right,top:r.top,bottom:r.bottom}:fullBox(r),fn)
 if(changed)editor.view.dispatch(tr)
 return changed
}
function restyleTable(editor,fn){
 const r=rect(editor)
 if(!r||!editor.isEditable)return false
 const tr=editor.state.tr
 if(!restyleTableTr(tr,r,fn))return false
 editor.view.dispatch(tr)
 return true
}

/** Background of the selected cells; null/'' clears it. Invalid colors are refused. */
export function setCellBackground(editor,color){
 const c=color?safeColor(color):null
 if(color&&!c)return false
 return restyle(editor,'selection',s=>setStyle(s,{'background-color':c}))
}
/** Text color of the selected cells; null/'' clears it. */
export function setCellColor(editor,color){
 const c=color?safeColor(color):null
 if(color&&!c)return false
 return restyle(editor,'selection',s=>setStyle(s,{color:c}))
}
export function setHeaderBackground(editor,color){
 const c=color?safeColor(color):null
 if(color&&!c)return false
 return restyle(editor,'all',(s,{header})=>header?setStyle(s,{'background-color':c}):undefined)
}
/** Zebra stripes on body rows (every second row gets `color`); null removes body backgrounds. */
export function setStripes(editor,color){
 const c=color?safeColor(color):null
 if(color&&!c)return false
 return restyle(editor,'all',(s,{header,bodyIndex})=>header?undefined:setStyle(s,{'background-color':c&&bodyIndex%2===1?c:null}))
}
export const BORDER_PRESETS=['all','outer','horizontal','none']
const tableBorder=(preset,line)=>s=>setStyle(s,{'border*':null,'border-collapse':preset==='none'?null:'collapse',...(preset==='outer'?{border:line}:{})})
const cellBorder=(preset,line)=>({...(preset==='all'?{border:line}:preset==='horizontal'?{'border-bottom':line}:{})})
/** Border preset for the whole table: all | outer | horizontal | none. */
export function setBorders(editor,{preset='all',width=1,color='#cccccc'}={}){
 const w=safePx(width,0,10), c=safeColor(color)
 if(!BORDER_PRESETS.includes(preset)||w==null||!c)return false
 const line=`${w}px solid ${c}`
 const a=restyleTable(editor,tableBorder(preset,line))
 const b=restyle(editor,'all',s=>setStyle(s,{'border*':null,...cellBorder(preset,line)}))
 return a||b
}
export function setVerticalAlign(editor,value){
 if(value&&!['top','middle','bottom'].includes(value))return false
 return restyle(editor,'selection',s=>setStyle(s,{'vertical-align':value||null}))
}
export const CELL_ALIGNS=['left','center','right','justify']
/** Horizontal alignment of the selected cells (the cell `align` attribute); '' resets it. */
export function setCellAlign(editor,value){
 const r=rect(editor)
 if(!r||!editor.isEditable||(value&&!CELL_ALIGNS.includes(value)))return false
 const tr=editor.state.tr
 for(const pos of cellsIn(r,{left:r.left,right:r.right,top:r.top,bottom:r.bottom})){
  const node=tr.doc.nodeAt(r.tableStart+pos)
  if(!('align' in node.attrs))return false
  if((node.attrs.align||null)!==(value||null))tr.setNodeMarkup(r.tableStart+pos,null,{...node.attrs,align:value||null})
 }
 if(!tr.docChanged)return false
 editor.view.dispatch(tr)
 return true
}
export function setPadding(editor,px){
 const p=px===''||px==null?null:safePx(px,0,40)
 if(px!==''&&px!=null&&p==null)return false
 return restyle(editor,'all',s=>setStyle(s,{padding:p==null?null:p+'px'}))
}
/** Padding of the selected cells only. */
export function setCellPadding(editor,px){
 const p=px===''||px==null?null:safePx(px,0,40)
 if(px!==''&&px!=null&&p==null)return false
 return restyle(editor,'selection',s=>setStyle(s,{padding:p==null?null:p+'px'}))
}
export function setTableWidth(editor,width){
 if(width&&width!=='100%')return false
 return restyleTable(editor,s=>setStyle(s,{width:width||null}))
}
/** Height in px of the selected rows (0 or '' resets them to automatic). */
export function setRowHeight(editor,value){
 const r=rect(editor)
 if(!r||!editor.isEditable)return false
 const h=value===''||value==null||Number(value)===0?null:safePx(value,ROW_MIN,ROW_MAX)
 if(h==null&&!(value===''||value==null||Number(value)===0))return false
 const tr=editor.state.tr, rows=rowPositions(r)
 for(let i=r.top;i<r.bottom;i++){
  const node=tr.doc.nodeAt(rows[i])
  const style=setStyle(node.attrs.style,{height:h==null?null:h+'px'})
  if(style!==node.attrs.style)tr.setNodeMarkup(rows[i],null,{...node.attrs,style})
 }
 if(!tr.docChanged)return false
 editor.view.dispatch(tr)
 return true
}

// ---- table style presets -------------------------------------------------------------------
export const TABLE_PRESETS=[
 {id:'grid',zh:'格線',en:'Grid',border:{preset:'all',width:1,color:'#c9d3d1'},header:'#eef3f2',padding:8},
 {id:'striped',zh:'斑馬紋',en:'Striped',border:{preset:'horizontal',width:1,color:'#d8dee4'},header:'#e8eef3',stripes:'#f6f8fa',padding:8},
 {id:'minimal',zh:'極簡',en:'Minimal',border:{preset:'horizontal',width:1,color:'#e3e6e8'},padding:6},
 {id:'boxed',zh:'外框',en:'Boxed',border:{preset:'outer',width:2,color:'#33413f'},header:'#e7f1ef',padding:8},
 {id:'teal',zh:'青綠',en:'Teal',border:{preset:'all',width:1,color:'#a9d4cb'},header:'#d4eee8',stripes:'#f2faf8',padding:8},
 {id:'warm',zh:'暖色',en:'Warm',border:{preset:'all',width:1,color:'#e6c99a'},header:'#fbe9cc',stripes:'#fffaf0',padding:8},
 {id:'plain',zh:'無樣式',en:'Plain'}
]
/**
 * Applies a style preset to the whole table in one undoable step: borders, header fill, stripes
 * and padding. Cell backgrounds, borders and padding are replaced; other cell styles are kept.
 */
export function applyTablePreset(editor,id){
 const p=TABLE_PRESETS.find(x=>x.id===id), r=rect(editor)
 if(!p||!r||!editor.isEditable)return false
 const b=p.border||{preset:'none',width:1,color:'#cccccc'}
 const line=`${b.width}px solid ${b.color}`
 const tr=editor.state.tr
 restyleTableTr(tr,r,tableBorder(b.preset,line))
 restyleTr(tr,r,fullBox(r),(s,{header,bodyIndex})=>setStyle(s,{
  'border*':null,'background-color':null,padding:p.padding!=null?p.padding+'px':null,...cellBorder(b.preset,line),
  ...(header&&p.header?{'background-color':p.header}:!header&&p.stripes&&bodyIndex%2===1?{'background-color':p.stripes}:{})
 }))
 if(!tr.docChanged)return false
 editor.view.dispatch(closeHistory(tr))
 return true
}

export const TABLE_STYLES_KEY='olw.table.styles'
const CUSTOM_STYLE_LIMIT=32
const colorValue=String.raw`(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\(\s*\d{1,3},\s*\d{1,3},\s*\d{1,3}(?:,\s*(?:0|1|0?\.\d+))?\s*\))`
const savedColor=new RegExp('^'+colorValue+'$','i')
const savedBorder=new RegExp(String.raw`^\d{1,2}px solid `+colorValue+'$','i')
const appearance={
 table:{border:savedBorder,'border-collapse':/^collapse$/},
 cell:{
  border:savedBorder,'border-bottom':savedBorder,'background-color':savedColor,color:savedColor,
  padding:/^\d{1,2}px$/,
  'vertical-align':/^(top|middle|bottom)$/
 }
}
function tableAppearance(style,kind){
 const rules=appearance[kind]
 return Object.fromEntries(parseStyle(style).filter(([prop,value])=>Object.hasOwn(rules,prop)&&rules[prop].test(value)))
}
function cleanCustomStyle(style){
 const name=typeof style?.name==='string'?style.name.trim():''
 if(!name||name.length>60)return null
 const styleOf=(value,kind)=>tableAppearance(typeof value==='string'?value:'',kind)
 const rowStyle=(row)=>Array.isArray(row)?row.slice(0,100).map(value=>styleOf(value,'cell')):[]
 return {
  name,
  table:styleOf(style.table,'table'),
  header:rowStyle(style.header),
  even:rowStyle(style.even),
  odd:rowStyle(style.odd)
 }
}
function serialAppearance(value){
 return styleString(Object.entries(value))
}
function readTableStyles(s){
 return read(TABLE_STYLES_KEY,s).slice(0,CUSTOM_STYLE_LIMIT).map(cleanCustomStyle).filter(Boolean)
}
export const loadTableStyles=readTableStyles
function writeTableStyles(list,s){
 const stored=storage(s)
 if(!stored)return false
 return write(TABLE_STYLES_KEY,list.map(style=>({
  name:style.name,table:serialAppearance(style.table),
  ...Object.fromEntries(['header','even','odd'].map(key=>[key,style[key].map(serialAppearance)]))
 })),stored)
}
export function saveTableStyle(editor,name,s){
 const r=rect(editor)
 if(!r||!editor.isEditable)return null
 const rows=bodyRows(r.table)
 const samples=parity=>rows.findIndex(index=>index===-1?parity===-1:parity!==-1&&index%2===parity)
 const rowStyle=y=>y<0?[]:Array.from({length:Math.min(100,r.map.width)},(_,x)=>
  r.table.nodeAt(r.map.map[y*r.map.width+x])?.attrs.style)
 const style=cleanCustomStyle({
  name,table:r.table.attrs.style,header:rowStyle(samples(-1)),
  even:rowStyle(samples(0)),odd:rowStyle(samples(1))
 })
 if(!style)return null
 const list=readTableStyles(s)
 const old=list.findIndex(entry=>entry.name===style.name)
 if(old>=0)list[old]=style
 else if(list.length<CUSTOM_STYLE_LIMIT)list.push(style)
 else return null
 return writeTableStyles(list,s)?list:null
}
export function deleteTableStyle(name,s){
 const list=readTableStyles(s).filter(style=>style.name!==name)
 return writeTableStyles(list,s)?list:null
}
export function applyCustomTableStyle(editor,name,s){
 const style=readTableStyles(s).find(item=>item.name===name)
 const r=rect(editor)
 if(!style||!r||!editor.isEditable)return false
 const clear=kind=>Object.fromEntries(Object.keys(appearance[kind]).map(prop=>[prop,null]))
 const tr=editor.state.tr
 restyleTableTr(tr,r,value=>setStyle(value,{...clear('table'),...style.table}))
 restyleTr(tr,r,fullBox(r),(value,{bodyIndex,col})=>{
  const normal=style.even.length?style.even:style.header
  const sample=bodyIndex===-1&&style.header.length?style.header:bodyIndex%2===1&&style.odd.length?style.odd:normal
  return setStyle(value,{...clear('cell'),...sample[Math.min(col,sample.length-1)]})
 })
 if(tr.docChanged)editor.view.dispatch(closeHistory(tr))
 return true
}

// ---- column widths -------------------------------------------------------------------------
function columnWidthsTr(tr,r,widths){
 const seen=new Set()
 for(let row=0;row<r.map.height;row++)for(let col=0;col<r.map.width;col++){
  const pos=r.map.map[row*r.map.width+col]
  if(seen.has(pos))continue
  seen.add(pos)
  const node=tr.doc.nodeAt(r.tableStart+pos), first=r.map.colCount(pos), span=node.attrs.colspan||1
  const old=node.attrs.colwidth||Array(span).fill(0)
  const next=Array.from({length:span},(_,i)=>widths[first+i]===undefined?(old[i]||0):widths[first+i])
  const value=next.every(v=>!v)?null:next
  if(JSON.stringify(value)!==JSON.stringify(node.attrs.colwidth))tr.setNodeMarkup(r.tableStart+pos,null,{...node.attrs,colwidth:value})
 }
}
function setColumnWidths(editor,widths,tableFn){
 const r=rect(editor)
 if(!r||!editor.isEditable)return false
 const tr=editor.state.tr
 columnWidthsTr(tr,r,widths)
 if(tableFn)restyleTableTr(tr,r,tableFn)
 if(!tr.docChanged)return false
 editor.view.dispatch(tr)
 return true
}
/** Width in px of the column holding the cursor (0 or '' resets it to automatic). */
export function setColumnWidth(editor,px){
 const r=rect(editor)
 if(!r)return false
 const w=px===''||Number(px)===0?0:safePx(px,COL_MIN,2000)
 if(w==null)return false
 return setColumnWidths(editor,{[r.left]:w})
}
function tableDOM(editor,r){
 let dom=null
 try{dom=editor.view.nodeDOM(r.tableStart-1)}catch{}
 return dom?.nodeName==='TABLE'?dom:dom?.querySelector?.('table')||null
}
/** Equal column widths that add up to `total` px (defaults to the rendered table width or 600). */
export function distributeColumns(editor,total){
 const r=rect(editor)
 if(!r)return false
 const width=safePx(total,TABLE_MIN,TABLE_MAX)||Math.round(tableDOM(editor,r)?.offsetWidth||0)||600
 const each=Math.max(COL_MIN,Math.floor(width/r.map.width))
 return setColumnWidths(editor,Object.fromEntries(Array.from({length:r.map.width},(_,i)=>[i,each])))
}
/**
 * Table width in px: column widths are scaled proportionally to add up to `total` (a 100% width
 * is dropped). '' or 0 makes every column automatic again.
 */
export function setTableWidthPx(editor,total){
 const r=rect(editor)
 if(!r)return false
 if(total===''||total==null||Number(total)===0)return setColumnWidths(editor,Object.fromEntries(Array.from({length:r.map.width},(_,i)=>[i,0])))
 const w=safePx(total,TABLE_MIN,TABLE_MAX)
 if(w==null)return false
 const table=tableDOM(editor,r), seen=table?renderedWidths(table,r.map):[]
 const widths=scaleWidths(storedWidths(r).map((x,i)=>x||seen[i]||0),w)
 return setColumnWidths(editor,Object.fromEntries(widths.map((x,i)=>[i,x])),s=>setStyle(s,{width:null}))
}
/** Moves the column holding the cursor by `delta` (-1 left, +1 right). Merged cells may refuse. */
export function moveColumn(editor,delta){
 const r=rect(editor)
 if(!r||!editor.isEditable)return false
 const to=r.left+delta
 if(to<0||to>=r.map.width)return false
 try{return moveTableColumn({from:r.left,to,select:true})(editor.state,editor.view.dispatch)}catch{return false}
}
