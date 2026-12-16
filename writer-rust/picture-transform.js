// Reversible layer transforms for the picture editor: resize, rotate, duplicate, align, snap
// guides, magnifier drawing, border/shadow presets and white-edge trimming. Pure helpers (no
// DOM, no Tauri) so node --test can load them; every result is a new annotation list or effects
// object, so the editor history (undo/redo) and the saved recipe stay the single source of truth.
// 圖層可逆變形：縮放、旋轉、複製、對齊、吸附參考線、放大鏡、外框陰影範本與自動裁白邊。
// 純函式，結果都是新的圖層清單或效果物件，因此可復原且會保存在可再編輯的配方中。
import {LIMITS,BAKED_TYPES,ROTATABLE_TYPES,normalizeAnnotation,normalizeRotation,normalizeImageRotation,normalizeCrop,normalizeEffects,
 boxOf,moveLayer,newLayerId,rotatedBox,magnifierLayout,strokeOf,pixelate,mirrorRect,sourceRect} from './picture-tools.js'

const clamp=(v,min,max)=>Math.min(max,Math.max(min,v))
const r4=v=>Math.round(v*1e4)/1e4

/** Crop in the quarter-turn frame, then expand the canvas to contain the fine rotation. */
export function pictureRect(w,h,crop,turn,rotation){
 const r=sourceRect(w,h,crop,turn)
 const degrees=normalizeImageRotation(rotation)
 const radians=degrees*Math.PI/180
 const sin=Math.abs(Math.sin(radians)),cos=Math.abs(Math.cos(radians))
 return {...r,radians,baseW:r.width,baseH:r.height,
  width:Math.ceil(r.width*cos+r.height*sin-1e-9),height:Math.ceil(r.width*sin+r.height*cos-1e-9)}
}

// ---- Resize / rotate ------------------------------------------------------------------------
/** Point layers keep their position and scale their size instead. */
const SIZE_ONLY=new Set(['text','number'])
/**
 * Scale a layer by `k` around the centre of its box, limited so it stays inside the picture.
 * Text and numbers change their size (1..20). Returns the layer unchanged when the result would
 * be invalid (too small). 依中心縮放圖層，不超出圖片；文字與編號改變字級。
 */
export function scaleLayer(a,k){
 k=Number(k)
 if(!a||!(k>0)||k===1)return a
 if(SIZE_ONLY.has(a.type))return normalizeAnnotation({...a,size:clamp(Math.round(a.size*k),1,20)})||a
 const b=boxOf(a),cx=b.x+b.w/2,cy=b.y+b.h/2
 const xs=[a.x1,a.x2],ys=[a.y1,a.y2]
 if(a.type==='bubble'){xs.push(a.tx);ys.push(a.ty)}
 if(a.type==='pen')for(const [x,y] of a.points||[]){xs.push(x);ys.push(y)}
 // Largest factor keeping every coordinate inside 0..1.
 if(k>1)for(const [list,c] of [[xs,cx],[ys,cy]])for(const v of list){
  if(v>c+1e-9)k=Math.min(k,(1-c)/(v-c));else if(v<c-1e-9)k=Math.min(k,c/(c-v))
 }
 const X=v=>r4(cx+(v-cx)*k),Y=v=>r4(cy+(v-cy)*k)
 const n={...a,x1:X(a.x1),y1:Y(a.y1),x2:X(a.x2),y2:Y(a.y2)}
 if(a.type==='bubble'){n.tx=X(a.tx);n.ty=Y(a.ty)}
 if(a.type==='pen')n.points=(a.points||[]).map(([x,y])=>[X(x),Y(y)])
 return normalizeAnnotation(n)||a
}
export const canRotate=a=>ROTATABLE_TYPES.includes(a?.type)
/** Set (or add to, with `relative`) a layer's rotation in degrees. 設定圖層旋轉角度。 */
export function rotateLayer(a,deg,{relative=false}={}){
 if(!canRotate(a))return a
 return normalizeAnnotation({...a,rot:normalizeRotation((relative?a.rot||0:0)+Number(deg||0))})||a
}

