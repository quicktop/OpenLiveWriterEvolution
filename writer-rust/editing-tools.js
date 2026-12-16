// Editing tools (α40 #1): per-draft undo/redo across editor remounts, format painter and an
// advanced find/replace for the visual (ProseMirror) and source (CodeMirror) editors.
//
// Undo model: each mounted editor keeps its own native history (IME-safe, fine grained). The
// draft timeline only takes over when native history is empty (fresh mount after a mode switch,
// or everything undone), stepping through idle snapshots of the draft HTML that survive
// visual/source/split remounts. A timeline step calls the parent's apply(html), which replaces
// the draft and remounts the editor; nothing here writes the draft directly.
//
// Contract (see EditingTools.jsx): the parent mounts <EditingTools t mode editor draftId html
// apply/>; Ribbon calls editing.undo()/redo()/painter()/openFind(). `editingSourceExtensions`
// are included in editor-experience's sourceExtensions so every HTML CodeMirror view registers.
import {StateField,StateEffect,EditorSelection,Prec} from '@codemirror/state'
import {EditorView,ViewPlugin,Decoration,keymap} from '@codemirror/view'
import {syntaxTree} from '@codemirror/language'
import {undo as cmUndo,redo as cmRedo,undoDepth as cmUndoDepth,redoDepth as cmRedoDepth} from '@codemirror/commands'
import {Plugin,PluginKey,TextSelection} from '@tiptap/pm/state'
import {Decoration as PMDecoration,DecorationSet} from '@tiptap/pm/view'
import {undo as pmUndo,redo as pmRedo,undoDepth as pmUndoDepth,redoDepth as pmRedoDepth} from '@tiptap/pm/history'
import {canSplit} from '@tiptap/pm/transform'

// ==== draft timeline ============================================================================
/**
 * Linear per-draft snapshot timeline. commit(html,kind) with kind 'edit' | 'undo' | 'redo' |
 * 'apply': native undo/redo moves the cursor onto a matching snapshot (or marks a floating
 * in-between state) instead of truncating the redo branch.
 */
export function createTimeline(html,{limit=150,maxBytes=8*2**20}={}){
 const t={entries:[String(html??'')],cursor:0,floating:null}
 const bytes=()=>t.entries.reduce((n,s)=>n+s.length*2,0)+(t.floating?t.floating.html.length*2:0)
 function trim(){
  while(t.entries.length>1&&t.cursor>0&&(t.entries.length>limit||bytes()>maxBytes)){t.entries.shift();t.cursor--}
 }
 function find(html,order){
  for(const dir of order){
   for(let i=t.cursor+dir;i>=0&&i<t.entries.length;i+=dir)if(t.entries[i]===html)return i
  }
  return -1
 }
 return {
  get state(){return {entries:[...t.entries],cursor:t.cursor,floating:t.floating&&{...t.floating}}},
  current:()=>t.floating?t.floating.html:t.entries[t.cursor],
  commit(html,kind='edit'){
   html=String(html??'')
   if(html===t.entries[t.cursor]){t.floating=null;return false}
   if(t.floating&&html===t.floating.html&&kind!=='edit')return false
   if(kind!=='edit'){
    const i=find(html,kind==='redo'?[1,-1]:[-1,1])
    if(i>=0){t.cursor=i;t.floating=null;return true}
    if(kind!=='apply'){t.floating={html,dir:kind==='redo'?1:-1};return true}
   }
   const base=t.floating?(t.floating.dir<0?t.cursor-1:t.cursor):t.cursor
   t.entries.length=Math.max(0,base+1)
   if(t.floating)t.entries.push(t.floating.html)
   t.entries.push(html);t.cursor=t.entries.length-1;t.floating=null
   trim()
   return true
  },
  canUndo:()=>t.floating?(t.floating.dir>0||t.cursor>0):t.cursor>0,
  canRedo:()=>t.floating?(t.floating.dir<0||t.cursor+1<t.entries.length):t.cursor+1<t.entries.length,
  undo(){
   let i=t.floating?(t.floating.dir<0?t.cursor-1:t.cursor):t.cursor-1
   if(i<0)return null
   t.floating=null;t.cursor=i
   return t.entries[i]
  },
  redo(){
   let i=t.floating?(t.floating.dir<0?t.cursor:t.cursor+1):t.cursor+1
   if(i>=t.entries.length)return null
   t.floating=null;t.cursor=i
   return t.entries[i]
  },
 }
}

const NEW='\u0000new'
const keyOf=id=>id==null||id===''?NEW:String(id)
/**
 * Debounced per-draft history: record(id,html,kind) stages a snapshot, committed after `delay` ms
 * of quiet (or every `maxWait` ms while changes keep coming). Least recently used drafts beyond
 * `maxDrafts` are dropped.
 */
