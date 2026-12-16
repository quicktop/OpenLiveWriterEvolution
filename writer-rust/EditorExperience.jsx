import React,{useEffect,useRef,useState,useSyncExternalStore} from 'react'
import {Plugin,PluginKey} from '@tiptap/pm/state'
import {closeHistory} from '@tiptap/pm/history'
import {Decoration,DecorationSet} from '@tiptap/pm/view'
import {writingStats} from './writing.js'
import {experience,applyVisual,setTranslator,cursorChannel,activeSourceView,commands,visualCursor,visualInvisiblesPlugin,
 visualBeforeInput,compositionHistoryKey,PAGE_WIDTHS,BACKGROUNDS,FONTS,LINE_HEIGHTS,DEFAULTS} from './editor-experience.js'
import './EditorExperience.css'

const invisiblesKey=new PluginKey('olwInvisibles')
const imeKey=new PluginKey('olwImeGuard')
function imePlugin(){
 let committed=false
 return new Plugin({key:imeKey,props:{handleDOMEvents:{
  compositionstart(view){
   committed=false
   view.dispatch(closeHistory(view.state.tr))
   return false
  },
  compositionend(){committed=true;return false},
  beforeinput(view,event){
   if(visualBeforeInput(view,event))return true
   if(committed&&!view.composing&&!event.isComposing&&
      event.inputType!=='insertFromComposition'&&event.inputType!=='insertCompositionText'){
    committed=false
    view.dispatch(closeHistory(view.state.tr))
   }
   return false
  },
  keydown:compositionHistoryKey,
 }}})
}
const fmt=n=>Number(n||0).toLocaleString()

// Visual editor cursor, recomputed on selection/document changes (cheap, no React state churn
// while nothing moves).
function useVisualCursor(editor,on){
 const [info,setInfo]=useState(null)
 useEffect(()=>{
  if(!on||!editor||editor.isDestroyed){setInfo(null);return}
  const read=()=>{if(!editor.isDestroyed)setInfo(visualCursor(editor.state))}
  read()
  editor.on('selectionUpdate',read);editor.on('update',read)
  return ()=>{editor.off('selectionUpdate',read);editor.off('update',read)}
 },[editor,on])
 return info
}
// Article statistics; debounced so typing (and IME composition) never waits on a full parse.
function useStats(html,delay=300){
 const [stats,setStats]=useState(()=>writingStats(String(html??'')))
 useEffect(()=>{const id=setTimeout(()=>setStats(writingStats(String(html??''))),delay);return ()=>clearTimeout(id)},[html,delay])
 return stats
}

/**
 * Status bar + editor appearance settings. Props: t(zh,en), editor (TipTap, optional), mode
 * (0 visual, 1 HTML, 2 preview, 3 split), html (current draft HTML, read only).
 */
