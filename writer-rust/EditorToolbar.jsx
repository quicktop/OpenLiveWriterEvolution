import React,{useState,useEffect,useLayoutEffect,useRef} from 'react'
import {createPortal} from 'react-dom'
import {useEditorState} from '@tiptap/react'
import {Undo2,Redo2,Bold,Italic,Underline,Strikethrough,Code,Subscript,Superscript,Baseline,Highlighter,RemoveFormatting,
 AlignLeft,AlignCenter,AlignRight,AlignJustify,List,ListOrdered,IndentIncrease,IndentDecrease,Quote,Minus,Link,Unlink,
 ImagePlus,Pencil,Trash2,Table,BetweenHorizontalStart,BetweenVerticalStart,TableCellsMerge,TableCellsSplit,Rows3,Columns3,Grid2x2X,
 Ellipsis,Check,X,Settings2,ChevronUp,ChevronDown,RotateCcw,ZoomIn,ZoomOut,PanelTopOpen,PanelTopClose} from 'lucide-react'
import {LINK_EVENT,fonts,sizes,lineHeights,colors,highlights,imageWidths,label,strings,remember,restore,applyLink,
 setBlock,snapshot,sameSnapshot,updateImage,updateImageAt,selectedImage,safeUrl} from './toolbar.js'
import {GROUPS,LOW_ITEMS,FLOAT_ITEMS,loadLayout,saveLayout,defaultLayout,visibleGroups,moveGroup,toggleItem,toggleFloat,setFloating} from './toolbar-layout.js'
import {FloatingBar,useViewportTick,selectionRect,imageElement} from './ToolbarFloat.jsx'
import {HANDLES,resize,resizeAttrs,keyDelta,isCorner} from './toolbar-resize.js'
import {EditorContext} from './EditorContext.jsx'
import './EditorToolbar.css'

const keep=e=>e.preventDefault() // keep editor focus and selection on toolbar mouse clicks
const MARKS={bold:[Bold,'toggleBold'],italic:[Italic,'toggleItalic'],underline:[Underline,'toggleUnderline'],strike:[Strikethrough,'toggleStrike'],
 code:[Code,'toggleCode'],subscript:[Subscript,'toggleSubscript'],superscript:[Superscript,'toggleSuperscript'],
 bulletList:[List,'toggleBulletList'],orderedList:[ListOrdered,'toggleOrderedList'],blockquote:[Quote,'toggleBlockquote']}
const ALIGN={left:AlignLeft,center:AlignCenter,right:AlignRight,justify:AlignJustify}
const groupName=id=>'grp'+id[0].toUpperCase()+id.slice(1)

const ZOOM_LEVELS=[50,75,90,100,110,125,150,175,200]

// Integrated ribbon contract (mirrors Ribbon.jsx): while a ribbon that carries the formatting commands
// is mounted, documentElement.dataset.olwRibbon==='integrated' and RIBBON_PRESENCE_EVENT fires on change.
export const RIBBON_PRESENCE_ATTR='olwRibbon'
export const RIBBON_PRESENCE_EVENT='olw:ribbon-presence'
export const COMPACT_EXPANDED_KEY='olw.toolbar.compactExpanded'
const ribbonPresent=()=>globalThis.document?.documentElement?.dataset?.[RIBBON_PRESENCE_ATTR]==='integrated'
/** true when the toolbar should collapse to its slim form: `compact` prop wins, otherwise follow the ribbon. */
export function useRibbonCompact(compact){
 const [present,setPresent]=useState(ribbonPresent)
 useEffect(()=>{
  if(compact!==undefined||typeof window==='undefined')return
  const sync=()=>setPresent(ribbonPresent())
  sync();window.addEventListener(RIBBON_PRESENCE_EVENT,sync)
  return ()=>window.removeEventListener(RIBBON_PRESENCE_EVENT,sync)
 },[compact])
 return compact===undefined?present:!!compact
}
const storeOf=storage=>{if(storage!==undefined)return storage;try{return globalThis.localStorage??null}catch{return null}}
function useExpanded(storage){
 const [on,set]=useState(()=>{try{return storeOf(storage)?.getItem(COMPACT_EXPANDED_KEY)==='1'}catch{return false}})
 const change=v=>{set(v);try{storeOf(storage)?.setItem(COMPACT_EXPANDED_KEY,v?'1':'0')}catch{}}
 return [on,change]
}