export function createDraftHistory({delay=500,maxWait=3000,maxDrafts=8,limit,maxBytes,timers=globalThis,now=()=>Date.now()}={}){
 const drafts=new Map()
 let pending=null,timer=null,first=0
 const opts={limit,maxBytes}
 function timeline(id,html){
  const k=keyOf(id)
  let t=drafts.get(k)
  if(t){drafts.delete(k);drafts.set(k,t);return t}
  if(html===undefined)return null
  t=createTimeline(html,Object.fromEntries(Object.entries(opts).filter(([,v])=>v!=null)))
  drafts.set(k,t)
  while(drafts.size>maxDrafts)drafts.delete(drafts.keys().next().value)
  return t
 }
 function flush(){
  if(timer!=null){timers.clearTimeout(timer);timer=null}
  const p=pending;pending=null
  if(!p)return false
  const t=timeline(p.id,p.html)
  return t?t.commit(p.html,p.kind):false
 }
 return {
  record(id,html,kind='edit'){
   html=String(html??'')
   if(pending&&keyOf(pending.id)!==keyOf(id))flush()
   const t=timeline(id)
   if(!t){timeline(id,html);return}
   if(!pending){
    if(html===t.current()&&kind==='edit')return
    first=now()
   }
   // Keep the strongest kind seen in this window: an edit after an undo is still an edit.
   const k=pending&&pending.kind==='edit'?'edit':kind
   pending={id,html,kind:k}
   if(timer!=null)timers.clearTimeout(timer)
   const wait=Math.max(0,Math.min(delay,maxWait-(now()-first)))
   timer=timers.setTimeout(flush,wait)
  },
  /** Applies a timeline step immediately (no debounce). */
  commit(id,html,kind='edit'){flush();const t=timeline(id,html);return t.commit(html,kind)},
  flush,
  hasPending:id=>!!pending&&keyOf(pending.id)===keyOf(id),
  canUndo(id){const t=timeline(id);return !!t&&(t.canUndo()||(!!pending&&keyOf(pending.id)===keyOf(id)&&pending.html!==t.current()))},
  canRedo(id){const t=timeline(id);return !!t&&!(pending&&keyOf(pending.id)===keyOf(id)&&pending.html!==t.current()&&pending.kind==='edit')&&t.canRedo()},
  undo(id){flush();return timeline(id)?.undo()??null},
  redo(id){flush();return timeline(id)?.redo()??null},
  /** Moves a timeline to a new id (unsaved draft that just received its id). */
  rename(from,to){
   const a=keyOf(from),b=keyOf(to)
   if(a===b||!drafts.has(a)||drafts.has(b))return false
   if(pending&&keyOf(pending.id)===a)pending.id=to
   drafts.set(b,drafts.get(a));drafts.delete(a);return true
  },
  forget(id){if(pending&&keyOf(pending.id)===keyOf(id)){pending=null;if(timer!=null)timers.clearTimeout(timer);timer=null}drafts.delete(keyOf(id))},
  has:id=>drafts.has(keyOf(id)),
  /** Latest known HTML for a draft (pending snapshot first). */
  latest(id){if(pending&&keyOf(pending.id)===keyOf(id))return pending.html;return drafts.get(keyOf(id))?.current()??null},
  timeline:id=>drafts.get(keyOf(id))?.state??null,
  clear(){drafts.clear();pending=null;if(timer!=null)timers.clearTimeout(timer);timer=null},
 }
}

// ==== find / replace engine =====================================================================
const LATIN_WORD='A-Za-z0-9_\\u00c0-\\u024f\\u0370-\\u03ff\\u0400-\\u04ff'
/** Folds full-width ASCII and the ideographic space to half width (length preserving). */
export function foldWidth(s){
 return String(s).replace(/[！-～　]/g,c=>c==='　'?' ':String.fromCharCode(c.charCodeAt(0)-0xfee0))
}
const escapeRe=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
/**
 * Builds the search RegExp. opts: {regex, caseSensitive, wholeWord, width}. Throws
 * {code:'empty'|'syntax', message} for an unusable query. Word boundaries apply to Latin,
 * Greek and Cyrillic letters and digits, so CJK text matches inside sentences.
 */
export function buildMatcher(query,opts={}){
 query=String(query??'')
 if(!query)throw Object.assign(new Error('empty'),{code:'empty'})
 let src=opts.regex?query:escapeRe(opts.width?foldWidth(query):query)
 if(opts.wholeWord)src=`(?<![${LATIN_WORD}])(?:${src})(?![${LATIN_WORD}])`
 const flags='gm'+(opts.caseSensitive?'':'i')
 try{return new RegExp(src,flags+'u')}catch(e){
  try{return new RegExp(src,flags)}catch{throw Object.assign(new Error(e.message),{code:'syntax'})}
 }
}

/**
 * Matches in an indexed text ({text, sep?}): [{start,end,m}] where m is the RegExp match.
 * opts.cross=false drops matches containing a paragraph separator. Bounded by limit and a time
 * budget (result.truncated).
 */
export function findMatches(index,query,opts={},{limit=10000,budget=1500,now=()=>Date.now()}={}){
 const re=buildMatcher(query,opts)
 const text=opts.width?foldWidth(index.text):index.text
 const out=[],start=now()
 let truncated=false,m
 re.lastIndex=0
 while((m=re.exec(text))){
  if(m[0]===''){re.lastIndex+=re.unicode&&text.codePointAt(re.lastIndex)>0xffff?2:1;if(re.lastIndex>text.length)break;continue}
  const s=m.index,e=s+m[0].length
  if(opts.cross===false&&index.sep&&crosses(index.sep,s,e))continue
  if(opts.width)m[0]=index.text.slice(s,e) // $& keeps the original width; groups stay folded
  out.push({start:s,end:e,m})
  if(out.length>=limit||(out.length%500===0&&now()-start>budget)){truncated=true;break}
 }
 out.truncated=truncated
 return out
}
function crosses(sep,s,e){for(let i=s;i<e;i++)if(sep[i])return true;return false}

