// Editor experience (#1): page/typography settings, invisible characters, status (cursor and
// counts), IME-safe undo, HTML tag matching, completion, folding and multi-cursor commands.
//
// Contract: the parent spreads `sourceExtensions` into every HTML CodeMirror view (source and
// split) and mounts <EditorExperience t editor mode html/>. Settings persist in localStorage
// under EXPERIENCE_KEY (portable-settings allowlist candidate). Nothing here writes the draft:
// all commands only move selections or fold, and edits stay ordinary undoable user input.
import {StateField,StateEffect,EditorSelection,Prec,EditorState} from '@codemirror/state'
import {EditorView,ViewPlugin,Decoration,MatchDecorator,keymap,highlightWhitespace,highlightTrailingWhitespace} from '@codemirror/view'
import {syntaxTree,foldService,foldAll,unfoldAll} from '@codemirror/language'
import {htmlLanguage} from '@codemirror/lang-html'
import {addCursorAbove,addCursorBelow,isolateHistory} from '@codemirror/commands'
import {selectNextOccurrence,selectSelectionMatches} from '@codemirror/search'
import {editingSourceExtensions} from './editing-tools.js'

// ---- settings --------------------------------------------------------------------------------
export const EXPERIENCE_KEY='olw.editor.experience'
export const PAGE_WIDTHS=[0,640,760,880,1040,1200]
export const BACKGROUNDS={
 default:null,
 paper:{bg:'#ffffff',fg:'#243341'},
 sepia:{bg:'#f5eedc',fg:'#3d3326'},
 mint:{bg:'#e8f3ec',fg:'#1f362c'},
 gray:{bg:'#eef1f4',fg:'#26323a'},
 night:{bg:'#1b2329',fg:'#e3ebf0'},
}
export const FONTS={
 default:null,
 sans:"'Segoe UI','Microsoft JhengHei UI','Microsoft JhengHei','PingFang TC',sans-serif",
 serif:"'Noto Serif TC','Source Han Serif TC','PMingLiU','MingLiU',serif",
 kai:"'DFKai-SB','BiauKai','TW-Kai','KaiTi',serif",
 mono:"'Cascadia Mono',Consolas,'Microsoft JhengHei UI',monospace",
}
export const LINE_HEIGHTS=[1.4,1.6,1.85,2,2.2,2.5]
export const DEFAULTS=Object.freeze({pageWidth:0,background:'default',font:'default',fontSize:17,lineHeight:1.85,
 sourceFontSize:15,sourceLineHeight:1.7,invisibles:false})

const num=(v,min,max,dflt)=>{const n=Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.round(n*100)/100)):dflt}
/** Coerces any stored/untrusted value into a valid settings object. */
export function normalizeExperience(raw){
 const v=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{}
 return {
  pageWidth:(n=>Number.isFinite(n)&&n>=480?Math.min(2400,Math.round(n)):0)(Number(v.pageWidth)),
  background:Object.hasOwn(BACKGROUNDS,v.background)?v.background:'default',
  font:Object.hasOwn(FONTS,v.font)?v.font:'default',
  fontSize:num(v.fontSize,12,32,DEFAULTS.fontSize),
  lineHeight:num(v.lineHeight,1.1,3,DEFAULTS.lineHeight),
  sourceFontSize:num(v.sourceFontSize,10,28,DEFAULTS.sourceFontSize),
  sourceLineHeight:num(v.sourceLineHeight,1.1,3,DEFAULTS.sourceLineHeight),
  invisibles:v.invisibles===true,
 }
}
const storage=()=>{try{return globalThis.localStorage}catch{return undefined}}
export function loadExperience(store=storage()){
 try{return normalizeExperience(JSON.parse(store?.getItem(EXPERIENCE_KEY)||'null'))}catch{return normalizeExperience(null)}
}
export function saveExperience(settings,store=storage()){
 const v=normalizeExperience(settings)
 try{store?.setItem(EXPERIENCE_KEY,JSON.stringify(v))}catch{}
 return v
}