// ---- Duplicate ---------------------------------------------------------------------------
/**
 * Copy a layer just above the original, offset slightly so it is visible. Returns {list,id}
 * (id of the copy; '' when nothing was copied, e.g. at the layer limit). 複製圖層。
 */
export function duplicateLayer(list,id,{offset=.02}={}){
 const l=[...(list||[])],i=l.findIndex(a=>a?.id===id)
 if(i<0||l.length>=LIMITS.annotations)return {list:l,id:''}
 const src=l[i]
 let copy=moveLayer(src,offset,offset)
 if(copy.x1===src.x1&&copy.y1===src.y1)copy=moveLayer(src,-offset,-offset)
 const {group,...independent}=copy
 copy={...independent,id:newLayerId()}
 l.splice(i+1,0,copy)
 return {list:l,id:copy.id}
}

// ---- Align and snap -------------------------------------------------------------------------
export const ALIGN_MODES=Object.freeze({left:['靠左','Left'],center:['水平置中','Center'],right:['靠右','Right'],top:['靠上','Top'],middle:['垂直置中','Middle'],bottom:['靠下','Bottom']})
export function layerSelection(list,ids,id,extend=false){
 const layer=list.find(a=>a.id===id)
 if(!layer)return extend?ids:[]
 const unit=layer.group?list.filter(a=>a.group===layer.group).map(a=>a.id):[id]
 if(!extend)return unit
 if(unit.every(member=>ids.includes(member)))return ids.filter(member=>!unit.includes(member))
 return [...new Set([...ids,...unit])]
}

export function groupLayers(list,ids,{ungroup=false}={}){
 const group=ungroup?'':newLayerId()
 return list.map(a=>{
  if(!ids.includes(a.id))return a
  const {group:previous,...layer}=a
  return group?{...layer,group}:layer
 })
}

export function selectionBounds(list,w,h){
 if(!list.length)return null
 const boxes=list.map(a=>rotatedBox(a,w,h))
 const x=Math.min(...boxes.map(b=>b.x)),y=Math.min(...boxes.map(b=>b.y))
 return {x,y,w:Math.max(...boxes.map(b=>b.x+b.w))-x,h:Math.max(...boxes.map(b=>b.y+b.h))-y}
}

/** Bound the common translation once so selected layers keep their spacing at the edges. */
export function moveLayers(list,ids,dx,dy,dims){
 const selected=list.filter(a=>ids.includes(a.id))
 if(!selected.length||(!dx&&!dy))return list
 const keepTogether=dims&&selected.length>1
 const anchors=keepTogether?selected.map(a=>{
  if(a.type!=='magnify')return a
  const lens=magnifierLayout(a,dims.w,dims.h)
  return {...a,tx:lens.x/dims.w,ty:lens.y/dims.h}
 }):selected
 const xs=anchors.flatMap(a=>'tx' in a?[a.x1,a.x2,a.tx]:[a.x1,a.x2])
 const ys=anchors.flatMap(a=>'ty' in a?[a.y1,a.y2,a.ty]:[a.y1,a.y2])
 const b=keepTogether?selectionBounds(anchors,dims.w,dims.h):null
 const translation=(d,points,start=1,end=0)=>clamp(d,
  Math.max(-Math.min(...points),Math.min(0,-start)),
  Math.min(1-Math.max(...points),Math.max(0,1-end)))
 const x=b?translation(dx,xs,b.x,b.x+b.w):translation(dx,xs)
 const y=b?translation(dy,ys,b.y,b.y+b.h):translation(dy,ys)
 if(!x&&!y)return list
 const sources=new Map(anchors.map(a=>[a.id,a]))
 return list.map(a=>sources.has(a.id)?moveLayer(sources.get(a.id),x,y):a)
}

function alignment(b,mode){
 const dx=mode==='left'?-b.x:mode==='center'?.5-(b.x+b.w/2):mode==='right'?1-b.x-b.w:0
 const dy=mode==='top'?-b.y:mode==='middle'?.5-(b.y+b.h/2):mode==='bottom'?1-b.y-b.h:0
 return [dx,dy]
}

