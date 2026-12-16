// Editing tools (α40 #1): find/replace panel, format painter hint and optional compact toolbar.
// Props: t(zh,en), mode (0 visual, 1 HTML, 2 preview, 3 split), editor (TipTap, visual mode),
// draftId, html (current draft HTML, read only), apply(html) (replace the draft HTML and remount
// the editor; used only for timeline undo/redo across remounts), toolbar (render buttons).
import React,{useEffect,useRef,useState,useSyncExternalStore,useCallback} from 'react'
import {editing,attachVisual,findMatches,visualIndex,sourceTextIndex,rawIndex,rangeOf,sourceReplacements,visualReplacements} from './editing-tools.js'
import './EditingTools.css'

export function useEditingStatus(){return useSyncExternalStore(editing.subscribe,editing.status,editing.status)}
const useFindState=()=>useSyncExternalStore(editing.onFind,editing.findState,editing.findState)

const MAX_HIGHLIGHTS=3000
const DEFAULT_OPTS={regex:false,caseSensitive:false,wholeWord:false,cross:true,width:false,textOnly:false}

/** Builds the search index for a target (visual doc or source text). */
function indexFor(target,opts){
 if(!target)return null
 if(target.kind==='visual')return target.editor.isDestroyed?null:visualIndex(target.editor.state.doc)
 const text=target.text()
 return opts.textOnly?sourceTextIndex(text):rawIndex(text)
}
function selectionStart(target){
 if(!target)return 0
 if(target.kind==='visual')return target.editor.isDestroyed?0:target.editor.state.selection.from
 return target.view.state.selection.main.from
}

export function EditingTools({t,mode,editor,draftId,html,apply,toolbar=false}){
 const status=useEditingStatus()
 const find=useFindState()
 const applyRef=useRef(apply);applyRef.current=apply
 const stableApply=useCallback(h=>applyRef.current?.(h),[])

 // Draft binding and snapshots (debounced inside the history).
 useEffect(()=>{editing.bind(draftId,apply?stableApply:null,html)},[draftId,!!apply]) // eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{editing.record(draftId,html)},[draftId,html])
 useEffect(()=>()=>{editing.history.flush()},[])
 // Visual editor registration (source views register through sourceExtensions).
 useEffect(()=>{
  if(mode!==0||!editor||editor.isDestroyed)return
  return attachVisual(editor)
 },[editor,mode])
 // Painter never outlives a mode without editors.
 useEffect(()=>{if(mode===2)editing.painter('off')},[mode])

 return <>
  {toolbar&&<EditingToolbar t={t} status={status} mode={mode}/>}
  {status.painter!=='off'&&<div className="olw-painter-hint" role="status">
   <span aria-hidden="true">🖌</span>
   {status.painter==='sticky'?t('連續格式刷：選取文字即套用，可重複使用','Format painter (repeat): select text to apply, repeatedly')
    :t('格式刷：選取文字即套用一次','Format painter: select text to apply once')}
   <kbd>Alt+Shift+V</kbd>
   <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>editing.painter('off')}>{t('取消（Esc）','Cancel (Esc)')}</button>
  </div>}
  {find.open&&<FindPanel key={find.nonce} t={t} mode={mode} html={html} seed={find.seed} replaceOpen={find.replace}/>}
 </>
}

export function EditingToolbar({t,status=editing.status(),mode}){
 const keep=e=>e.preventDefault()
 const none=mode===2
 return <span className="olw-edit-tools" role="group" aria-label={t('編輯工具','Editing tools')}>
  <button type="button" onMouseDown={keep} disabled={!status.canUndo} title={t('復原（Ctrl+Z）','Undo (Ctrl+Z)')} aria-label={t('復原','Undo')} onClick={()=>editing.undo()}>↶</button>
  <button type="button" onMouseDown={keep} disabled={!status.canRedo} title={t('取消復原（Ctrl+Y）','Redo (Ctrl+Y)')} aria-label={t('取消復原','Redo')} onClick={()=>editing.redo()}>↷</button>
  <button type="button" onMouseDown={keep} disabled={none} aria-pressed={status.painter!=='off'}
   title={t('格式刷：按一下套用一次，按兩下連續套用（Alt+Shift+C）','Format painter: click once, double-click to repeat (Alt+Shift+C)')}
   aria-label={t('格式刷','Format painter')}
   onClick={e=>{if(e.detail<2)editing.painter(status.painter==='off'?'once':'off')}}
   onDoubleClick={()=>editing.painter('sticky')}>🖌</button>
  <button type="button" onMouseDown={keep} disabled={none} aria-pressed={status.find} title={t('尋找與取代（Ctrl+H）','Find and replace (Ctrl+H)')}
   aria-label={t('尋找與取代','Find and replace')} onClick={()=>status.find?editing.closeFind():editing.openFind({replace:true})}>⌕</button>
 </span>
}