/** Small observable store; `experience` is the app-wide instance. */
export function createExperienceStore(store){
 let value=loadExperience(store)
 const subs=new Set()
 return {
  get:()=>value,
  set(patch){
   const next=normalizeExperience({...value,...(typeof patch==='function'?patch(value):patch)})
   if(JSON.stringify(next)===JSON.stringify(value))return value
   value=saveExperience(next,store)
   for(const f of [...subs])f(value)
   return value
  },
  reset(){return this.set({...DEFAULTS})},
  subscribe(f){subs.add(f);return ()=>subs.delete(f)},
 }
}
export const experience=createExperienceStore()

/** CSS variables and attributes for the visual editor surface (.paper / .tiptap). */
export function visualStyle(s){
 s=normalizeExperience(s)
 const bg=BACKGROUNDS[s.background],font=FONTS[s.font]
 const vars={'--olw-font-size':s.fontSize+'px','--olw-line':String(s.lineHeight)}
 const attrs={'data-olw-exp':''}
 if(s.pageWidth){vars['--olw-page-width']=s.pageWidth+'px';attrs['data-olw-page']=''}
 if(bg){vars['--olw-paper-bg']=bg.bg;vars['--olw-paper-fg']=bg.fg;attrs['data-olw-bg']=s.background}
 if(font){vars['--olw-font']=font;attrs['data-olw-font']=s.font}
 if(s.invisibles)attrs['data-olw-invisibles']=''
 return {vars,attrs}
}
const ALL_ATTRS=['data-olw-exp','data-olw-page','data-olw-bg','data-olw-font','data-olw-invisibles']
const ALL_VARS=['--olw-font-size','--olw-line','--olw-page-width','--olw-paper-bg','--olw-paper-fg','--olw-font']
/** Applies (or with settings=null removes) the visual style on the root element. */
export function applyVisual(settings,root=globalThis.document?.documentElement){
 if(!root)return
 const {vars,attrs}=settings?visualStyle(settings):{vars:{},attrs:{}}
 for(const a of ALL_ATTRS)a in attrs?root.setAttribute(a,attrs[a]):root.removeAttribute(a)
 for(const v of ALL_VARS)v in vars?root.style.setProperty(v,vars[v]):root.style.removeProperty(v)
}

// ---- translation for completion details (set by the component) -----------------------------
let tr=(zh)=>zh
export function setTranslator(t){if(typeof t==='function')tr=t}

// ---- counting --------------------------------------------------------------------------------
const graphemes=typeof Intl!=='undefined'&&Intl.Segmenter?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null
/** Number of user-perceived characters (CJK, emoji and combining marks count once). */
export function countChars(text,{skipNewlines=false}={}){
 text=String(text??'')
 if(skipNewlines)text=text.replace(/\r?\n/g,'')
 if(!text)return 0
 if(!graphemes||text.length>200000)return [...text].length
 let n=0
 for(const _ of graphemes.segment(text))n++
 return n
}

/** Cursor/status for a CodeMirror state. Columns count user-perceived characters, 1-based. */
export function sourceCursor(state){
 const sel=state.selection,head=sel.main.head,line=state.doc.lineAt(head)
 let selected=0,lines=0
 for(const r of sel.ranges)if(!r.empty){
  selected+=countChars(state.sliceDoc(r.from,r.to),{skipNewlines:true})
  lines+=state.doc.lineAt(r.to).number-state.doc.lineAt(r.from).number+1
 }
 return {kind:'source',line:line.number,col:countChars(line.text.slice(0,head-line.from))+1,offset:head,
  lines:state.doc.lines,length:state.doc.length,cursors:sel.ranges.length,selected,selectedLines:lines}
}