/** Move a layer so its drawn bounds line up with the picture edge or centre. 對齊圖片邊緣或中心。 */
export function alignLayer(a,mode,w=1000,h=1000){
 const b=rotatedBox(a,w,h)
 if(!b||!(mode in ALIGN_MODES))return a
 return moveLayer(a,...alignment(b,mode))
}
export function alignLayers(list,ids,mode,w,h){
 const b=selectionBounds(list.filter(a=>ids.includes(a.id)),w,h)
 if(!b||!(mode in ALIGN_MODES))return list
 return moveLayers(list,ids,...alignment(b,mode),{w,h})
}
/** Snap lines (fractions): picture edges and centre plus the edges/centres of other layers. */
export function snapTargets(list,excludeId,w=1000,h=1000){
 const excluded=new Set(Array.isArray(excludeId)?excludeId:[excludeId])
 const x=[0,.5,1],y=[0,.5,1]
 for(const a of list||[]){
  if(!a||excluded.has(a.id))continue
  const b=rotatedBox(a,w,h);if(!b)continue
  x.push(b.x,b.x+b.w/2,b.x+b.w);y.push(b.y,b.y+b.h/2,b.y+b.h)
 }
 return {x,y}
}
function snapAxis(start,size,d,lines,tol){
 let best=null
 for(const e of [start+d,start+d+size/2,start+d+size])for(const t of lines){
  const off=t-e
  if(Math.abs(off)<=tol&&(!best||Math.abs(off)<Math.abs(best.off)))best={off,line:t}
 }
 return best?{d:d+best.off,lines:[r4(best.line)]}:{d,lines:[]}
}
/**
 * Adjust a drag of `box` (fractions) by (dx,dy) so its left/centre/right and top/middle/bottom
 * snap to the nearest target within `tol`. Returns {dx,dy,guides:{x:[],y:[]}} for drawing.
 * 拖曳時吸附到最近的參考線，並回傳要顯示的參考線。
 */
export function snapMove(box,dx,dy,targets,tol=.012){
 if(!box)return {dx,dy,guides:{x:[],y:[]}}
 const sx=snapAxis(box.x,box.w,Number(dx)||0,targets?.x||[],tol),sy=snapAxis(box.y,box.h,Number(dy)||0,targets?.y||[],tol)
 return {dx:sx.d,dy:sy.d,guides:{x:sx.lines,y:sy.lines}}
}
/** Draw dashed snap guides across the preview. */
export function drawGuides(ctx,w,h,guides){
 if(!guides||!(guides.x?.length||guides.y?.length))return
 ctx.save();ctx.strokeStyle='#e91e63';ctx.lineWidth=1;ctx.setLineDash([4,3])
 for(const x of guides.x||[]){ctx.beginPath();ctx.moveTo(x*w,0);ctx.lineTo(x*w,h);ctx.stroke()}
 for(const y of guides.y||[]){ctx.beginPath();ctx.moveTo(0,y*h);ctx.lineTo(w,y*h);ctx.stroke()}
 ctx.restore()
}

// ---- Magnifier and baked layers ------------------------------------------------------------
/**
 * Draw a magnifier: the region enlarged into a round lens, a thin outline around the region and
 * a connector. `source` is any drawable holding the picture (the canvas itself is fine).
 * 放大鏡：把區域放大到圓形鏡片，並畫出原區域外框與連接線。
 */