function FindPanel({t,mode,html,seed,replaceOpen}){
 const [query,setQuery]=useState(seed||'')
 const [replacement,setReplacement]=useState('')
 const [opts,setOpts]=useState(DEFAULT_OPTS)
 const [showReplace,setShowReplace]=useState(replaceOpen)
 const [result,setResult]=useState({matches:[],error:'',truncated:false})
 const [current,setCurrent]=useState(-1)
 const [message,setMessage]=useState('')
 const input=useRef(null)
 const state=useRef({index:null,matches:[],target:null})
 const status=useEditingStatus()
 const isSource=status.target==='source'

 useEffect(()=>{input.current?.focus();input.current?.select()},[])

 const compute=useCallback(()=>{
  const target=editing.target()
  if(!target||mode===2||!query){state.current={index:null,matches:[],target};return {matches:[],error:'',truncated:false,target}}
  const o={...opts,textOnly:target.kind==='source'&&opts.textOnly}
  try{
   const index=indexFor(target,o)
   if(!index)return {matches:[],error:'',truncated:false,target}
   const matches=findMatches(index,query,o)
   state.current={index,matches,target,opts:o}
   return {matches,error:'',truncated:matches.truncated,target}
  }catch(e){
   state.current={index:null,matches:[],target}
   return {matches:[],error:e.code==='syntax'?t('規則運算式錯誤：','Invalid regular expression: ')+e.message:'',truncated:false,target}
  }
 },[query,opts,mode,t])

 const paint=useCallback((matches,cur,target)=>{
  if(!target||target.composing())return
  const {index}=state.current
  const ranges=index?matches.slice(0,MAX_HIGHLIGHTS).map(m=>rangeOf(index,m)):[]
  try{target.highlight(ranges,cur<MAX_HIGHLIGHTS?cur:-1)}catch{}
 },[])

 // Recompute when the query, options, document or target change (debounced for typing).
 useEffect(()=>{
  const id=setTimeout(()=>{
   const r=compute()
   setResult(r)
   setCurrent(c=>{
    let next=c
    if(!r.matches.length)next=-1
    else if(c<0||c>=r.matches.length){
     const at=selectionStart(r.target),idx=state.current.index
     next=Math.max(0,r.matches.findIndex(m=>rangeOf(idx,m).from>=at))
    }
    paint(r.matches,next,r.target)
    return next
   })
  },query?120:0)
  return ()=>clearTimeout(id)
 },[compute,html,status.target,paint])

 // Clear highlights on close/unmount on every registered target that had them.
 useEffect(()=>()=>{const t=state.current.target;if(t&&!t.composing())try{t.highlight([],-1)}catch{}},[])

 const go=useCallback(dir=>{
  const {matches,target,index}=state.current
  if(!matches.length||!target||target.composing())return
  setCurrent(c=>{
   const n=((c<0?(dir>0?-1:0):c)+dir+matches.length)%matches.length
   const r=rangeOf(index,matches[n])
   try{target.select(r.from,r.to)}catch{}
   paint(matches,n,target)
   return n
  })
  setMessage('')
 },[paint])
 useEffect(()=>editing.onNavigate(go),[go])

 // F3 / Shift+F3 anywhere while the panel is open.
 useEffect(()=>{
  const key=e=>{if(e.key==='F3'&&!e.isComposing){e.preventDefault();go(e.shiftKey?-1:1)}}
  window.addEventListener('keydown',key,true)
  return ()=>window.removeEventListener('keydown',key,true)
 },[go])

 function replace(all){
  const r=compute();setResult(r)
  const {index,matches,target,opts:o}=state.current
  if(!target||target.composing()||!matches.length)return
  let res
  if(target.kind==='visual'){
   const cur=Math.min(Math.max(current,0),matches.length-1)
   res=visualReplacements(target.editor.state,index,matches,replacement,o,all?undefined:[cur])
   if(res.replaced)target.apply(res.tr)
  }else{
   const cur=Math.min(Math.max(current,0),matches.length-1)
   res=sourceReplacements(index,matches,replacement,o,all?undefined:[cur])
   if(res.replaced)target.apply(res.changes)
  }
  setMessage(all||res.skipped?t(`已取代 ${res.replaced} 處`+(res.skipped?`，略過 ${res.skipped} 處（跨越標籤、圖片或不同區塊）`:''),
   `Replaced ${res.replaced}`+(res.skipped?`, skipped ${res.skipped} (crosses markup, images or containers)`:'')):'')
  if(!all){
   // Stay on the same index, which now holds the next match.
   setTimeout(()=>{const n=compute();setResult(n);const c=n.matches.length?Math.min(current<0?0:current,n.matches.length-1):-1;setCurrent(c);paint(n.matches,c,n.target)
    if(c>=0){const rr=rangeOf(state.current.index,n.matches[c]);try{n.target.select(rr.from,rr.to)}catch{}}},0)
  }
 }

 const close=()=>{const target=editing.target();editing.closeFind();if(target&&!target.composing())target.focus()}
 const onKey=(e,kind)=>{
  if(e.isComposing||e.keyCode===229)return
  if(e.key==='Escape'){e.preventDefault();close();return}
  if(e.key!=='Enter')return
  e.preventDefault()
  if(kind==='replace')replace(e.ctrlKey||e.altKey)
  else go(e.shiftKey?-1:1)
 }
 const toggle=k=>setOpts(o=>({...o,[k]:!o[k]}))
 const n=result.matches.length
 const count=result.error?'':!query?'':n?t(`第 ${current+1} 個，共 ${n}${result.truncated?'+':''} 個`,`${current+1} of ${n}${result.truncated?'+':''}`):t('找不到','No results')
 const opt=(k,label,title)=><button type="button" className="olw-find-opt" aria-pressed={!!opts[k]} title={title} aria-label={title} onClick={()=>toggle(k)}>{label}</button>
 const disabled=mode===2||!status.target

 return <div className="olw-find" role="search" aria-label={t('尋找與取代','Find and replace')}>
  <div className="olw-find-row">
   <button type="button" className="olw-find-expand" aria-expanded={showReplace} title={t('顯示取代','Toggle replace')} aria-label={t('顯示取代','Toggle replace')} onClick={()=>setShowReplace(v=>!v)}>{showReplace?'▾':'▸'}</button>
   <input ref={input} type="search" value={query} placeholder={t('尋找','Find')} aria-label={t('尋找','Find')} aria-invalid={!!result.error}
    spellCheck={false} onChange={e=>{setQuery(e.target.value);setCurrent(-1);setMessage('')}} onKeyDown={e=>onKey(e,'find')}/>
   {opt('caseSensitive','Aa',t('大小寫須相符','Match case'))}
   {opt('wholeWord','ab',t('全字拼寫須相符（英數字）','Whole word (Latin letters and digits)'))}
   {opt('regex','.*',t('使用規則運算式','Use regular expression'))}
   {opt('cross','¶',t('允許跨段落比對（段落以 \\n 表示）','Match across paragraphs (paragraph break = \\n)'))}
   {opt('width','全',t('全形與半形視為相同','Treat full-width and half-width alike'))}
   {isSource&&opt('textOnly','T',t('只搜尋文字（略過 HTML 標籤）','Text only (skip HTML tags)'))}
   <span className="olw-find-count" aria-live="polite">{count}</span>
   <button type="button" disabled={!n} title={t('上一個（Shift+Enter／Shift+F3）','Previous (Shift+Enter / Shift+F3)')} aria-label={t('上一個','Previous')} onClick={()=>go(-1)}>↑</button>
   <button type="button" disabled={!n} title={t('下一個（Enter／F3）','Next (Enter / F3)')} aria-label={t('下一個','Next')} onClick={()=>go(1)}>↓</button>
   <button type="button" title={t('關閉（Esc）','Close (Esc)')} aria-label={t('關閉','Close')} onClick={close}>✕</button>
  </div>
  {showReplace&&<div className="olw-find-row">
   <span className="olw-find-pad"/>
   <input type="text" value={replacement} placeholder={opts.regex?t('取代為（可用 $1、$<名稱>、\\n）','Replace with ($1, $<name>, \\n)'):t('取代為','Replace with')}
    aria-label={t('取代為','Replace with')} spellCheck={false} onChange={e=>setReplacement(e.target.value)} onKeyDown={e=>onKey(e,'replace')}/>
   <button type="button" disabled={!n||disabled} onClick={()=>replace(false)}>{t('取代','Replace')}</button>
   <button type="button" disabled={!n||disabled} title={t('全部取代（Ctrl+Enter），可一次復原','Replace all (Ctrl+Enter), one undo step')} onClick={()=>replace(true)}>{t('全部取代','Replace all')}</button>
  </div>}
  {(result.error||message||disabled)&&<div className={'olw-find-note'+(result.error?' olw-find-error':'')} role={result.error?'alert':'status'}>
   {result.error||message||t('預覽模式無法搜尋，請切換到編輯或原始碼。','Switch to Edit or HTML to search.')}
  </div>}
 </div>
}
export default EditingTools