const leaf=node=>node.type.name==='hardBreak'?'\n':'\ufffc'
/** Cursor/status for a ProseMirror state: textblock (paragraph) number and character column. */
export function visualCursor(state){
 const {from,to,$head}=state.selection
 let block=0,blocks=0
 state.doc.descendants((node,pos)=>{
  if(!node.isTextblock)return true
  blocks++
  if(pos<$head.pos)block=blocks
  return false
 })
 const parent=$head.parent
 const col=parent.isTextblock?countChars(parent.textBetween(0,$head.parentOffset,'\n',leaf))+1:1
 const selected=from===to?0:countChars(state.doc.textBetween(from,to,'\n',leaf),{skipNewlines:true})
 return {kind:'visual',block:Math.max(block,blocks?1:0),blocks,col,selected,cursors:1}
}

// Shared cursor channel from CodeMirror views to the status bar.
const views=new Set(),cursorSubs=new Set()
let active=null,lastCursor=null
export const cursorChannel={
 get:()=>lastCursor,
 subscribe(f){cursorSubs.add(f);return ()=>cursorSubs.delete(f)},
 publish(info){lastCursor=info;for(const f of [...cursorSubs])f(info)},
}
/** The CodeMirror view that last had focus or changed (null when none is mounted). */
export const activeSourceView=()=>active&&views.has(active)?active:[...views].at(-1)??null

// ---- settings in CodeMirror ------------------------------------------------------------------
export const setSourceExperience=StateEffect.define()
export const experienceField=StateField.define({
 create:()=>experience.get(),
 update(v,trn){for(const e of trn.effects)if(e.is(setSourceExperience))v=normalizeExperience(e.value);return v},
 provide:f=>EditorView.editorAttributes.compute([f],s=>{
  const v=s.field(f)
  return {class:'olw-exp'+(v.invisibles?' olw-invisibles':''),style:`--olw-src-size:${v.sourceFontSize}px;--olw-src-line:${v.sourceLineHeight}`}
 }),
})

// Registers views, forwards settings changes (deferred while an IME composition is active so the
// composition is never disturbed) and publishes the cursor.
const bridge=ViewPlugin.fromClass(class{
 constructor(view){
  this.view=view;this.pending=null;this.dead=false
  views.add(view);active=view
  this.off=experience.subscribe(v=>{this.pending=v;this.flush()})
  cursorChannel.publish(sourceCursor(view.state))
 }
 flush(){
  if(this.dead||!this.pending)return
  if(this.view.composing){return}
  const v=this.pending
  queueMicrotask(()=>{
   if(this.dead||this.pending!==v||this.view.composing)return
   this.pending=null
   if(JSON.stringify(this.view.state.field(experienceField))!==JSON.stringify(v))this.view.dispatch({effects:setSourceExperience.of(v)})
  })
 }
 update(u){
  if(u.focusChanged&&u.view.hasFocus)active=u.view
  if(u.docChanged||u.selectionSet||u.focusChanged){
   if(u.docChanged||u.selectionSet)active=u.view
   if(active===u.view)cursorChannel.publish(sourceCursor(u.state))
  }
  if(this.pending&&!u.view.composing)this.flush()
 }
 destroy(){
  this.dead=true;this.off();views.delete(this.view)
  if(active===this.view)active=null
  if(!views.size)cursorChannel.publish(null)
 }
},{eventObservers:{compositionend(){queueMicrotask(()=>this.flush())}}})

// ---- IME and undo safety ---------------------------------------------------------------------
// Each committed composition (注音/倉頡/速成 phrase) becomes its own undo step instead of merging
// with the typing before it; CodeMirror already joins the composition's own updates.
const composingHistory=StateField.define({
 create:()=>false,
 update:(pending,tr)=>tr.docChanged?tr.isUserEvent('input.type.compose'):pending,
})
const composeIsolation=EditorState.transactionExtender.of(tr=>{
 if(tr.isUserEvent('input.type.compose.start')||
    (tr.docChanged&&tr.startState.field(composingHistory)&&!tr.isUserEvent('input.type.compose'))){
  return {annotations:isolateHistory.of('before')}
 }
 return null
})