export function drawMagnifier(ctx,source,w,h,a){
 if(a?.type!=='magnify')return
 const L=magnifierLayout(a,w,h),lw=strokeOf(w,h,a.size)
 ctx.save()
 ctx.beginPath();ctx.arc(L.x,L.y,L.r,0,Math.PI*2);ctx.closePath()
 ctx.save();ctx.clip();ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high'
 ctx.drawImage(source,L.sx,L.sy,L.side,L.side,L.x-L.r,L.y-L.r,2*L.r,2*L.r)
 ctx.restore()
 ctx.strokeStyle=a.color;ctx.lineWidth=Math.max(1,lw/2)
 ctx.strokeRect(L.region.x,L.region.y,L.region.w,L.region.h)
 const cx=L.region.x+L.region.w/2,cy=L.region.y+L.region.h/2,dist=Math.hypot(L.x-cx,L.y-cy)
 if(dist>L.r){ctx.beginPath();ctx.moveTo(cx,cy);ctx.lineTo(L.x-(L.x-cx)*L.r/dist,L.y-(L.y-cy)*L.r/dist);ctx.stroke()}
 ctx.beginPath();ctx.arc(L.x,L.y,L.r,0,Math.PI*2);ctx.lineWidth=lw;ctx.stroke()
 ctx.restore()
}
/** Mirror a layer's coordinates (output space → pre-flip space). */
export function mirrorLayer(a,flipX,flipY){
 if(!flipX&&!flipY)return a
 const X=v=>flipX?r4(1-v):v,Y=v=>flipY?r4(1-v):v
 const m={...a,x1:X(a.x1),x2:X(a.x2),y1:Y(a.y1),y2:Y(a.y2)}
 if('tx' in a){m.tx=X(a.tx);m.ty=Y(a.ty)}
 return m
}
/**
 * Bake mosaic and magnifier layers into the picture in layer order. Coordinates are in output
 * space; pass the flips when the picture is flipped later (Rust flips after this step).
 * `scratch(w,h)` returns a canvas for pixelation. 依圖層順序把馬賽克與放大鏡寫入圖片。
 */
export function bakeLayers(ctx,canvas,w,h,list,{flipX=false,flipY=false,scratch}={}){
 for(const a of list||[]){
  if(a?.type==='mosaic')pixelate(ctx,canvas,w,h,[mirrorRect(boxOf(a),flipX,flipY)],a.size,scratch)
  else if(a?.type==='magnify')drawMagnifier(ctx,canvas,w,h,mirrorLayer(a,flipX,flipY))
 }
}
export const bakedLayers=list=>(list||[]).filter(a=>BAKED_TYPES.includes(a?.type))

// ---- Border and shadow presets -------------------------------------------------------------
// Values are in output pixels within the native effect limits (border ≤ 64, radius ≤ 128,
// shadow ≤ 32). Other effects (blur, sharpen, saturation) are kept when a frame is chosen.
// 外框／陰影範本：只改 border、radius、shadow、color，其他效果保持不變。
export const FRAME_KEYS=Object.freeze(['border','radius','shadow','color'])
export const FRAME_PRESETS=Object.freeze([
 {id:'none',name:['無外框','No frame'],effects:{}},
 {id:'thin',name:['細黑框','Thin black border'],effects:{border:2,color:'#000000'}},
 {id:'gray',name:['淺灰框','Light grey border'],effects:{border:1,color:'#cccccc'}},
 {id:'mat',name:['白色襯邊','White mat'],effects:{border:16,color:'#ffffff'}},
 {id:'rounded',name:['圓角','Rounded corners'],effects:{radius:16}},
 {id:'shadow',name:['柔和陰影','Soft shadow'],effects:{shadow:12}},
 {id:'card',name:['卡片（圓角＋陰影）','Card (rounded + shadow)'],effects:{border:1,color:'#dddddd',radius:12,shadow:10}},
 {id:'photo',name:['相片（白邊＋陰影）','Photo (white edge + shadow)'],effects:{border:20,color:'#ffffff',shadow:8}}
].map(p=>Object.freeze({...p,effects:Object.freeze(p.effects)})))
const frameOnly=e=>{
 const out={}
 for(const k of FRAME_KEYS){const v=e?.[k];if(v!=null&&v!==0&&v!==''&&v!==false)out[k]=typeof v==='string'?v.toLowerCase():v}
 if(!out.border&&!out.radius&&!out.shadow)return {}
 if(!out.border)delete out.color
 return out
}
/** Effects with the frame keys replaced by a preset ('none' removes them); undefined when empty. */
export function applyFrame(effects,id){
 const p=FRAME_PRESETS.find(x=>x.id===id)
 if(!p)return effects
 const base=effects&&typeof effects==='object'&&!Array.isArray(effects)?Object.fromEntries(Object.entries(effects).filter(([k])=>!FRAME_KEYS.includes(k))):{}
 return normalizeEffects({...base,...p.effects})
}
/** The preset id matching the current frame keys, or 'custom'. */
export function frameOf(effects){
 const cur=JSON.stringify(Object.entries(frameOnly(effects)).sort())
 return FRAME_PRESETS.find(p=>JSON.stringify(Object.entries(frameOnly(p.effects)).sort())===cur)?.id||'custom'
}