export function EditorExperience({t,editor,mode,html}){
 const settings=useSyncExternalStore(experience.subscribe,experience.get)
 const source=useSyncExternalStore(cursorChannel.subscribe,cursorChannel.get)
 const visual=useVisualCursor(editor,mode===0)
 const stats=useStats(html)
 const [open,setOpen]=useState(false)
 const panel=useRef(null),toggle=useRef(null)

 useEffect(()=>{setTranslator(t)},[t])
 useEffect(()=>{applyVisual(settings);},[settings])
 useEffect(()=>()=>applyVisual(null),[])
 // IME guard and invisible-character decorations in the visual editor.
 useEffect(()=>{
  if(!editor||editor.isDestroyed)return
  try{editor.registerPlugin(imePlugin())}catch{}
  return ()=>{try{if(!editor.isDestroyed)editor.unregisterPlugin(imeKey)}catch{}}
 },[editor])
 useEffect(()=>{
  if(!editor||editor.isDestroyed||!settings.invisibles)return
  try{editor.registerPlugin(visualInvisiblesPlugin({Plugin,PluginKey,Decoration,DecorationSet},invisiblesKey))}catch{return}
  return ()=>{try{if(!editor.isDestroyed)editor.unregisterPlugin(invisiblesKey)}catch{}}
 },[editor,settings.invisibles])
 useEffect(()=>{
  if(!open)return
  const away=e=>{if(!panel.current?.contains(e.target)&&!toggle.current?.contains(e.target))setOpen(false)}
  const esc=e=>{if(e.key==='Escape'){setOpen(false);toggle.current?.focus()}}
  document.addEventListener('pointerdown',away);document.addEventListener('keydown',esc)
  return ()=>{document.removeEventListener('pointerdown',away);document.removeEventListener('keydown',esc)}
 },[open])

 const set=patch=>experience.set(patch)
 const run=name=>{const view=activeSourceView();if(!view||view.composing)return;commands[name](view);view.focus()}
 const keep=e=>e.preventDefault() // keep the editor's selection when clicking a command
 const isSource=mode===1||mode===3

 let cursor=''
 if(isSource&&source){
  cursor=t(`第 ${source.line} 行，第 ${source.col} 欄`,`Ln ${source.line}, Col ${source.col}`)
  if(source.cursors>1)cursor+=t(` · ${source.cursors} 個游標`,` · ${source.cursors} cursors`)
  if(source.selected)cursor+=t(` · 已選 ${fmt(source.selected)} 字`,` · ${fmt(source.selected)} selected`)
 }else if(mode===0&&visual){
  cursor=t(`第 ${visual.block}/${visual.blocks} 段，第 ${visual.col} 字`,`Para ${visual.block}/${visual.blocks}, Char ${visual.col}`)
  if(visual.selected)cursor+=t(` · 已選 ${fmt(visual.selected)} 字`,` · ${fmt(visual.selected)} selected`)
 }
 const counts=t(`${fmt(stats.characterCount)} 字 · ${fmt(stats.wordCount)} 詞 · 約 ${stats.readingMinutes} 分鐘`,
  `${fmt(stats.characterCount)} chars · ${fmt(stats.wordCount)} words · ~${stats.readingMinutes} min`)

 const tools=[
  ['foldAll',t('全部摺疊','Fold all'),'⊟'],['unfoldAll',t('全部展開','Unfold all'),'⊞'],
  ['jumpToMatchingTag',t('跳到對應標籤（Ctrl+Shift+\\）','Go to matching tag (Ctrl+Shift+\\)'),'⇆'],
  ['selectMatchingTagNames',t('同時編輯成對標籤（Alt+Shift+\\）','Edit tag pair (Alt+Shift+\\)'),'<>'],
  ['addCursorAbove',t('在上方新增游標（Ctrl+Alt+↑）','Add cursor above (Ctrl+Alt+↑)'),'↥'],
  ['addCursorBelow',t('在下方新增游標（Ctrl+Alt+↓）','Add cursor below (Ctrl+Alt+↓)'),'↧'],
  ['selectNextOccurrence',t('選取下一個相同內容（Ctrl+D）','Select next occurrence (Ctrl+D)'),'+1'],
  ['selectSelectionMatches',t('選取所有相同內容（Ctrl+Shift+L）','Select all occurrences (Ctrl+Shift+L)'),'∗'],
 ]
 const bgName={default:t('跟隨主題','Theme'),paper:t('白紙','Paper'),sepia:t('米黃','Sepia'),mint:t('淡綠','Mint'),gray:t('淺灰','Gray'),night:t('夜間','Night')}
 const fontName={default:t('預設','Default'),sans:t('黑體（無襯線）','Sans (JhengHei)'),serif:t('明體（襯線）','Serif (Ming)'),kai:t('楷體','Kai'),mono:t('等寬','Monospace')}
 const sizes=[12,13,14,15,16,17,18,19,20,22,24,26,28]

 return <div className="olw-exp-bar" role="toolbar" aria-label={t('編輯器狀態與外觀','Editor status and appearance')}>
  <span className="olw-exp-cursor" aria-live="off">{cursor}</span>
  <span className="olw-exp-counts" title={t('字數不含 HTML 標籤','Counts exclude HTML markup')}>{counts}</span>
  <span className="olw-exp-gap"/>
  {isSource&&<span className="olw-exp-tools" role="group" aria-label={t('原始碼工具','Source tools')}>
   {tools.map(([name,label,glyph])=><button key={name} type="button" title={label} aria-label={label} onMouseDown={keep} onClick={()=>run(name)} disabled={!source}>{glyph}</button>)}
  </span>}
  <button type="button" className="olw-exp-toggle" aria-pressed={settings.invisibles} title={t('顯示隱藏字元','Show invisible characters')}
   aria-label={t('顯示隱藏字元','Show invisible characters')} onMouseDown={keep} onClick={()=>set({invisibles:!settings.invisibles})}>¶</button>
  <button ref={toggle} type="button" aria-expanded={open} aria-controls="olw-exp-panel" onClick={()=>setOpen(o=>!o)}>{t('版面','Layout')}</button>
  {open&&<div ref={panel} id="olw-exp-panel" className="olw-exp-panel" role="group" aria-label={t('編輯區外觀','Editor appearance')}>
   <label>{t('頁面寬度','Page width')}<select value={settings.pageWidth} onChange={e=>set({pageWidth:+e.target.value})}>
    {[...new Set([...PAGE_WIDTHS,settings.pageWidth])].sort((a,b)=>a-b).map(w=><option key={w} value={w}>{w?w+' px':t('全寬','Full width')}</option>)}</select></label>
   <label>{t('背景','Background')}<select value={settings.background} onChange={e=>set({background:e.target.value})}>
    {Object.keys(BACKGROUNDS).map(k=><option key={k} value={k}>{bgName[k]}</option>)}</select></label>
   <label>{t('字型','Font')}<select value={settings.font} onChange={e=>set({font:e.target.value})}>
    {Object.keys(FONTS).map(k=><option key={k} value={k}>{fontName[k]}</option>)}</select></label>
   <label>{t('字級','Font size')}<select value={settings.fontSize} onChange={e=>set({fontSize:+e.target.value})}>
    {[...new Set([...sizes,settings.fontSize])].sort((a,b)=>a-b).map(s=><option key={s} value={s}>{s} px</option>)}</select></label>
   <label>{t('行距','Line spacing')}<select value={settings.lineHeight} onChange={e=>set({lineHeight:+e.target.value})}>
    {[...new Set([...LINE_HEIGHTS,settings.lineHeight])].sort((a,b)=>a-b).map(s=><option key={s} value={s}>{s}</option>)}</select></label>
   <label>{t('原始碼字級','Source font size')}<select value={settings.sourceFontSize} onChange={e=>set({sourceFontSize:+e.target.value})}>
    {[...new Set([...sizes,settings.sourceFontSize])].sort((a,b)=>a-b).map(s=><option key={s} value={s}>{s} px</option>)}</select></label>
   <label>{t('原始碼行距','Source line spacing')}<select value={settings.sourceLineHeight} onChange={e=>set({sourceLineHeight:+e.target.value})}>
    {[...new Set([1.4,1.5,1.7,2,settings.sourceLineHeight])].sort((a,b)=>a-b).map(s=><option key={s} value={s}>{s}</option>)}</select></label>
   <label className="olw-exp-check"><input type="checkbox" checked={settings.invisibles} onChange={e=>set({invisibles:e.target.checked})}/>{t('顯示空白、全形空格與換行符號','Show spaces, ideographic spaces and line ends')}</label>
   <button type="button" onClick={()=>experience.set({...DEFAULTS})}>{t('恢復預設','Reset to defaults')}</button>
  </div>}
 </div>
}
export default EditorExperience