// Apply zoom to the EditorContent wrapper, outside ProseMirror's document and history.
export function useEditorZoom(editor) {
 const [zoom,setZoom]=useState(100)
 useEffect(()=>{
  if(!editor||editor.isDestroyed)return
  const wrapper=editor.view.dom.parentElement
  if(!wrapper)return
  wrapper.style.setProperty('--olw-editor-zoom',String(zoom/100))
  wrapper.classList.add('olw-editor-zoom-surface')
  // Floating toolbars and resize outlines recompute their viewport geometry.
  window.dispatchEvent(new window.Event('resize'))
  return ()=>{
   wrapper.classList.remove('olw-editor-zoom-surface')
   wrapper.style.removeProperty('--olw-editor-zoom')
  }
 },[editor,zoom])
 return [zoom,setZoom]
}

function ZoomControls({editor,t,zoom,setZoom}) {
 const index=ZOOM_LEVELS.indexOf(zoom)
 const change=value=>{if(!editor.isDestroyed&&!editor.view.composing)setZoom(value)}
 const out=t('縮小編輯器','Zoom editor out'), into=t('放大編輯器','Zoom editor in')
 const reset=t('重設編輯器縮放','Reset editor zoom')
 return <div className="etb-zoom" role="group" aria-label={t('編輯器縮放','Editor zoom')}>
  <button type="button" title={out} aria-label={out} onMouseDown={keep}
   disabled={index===0} onClick={()=>change(ZOOM_LEVELS[index-1])}><ZoomOut/></button>
  <button type="button" title={reset} aria-label={reset+' ('+zoom+'%)'} onMouseDown={keep}
   onClick={()=>change(100)}>{zoom}%</button>
  <button type="button" title={into} aria-label={into} onMouseDown={keep}
   disabled={index===ZOOM_LEVELS.length-1} onClick={()=>change(ZOOM_LEVELS[index+1])}><ZoomIn/></button>
 </div>
}

// Resize handles are portaled in viewport pixels while image attributes use document pixels.
function clipRect(el){
 for(let n=el?.parentElement;n&&n!==document.body;n=n.parentElement){
  const o=getComputedStyle(n)
  if(/(auto|scroll|hidden)/.test(o.overflowY+o.overflowX))return n.getBoundingClientRect()
 }
 return {top:0,left:0,bottom:window.innerHeight||0,right:window.innerWidth||0}
}
const visible=(r,c)=>r.bottom>=c.top&&r.top<=c.bottom&&r.right>=c.left&&r.left<=c.right