// ---- Automatic white-edge trim ---------------------------------------------------------------
// Native Rust (`trim_picture`) finds the bounds; this JS copy is the fallback for older builds
// and non-native sources. The result becomes the crop, so it is undoable and kept in the recipe.
// 自動裁白邊：原生 Rust 計算邊界，此為舊版或非原生格式的後備；結果寫入裁切，可復原。
export const TRIM_TOLERANCE=12
export const TRIM_MAX_TOLERANCE=64
const isBackground=(p,i,tol)=>p[i+3]<=8||(p[i]>=255-tol&&p[i+1]>=255-tol&&p[i+2]>=255-tol)
/**
 * Content bounds inside white or transparent margins of 4-byte pixels (RGBA or BGRA).
 * Returns {x,y,width,height,imageWidth,imageHeight}, or null when every pixel is background.
 */
export function trimBounds(pixels,width,height,{tolerance=TRIM_TOLERANCE}={}){
 const w=width|0,h=height|0,tol=clamp(Math.round(Number(tolerance)||0),0,TRIM_MAX_TOLERANCE)
 if(!(w>0&&h>0)||!pixels||pixels.length<w*h*4)return null
 const row=y=>{for(let x=0;x<w;x++)if(!isBackground(pixels,(y*w+x)*4,tol))return true;return false}
 let top=0;while(top<h&&!row(top))top++
 if(top===h)return null
 let bottom=h-1;while(bottom>top&&!row(bottom))bottom--
 const col=x=>{for(let y=top;y<=bottom;y++)if(!isBackground(pixels,(y*w+x)*4,tol))return true;return false}
 let left=0;while(left<w&&!col(left))left++
 let right=w-1;while(right>left&&!col(right))right--
 return {x:left,y:top,width:right-left+1,height:bottom-top+1,imageWidth:w,imageHeight:h}
}
/** Inverse of cropToSource: a rectangle in unrotated source fractions → display (rotated) crop. */
export function cropFromSource(s,turn){
 switch(((turn%4)+4)%4){
  case 1:return {x:1-s.y-s.h,y:s.x,w:s.h,h:s.w}
  case 2:return {x:1-s.x-s.w,y:1-s.y-s.h,w:s.w,h:s.h}
  case 3:return {x:s.y,y:1-s.x-s.w,w:s.h,h:s.w}
  default:return {x:s.x,y:s.y,w:s.w,h:s.h}
 }
}
/**
 * Crop for trim bounds ({x,y,width,height,imageWidth,imageHeight} in source pixels) at a quarter
 * turn; null when there is nothing to trim or the content is too small to keep.
 */
export function trimCrop(b,angle=0){
 const W=Number(b?.imageWidth),H=Number(b?.imageHeight)
 if(!(W>0&&H>0&&b.width>0&&b.height>0))return null
 if(b.x<=0&&b.y<=0&&b.width>=W&&b.height>=H)return null
 const s={x:b.x/W,y:b.y/H,w:b.width/W,h:b.height/H}
 if(s.w<.02||s.h<.02)return null
 const c=cropFromSource(s,angle)
 return normalizeCrop({x:r4(c.x),y:r4(c.y),w:r4(c.w),h:r4(c.h)})
}