/**
 * Expands a replacement for one match. Regex mode supports $&, $1..$99, $<name>, $$ and the
 * escapes \n \t \\; literal mode inserts the text as is.
 */
export function expandReplacement(rep,m,opts={}){
 rep=String(rep??'')
 if(!opts.regex)return rep
 return rep.replace(/\$(\$|&|<([^>]*)>|\d{1,2})|\\([nt\\])/g,(all,d,name,esc)=>{
  if(esc)return esc==='n'?'\n':esc==='t'?'\t':'\\'
  if(d==='$')return '$'
  if(d==='&')return m[0]
  if(name!==undefined)return m.groups&&name in m.groups?m.groups[name]??'':all
  let n=+d
  if(n<m.length)return m[n]??''
  if(d.length===2&&+d[0]<m.length)return (m[+d[0]]??'')+d[1]
  return all
 })
}

// ---- indexes: text projection with per-character document ranges ---------------------------
const OBJ='￼'
/** ProseMirror doc → {text, from, to, sep, leaf}: blocks joined by '\n' (sep=1), hard breaks '\n'. */
export function visualIndex(doc){
 const chars=[],from=[],to=[],sep=[],leaf=[]
 let lastEnd=-1
 doc.descendants((node,pos)=>{
  if(node.isTextblock){
   if(lastEnd>=0){chars.push('\n');from.push(lastEnd);to.push(pos+1);sep.push(1);leaf.push(0)}
   node.forEach((child,offset)=>{
    const p=pos+1+offset
    if(child.isText){for(let i=0;i<child.text.length;i++){chars.push(child.text[i]);from.push(p+i);to.push(p+i+1);sep.push(0);leaf.push(0)}}
    else{chars.push(child.type.name==='hardBreak'?'\n':OBJ);from.push(p);to.push(p+child.nodeSize);sep.push(0);leaf.push(child.type.name==='hardBreak'?0:1)}
   })
   lastEnd=pos+1+node.content.size
   return false
  }
  if(node.isAtom&&node.isBlock){
   if(lastEnd>=0){chars.push('\n');from.push(lastEnd);to.push(pos);sep.push(1);leaf.push(0)}
   chars.push(OBJ);from.push(pos);to.push(pos+node.nodeSize);sep.push(0);leaf.push(1)
   lastEnd=pos+node.nodeSize
   return false
  }
  return true
 })
 return {text:chars.join(''),from,to,sep,leaf}
}

const BLOCK_TAGS=new Set('address article aside blockquote br dd details div dl dt figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody td tfoot th thead tr ul'.split(' '))
const ENT={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',copy:'©',reg:'®',hellip:'…',mdash:'—',ndash:'–',middot:'·',times:'×',shy:'­',euro:'€',yen:'¥',deg:'°',larr:'←',rarr:'→',trade:'™'}
/**
 * HTML source → text projection for "text only" search: tags, comments and script/style bodies
 * are skipped, block tags become '\n' separators, entities decode to one character. `run` numbers
 * each contiguous text stretch so replacements can refuse to straddle markup.
 */
export function sourceTextIndex(html){
 html=String(html??'')
 const chars=[],from=[],to=[],sep=[],run=[]
 let r=0,i=0,pend=null
 // Block boundaries become one '\n' emitted lazily before the next text; whitespace right after a
 // boundary (source indentation) is skipped and other line breaks/tabs read as spaces.
 const push=(c,a,b)=>{
  if(pend){if(chars.length){chars.push('\n');from.push(pend[0]);to.push(pend[1]);sep.push(1);run.push(r);r++}pend=null}
  chars.push(c);from.push(a);to.push(b);sep.push(0);run.push(r)
 }
 while(i<html.length){
  const c=html[i]
  if(c==='<'){
   if(html.startsWith('<!--',i)){const e=html.indexOf('-->',i+4);i=e<0?html.length:e+3;r++;continue}
   const tm=/^<\/?([a-zA-Z][\w:-]*)[^>]*>?/.exec(html.slice(i,i+4096))
   if(!tm){r++;push('<',i,i+1);i++;continue}
   const name=tm[1].toLowerCase(),start=i
   const end=html.indexOf('>',i);i=end<0?html.length:end+1
   if((name==='script'||name==='style')&&html[start+1]!=='/'){
    const close=html.toLowerCase().indexOf('</'+name,i);i=close<0?html.length:close
   }
   r++
   if(BLOCK_TAGS.has(name)){if(name==='br'&&!pend&&chars.length){chars.push('\n');from.push(start);to.push(i);sep.push(0);run.push(r);r++}else pend=pend?[pend[0],i]:[start,i]}
   continue
  }
  if(c==='&'){
   const em=/^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]{2,8}));/.exec(html.slice(i,i+12))
   if(em){
    const ch=em[1]?String.fromCodePoint(Math.min(+em[1],0x10ffff)):em[2]?String.fromCodePoint(Math.min(parseInt(em[2],16),0x10ffff)):ENT[em[3]]
    if(ch){for(const u of ch)push(u,i,i+em[0].length);i+=em[0].length;continue}
   }
  }
  if(c==='\r'){i++;continue}
  if((c===' '||c==='\n'||c==='\t')&&(pend||!chars.length||chars.at(-1)==='\n')){i++;continue}
  push(c==='\n'||c==='\t'?' ':c,i,i+1)
  i++
 }
 return {text:chars.join(''),from,to,sep,run}
}
/** Raw CodeMirror text as an index (line breaks are paragraph separators). */
export function rawIndex(text){
 text=String(text??'')
 const sep=new Uint8Array(text.length)
 for(let i=text.indexOf('\n');i>=0;i=text.indexOf('\n',i+1))sep[i]=1
 return {text,sep,raw:true}
}
/** Document range of a match in an index. */
export const rangeOf=(index,mt)=>index.raw?{from:mt.start,to:mt.end}:{from:index.from[mt.start],to:index.to[mt.end-1]}