export function compositionHistoryKey(view,event){
 const key=event.key?.toLowerCase()
 if(!(view.composing||event.isComposing)||event.altKey||!(event.ctrlKey||event.metaKey)||
    (key!=='z'&&key!=='y'))return false
 event.preventDefault()
 return true
}
// Undo/redo from the edit menu or a gesture while a composition is open would undo text the IME
// still owns; ignore it until the composition ends.
const imeGuard=Prec.highest(EditorView.domEventHandlers({
 beforeinput:(event,view)=>visualBeforeInput(view,event),
 keydown:(event,view)=>compositionHistoryKey(view,event),
}))
/** Same guard for the visual editor: returns a handler for ProseMirror handleDOMEvents. */
export function visualBeforeInput(view,e){
 if((e.inputType==='historyUndo'||e.inputType==='historyRedo')&&(view.composing||e.isComposing)){e.preventDefault();return true}
 return false
}

// ---- invisible characters --------------------------------------------------------------------
export const INVISIBLES={'\u00a0':['nbsp','不換行空格','No-break space'],'\u3000':['ideo','全形空格','Ideographic space'],
 '\u200b':['zw','零寬空格','Zero-width space'],'\u200c':['zw','零寬不連字','Zero-width non-joiner'],'\u200d':['zw','零寬連字','Zero-width joiner'],
 '\u2060':['zw','字詞連接符','Word joiner'],'\ufeff':['zw','位元組順序記號','Byte order mark'],'\u00ad':['shy','軟連字號','Soft hyphen'],
 '\t':['tab','定位字元','Tab']}
export const INVISIBLE_RE=/[\u00a0\u3000\u200b-\u200d\u2060\ufeff\u00ad]/g
const invisibleMarks=ViewPlugin.fromClass(class{
 constructor(view){
  this.matcher=new MatchDecorator({regexp:INVISIBLE_RE,decoration:m=>Decoration.mark({class:'olw-inv olw-inv-'+INVISIBLES[m[0]][0],attributes:{title:tr(INVISIBLES[m[0]][1],INVISIBLES[m[0]][2])}})})
  this.decorations=this.matcher.createDeco(view)
 }
 update(u){this.decorations=this.matcher.updateDeco(u,this.decorations)}
},{decorations:v=>v.decorations})

/** [{from,to,kind}] for invisible characters in a string (pure; used by the visual plugin). */
export function findInvisibles(text,offset=0){
 const out=[]
 for(const m of String(text).matchAll(/[\u00a0\u3000\u200b-\u200d\u2060\ufeff\u00ad\t]/g))out.push({from:offset+m.index,to:offset+m.index+1,kind:INVISIBLES[m[0]][0]})
 return out
}

/** ProseMirror plugin (via @tiptap/pm) marking invisible characters and hard breaks. */
export function visualInvisiblesPlugin({Plugin,PluginKey,Decoration:D,DecorationSet},key=new PluginKey('olwInvisibles')){
 const build=doc=>{
  const decos=[]
  doc.descendants((node,pos)=>{
   if(node.isText){for(const r of findInvisibles(node.text,pos))decos.push(D.inline(r.from,r.to,{class:'olw-inv olw-inv-'+r.kind}));return}
   if(node.type.name==='hardBreak')decos.push(D.widget(pos,()=>{const s=document.createElement('span');s.className='olw-inv-break';s.setAttribute('aria-hidden','true');s.contentEditable='false';return s},{side:-1,ignoreSelection:true,key:'br'}))
  })
  return DecorationSet.create(doc,decos)
 }
 return new Plugin({key,
  state:{init:(_,state)=>build(state.doc),apply:(trn,set)=>trn.docChanged?build(trn.doc):set},
  props:{decorations(state){return key.getState(state)}},
 })
}

// ---- tag matching ----------------------------------------------------------------------------
const TAGS=new Set(['OpenTag','CloseTag','SelfClosingTag','MismatchedCloseTag'])
const nameOf=n=>{const c=n?.getChild('TagName');return c?{from:c.from,to:c.to}:null}
/**
 * Tag pair at a position inside a tag: {name,open,close,self,mismatched} where open/close are
 * TagName ranges (close null for void, self-closing or implicitly closed elements).
 */
