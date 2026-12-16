// Picture resizing with eight drag handles: pure geometry shared by the overlay and tests.

export const HANDLES=['nw','n','ne','e','se','s','sw','w']
export const MIN_SIZE=16

const axis=h=>({x:h.includes('e')?1:h.includes('w')?-1:0,y:h.startsWith('s')?1:h.startsWith('n')?-1:0})
export const isCorner=h=>{const a=axis(h);return !!(a.x&&a.y)}

/**
 * New size after dragging `handle` by (dx,dy) from `start` ({width,height} in CSS px).
 * Corners keep the aspect ratio unless `free` (Shift); edges change one dimension.
 * `max` caps the width (the editor column); height is capped so the ratio survives.
 */
export function resize(handle,start,dx,dy,{free=false,min=MIN_SIZE,max=Infinity}={}){
 const a=axis(handle)
 const w0=Math.max(1,start.width||1), h0=Math.max(1,start.height||1), ratio=w0/h0
 let w=a.x?w0+a.x*dx:w0, h=a.y?h0+a.y*dy:h0
 const keep=a.x&&a.y&&!free
 if(keep){
  // Follow whichever axis moved proportionally further.
  if(Math.abs(w/w0-1)>=Math.abs(h/h0-1))h=w/ratio
  else w=h*ratio
 }
 const cap=Number.isFinite(max)&&max>0?Math.max(min,max):Infinity
 if(keep){
  const lo=Math.max(min,min*ratio), hi=cap
  w=Math.min(Math.max(w,lo),Math.max(lo,hi))
  h=w/ratio
 }else{
  w=Math.min(Math.max(w,min),cap)
  h=Math.max(h,min)
 }
 return {width:Math.round(w),height:Math.round(h),keep:!!keep}
}

// Remove width/height declarations from an inline style so attributes take effect.
export function stripSize(style){
 if(!style)return null
 const rest=String(style).split(';').map(s=>s.trim()).filter(s=>s&&!/^(width|height|max-width|max-height|min-width|min-height)\s*:/i.test(s))
 return rest.length?rest.join('; '):null
}

// Image node attributes to commit. Proportional resizes store width only (height:auto),
// free resizes store both so the picture is stretched as shown.
export function resizeAttrs(size,attrs={}){
 const out={width:String(size.width),height:size.keep?null:String(size.height)}
 if('style' in attrs)out.style=stripSize(attrs.style)
 return out
}

// Arrow keys on a focused handle: 10px steps, 1px with Shift.
export function keyDelta(handle,key,fine){
 const step=fine?1:10, a=axis(handle)
 if(key==='ArrowRight'&&a.x)return [step,0]
 if(key==='ArrowLeft'&&a.x)return [-step,0]
 if(key==='ArrowDown'&&a.y)return [0,step]
 if(key==='ArrowUp'&&a.y)return [0,-step]
 return null
}

// Fixed-position box for the floating bar: above the anchor rect, flipped below when there is
// no room, always clamped inside the viewport.
export function placeAbove(anchor,bar,view,gap=8){
 const vw=view.width, vh=view.height
 let top=anchor.top-bar.height-gap
 if(top<4)top=anchor.bottom+gap
 if(top+bar.height>vh-4)top=Math.max(4,vh-bar.height-4)
 let left=(anchor.left+anchor.right)/2-bar.width/2
 left=Math.min(Math.max(4,left),Math.max(4,vw-bar.width-4))
 return {top:Math.round(top),left:Math.round(left)}
}

// ---- picture drag move ---------------------------------------------------------------------
export const DRAG_THRESHOLD=4
/** True once a pointer has moved far enough from where the button went down to start a move. */
export const pastThreshold=(dx,dy,min=DRAG_THRESHOLD)=>Math.hypot(Number(dx)||0,Number(dy)||0)>=min

/**
 * Fixed-position box of the live drop indicator for a caret rect `at` ({left,top,bottom}, from
 * coordsAtPos). Inline pictures get a vertical caret line; block pictures a horizontal line across
 * `host` ({left,right}, the editor column). Always clamped inside the viewport `view`.
 */
export function dropIndicator(at,{inline=true,host=null,view={width:Infinity,height:Infinity},clip=null,thickness=2}={}){
 if(!at||!Number.isFinite(at.left)||!Number.isFinite(at.top))return null
 const x0=Math.max(0,clip?.left??0), x1=Math.min(view.width,clip?.right??Infinity)
 const y0=Math.max(0,clip?.top??0), y1=Math.min(view.height,clip?.bottom??Infinity)
 if(x1-x0<thickness||y1-y0<thickness)return null
 const clamp=(value,min,max)=>Math.min(Math.max(min,value),max)
 const left=clamp(at.left-thickness/2,x0,x1-thickness)
 if(inline){
  const top=Math.max(y0,at.top)
  const bottom=Math.min(y1,Math.max(at.top+16,at.bottom??at.top))
  if(bottom<=top)return null
  return {left:Math.round(left),top:Math.round(top),width:thickness,height:Math.round(bottom-top),inline:true}
 }
 const start=Math.max(x0,host?.left??at.left), end=Math.min(x1,host?.right??at.left+120)
 if(end<=start||at.top<y0||at.top>y1)return null
 const top=clamp(at.top-thickness/2,y0,y1-thickness)
 return {left:Math.round(start),top:Math.round(top),width:Math.round(end-start),height:thickness,inline:false}
}