const escapeHtml=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')

/**
 * CodeMirror change list for replacing matches (all, or only `only` indexes). In text-only mode
 * matches that straddle markup are skipped and the replacement is HTML-escaped.
 * Returns {changes, replaced, skipped}.
 */
export function sourceReplacements(index,matches,replacement,opts={},only){
 const changes=[];let skipped=0
 const pick=only==null?matches:[].concat(only).map(i=>matches[i]).filter(Boolean)
 for(const mt of pick){
  let text=expandReplacement(replacement,mt.m,opts)
  if(!index.raw){
   let ok=true
   for(let i=mt.start+1;i<mt.end;i++)if(index.run[i]!==index.run[mt.start]){ok=false;break}
   if(!ok||index.sep[mt.start]){skipped++;continue}
   text=escapeHtml(text)
  }
  const {from,to}=rangeOf(index,mt)
  changes.push({from,to,insert:text})
 }
 changes.sort((a,b)=>a.from-b.from)
 const clean=[]
 for(const c of changes){if(clean.length&&c.from<clean.at(-1).to){skipped++;continue}clean.push(c)}
 return {changes:clean,replaced:clean.length,skipped}
}

/**
 * ProseMirror transaction replacing matches (all, or `only` indexes) in `state`. Matches covering
 * images or other atoms, or joining blocks from different containers (cells, list items), are
 * skipped. '\n' in the replacement splits the paragraph. Returns {tr, replaced, skipped}.
 */
export function visualReplacements(state,index,matches,replacement,opts={},only){
 const pick=(only==null?matches:[].concat(only).map(i=>matches[i]).filter(Boolean)).slice().sort((a,b)=>b.start-a.start)
 const tr=state.tr,schema=state.schema
 let replaced=0,skipped=0,limit=Infinity
 for(const mt of pick){
  if(mt.end>limit){skipped++;continue}
  let atom=false
  for(let i=mt.start;i<mt.end;i++)if(index.leaf[i]){atom=true;break}
  const {from,to}=rangeOf(index,mt)
  const $from=state.doc.resolve(from),$to=state.doc.resolve(to)
  if(atom||!$from.parent.isTextblock||!$to.parent.isTextblock||
     ($from.parent!==$to.parent&&$from.node($from.depth-1)!==$to.node($to.depth-1))){skipped++;continue}
  const marks=($from.marksAcross($to)??$from.marks()).filter(m=>m.type.name!=='link'||from>$from.start())
  const pieces=expandReplacement(replacement,mt.m,opts).split('\n')
  tr.delete(from,to)
  let pos=from
  pieces.forEach((piece,i)=>{
   if(piece){tr.insert(pos,schema.text(piece,marks));pos+=piece.length}
   if(i<pieces.length-1){
    if(canSplit(tr.doc,pos)){tr.split(pos);pos+=2}
    else if(schema.nodes.hardBreak){tr.insert(pos,schema.nodes.hardBreak.create());pos+=1}
    else{tr.insertText(' ',pos);pos+=1}
   }
  })
  replaced++;limit=mt.start
 }
 if(replaced)tr.setMeta('olwReplace',true).scrollIntoView()
 return {tr,replaced,skipped}
}

// ==== format painter ============================================================================
export const FORMAT_MARKS=['bold','italic','underline','strike','code','highlight','subscript','superscript','textStyle']
const INLINE_TAGS=new Set(['b','strong','i','em','u','ins','s','del','strike','code','mark','sub','sup','span','font','small','big','kbd','var','cite','q'])
const TAG_MARK={b:'bold',strong:'bold',i:'italic',em:'italic',cite:'italic',var:'italic',u:'underline',ins:'underline',s:'strike',del:'strike',strike:'strike',code:'code',kbd:'code',mark:'highlight',sub:'subscript',sup:'superscript'}
const STYLE_KEYS={color:'color','font-size':'fontSize','font-family':'fontFamily','line-height':'lineHeight'}