export function matchTag(state,pos,tree=syntaxTree(state)){
 for(const side of [1,-1]){
  for(let n=tree.resolveInner(pos,side);n;n=n.parent){
   if(n.name==='Element'||n.name==='Document')break
   if(!TAGS.has(n.name))continue
   const here=nameOf(n)
   if(!here)return null
   const name=state.sliceDoc(here.from,here.to)
   if(n.name==='MismatchedCloseTag')return {name,at:'close',open:null,close:here,mismatched:true}
   if(n.name==='SelfClosingTag')return {name,at:'open',open:here,close:null,self:true}
   const el=n.parent
   if(n.name==='OpenTag'){
    const last=el?.lastChild
    return {name,at:'open',open:here,close:last&&last.name==='CloseTag'&&last.from>n.from?nameOf(last):null}
   }
   const first=el?.firstChild
   return {name,at:'close',open:first&&first.name==='OpenTag'?nameOf(first):null,close:here}
  }
 }
 return null
}
const tagMark=Decoration.mark({class:'olw-tag-match'}),tagBad=Decoration.mark({class:'olw-tag-unmatched'})
const tagHighlight=ViewPlugin.fromClass(class{
 constructor(view){this.decorations=this.build(view.state)}
 update(u){if(u.docChanged||u.selectionSet||syntaxTree(u.startState)!==syntaxTree(u.state))this.decorations=this.build(u.state)}
 build(state){
  const sel=state.selection.main
  const m=sel.empty&&state.selection.ranges.length===1?matchTag(state,sel.head):null
  if(!m||m.self)return Decoration.none
  if(m.mismatched)return Decoration.set([tagBad.range(m.close.from,m.close.to)])
  const r=[m.open&&tagMark.range(m.open.from,m.open.to),m.close&&tagMark.range(m.close.from,m.close.to)].filter(Boolean)
  return Decoration.set(r,true)
 }
},{decorations:v=>v.decorations})

/** Moves the caret to the partner tag. */
export function jumpToMatchingTag(view){
 const head=view.state.selection.main.head,m=matchTag(view.state,head)
 if(!m||!m.open||!m.close)return false
 const target=m.at==='open'?m.close.from:m.open.from
 view.dispatch({selection:{anchor:target},scrollIntoView:true,userEvent:'select'})
 return true
}
/** Selects both tag names (multi-cursor) so typing renames the pair; ordinary undoable edit. */
export function selectMatchingTagNames(view){
 const m=matchTag(view.state,view.state.selection.main.head)
 if(!m||!m.open||!m.close)return false
 view.dispatch({selection:EditorSelection.create([EditorSelection.range(m.open.from,m.open.to),EditorSelection.range(m.close.from,m.close.to)],1),userEvent:'select'})
 return true
}

// ---- folding: multi-line HTML comments (elements fold via lang-html) --------------------------
export const commentFolding=foldService.of((state,from,to)=>{
 const text=state.sliceDoc(from,to),i=text.lastIndexOf('<!--')
 if(i<0||text.indexOf('-->',i+4)>=0)return null
 const start=from+i+4,end=state.sliceDoc(start,Math.min(state.doc.length,start+500000)).indexOf('-->')
 return end>0&&start+end>to?{from:start,to:start+end}:null
})

// ---- completion: entities and WordPress markers ---------------------------------------------
export const ENTITIES=[['&nbsp;','不換行空格','No-break space'],['&amp;','&','Ampersand'],['&lt;','<','Less-than'],['&gt;','>','Greater-than'],
 ['&quot;','"','Quote'],['&#39;',"'",'Apostrophe'],['&copy;','©','Copyright'],['&reg;','®','Registered'],['&trade;','™','Trademark'],
 ['&hellip;','…','Ellipsis'],['&mdash;','—','Em dash'],['&ndash;','–','En dash'],['&middot;','·','Middle dot'],['&times;','×','Times'],
 ['&#12288;','全形空格','Ideographic space'],['&#8203;','零寬空格','Zero-width space'],['&shy;','軟連字號','Soft hyphen'],['&euro;','€','Euro'],
 ['&yen;','¥','Yen'],['&deg;','°','Degree'],['&larr;','←','Left arrow'],['&rarr;','→','Right arrow']]