/** Eight drag handles around the selected picture. Corners keep proportions (Shift: free). */
function ResizeHandles({editor,pos,L,tick,zoom}){
 const img=imageElement(editor,pos)
 const drag=useRef(null)
 const [live,setLive]=useState(null)
 const [,force]=useState(0)
 useEffect(()=>()=>{if(drag.current){drag.current.img.style.width=drag.current.w0;drag.current.img.style.height=drag.current.h0}},[])
 if(!img)return null
 const rect=img.getBoundingClientRect(), clip=clipRect(editor.view.dom)
 if(!visible(rect,clip))return null
 const scale=zoom/100
 const max=()=>{const w=editor.view.dom.clientWidth;return w>0?w:Infinity}
 const commit=size=>{
  const node=editor.state.doc.nodeAt(pos)
  if(node?.type.name==='image')updateImageAt(editor,pos,resizeAttrs(size,node.attrs),{separate:true})
 }
 const start=(e,h)=>{
  if(e.button>0||!editor.isEditable||editor.view.composing)return
  e.preventDefault();e.stopPropagation()
  const r=img.getBoundingClientRect()
  drag.current={h,x:e.clientX,y:e.clientY,w:r.width/scale||img.naturalWidth||1,h0:img.style.height,w0:img.style.width,hgt:r.height/scale||img.naturalHeight||1,img,size:null}
  try{e.currentTarget.setPointerCapture?.(e.pointerId)}catch{/* synthetic events */}
 }
 const move=e=>{
  const d=drag.current; if(!d)return
  const size=resize(d.h,{width:d.w,height:d.hgt},(e.clientX-d.x)/scale,(e.clientY-d.y)/scale,{free:e.shiftKey,max:max()})
  d.size=size
  img.style.width=size.width+'px';img.style.height=size.keep?'auto':size.height+'px'
  setLive(size)
 }
 const end=()=>{
  const d=drag.current; if(!d)return
  drag.current=null
  img.style.width=d.w0;img.style.height=d.h0
  setLive(null)
  if(d.size&&editor.isEditable&&!editor.view.composing)commit(d.size)
  force(n=>n+1)
 }
 const key=(e,h)=>{
  if(!editor.isEditable||editor.view.composing||e.nativeEvent.isComposing)return
  const delta=keyDelta(h,e.key,e.shiftKey); if(!delta)return
  e.preventDefault()
  const r=img.getBoundingClientRect()
  commit(resize(h,{width:r.width/scale||img.naturalWidth||1,height:r.height/scale||img.naturalHeight||1},delta[0],delta[1],{free:!isCorner(h)||e.altKey,max:max()}))
  force(n=>n+1)
 }
 return createPortal(<div className={'etb-resize'+(live?' dragging':'')} data-tick={tick} style={{top:rect.top,left:rect.left,width:rect.width,height:rect.height}}>
  {HANDLES.map(h=><span key={h} className={'etb-handle etb-h-'+h} role="button" tabIndex={0}
   aria-label={L('resize')+' · '+L('resize_'+h)}
   title={L('resizeHint')} data-handle={h}
   onPointerDown={e=>start(e,h)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
   onKeyDown={e=>key(e,h)}/>)}
  {live&&<span className="etb-size-badge" aria-live="polite">{live.width} × {live.keep?'auto':live.height}</span>}
 </div>,document.body)
}

function Btn({L,off,id,icon:Icon,on,onClick,disabled,cls}){
 return <button type="button" className={(on?'on ':'')+(cls||'')} title={L(id)} aria-label={L(id)}
  aria-pressed={on===undefined?undefined:!!on} disabled={off||disabled} onMouseDown={keep} onClick={onClick}><Icon/></button>
}

// Keep a popover inside the window: slide it sideways, scroll it or open it above its button.
export function fitPopover(el){
 const vw=document.documentElement.clientWidth||window.innerWidth,vh=window.innerHeight,gap=8
 Object.assign(el.style,{translate:'',maxHeight:'',overflowY:''})
 let r=el.getBoundingClientRect()
 const anchor=el.parentElement.getBoundingClientRect(),below=vh-r.top-gap,above=anchor.top-6-gap
 const flip=r.height>below&&below<240&&above>below,room=Math.max(96,flip?above:below)
 if(r.height>room){el.style.maxHeight=room+'px';el.style.overflowY='auto';r=el.getBoundingClientRect()}
 // Offsets in pixels work for both the absolute and the narrow fixed layout.
 const dx=Math.max(gap-r.left,Math.min(0,vw-gap-r.right)),dy=flip?anchor.top-6-r.bottom:0
 if(dx||dy)el.style.translate=dx+'px '+dy+'px'
}

function Popover({close,children,label:aria,cls}){
 const box=useRef(null)
 useLayoutEffect(()=>{
  const el=box.current,fit=()=>fitPopover(el)
  fit()
  // Focus after placement and without scrolling: React's autoFocus scrolled the whole workspace
  // when the form was still outside the window.
  el.querySelector('[data-autofocus]')?.focus({preventScroll:true})
  window.addEventListener('resize',fit)
  return ()=>window.removeEventListener('resize',fit)
 },[])
 useEffect(()=>{
  const down=e=>{if(box.current&&!box.current.parentElement.contains(e.target))close()}
  const key=e=>{if(e.key==='Escape'){e.stopPropagation();close(true)}}
  document.addEventListener('mousedown',down)
  box.current?.addEventListener('keydown',key)
  const node=box.current
  return ()=>{document.removeEventListener('mousedown',down);node?.removeEventListener('keydown',key)}
 },[close])
 return <div ref={box} className={'etb-pop'+(cls?' '+cls:'')} role="dialog" aria-label={aria}>{children}</div>
}

/**
 * Full Tiptap toolbar plus floating text / picture toolbars and picture resize handles.
 * Parent passes the editor built with StarterKit + Image + visualExtensions.
 * `storage` (default localStorage) keeps the customized layout; pass null to keep it in memory.
 * `compact` (default: automatic) slims the docked bar to zoom, link dialog and a "show full toolbar"
 * switch while an integrated Ribbon carries the same commands; floating bars, resize handles and the
 * context menu stay. true / false force the slim or the full bar.
 */
export function EditorToolbar({editor,t,insertImage,editImage,storage,compact}){
 const [zoom,setZoom]=useEditorZoom(editor)
 const ribbon=useRibbonCompact(compact)
 const [expanded,setExpanded]=useExpanded(storage)
 const slim=ribbon&&!expanded
 const s=useEditorState({editor,selector:({editor:e})=>snapshot(e),equalityFn:sameSnapshot})
 const [open,setOpen]=useState(null) // '<place>:<id>' with place 'bar' | 'float' | 'img'
 const [more,setMore]=useState(false)
 const [layout,setLayoutState]=useState(()=>loadLayout(storage))
 const [focused,setFocused]=useState(()=>!!editor?.isFocused)
 const [selecting,setSelecting]=useState(false) // mouse drag-selection in progress
 const saved=useRef(null), floatBar=useRef(null), imgBar=useRef(null), floatShown=useRef(false)
 const setLayout=l=>setLayoutState(saveLayout(l,storage))
 useEffect(()=>{
  if(!editor)return
  const onLink=()=>{if(editor.isEditable){saved.current=remember(editor);setOpen(floatShown.current?'float:link':'bar:link')}}
  const onFocus=()=>setFocused(true)
  const onBlur=({event})=>{
   const next=event?.relatedTarget
   if(next&&(floatBar.current?.contains(next)||imgBar.current?.contains(next)))return
   setFocused(false)
  }
  const down=e=>{if(e.button===0)setSelecting(true)}, up=()=>setSelecting(false)
  const dom=editor.view?.dom
  editor.on(LINK_EVENT,onLink);editor.on('focus',onFocus);editor.on('blur',onBlur)
  dom?.addEventListener('mousedown',down);document.addEventListener('mouseup',up)
  return ()=>{editor.off(LINK_EVENT,onLink);editor.off('focus',onFocus);editor.off('blur',onBlur);dom?.removeEventListener('mousedown',down);document.removeEventListener('mouseup',up)}
 },[editor])
 const floatOpen=!!open&&!open.startsWith('bar:')
 const showText=!!s&&layout.floating&&s.editable&&s.range&&s.image<0&&!!layout.float.length&&!selecting&&(focused||floatOpen)
 const showImage=!!s&&s.image>=0&&s.editable
 floatShown.current=showText
 const tick=useViewportTick(showText||showImage)
 if(!editor||!s)return null
 const off=!s.editable, marks=s.marks.split(' ')
 const L=id=>label(t,id)
 const name=id=>t(strings[id][0],strings[id][1])
 const cmd=fn=>()=>{if(!editor.view.composing)fn(editor.chain().focus()).run()}
 const pop=key=>()=>{saved.current=remember(editor);setOpen(o=>o===key?null:key)}
 const shut=refocus=>{setOpen(null);if(refocus)restore(editor,saved.current).run();saved.current=null}
 const select=(id,value,options,apply)=><select key={id} className={'etb-'+id} title={L(id)} aria-label={L(id)} disabled={off} value={value}
  onFocus={()=>{saved.current=remember(editor)}} onChange={e=>{apply(e.target.value);saved.current=null}}>{options}</select>
 const palette=(kind,list)=><Popover close={shut} label={L(kind)}><div className="etb-swatches">
  {list.map(c=><button type="button" key={c} style={{background:c}} title={c} aria-label={c} onMouseDown={keep} onClick={()=>{
   const c2=restore(editor,saved.current);(kind==='color'?c2.setColor(c):c2.setHighlight({color:c})).run();shut()}}/>)}</div>
  <div className="etb-row"><label>{L('custom')}<input type="color" defaultValue={kind==='color'?(s.color||'#000000'):'#fff59d'} onChange={e=>{
   const c2=restore(editor,saved.current);(kind==='color'?c2.setColor(e.target.value):c2.setHighlight({color:e.target.value})).run();saved.current=remember(editor)}}/></label>
  <button type="button" onMouseDown={keep} onClick={()=>{const c2=restore(editor,saved.current);(kind==='color'?c2.unsetColor():c2.unsetHighlight()).run();shut()}}><X/>{L('noColor')}</button></div></Popover>
 const listCmd=(c,dir)=>dir>0?c.sinkListItem('listItem'):c.liftListItem('listItem')
 const low=id=>LOW_ITEMS.has(id)?'etb-low':''

 // One renderer per toolbar item; `place` keeps popovers of the docked and floating bars apart.
 function item(id,place='bar'){
  const k=place+':'+id
  if(MARKS[id])return <Btn L={L} off={off} key={id} id={id} icon={MARKS[id][0]} cls={low(id)} on={marks.includes(id)} onClick={cmd(c=>c[MARKS[id][1]]())}/>
  if(ALIGN[id])return <Btn L={L} off={off} key={id} id={id} icon={ALIGN[id]} on={s.align===id} onClick={cmd(c=>s.align===id?c.unsetTextAlign():c.setTextAlign(id))}/>
  switch(id){
  case 'undo':return <Btn L={L} off={off} key={id} id="undo" icon={Undo2} disabled={!s.undo} onClick={cmd(c=>c.undo())}/>
  case 'redo':return <Btn L={L} off={off} key={id} id="redo" icon={Redo2} disabled={!s.redo} onClick={cmd(c=>c.redo())}/>
  case 'block':return select('block',s.block,['paragraph','h1','h2','h3','h4','h5','h6','codeBlock'].map(v=><option key={v} value={v}>{name(v)}</option>),v=>setBlock(editor,v,saved.current))
  case 'font':return select('font',fonts.some(f=>f[0]===s.font)?s.font:(s.font?'?':''),[...fonts.map(([v,z,e])=><option key={v} value={v}>{t(z,e)}</option>),...(s.font&&!fonts.some(f=>f[0]===s.font)?[<option key="?" value="?" disabled>{s.font}</option>]:[])],
   v=>{const c=restore(editor,saved.current);(v?c.setFontFamily(v):c.unsetFontFamily()).run()})
  case 'size':return select('size',sizes.includes(s.size)?s.size:'?',[...sizes.map(v=><option key={v} value={v}>{v?v.replace('px',''):t('字級','Size')}</option>),...(sizes.includes(s.size)?[]:[<option key="?" value="?" disabled>{s.size}</option>])],
   v=>{const c=restore(editor,saved.current);(v?c.setFontSize(v):c.unsetFontSize()).run()})
  case 'lineHeight':return select('lineHeight',lineHeights.includes(s.lineHeight)?s.lineHeight:'',lineHeights.map(v=><option key={v} value={v}>{v||t('行高','Line height')}</option>),
   v=>{const c=restore(editor,saved.current);(v?c.setLineHeight(v):c.unsetLineHeight()).run()})
  case 'color':return <span key={id} className="etb-anchor"><Btn L={L} off={off} id="color" icon={Baseline} cls="etb-color" on={open===k} onClick={pop(k)}/>{open===k&&palette('color',colors)}</span>
  case 'highlight':return <span key={id} className="etb-anchor"><Btn L={L} off={off} id="highlight" icon={Highlighter} on={marks.includes('highlight')||open===k} onClick={pop(k)}/>{open===k&&palette('highlight',highlights)}</span>
  case 'clear':return <Btn L={L} off={off} key={id} id="clear" icon={RemoveFormatting} onClick={cmd(c=>c.unsetAllMarks())}/>
  case 'outdent':return <Btn L={L} off={off} key={id} id="outdent" icon={IndentDecrease} cls={low(id)} disabled={!s.list} onClick={cmd(c=>listCmd(c,-1))}/>
  case 'indent':return <Btn L={L} off={off} key={id} id="indent" icon={IndentIncrease} cls={low(id)} disabled={!s.list} onClick={cmd(c=>listCmd(c,1))}/>
  case 'rule':return <Btn L={L} off={off} key={id} id="rule" icon={Minus} cls={low(id)} onClick={cmd(c=>c.setHorizontalRule())}/>
  case 'link':return <span key={id} className="etb-anchor"><Btn L={L} off={off} id="link" icon={Link} on={marks.includes('link')||open===k} onClick={pop(k)}/>
   {open===k&&<LinkForm t={t} L={L} editor={editor} saved={saved} close={shut}/>}</span>
  case 'unlink':return <Btn L={L} off={off} key={id} id="unlink" icon={Unlink} cls={low(id)} disabled={!marks.includes('link')} onClick={cmd(c=>c.extendMarkRange('link').unsetLink())}/>
  case 'image':return <Btn L={L} off={off} key={id} id="image" icon={ImagePlus} disabled={!insertImage} onClick={()=>insertImage?.()}/>
  case 'table':return <span key={id} className="etb-anchor"><Btn L={L} off={off} id="table" icon={Table} disabled={s.table} on={open===k} onClick={pop(k)}/>
   {open===k&&<TableGrid t={t} L={L} pick={(rows,cols)=>{restore(editor,saved.current).insertTable({rows,cols,withHeaderRow:true}).run();shut()}} close={shut}/>}</span>
  default:return null
  }
 }

 const imageTools=<>
  <Btn L={L} off={off} id="editImage" icon={Pencil} disabled={!editImage} onClick={()=>{const img=selectedImage(editor);if(img)editImage?.({...img.attrs,pos:img.pos})}}/>
  <span className="etb-anchor"><button type="button" className={open==='img:alt'?'on':''} title={L('alt')} disabled={off} onMouseDown={keep} onClick={pop('img:alt')}>{t('替代文字','Alt text')}</button>
   {open==='img:alt'&&<AltForm t={t} L={L} value={s.imageAlt} apply={alt=>{restore(editor,saved.current).run();updateImage(editor,{alt:alt||null});shut()}} close={shut}/>}</span>
  <select className="etb-width" title={L('imageWidth')} aria-label={L('imageWidth')} disabled={off} value={imageWidths.some(w=>w[0]===s.imageWidth)?s.imageWidth:'?'}
   onChange={e=>updateImage(editor,{width:e.target.value||null,height:null})}>
   {imageWidths.map(([v,z,e])=><option key={v} value={v}>{e?t(z,e):z}</option>)}
   {!imageWidths.some(w=>w[0]===s.imageWidth)&&<option value="?" disabled>{s.imageWidth}</option>}
  </select>
  <Btn L={L} off={off} id="removeImage" icon={Trash2} cls="etb-danger" onClick={cmd(c=>c.deleteSelection())}/>
 </>
 const imgRect=()=>imageElement(editor,s.image)?.getBoundingClientRect()||{top:0,bottom:0,left:0,right:0}

 return <><div className={'etb'+(more?' open':'')+(slim?' etb-compact':'')} data-compact={slim?'1':undefined} role="toolbar" aria-label={t(...strings.toolbar)} onKeyDown={e=>{
   if(e.key!=='ArrowRight'&&e.key!=='ArrowLeft')return
   if(e.target.tagName!=='BUTTON'||e.target.closest('.etb-pop,.etb-ctx'))return
   const all=[...e.currentTarget.querySelectorAll('button,select')].filter(b=>!b.disabled&&!b.closest('.etb-pop,.etb-ctx')&&b.getClientRects().length)
   const i=all.indexOf(e.target); if(i<0)return
   all[(i+(e.key==='ArrowRight'?1:-1)+all.length)%all.length]?.focus();e.preventDefault()
  }}>
  {slim?<span className="etb-compact-note">{t('格式工具位於功能區','Formatting tools are in the ribbon')}</span>
   :visibleGroups(layout).map(g=><div key={g.id} className={'etb-g'+(g.low?' etb-low':'')} data-group={g.id}>{g.items.map(id=>item(id))}</div>)}
  {slim&&open==='bar:link'&&<span className="etb-anchor etb-compact-link"><LinkForm t={t} L={L} editor={editor} saved={saved} close={shut}/></span>}
  <ZoomControls editor={editor} t={t} zoom={zoom} setZoom={setZoom}/>
  {ribbon&&<button type="button" name="etb-expand" className={'etb-expand'+(expanded?' on':'')} aria-pressed={expanded}
   title={expanded?t('隱藏重複的格式工具','Hide duplicate formatting tools'):t('顯示完整工具列','Show full toolbar')}
   aria-label={t('顯示完整工具列','Show full toolbar')} onMouseDown={keep} onClick={()=>setExpanded(!expanded)}>{expanded?<PanelTopClose/>:<PanelTopOpen/>}</button>}
  <span className={'etb-anchor'+(slim?'':' etb-end')}>
   <button type="button" className={'etb-custom-btn'+(open==='bar:customize'?' on':'')} title={L('customize')} aria-label={L('customize')} aria-expanded={open==='bar:customize'} onMouseDown={keep} onClick={pop('bar:customize')}><Settings2/></button>
   {open==='bar:customize'&&<Customize t={t} L={L} name={name} layout={layout} setLayout={setLayout} close={shut}/>}
  </span>
  {!slim&&<button type="button" className={'etb-more'+(more?' on':'')} title={more?L('less'):L('more')} aria-label={more?L('less'):L('more')} aria-expanded={more} onMouseDown={keep} onClick={()=>setMore(!more)}><Ellipsis/></button>}
  {s.table&&!slim&&<div className="etb-ctx" role="group" aria-label={t('表格','Table')}>
   <Btn L={L} off={off} id="rowBefore" icon={BetweenHorizontalStart} onClick={cmd(c=>c.addRowBefore())}/>
   <Btn L={L} off={off} id="rowAfter" icon={Rows3} onClick={cmd(c=>c.addRowAfter())}/>
   <Btn L={L} off={off} id="colBefore" icon={BetweenVerticalStart} onClick={cmd(c=>c.addColumnBefore())}/>
   <Btn L={L} off={off} id="colAfter" icon={Columns3} onClick={cmd(c=>c.addColumnAfter())}/>
   <button type="button" title={L('deleteRow')} disabled={off} onMouseDown={keep} onClick={cmd(c=>c.deleteRow())}>{t('刪除列','Delete row')}</button>
   <button type="button" title={L('deleteCol')} disabled={off} onMouseDown={keep} onClick={cmd(c=>c.deleteColumn())}>{t('刪除欄','Delete column')}</button>
   <Btn L={L} off={off} id="merge" icon={TableCellsMerge} disabled={!s.merge} onClick={cmd(c=>c.mergeCells())}/>
   <Btn L={L} off={off} id="split" icon={TableCellsSplit} disabled={!s.split} onClick={cmd(c=>c.splitCell())}/>
   <button type="button" title={L('headerRow')} disabled={off} onMouseDown={keep} onClick={cmd(c=>c.toggleHeaderRow())}>{t('標題列','Header row')}</button>
   <Btn L={L} off={off} id="deleteTable" icon={Grid2x2X} cls="etb-danger" onClick={cmd(c=>c.deleteTable())}/>
  </div>}
  {s.image>=0&&!layout.floating&&!slim&&<div className="etb-ctx" role="group" aria-label={t('圖片','Picture')}>{imageTools}</div>}
  {showText&&<FloatingBar editor={editor} tick={tick} barRef={floatBar} className="etb-float-text" label={L('floatText')} rect={selectionRect(editor,s.from,s.to)}>
   {layout.float.map(id=>item(id,'float'))}
  </FloatingBar>}
  {showImage&&layout.floating&&<FloatingBar editor={editor} tick={tick} barRef={imgBar} className="etb-float-image" label={L('floatImage')} rect={imgRect()}>
   <div role="group" aria-label={t('圖片','Picture')} className="etb-float-g">{imageTools}</div>
  </FloatingBar>}
  {showImage&&<ResizeHandles key={s.image+':'+zoom} editor={editor} pos={s.image} L={L} tick={tick} zoom={zoom}/>}
 </div>
 <EditorContext editor={editor} t={t} editImage={editImage}/>
 </>
}

function Customize({t,L,name,layout,setLayout,close}){
 const groups=layout.order.map(id=>GROUPS.find(g=>g.id===id))
 return <Popover close={close} label={L('customize')} cls="etb-custom etb-right">
  <h4>{L('customize')}</h4>
  <p className="etb-hint">{L('shownItems')}</p>
  <ol className="etb-custom-groups">{groups.map((g,i)=><li key={g.id} data-group={g.id}>
   <div className="etb-custom-head"><strong>{name(groupName(g.id))}</strong>
    <button type="button" title={L('moveUp')} aria-label={L('moveUp')+' · '+name(groupName(g.id))} disabled={i===0} onClick={()=>setLayout(moveGroup(layout,g.id,-1))}><ChevronUp/></button>
    <button type="button" title={L('moveDown')} aria-label={L('moveDown')+' · '+name(groupName(g.id))} disabled={i===groups.length-1} onClick={()=>setLayout(moveGroup(layout,g.id,1))}><ChevronDown/></button></div>
   <div className="etb-custom-items">{g.items.map(id=><label key={id} className="etb-check"><input type="checkbox" checked={!layout.hidden.includes(id)} onChange={()=>setLayout(toggleItem(layout,id))}/>{name(id)}</label>)}</div>
  </li>)}</ol>
  <label className="etb-check etb-custom-float"><input type="checkbox" checked={layout.floating} onChange={e=>setLayout(setFloating(layout,e.target.checked))}/>{L('floatingBars')}</label>
  <fieldset disabled={!layout.floating} className="etb-custom-items"><legend>{L('floatItems')}</legend>
   {FLOAT_ITEMS.map(id=><label key={id} className="etb-check"><input type="checkbox" checked={layout.float.includes(id)} onChange={()=>setLayout(toggleFloat(layout,id))}/>{name(id)}</label>)}
  </fieldset>
  <div className="etb-row"><button type="button" onClick={()=>setLayout(defaultLayout())}><RotateCcw/>{L('resetLayout')}</button>
   <button type="button" className="primary" onClick={()=>close(true)}><Check/>{t('完成','Done')}</button></div>
 </Popover>
}

function LinkForm({t,L,editor,saved,close}){
 const current=editor.getAttributes('link')
 const sel=saved.current||remember(editor)
 const selected=sel.from===sel.to?'':editor.state.doc.textBetween(sel.from,sel.to,' ')
 const [href,setHref]=useState(current.href||''),[text,setText]=useState(selected),[tab,setTab]=useState(current.target==='_blank'),[bad,setBad]=useState(false)
 const submit=e=>{
  e.preventDefault()
  if(safeUrl(href)===null){setBad(true);return}
  applyLink(editor,{href,text,newTab:tab},saved.current);close()
 }
 return <Popover close={close} label={L('link')}><form onSubmit={submit} className="etb-form">
  <label>{t(...strings.linkUrl)}<input data-autofocus value={href} placeholder="https://" aria-invalid={bad} onChange={e=>{setHref(e.target.value);setBad(false)}}/></label>
  {(sel.from===sel.to&&!current.href||selected)&&!sel.node&&<label>{t(...strings.linkText)}<input value={text} onChange={e=>setText(e.target.value)}/></label>}
  <label className="etb-check"><input type="checkbox" checked={tab} onChange={e=>setTab(e.target.checked)}/>{t(...strings.newTab)}</label>
  {bad&&<p className="etb-error" role="alert">{t(...strings.badUrl)}</p>}
  <div className="etb-row">
   {current.href&&<button type="button" onClick={()=>{applyLink(editor,{href:''},saved.current);close()}}><Unlink/>{t(...strings.unlink)}</button>}
   <button type="button" onClick={()=>close(true)}>{t(...strings.cancel)}</button>
   <button type="submit" className="primary"><Check/>{t(...strings.apply)}</button>
  </div></form></Popover>
}

function AltForm({t,L,value,apply,close}){
 const [alt,setAlt]=useState(value)
 return <Popover close={close} label={L('alt')}><form className="etb-form" onSubmit={e=>{e.preventDefault();apply(alt.trim())}}>
  <label>{t(...strings.alt)}<input data-autofocus value={alt} onChange={e=>setAlt(e.target.value)}/></label>
  <div className="etb-row"><button type="button" onClick={()=>close(true)}>{t(...strings.cancel)}</button><button type="submit" className="primary"><Check/>{t(...strings.apply)}</button></div>
 </form></Popover>
}

function TableGrid({t,L,pick,close}){
 const [hover,setHover]=useState([3,3])
 return <Popover close={close} label={L('tableSize')}><div className="etb-grid" onMouseLeave={()=>setHover([3,3])}>
  {Array.from({length:36},(_,i)=>{const r=Math.floor(i/6)+1,c=i%6+1
   return <button type="button" key={i} aria-label={`${r} × ${c}`} className={r<=hover[0]&&c<=hover[1]?'on':''}
    onMouseEnter={()=>setHover([r,c])} onFocus={()=>setHover([r,c])} onMouseDown={keep} onClick={()=>pick(r,c)}/>})}
 </div><p className="etb-size">{t('表格','Table')} {hover[0]} × {hover[1]}</p></Popover>
}