function styleMap(style){
 const out={}
 for(const part of String(style??'').split(';')){const i=part.indexOf(':');if(i>0)out[part.slice(0,i).trim().toLowerCase()]=part.slice(i+1).trim()}
 return out
}
const attrEsc=s=>String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;')
/** Visual marks → opening tags (for painting visual formats into HTML source). */
export function marksToTags(marks){
 const tags=[]
 for(const m of marks){
  const a=m.attrs||{}
  switch(m.type){
   case 'bold':tags.push('<strong>');break
   case 'italic':tags.push('<em>');break
   case 'underline':tags.push('<u>');break
   case 'strike':tags.push('<s>');break
   case 'code':tags.push('<code>');break
   case 'subscript':tags.push('<sub>');break
   case 'superscript':tags.push('<sup>');break
   case 'highlight':tags.push(a.color?`<mark style="background-color: ${attrEsc(a.color)}">`:'<mark>');break
   case 'textStyle':{
    const css=Object.entries(STYLE_KEYS).filter(([,k])=>a[k]).map(([p,k])=>`${p}: ${a[k]}`).join('; ')
    if(css)tags.push(`<span style="${attrEsc(css)}">`)
    break
   }
  }
 }
 return tags.map(open=>({name:/^<(\w+)/.exec(open)[1],open}))
}
/** Opening tags → visual marks (for painting source formats in the visual editor). */
export function tagsToMarks(tags){
 const marks=[]
 const add=(type,attrs={})=>{const i=marks.findIndex(m=>m.type===type);if(i>=0)marks[i]={type,attrs:{...marks[i].attrs,...attrs}};else marks.push({type,attrs})}
 for(const {name,open} of tags){
  const n=name.toLowerCase(),style=styleMap(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(open)?.slice(1).find(v=>v!=null))
  if(TAG_MARK[n])add(TAG_MARK[n],n==='mark'&&style['background-color']?{color:style['background-color']}:{})
  if(n==='font'){const c=/\scolor\s*=\s*["']?([^"'\s>]+)/i.exec(open)?.[1],f=/\sface\s*=\s*["']([^"']+)/i.exec(open)?.[1];if(c||f)add('textStyle',{...(c?{color:c}:{}),...(f?{fontFamily:f}:{})})}
  const ts={};for(const [p,k] of Object.entries(STYLE_KEYS))if(style[p])ts[k]=style[p]
  if(Object.keys(ts).length)add('textStyle',ts)
  if(n!=='mark'&&style['background-color'])add('highlight',{color:style['background-color']})
  if(/bold|[6-9]00/.test(style['font-weight']||''))add('bold')
  if(style['font-style']==='italic')add('italic')
  if(/underline/.test(style['text-decoration']||''))add('underline')
  if(/line-through/.test(style['text-decoration']||''))add('strike')
 }
 return marks
}

/** Captures the format at the visual selection: {marks, tags, block}. */
export function captureVisualFormat(state){
 const sel=state.selection,{from,to,empty,$from,$to}=sel
 let marks=null
 if(empty)marks=state.storedMarks||$from.marks()
 else state.doc.nodesBetween(from,to,n=>{if(marks)return false;if(n.isText){marks=n.marks;return false}})
 marks=(marks||$from.marks()).filter(m=>FORMAT_MARKS.includes(m.type.name)).map(m=>({type:m.type.name,attrs:{...m.attrs}}))
 const parent=$from.parent
 const whole=!empty&&$from.parentOffset===0&&$to.parentOffset===$to.parent.content.size
 const block=whole&&['paragraph','heading'].includes(parent.type.name)?{type:parent.type.name,attrs:pickBlock(parent.attrs)}:null
 return {source:'visual',marks,tags:marksToTags(marks),block}
}
const pickBlock=a=>Object.fromEntries(Object.entries(a||{}).filter(([k,v])=>(k==='level'||k==='textAlign')&&v!=null))

/** Transaction painting `format` onto [from,to) (defaults to the selection); null if nothing. */
export function paintVisual(state,format,range){
 const {from,to}=range||state.selection
 if(!format||from>=to)return null
 const schema=state.schema,tr=state.tr
 const marks=(format.marks??tagsToMarks(format.tags||[])).filter(m=>schema.marks[m.type])
 for(const name of FORMAT_MARKS)if(schema.marks[name])tr.removeMark(from,to,schema.marks[name])
 for(const m of marks){
  try{tr.addMark(from,to,schema.marks[m.type].create(m.attrs))}catch{}
 }
 if(format.block&&schema.nodes[format.block.type]){
  const type=schema.nodes[format.block.type]
  state.doc.nodesBetween(from,to,(node,pos)=>{
   if(!node.isTextblock)return true
   if(['paragraph','heading'].includes(node.type.name)){
    const attrs={...node.attrs,...format.block.attrs}
    if(type.name!=='heading')delete attrs.level
    try{tr.setNodeMarkup(pos,type,attrs)}catch{}
   }
   return false
  })
 }
 return tr.docChanged?tr.setMeta('olwPainter',true):null
}

/** Captures the inline tag chain around the source selection start: {tags, marks}. */
export function captureSourceFormat(state){
 const pos=state.selection.main.from,tags=[]
 const tree=syntaxTree(state)
 for(let n=tree.resolveInner(pos,1);n;n=n.parent){
  if(n.name!=='Element')continue
  const open=n.firstChild
  if(!open||open.name!=='OpenTag'||open.to>pos)continue
  const nameNode=open.getChild('TagName')
  const name=nameNode?state.sliceDoc(nameNode.from,nameNode.to).toLowerCase():''
  if(BLOCK_TAGS.has(name)||name==='body'||name==='html')break
  if(INLINE_TAGS.has(name))tags.unshift({name,open:state.sliceDoc(open.from,open.to)})
 }
 return {source:'source',tags,marks:tagsToMarks(tags),block:null}
}

const PAINT_TAG=/<(\/?)(b|strong|i|em|u|ins|s|del|strike|code|mark|sub|sup|span|font|small|big|kbd|var|cite|q)\b[^>]*>/gi
/** Removes balanced inline formatting tags from an HTML fragment (unbalanced ones stay). */
export function stripInlineTags(fragment){
 const count=new Map()
 for(const m of fragment.matchAll(PAINT_TAG)){const k=m[2].toLowerCase();count.set(k,(count.get(k)||0)+(m[1]?-1:1))}
 return fragment.replace(PAINT_TAG,(all,_c,name)=>count.get(name.toLowerCase())===0?'':all)
}
/** CodeMirror spec painting `format` onto every non-empty selection range. */
export function paintSource(state,format){
 if(!format)return null
 const tags=format.tags?.length||!format.marks?format.tags||[]:marksToTags(format.marks)
 const changes=[]
 for(const r of state.selection.ranges){
  if(r.empty)continue
  const inner=stripInlineTags(state.sliceDoc(r.from,r.to))
  const open=tags.map(x=>x.open).join(''),close=tags.map(x=>`</${x.name}>`).reverse().join('')
  changes.push({from:r.from,to:r.to,insert:open+inner+close})
 }
 if(!changes.length)return null
 const spec={changes,userEvent:'input.format',scrollIntoView:true}
 const set=state.changes(changes)
 spec.selection=EditorSelection.create(state.selection.ranges.map(r=>r.empty?EditorSelection.cursor(set.mapPos(r.head)):EditorSelection.range(set.mapPos(r.from,-1),set.mapPos(r.to,1))),state.selection.mainIndex)
 return spec
}

// ==== editing hub (singleton) ===================================================================
/**
 * Registry of mounted editors and the shared undo/painter/find state. Targets:
 * {kind:'visual'|'source', composing(), undoDepth(), redoDepth(), undo(), redo(), focus(),
 *  state(), paint(format), highlight(index,matches,current), select(from,to), replace(...)}.
 */
export function createEditing({history=createDraftHistory()}={}){
 const targets=new Set(),subs=new Set()
 let active=null,binding={id:null,apply:null},lastKind='edit'
 let painter={mode:'off',format:null},find={open:false,replace:false,seed:'',nonce:0}
 let snapshot=null,queued=false
 const current=()=>active&&targets.has(active)?active:[...targets].at(-1)??null
 function compute(){
  const t=current(),id=binding.id
  return {
   canUndo:!!(t&&t.undoDepth()>0)||history.canUndo(id),
   canRedo:!!(t&&t.redoDepth()>0)||history.canRedo(id),
   painter:painter.mode,find:find.open,target:t?.kind??null,
  }
 }
 function notify(){
  if(queued)return
  queued=true
  queueMicrotask(()=>{
   queued=false
   const next=compute()
   if(snapshot&&Object.keys(next).every(k=>next[k]===snapshot[k]))return
   snapshot=next
   for(const f of [...subs])f(snapshot)
  })
 }
 function step(dir){
  const t=current()
  if(t?.composing())return false
  if(t&&(dir<0?t.undoDepth():t.redoDepth())>0){lastKind=dir<0?'undo':'redo';return t[dir<0?'undo':'redo']()}
  return timelineStep(dir)
 }
 function timelineStep(dir){
  if(!binding.apply)return false
  const html=dir<0?history.undo(binding.id):history.redo(binding.id)
  if(html==null){notify();return false}
  lastKind='apply'
  binding.apply(html)
  notify()
  return true
 }
 const api={
  history,
  register(target){
   targets.add(target);active=target;notify()
   return ()=>{targets.delete(target);if(active===target)active=null;notify()}
  },
  activate(target){if(targets.has(target)&&active!==target){active=target;notify()}},
  target:current,
  /** Native history moved (kind 'undo'|'redo') or the user edited ('edit'). */
  noteChange(kind){lastKind=kind;notify()},
  /** Parent binding: current draft id and how to replace its HTML (remounting the editor). */
  bind(id,apply,html){
   if(binding.id!==id){
    // An unsaved draft that just got its id keeps its timeline; anything else starts fresh.
    const renamed=!binding.id&&id&&html!=null&&!history.has(id)&&history.latest(binding.id)===String(html)&&history.rename(binding.id,id)
    if(!renamed){history.flush();lastKind='edit'}
   }
   binding={id,apply};notify()
  },
  /** Records the draft HTML (debounced); kind comes from the last native change. */
  record(id,html){
   const kind=lastKind;lastKind='edit'
   history.record(id,html,kind==='apply'?'apply':kind)
   if(kind==='apply')history.flush()
   notify()
  },
  undo:()=>step(-1),redo:()=>step(1),
  /** Fallback used by editor keymaps once native history is exhausted. */
  fallback(dir,target){if(target?.composing())return false;return timelineStep(dir)},
  status(){return snapshot||(snapshot=compute())},
  subscribe(f){subs.add(f);return ()=>subs.delete(f)},
  // ---- painter
  painterState:()=>painter,
  painter(mode){
   const t=current()
   if(!mode||mode===painter.mode||mode==='off'){const was=painter.mode;painter={mode:'off',format:null};if(was!=='off')refresh();notify();return false}
   if(!t||t.composing()){return false}
   painter={mode,format:t.capture()};refresh();notify();return true
  },
  /** Applies the armed format to the target's selection; 'once' disarms afterwards. */
  paint(target=current()){
   if(painter.mode==='off'||!target||target.composing())return false
   const ok=target.paint(painter.format)
   if(ok&&painter.mode==='once'){painter={mode:'off',format:null};refresh();notify()}
   return ok
  },
  // ---- find
  findState:()=>find,
  openFind({replace=true}={}){
   const t=current()
   find={open:true,replace,seed:t?.selectedText?.()||'',nonce:find.nonce+1};notify()
   for(const f of [...findSubs])f(find)
  },
  closeFind(){if(!find.open)return;find={...find,open:false};notify();for(const f of [...findSubs])f(find)},
  findNext:()=>{for(const f of [...navSubs])f(1)},findPrev:()=>{for(const f of [...navSubs])f(-1)},
  onFind(f){findSubs.add(f);return ()=>findSubs.delete(f)},
  onNavigate(f){navSubs.add(f);return ()=>navSubs.delete(f)},
  get binding(){return binding},
 }
 const findSubs=new Set(),navSubs=new Set()
 function refresh(){for(const t of targets)try{t.refresh?.()}catch{}}
 return api
}
export const editing=createEditing()

// ==== CodeMirror integration =====================================================================
export const setSourceFind=StateEffect.define()
const findMark=Decoration.mark({class:'olw-find-hit'}),findCurrent=Decoration.mark({class:'olw-find-hit olw-find-current'})
export const sourceFindField=StateField.define({
 create:()=>Decoration.none,
 update(set,tr){
  for(const e of tr.effects)if(e.is(setSourceFind)){
   const {ranges=[],current=-1}=e.value||{}
   return Decoration.set(ranges.filter(r=>r.to>r.from&&r.to<=tr.state.doc.length).map((r,i)=>(i===current?findCurrent:findMark).range(r.from,r.to)),true)
  }
  return tr.docChanged?set.map(tr.changes):set
 },
 provide:f=>EditorView.decorations.from(f),
})

/** Editing target for a CodeMirror view. */
export function sourceTarget(view,hub=editing){
 return {
  kind:'source',view,
  composing:()=>!!view.composing,
  undoDepth:()=>{try{return cmUndoDepth(view.state)}catch{return 0}},
  redoDepth:()=>{try{return cmRedoDepth(view.state)}catch{return 0}},
  undo:()=>cmUndo(view),redo:()=>cmRedo(view),
  focus:()=>view.focus(),
  text:()=>view.state.doc.toString(),
  selectedText:()=>{const r=view.state.selection.main;return r.empty||r.to-r.from>200?'':view.state.sliceDoc(r.from,r.to)},
  capture:()=>captureSourceFormat(view.state),
  paint(format){const spec=paintSource(view.state,format);if(!spec)return false;view.dispatch(spec);return true},
  highlight(ranges,current){view.dispatch({effects:setSourceFind.of({ranges,current})})},
  select(from,to){view.dispatch({selection:EditorSelection.single(from,to),scrollIntoView:true,userEvent:'select.search'})},
  apply(changes){if(!changes.length)return false;view.dispatch({changes,userEvent:'input.replace',scrollIntoView:true});return true},
  refresh(){if(!view.composing)view.dispatch({})},
  hub,
 }
}

const sourceBridge=ViewPlugin.fromClass(class{
 constructor(view){this.target=sourceTarget(view);this.off=editing.register(this.target)}
 update(u){
  if(u.focusChanged&&u.view.hasFocus)editing.activate(this.target)
  if(u.docChanged){
   const kind=u.transactions.some(t=>t.isUserEvent('undo'))?'undo':u.transactions.some(t=>t.isUserEvent('redo'))?'redo':'edit'
   if(kind==='edit'||u.view.hasFocus)editing.activate(this.target)
   editing.noteChange(kind)
  }else if(u.selectionSet&&u.view.hasFocus)editing.activate(this.target)
 }
 destroy(){this.off()}
},{eventHandlers:{
 mouseup(){if(editing.painterState().mode!=='off')setTimeout(()=>editing.paint(this.target),0)},
}})

const sourceKeys=keymap.of([
 {key:'Mod-h',preventDefault:true,run:()=>{editing.openFind({replace:true});return true}},
 {key:'Alt-Shift-c',preventDefault:true,run:view=>{if(view.composing)return false;editing.painter('once');return true}},
 {key:'Alt-Shift-v',preventDefault:true,run:view=>{if(view.composing||editing.painterState().mode==='off')return false;return editing.paint()}},
 {key:'Escape',run:()=>{if(editing.painterState().mode==='off')return false;editing.painter('off');return true}},
])
// Lowest precedence: reached only when CodeMirror's own history had nothing to undo/redo.
const sourceFallback=Prec.lowest(keymap.of([
 {key:'Mod-z',preventDefault:true,run:view=>editing.fallback(-1,{composing:()=>view.composing})},
 {key:'Mod-y',preventDefault:true,run:view=>editing.fallback(1,{composing:()=>view.composing})},
 {key:'Mod-Shift-z',preventDefault:true,run:view=>editing.fallback(1,{composing:()=>view.composing})},
]))
const sourceTheme=EditorView.baseTheme({
 '.olw-find-hit':{backgroundColor:'#f2b7004d',borderRadius:'2px'},
 '.olw-find-current':{backgroundColor:'#f28c0099',outline:'1px solid #c66a00'},
 '&.olw-painting .cm-content':{cursor:'copy'},
})
const painterClass=EditorView.editorAttributes.of(()=>editing.painterState().mode!=='off'?{class:'olw-painting'}:null)

/** Extensions for every HTML CodeMirror view (included in editor-experience sourceExtensions). */
export const editingSourceExtensions=[sourceFindField,sourceBridge,sourceTheme,sourceKeys,sourceFallback,painterClass]

// ==== ProseMirror integration ====================================================================
export const visualFindKey=new PluginKey('olwFind')
export const visualEditingKey=new PluginKey('olwEditing')
/** Editing target for a TipTap editor. */
export function visualTarget(editor,hub=editing){
 const v=()=>editor.view
 return {
  kind:'visual',editor,
  composing:()=>!!editor.isDestroyed||!!v().composing,
  undoDepth:()=>{try{return pmUndoDepth(editor.state)}catch{return 0}},
  redoDepth:()=>{try{return pmRedoDepth(editor.state)}catch{return 0}},
  undo:()=>pmUndo(editor.state,v().dispatch),redo:()=>pmRedo(editor.state,v().dispatch),
  focus:()=>v().focus(),
  selectedText:()=>{const {from,to,empty}=editor.state.selection;return empty||to-from>200?'':editor.state.doc.textBetween(from,to,'\n')},
  capture:()=>captureVisualFormat(editor.state),
  paint(format){const tr=paintVisual(editor.state,format);if(!tr)return false;v().dispatch(tr);return true},
  highlight(ranges,current){v().dispatch(editor.state.tr.setMeta(visualFindKey,{ranges,current}))},
  select(from,to){v().dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc,from,to)).scrollIntoView())},
  apply(tr){if(!tr?.docChanged)return false;v().dispatch(tr);return true},
  refresh(){if(!editor.isDestroyed&&!v().composing)v().dispatch(editor.state.tr.setMeta('olwRefresh',true))},
  hub,
 }
}

