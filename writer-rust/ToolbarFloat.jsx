import React,{useState,useEffect,useLayoutEffect,useRef} from 'react'
import {createPortal} from 'react-dom'
import {HANDLES,resize,resizeAttrs,keyDelta,placeAbove,isCorner} from './toolbar-resize.js'
import {updateImageAt} from './toolbar.js'

// Floating context toolbars (text selection, picture) and the eight-handle picture resizer.
// Rendered into document.body with fixed positioning so the docked toolbar's container
// query (which makes .etb a containing block) and the editor's scroll box cannot clip them.

const portal=node=>typeof document!=='undefined'?createPortal(node,document.body):null
const ZERO={top:0,bottom:0,left:0,right:0,width:0,height:0}

// Re-render when anything scrolls or the window resizes, at most once per frame.
export function useViewportTick(active){
 const [tick,setTick]=useState(0)
 useEffect(()=>{
  if(!active)return
  let frame=0
  const raf=globalThis.requestAnimationFrame||(f=>setTimeout(f,16)), caf=globalThis.cancelAnimationFrame||clearTimeout
  const bump=()=>{if(!frame)frame=raf(()=>{frame=0;setTick(n=>n+1)})}
  window.addEventListener('scroll',bump,true);window.addEventListener('resize',bump)
  return ()=>{window.removeEventListener('scroll',bump,true);window.removeEventListener('resize',bump);if(frame)caf(frame)}
 },[active])
 return tick
}

// Nearest scrolling ancestor of the editor, used to hide floating UI that scrolled out of view.
function clipRect(el){
 for(let n=el?.parentElement;n&&n!==document.body;n=n.parentElement){
  const o=getComputedStyle(n)
  if(/(auto|scroll|hidden)/.test(o.overflowY+o.overflowX))return n.getBoundingClientRect()
 }
 return {top:0,left:0,bottom:window.innerHeight||0,right:window.innerWidth||0}
}
const visible=(r,c)=>r.bottom>=c.top&&r.top<=c.bottom&&r.right>=c.left&&r.left<=c.right

export function selectionRect(editor,from,to){
 try{
  const a=editor.view.coordsAtPos(from), b=editor.view.coordsAtPos(to)
  const top=Math.min(a.top,b.top), bottom=Math.max(a.bottom,b.bottom)
  const left=a.top===b.top?Math.min(a.left,b.left):Math.min(a.left,b.left,editor.view.dom.getBoundingClientRect().left)
  const right=a.top===b.top?Math.max(a.right,b.right):Math.max(a.right,b.right)
  return {top,bottom,left,right,width:right-left,height:bottom-top}
 }catch{return ZERO}
}
export function imageElement(editor,pos){
 try{
  const d=editor.view.nodeDOM(pos)
  return d?.nodeName==='IMG'?d:d?.querySelector?.('img')||null
 }catch{return null}
}

/** Toolbar floating above `rect`; hidden when the anchor scrolled out of the editor. */
export function FloatingBar({editor,rect,label,className='',barRef,children,tick}){
 const own=useRef(null), ref=barRef||own
 const [pos,setPos]=useState(null)
 const clip=clipRect(editor.view.dom), show=visible(rect,clip)
 useLayoutEffect(()=>{
  const el=ref.current; if(!el)return
  const b=el.getBoundingClientRect()
  const next=placeAbove(rect,{width:b.width,height:b.height},{width:window.innerWidth||1024,height:window.innerHeight||768})
  setPos(p=>p&&p.top===next.top&&p.left===next.left?p:next)
 },[rect.top,rect.left,rect.right,rect.bottom,tick])
 return portal(<div ref={ref} className={'etb-float '+className} role="toolbar" aria-label={label}
  style={{top:pos?.top??-9999,left:pos?.left??-9999,visibility:show&&pos?'visible':'hidden'}}
  onKeyDown={e=>{
   if(e.key==='Escape'&&!e.target.closest('.etb-pop')){e.preventDefault();editor.commands.focus()}
   if(e.key!=='ArrowRight'&&e.key!=='ArrowLeft'||e.target.tagName!=='BUTTON'||e.target.closest('.etb-pop'))return
   const all=[...e.currentTarget.querySelectorAll('button')].filter(b=>!b.disabled&&!b.closest('.etb-pop'))
   const i=all.indexOf(e.target); if(i<0)return
   all[(i+(e.key==='ArrowRight'?1:-1)+all.length)%all.length]?.focus();e.preventDefault()
  }}>{children}</div>)
}

/** Eight drag handles around the selected picture. Corners keep proportions (Shift: free). */
export function ResizeHandles({editor,pos,L,tick}){
 const img=imageElement(editor,pos)
 const drag=useRef(null)
 const [live,setLive]=useState(null)
 const [,force]=useState(0)
 useEffect(()=>()=>{if(drag.current){drag.current.img.style.width=drag.current.w0;drag.current.img.style.height=drag.current.h0}},[])
 if(!img)return null
 const rect=img.getBoundingClientRect(), clip=clipRect(editor.view.dom)
 if(!visible(rect,clip))return null
 const max=()=>{const w=editor.view.dom.clientWidth;return w>0?w:Infinity}
 const commit=size=>{
  const node=editor.state.doc.nodeAt(pos)
  if(node?.type.name==='image')updateImageAt(editor,pos,resizeAttrs(size,node.attrs),{separate:true})
 }
 const start=(e,h)=>{
  if(e.button>0||!editor.isEditable)return
  e.preventDefault();e.stopPropagation()
  const r=img.getBoundingClientRect()
  drag.current={h,x:e.clientX,y:e.clientY,w:r.width||img.naturalWidth||1,h0:img.style.height,w0:img.style.width,hgt:r.height||img.naturalHeight||1,img,size:null}
  try{e.currentTarget.setPointerCapture?.(e.pointerId)}catch{/* synthetic events */}
 }
 const move=e=>{
  const d=drag.current; if(!d)return
  const size=resize(d.h,{width:d.w,height:d.hgt},e.clientX-d.x,e.clientY-d.y,{free:e.shiftKey,max:max()})
  d.size=size
  img.style.width=size.width+'px';img.style.height=size.keep?'auto':size.height+'px'
  setLive(size)
 }
 const end=()=>{
  const d=drag.current; if(!d)return
  drag.current=null
  img.style.width=d.w0;img.style.height=d.h0
  setLive(null)
  if(d.size)commit(d.size)
  force(n=>n+1)
 }
 const key=(e,h)=>{
  const delta=keyDelta(h,e.key,e.shiftKey); if(!delta)return
  e.preventDefault()
  const r=img.getBoundingClientRect()
  commit(resize(h,{width:r.width||img.naturalWidth||1,height:r.height||img.naturalHeight||1},delta[0],delta[1],{free:!isCorner(h)||e.altKey,max:max()}))
  force(n=>n+1)
 }
 return portal(<div className={'etb-resize'+(live?' dragging':'')} data-tick={tick} style={{top:rect.top,left:rect.left,width:rect.width,height:rect.height}}>
  {HANDLES.map(h=><span key={h} className={'etb-handle etb-h-'+h} role="button" tabIndex={0}
   aria-label={L('resize')+' · '+L('resize_'+h)}
   title={L('resizeHint')} data-handle={h}
   onPointerDown={e=>start(e,h)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
   onKeyDown={e=>key(e,h)}/>)}
  {live&&<span className="etb-size-badge" aria-live="polite">{live.width} × {live.keep?'auto':live.height}</span>}
 </div>)
}