export function entityCompletions(context){
 const m=context.matchBefore(/&[#\w]*$/)
 if(!m||(m.from===m.to&&!context.explicit))return null
 return {from:m.from,validFor:/^&[#\w]*;?$/,options:ENTITIES.map(([label,zh,en])=>({label,type:'constant',detail:/^[&<>"'©®™…—–·×€¥°←→]$/.test(zh)?zh:tr(zh,en)}))}
}
export const MARKERS=[['<!--more-->','「閱讀更多」分隔','"Read more" break'],['<!--nextpage-->','分頁','Page break'],['<!-- ','註解','Comment']]
export function markerCompletions(context){
 const m=context.matchBefore(/<!-{0,2}[a-z]*$/)
 if(!m)return null
 return {from:m.from,options:MARKERS.map(([label,zh,en])=>({label,type:'keyword',detail:tr(zh,en),apply:label==='<!-- '?'<!--  -->':label}))}
}

// ---- multi-cursor and folding commands (also used by the status bar buttons) -----------------
export const commands={
 addCursorAbove,addCursorBelow,selectNextOccurrence,selectSelectionMatches,foldAll,unfoldAll,
 jumpToMatchingTag,selectMatchingTagNames,
}
const extraKeys=keymap.of([
 {key:'Mod-Shift-\\',run:jumpToMatchingTag},
 {key:'Alt-Shift-\\',run:selectMatchingTagNames},
 {key:'Mod-Alt-ArrowUp',run:addCursorAbove},
 {key:'Mod-Alt-ArrowDown',run:addCursorBelow},
])

const theme=EditorView.baseTheme({
 '&.olw-exp .cm-scroller':{fontSize:'var(--olw-src-size)',lineHeight:'var(--olw-src-line)'},
 '.olw-tag-match':{backgroundColor:'#2f80ed26',borderRadius:'2px',outline:'1px solid #2f80ed55'},
 '.olw-tag-unmatched':{backgroundColor:'#d9302526',textDecoration:'underline wavy #d93025'},
 '&:not(.olw-invisibles) .cm-highlightSpace,&:not(.olw-invisibles) .cm-highlightTab':{backgroundImage:'none'},
 '&:not(.olw-invisibles) .cm-trailingSpace':{backgroundColor:'transparent'},
 '&.olw-invisibles .olw-inv-nbsp':{backgroundColor:'#f2b70040',borderRadius:'2px'},
 '&.olw-invisibles .olw-inv-ideo':{boxShadow:'inset 0 0 0 1px #2a8c7c99',borderRadius:'2px'},
 '&.olw-invisibles .olw-inv-shy, &.olw-invisibles .olw-inv-zw':{backgroundColor:'#d9302533'},
 '&.olw-invisibles .cm-line::after':{content:'"¶"',color:'#8aa0a6',opacity:.55,pointerEvents:'none',paddingLeft:'1px'},
})

/** Extensions for HTML CodeMirror views (spread after basicSetup and html()). */
export const sourceSearchLanguage = t => EditorState.phrases.of(t({
 Find:'搜尋', Replace:'取代', next:'下一個', previous:'上一個', all:'全選',
 'match case':'區分大小寫', regexp:'正規表示式', 'by word':'全字比對',
 replace:'取代', 'replace all':'全部取代', close:'關閉',
 'current match':'目前符合項目', 'on line':'行號'
},{}))

export const sourceExtensions=[
 experienceField,bridge,theme,imeGuard,composingHistory,composeIsolation,
 highlightWhitespace(),highlightTrailingWhitespace(),invisibleMarks,
 tagHighlight,commentFolding,extraKeys,
 htmlLanguage.data.of({autocomplete:entityCompletions}),
 htmlLanguage.data.of({autocomplete:markerCompletions}),
 EditorState.allowMultipleSelections.of(true),
 // α40 #1: draft-timeline undo fallback, find highlights, format painter and view registry.
 ...editingSourceExtensions,
]