/** Plugin: find highlights, history/edit notifications, painter and fallback undo keys. */
export function visualEditingPlugin(target,hub=editing){
 const key=(e,k)=>e.key.toLowerCase()===k
 return [new Plugin({key:visualFindKey,
  state:{
   init:()=>DecorationSet.empty,
   apply(tr,set,_old,state){
    const meta=tr.getMeta(visualFindKey)
    if(meta){
     const {ranges=[],current=-1}=meta
     return DecorationSet.create(state.doc,ranges.filter(r=>r.to>r.from&&r.to<=state.doc.content.size).map((r,i)=>PMDecoration.inline(r.from,r.to,{class:i===current?'olw-find-hit olw-find-current':'olw-find-hit'})))
    }
    return tr.docChanged?set.map(tr.mapping,tr.doc):set
   },
  },
  props:{decorations(state){return visualFindKey.getState(state)}},
 }),new Plugin({key:visualEditingKey,
  appendTransaction(trs){
   if(!trs.some(t=>t.docChanged))return null
   const h=trs.map(t=>t.getMeta('history$')).find(Boolean)
   hub.noteChange(h?(h.redo?'redo':'undo'):'edit')
   return null
  },
  props:{
   attributes:()=>hub.painterState().mode!=='off'?{class:'olw-painting'}:{},
   handleKeyDown(view,e){
    if(view.composing||e.isComposing||e.keyCode===229)return false
    const mod=(e.ctrlKey||e.metaKey)&&!e.altKey
    if(mod&&!e.shiftKey&&key(e,'h')){e.preventDefault();hub.openFind({replace:true});return true}
    if(e.altKey&&e.shiftKey&&!e.ctrlKey&&!e.metaKey&&e.code==='KeyC'){e.preventDefault();hub.painter('once');return true}
    if(e.altKey&&e.shiftKey&&!e.ctrlKey&&!e.metaKey&&e.code==='KeyV'){if(hub.painterState().mode==='off')return false;e.preventDefault();hub.paint(target);return true}
    if(e.key==='Escape'&&hub.painterState().mode!=='off'){hub.painter('off');return true}
    // Reached only after TipTap's own undo/redo shortcuts returned false (empty native history).
    if(mod&&key(e,'z')){const ok=hub.fallback(e.shiftKey?1:-1,target);if(ok)e.preventDefault();return ok}
    if(mod&&!e.shiftKey&&key(e,'y')){const ok=hub.fallback(1,target);if(ok)e.preventDefault();return ok}
    return false
   },
   handleDOMEvents:{
    mouseup(){if(hub.painterState().mode!=='off')setTimeout(()=>hub.paint(target),0);return false},
    focus(){hub.activate(target);return false},
   },
  },
 })]
}

/** Registers a TipTap editor with the hub; returns a disposer. */
export function attachVisual(editor,hub=editing){
 if(!editor||editor.isDestroyed)return ()=>{}
 const target=visualTarget(editor,hub)
 const plugins=visualEditingPlugin(target,hub)
 try{for(const p of plugins)editor.registerPlugin(p)}catch{return ()=>{}}
 const off=hub.register(target)
 return ()=>{
  off()
  try{if(!editor.isDestroyed){editor.unregisterPlugin(visualFindKey);editor.unregisterPlugin(visualEditingKey)}}catch{}
 }
}
