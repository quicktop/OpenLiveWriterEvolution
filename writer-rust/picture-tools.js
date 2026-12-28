// Pure helpers shared by Picture.jsx and PictureBatch.jsx. No DOM or Tauri imports so Node tests can load them.
// 圖片處理共用純函式：不依賴 DOM／Tauri，可直接以 node --test 測試。

export const LIMITS=Object.freeze({fileBytes:5*1024*1024,outputChars:16*1024*1024,maxSide:8192,maxPixels:16000000,batch:30,originals:100,logoChars:1024*1024,annotations:200,textChars:200,penPoints:400,collage:12,collageGap:200})
export const FORMATS=Object.freeze(['png','jpeg','webp','avif','auto'])
/** Nine anchor positions: top/middle/bottom × left/center/right. 'c' is the center. */
export const POSITIONS=Object.freeze(['tl','tc','tr','ml','c','mr','bl','bc','br'])
export const POSITION_LABELS=Object.freeze({tl:['左上','Top left'],tc:['上方置中','Top center'],tr:['右上','Top right'],ml:['左側置中','Middle left'],c:['中央','Center'],mr:['右側置中','Middle right'],bl:['左下','Bottom left'],bc:['下方置中','Bottom center'],br:['右下','Bottom right']})
const ACCEPT=/^image\/(png|jpeg|gif|webp)$/
/** Formats the Rust decoder accepts directly; anything else (GIF, AVIF…) is first redrawn to PNG. */
const NATIVE_SOURCE=/^data:image\/(png|jpeg|webp);base64,/i

export const BUILTIN_PRESETS=Object.freeze([
 {id:'web1200',name:['網頁 1200 JPEG','Web 1200 JPEG'],width:1200,format:'jpeg',quality:85},
 {id:'web800',name:['網頁 800 WebP','Web 800 WebP'],width:800,format:'webp',quality:80},
 {id:'avif1200',name:['網頁 1200 AVIF','Web 1200 AVIF'],width:1200,format:'avif',quality:60},
 {id:'png',name:['原尺寸 PNG','Full size PNG'],width:8192,format:'png',quality:100}
].map(Object.freeze))

const MARK_DEFAULT=Object.freeze({mark:'',pos:'br',color:'#ffffff',opacity:75,font:5,logo:false,logoPos:'br',logoScale:20,logoOpacity:80})

const int=(v,min,max,fallback)=>{const n=Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.round(n))):fallback}
const num=(v,min,max,fallback)=>{const n=Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):fallback}
const color=(v,fallback)=>/^#[0-9a-f]{6}$/i.test(v||'')?v.toLowerCase():fallback

/** Normalize a preset/template object; unknown keys (never an original or the logo bitmap) are dropped. */
export function normalizePreset(p={}){
 const name=typeof p.name==='string'?p.name.trim().slice(0,60):Array.isArray(p.name)?p.name.map(s=>String(s).slice(0,60)):''
 return {
  id:typeof p.id==='string'&&p.id?p.id.slice(0,80):'',
  name,
  width:int(p.width,1,LIMITS.maxSide,1200),
  format:FORMATS.includes(p.format)?p.format:'jpeg',
  quality:int(p.quality,1,100,85),
  targetKB:int(p.targetKB,0,Math.floor(LIMITS.outputChars*3/4/1024),0),
  mark:typeof p.mark==='string'?p.mark.slice(0,200):MARK_DEFAULT.mark,
  pos:POSITIONS.includes(p.pos)?p.pos:MARK_DEFAULT.pos,
  color:color(p.color,MARK_DEFAULT.color),
  opacity:int(p.opacity,5,100,MARK_DEFAULT.opacity),
  font:int(p.font,1,20,MARK_DEFAULT.font),
  logo:p.logo===true,
  logoPos:POSITIONS.includes(p.logoPos)?p.logoPos:MARK_DEFAULT.logoPos,
  logoScale:int(p.logoScale,2,60,MARK_DEFAULT.logoScale),
  logoOpacity:int(p.logoOpacity,5,100,MARK_DEFAULT.logoOpacity),
  // Dragged positions (centre point as fractions); present only when set, so older presets,
  // recipes and their signatures stay byte-identical. 拖曳後的位置，只在設定時才存在。
  ...(normalizeAt(p.markAt)?{markAt:normalizeAt(p.markAt)}:{}),
  ...(normalizeAt(p.logoAt)?{logoAt:normalizeAt(p.logoAt)}:{})
 }
}
/** A dragged watermark/logo centre {x,y} in 0..1, or null for "use the anchor position". */
export function normalizeAt(v){
 if(!v||typeof v!=='object')return null
 const x=Number(v.x),y=Number(v.y)
 if(!Number.isFinite(x)||!Number.isFinite(y))return null
 return {x:Math.round(Math.min(1,Math.max(0,x))*1e4)/1e4,y:Math.round(Math.min(1,Math.max(0,y))*1e4)/1e4}
}

export const PRESET_KEY='olw.picture.presets'
/** User presets (watermark templates) in localStorage-like storage. */
export function loadPresets(storage){
 try{const list=JSON.parse(storage?.getItem(PRESET_KEY)||'[]');return Array.isArray(list)?list.slice(0,50).map(normalizePreset).filter(p=>p.id&&p.name):[]}catch{return []}
}
export function savePreset(storage,preset){
 const p=normalizePreset({...preset,id:preset.id||'user-'+Date.now().toString(36)})
 if(!p.name)throw new Error('name')
 const list=loadPresets(storage).filter(x=>x.id!==p.id&&x.name!==p.name)
 list.unshift(p)
 storage.setItem(PRESET_KEY,JSON.stringify(list.slice(0,50)))
 return p
}
export function deletePreset(storage,id){
 storage.setItem(PRESET_KEY,JSON.stringify(loadPresets(storage).filter(p=>p.id!==id)))
}
export const presetName=(p,t)=>Array.isArray(p.name)?t(p.name[0],p.name[1]):p.name
/** Built-in and user presets, built-ins first. */
export const allPresets=storage=>[...BUILTIN_PRESETS,...loadPresets(storage)]
/** Apply only the keys a preset actually defines (built-ins never override the watermark). */
export function applyPreset(value,preset){
 const n=normalizePreset(preset)
 const out={...value,...Object.fromEntries(Object.keys(n).filter(k=>k in preset&&k!=='id'&&k!=='name').map(k=>[k,n[k]]))}
 // A preset that sets an anchor without a dragged position puts the mark back on that anchor.
 if('pos' in preset&&!n.markAt)delete out.markAt
 if('logoPos' in preset&&!n.logoAt)delete out.logoAt
 return out
}

// ---- Logo (image watermark) ---------------------------------------------------------------
// The logo bitmap is stored once, locally, apart from presets; presets only say whether to use it.
// 標誌圖只在本機存一份，範本只記錄是否使用、位置、大小與不透明度。
export const LOGO_KEY='olw.picture.logo'
export const validLogo=src=>typeof src==='string'&&src.length<=LIMITS.logoChars&&/^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(src)
export function loadLogo(storage){try{const v=storage?.getItem(LOGO_KEY)||'';return validLogo(v)?v:''}catch{return ''}}
export function saveLogo(storage,src){
 if(!src){storage.removeItem?storage.removeItem(LOGO_KEY):storage.setItem(LOGO_KEY,'');return ''}
 if(!validLogo(src))throw new Error('logo')
 storage.setItem(LOGO_KEY,src);return src
}

// ---- Geometry -----------------------------------------------------------------------------

/** Output size: width is the requested max output width, never upscaled. */
export function outputSize(srcW,srcH,want){
 if(!(srcW>0&&srcH>0))return null
 let w=Math.min(int(want,1,LIMITS.maxSide,srcW),srcW)
 let h=Math.max(1,Math.round(w*srcH/srcW))
 if(h>LIMITS.maxSide){h=LIMITS.maxSide;w=Math.max(1,Math.floor(h*srcW/srcH))}
 if(w*h>LIMITS.maxPixels){const k=Math.sqrt(LIMITS.maxPixels/(w*h));w=Math.max(1,Math.floor(w*k));h=Math.max(1,Math.floor(h*k))}
 return {width:w,height:h}
}

export const FULL_CROP=Object.freeze({x:0,y:0,w:1,h:1})
const MIN_CROP=.02
/** Free crop rectangle as fractions of the rotated picture. A number is the legacy centered "percent kept". */
export function normalizeCrop(c){
 if(typeof c==='number'||typeof c==='string'){const k=int(c,20,100,100)/100;return {x:(1-k)/2,y:(1-k)/2,w:k,h:k}}
 if(!c||typeof c!=='object')return {...FULL_CROP}
 const w=num(c.w,MIN_CROP,1,1),h=num(c.h,MIN_CROP,1,1)
 return {x:num(c.x,0,1-w,0),y:num(c.y,0,1-h,0),w,h}
}
export const isFullCrop=c=>{const r=normalizeCrop(c);return r.x<1e-4&&r.y<1e-4&&r.w>1-1e-4&&r.h>1-1e-4}
/** Map a crop given in rotated (display) space back to fractions of the unrotated source. */
export function cropToSource(c,turn){
 const r=normalizeCrop(c)
 switch(((turn%4)+4)%4){
  case 1:return {x:r.y,y:1-r.x-r.w,w:r.h,h:r.w}
  case 2:return {x:1-r.x-r.w,y:1-r.y-r.h,w:r.w,h:r.h}
  case 3:return {x:1-r.y-r.h,y:r.x,w:r.h,h:r.w}
  default:return r
 }
}
/** Source rectangle for a crop (free rectangle or legacy percent) and quarter-turn rotation. */
export function sourceRect(imgW,imgH,crop=100,angle=0){
 const turn=((angle%4)+4)%4
 const s=cropToSource(crop,turn)
 const sw=Math.max(1,Math.round(imgW*s.w)),sh=Math.max(1,Math.round(imgH*s.h))
 const sx=Math.min(imgW-sw,Math.max(0,Math.round(imgW*s.x))),sy=Math.min(imgH-sh,Math.max(0,Math.round(imgH*s.y)))
 return {sx,sy,sw,sh,width:turn%2?sh:sw,height:turn%2?sw:sh,turn}
}
export const needsCanvas=(crop,angle)=>!isFullCrop(crop)||((angle%4)+4)%4!==0
/** True when the source must be redrawn before it is handed to process_picture. */
export const needsRedraw=(src,crop,angle,mosaic=[])=>needsCanvas(crop,angle)||mosaic.length>0||!NATIVE_SOURCE.test(src||'')

export const RATIOS=Object.freeze({free:0,'1:1':1,'4:3':4/3,'3:2':3/2,'16:9':16/9})
/**
 * Normalized rectangle from a drag between two points. `ratio` (width/height in pixels) and
 * `aspect` (picture width/height) constrain free crop; the anchor corner stays fixed.
 */
export function rectFromDrag(x1,y1,x2,y2,ratio=0,aspect=1){
 const cx=v=>num(v,0,1,0)
 x1=cx(x1);y1=cx(y1);x2=cx(x2);y2=cx(y2)
 let w=Math.abs(x2-x1),h=Math.abs(y2-y1)
 if(ratio>0&&aspect>0){
  const k=ratio/aspect // width fraction per height fraction
  if(w/k>h)h=w/k;else w=h*k
  const maxW=x2>=x1?1-x1:x1,maxH=y2>=y1?1-y1:y1
  if(w>maxW){w=maxW;h=w/k}
  if(h>maxH){h=maxH;w=h*k}
 }
 if(!(ratio>0&&aspect>0))return {x:Math.min(x1,x2),y:Math.min(y1,y2),w,h}
 return {x:x2>=x1?x1:x1-w,y:y2>=y1?y1:y1-h,w,h}
}

/** Mirror a normalized rectangle (used to move mosaic regions from output space to pre-flip space). */
export const mirrorRect=(r,flipX,flipY)=>({x:flipX?1-r.x-r.w:r.x,y:flipY?1-r.y-r.h:r.y,w:r.w,h:r.h})

/** Split an anchor position into horizontal (l|c|r) and vertical (t|m|b) parts. */
export function anchorOf(pos){
 if(!POSITIONS.includes(pos))pos='br'
 if(pos==='c')return {h:'c',v:'m'}
 const v=pos[0]==='m'?'m':pos[0],h=pos[1]
 return {h,v}
}
/** Place a box of bw×bh inside w×h at an anchor with padding. */
export function placeBox(w,h,bw,bh,pos,pad){
 const a=anchorOf(pos)
 return {x:a.h==='l'?pad:a.h==='r'?w-pad-bw:(w-bw)/2,y:a.v==='t'?pad:a.v==='b'?h-pad-bh:(h-bh)/2,width:bw,height:bh}
}

/** Watermark text placement in a w×h box (shared by preview and mask, so they match). */
export function markLayout(w,h,{pos='br',font=5,markAt=null}={}){
 const min=Math.min(w,h)
 const pad=Math.max(1,Math.round(min*.04)),px=Math.max(1,Math.round(min*int(font,1,20,5)/100))
 const at=normalizeAt(markAt)
 if(at)return {pad,px,maxWidth:Math.max(1,w-2*pad),align:'center',baseline:'middle',
  x:Math.min(w-pad,Math.max(pad,at.x*w)),y:Math.min(h-pad-px/2,Math.max(pad+px/2,at.y*h)),at:true}
 const a=anchorOf(pos)
 return {pad,px,maxWidth:Math.max(1,w-2*pad),
  align:a.h==='c'?'center':a.h==='r'?'right':'left',baseline:a.v==='m'?'middle':a.v==='b'?'bottom':'top',
  x:a.h==='c'?w/2:a.h==='r'?w-pad:pad,y:a.v==='m'?h/2:a.v==='b'?h-pad:pad}
}
/**
 * Bounds of the watermark text in pixels {x,y,width,height} (for hit testing and dragging).
 * `measureText(text,px)` returns a text width; a CJK-aware estimate is used without one.
 */
export function markBox(w,h,s,measureText){
 if(!s?.mark||!(w>0&&h>0))return null
 const l=markLayout(w,h,s)
 const tw=Math.min(l.maxWidth,measureText?measureText(s.mark,l.px):measure(null,s.mark,l.px)),th=l.px*1.2
 let x=l.align==='center'?l.x-tw/2:l.align==='right'?l.x-tw:l.x
 const y=l.baseline==='middle'?l.y-th/2:l.baseline==='bottom'?l.y-th:l.y
 if(l.at)x=Math.min(w-l.pad-tw,Math.max(l.pad,x))
 return {x,y,width:tw,height:th}
}
/** Draw the watermark on any 2D context (canvas or OffscreenCanvas). */
export function drawMark(ctx,w,h,s){
 if(!s?.mark)return
 const l=markLayout(w,h,s)
 ctx.save()
 ctx.font='bold '+l.px+'px "Microsoft JhengHei", sans-serif'
 if(l.at){
  // Keep a dragged mark fully inside the picture.
  const b=markBox(w,h,s,(t,px)=>measure(ctx,t,px))
  if(b)l.x=b.x+b.width/2
 }
 ctx.fillStyle=s.color;ctx.globalAlpha=int(s.opacity,5,100,75)/100;ctx.shadowColor='#0009';ctx.shadowBlur=l.px/9
 ctx.textAlign=l.align;ctx.textBaseline=l.baseline
 ctx.fillText(s.mark,l.x,l.y,l.maxWidth)
 ctx.restore()
}
/** Logo rectangle: logoScale is the logo width as a percentage of the output width; never upscaled past 2×. */
export function logoLayout(w,h,logoW,logoH,{logoPos='br',logoScale=20,logoAt=null}={}){
 if(!(logoW>0&&logoH>0&&w>0&&h>0))return null
 const pad=Math.max(1,Math.round(Math.min(w,h)*.04))
 let bw=Math.max(1,Math.round(w*int(logoScale,2,60,20)/100)),bh=Math.max(1,Math.round(bw*logoH/logoW))
 const maxH=Math.max(1,h-2*pad)
 if(bh>maxH){bh=maxH;bw=Math.max(1,Math.round(bh*logoW/logoH))}
 const at=normalizeAt(logoAt)
 if(at){
  if(bw>w){bw=w;bh=Math.max(1,Math.round(bw*logoH/logoW))}
  return {x:Math.round(Math.min(w-bw,Math.max(0,at.x*w-bw/2))),y:Math.round(Math.min(h-bh,Math.max(0,at.y*h-bh/2))),width:bw,height:bh}
 }
 const box=placeBox(w,h,bw,bh,logoPos,pad)
 return {x:Math.round(box.x),y:Math.round(box.y),width:bw,height:bh}
}
/** Draw the logo image (any drawable with width/height) when enabled. */
export function drawLogo(ctx,w,h,logo,s){
 if(!s?.logo||!logo)return
 const r=logoLayout(w,h,logo.width,logo.height,s)
 if(!r)return
 ctx.save();ctx.globalAlpha=int(s.logoOpacity,5,100,80)/100;ctx.imageSmoothingQuality='high'
 ctx.drawImage(logo,r.x,r.y,r.width,r.height)
 ctx.restore()
}
/**
 * Which watermark part is under (x,y) (fractions of a w×h output): 'mark' (drawn on top), 'logo'
 * or ''. `logo` is any {width,height}; `tol` in fractions. 點選位置是否落在文字浮水印或標誌上。
 */
export function watermarkHit(s,logo,x,y,w,h,{tol=.01,measureText}={}){
 const inside=(b,px,py)=>b&&px>=b.x/w-tol&&px<=(b.x+b.width)/w+tol&&py>=b.y/h-tol&&py<=(b.y+b.height)/h+tol
 if(inside(markBox(w,h,s,measureText),x,y))return 'mark'
 if(s?.logo&&logo&&inside(logoLayout(w,h,logo.width,logo.height,s),x,y))return 'logo'
 return ''
}
/** Current centre of the mark or logo as fractions (the start point of a drag). */
export function watermarkCenter(part,s,logo,w,h,measureText){
 const b=part==='logo'?(s?.logo&&logo?logoLayout(w,h,logo.width,logo.height,s):null):markBox(w,h,s,measureText)
 return b?{x:(b.x+b.width/2)/w,y:(b.y+b.height/2)/h}:null
}
/** Settings with the mark or logo moved to start+(dx,dy); start comes from watermarkCenter. */
export function moveWatermark(s,part,start,dx,dy){
 const at=normalizeAt({x:(start?.x??.5)+(Number(dx)||0),y:(start?.y??.5)+(Number(dy)||0)})
 return part==='logo'?{...s,logoAt:at}:part==='mark'?{...s,markAt:at}:s
}
/** Put the mark or logo back on its anchor position. */
export function resetWatermark(s,part){
 const {[part==='logo'?'logoAt':'markAt']:_,...rest}=s||{}
 return rest
}

// ---- Annotations --------------------------------------------------------------------------
// Coordinates are fractions (0..1) of the final output (after crop, rotation and flip), so the
// preview and the full-size mask always agree. Mosaic is baked into the source instead.
// 標註座標皆為輸出圖的比例；箭頭、方框、文字、編號畫在遮罩，馬賽克則先寫入來源圖。
export const ANNOTATION_TYPES=Object.freeze(['arrow','rect','text','number','mosaic','blur','highlight','pen','bubble','magnify','spotlight','numberedArrow','redact'])
/** Layers baked into the source pixels (they need the picture itself) instead of the overlay mask. */
export const BAKED_TYPES=Object.freeze(['mosaic','blur','magnify'])
/** Layers that can be rotated; mosaic and magnifier stay axis-aligned. 可旋轉的圖層。 */
export const ROTATABLE_TYPES=Object.freeze(['arrow','rect','text','highlight','pen','bubble','numberedArrow'])
/** Rotation in whole degrees, wrapped to -179..180; 0 means none. */
export function normalizeRotation(v){
 const n=Math.round(Number(v))
 if(!Number.isFinite(n))return 0
 const r=((n%360)+360)%360
 return r>180?r-360:r
}
/** Normalize whole-picture rotation to tenths of a degree, including the signed endpoints. */
export function normalizeImageRotation(v){
 const n=Math.round(Number(v)*10)
 if(!Number.isFinite(n))return 0
 const r=((n+1800)%3600+3600)%3600-1800
 return r===-1800&&n>0?180:r/10
}
export function normalizeAnnotation(a={}){
 if(!ANNOTATION_TYPES.includes(a?.type))return null
 const p=v=>num(v,0,1,0)
 const out={type:a.type,x1:p(a.x1),y1:p(a.y1),x2:p(a.x2??a.x1),y2:p(a.y2??a.y1),color:color(a.color,a.type==='redact'?'#000000':'#e53935'),size:int(a.size,1,20,4)}
 if(a.id!=null&&a.id!=='')out.id=String(a.id).slice(0,40)
 if(typeof a.group==='string'&&a.group)out.group=a.group.slice(0,40)
 if(a.type==='text'||a.type==='bubble'){out.text=String(a.text??'').slice(0,LIMITS.textChars);if(!out.text.trim())return null}
 if(a.type==='number'||a.type==='numberedArrow')out.n=int(a.n,1,999,1)
 if(a.type==='spotlight')out.opacity=int(a.opacity,10,90,60)
 if(a.type==='pen'){
  const pts=penPoints(a.points)
  if(pts.length<2)return null
  const xs=pts.map(q=>q[0]),ys=pts.map(q=>q[1])
  Object.assign(out,{x1:Math.min(...xs),y1:Math.min(...ys),x2:Math.max(...xs),y2:Math.max(...ys),points:pts})
  if(Math.max(out.x2-out.x1,out.y2-out.y1)<.005)return null
 }
 if(a.type==='bubble'){
  const b=boxOf(out)
  out.tx=p(a.tx??b.x+b.w*.2);out.ty=p(a.ty??Math.min(1,b.y+b.h*1.5))
 }
 if(a.type==='magnify'){
  // Region x1..y2 is enlarged `zoom` times into a round lens centred on (tx,ty). 放大鏡：區域放大到圓形鏡片。
  const b=boxOf(out)
  out.zoom=Math.round(num(a.zoom,1.5,6,2)*10)/10
  out.tx=p(a.tx??Math.min(1,b.x+b.w*1.5+.1));out.ty=p(a.ty??b.y+b.h/2)
 }
 if(ROTATABLE_TYPES.includes(a.type)){const rot=normalizeRotation(a.rot);if(rot)out.rot=rot}
 if(['rect','mosaic','blur','highlight','bubble','magnify','spotlight','redact'].includes(a.type)&&(Math.abs(out.x2-out.x1)<.005||Math.abs(out.y2-out.y1)<.005))return null
 if((a.type==='arrow'||a.type==='numberedArrow')&&Math.hypot(out.x2-out.x1,out.y2-out.y1)<.01)return null
 return out
}
export const nextNumber=list=>Math.min(999,list.reduce((n,a)=>a.type==='number'||a.type==='numberedArrow'?Math.max(n,a.n+1):n,1))
/** Bounding rectangle of a two-point annotation (normalized). */
export const boxOf=a=>({x:Math.min(a.x1,a.x2),y:Math.min(a.y1,a.y2),w:Math.abs(a.x2-a.x1),h:Math.abs(a.y2-a.y1)})
export const mosaicRegions=list=>(list||[]).filter(a=>a?.type==='mosaic').map(boxOf)
/** Stroke width in pixels for an annotation size (percent-ish of the shorter side, at least 1px). */
export const strokeOf=(w,h,size)=>Math.max(1,Math.round(Math.min(w,h)*int(size,1,20,4)/200))
/** Mosaic cell size in pixels for a picture of w×h. */
export const mosaicCell=(w,h,size=4)=>Math.max(2,Math.round(Math.min(w,h)*int(size,1,20,4)/100))

export function blurRegion(ctx,canvas,w,h,region,size,scratch){
 const x=Math.max(0,Math.floor(region.x*w)),y=Math.max(0,Math.floor(region.y*h))
 const width=Math.min(w,Math.ceil((region.x+region.w)*w))-x
 const height=Math.min(h,Math.ceil((region.y+region.h)*h))-y
 if(width<1||height<1)return
 const tile=scratch(width,height)
 const pixels=tile.getContext('2d')
 pixels.filter=`blur(${Math.max(1,Math.min(w,h)*int(size,1,20,4)/400)}px)`
 pixels.drawImage(canvas,-x,-y)
 ctx.clearRect(x,y,width,height)
 ctx.drawImage(tile,x,y)
}

const numberRadius=lw=>Math.max(8,lw*4)
function drawNumber(ctx,x,y,lw,n){
 const r=numberRadius(lw)
 ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill()
 ctx.lineWidth=Math.max(1,r/6);ctx.strokeStyle='#ffffff';ctx.stroke()
 ctx.fillStyle='#ffffff';ctx.font='bold '+Math.round(r*(n>99?.8:n>9?1:1.2))+'px "Segoe UI", sans-serif';ctx.textAlign='center';ctx.textBaseline='middle'
 ctx.fillText(String(n),x,y+r*.05)
}

/** Cover whole pixels before any sampling and again above the exported overlays. */
export function drawRedaction(ctx,w,h,a,{flipX=false,flipY=false}={}){
 const b=mirrorRect(boxOf(a),flipX,flipY)
 // Suppress floating point drift at exact pixel boundaries after mirroring.
 const edge=(v,n)=>Math.round(v*n*1e8)/1e8
 const x=Math.floor(edge(b.x,w)),y=Math.floor(edge(b.y,h))
 ctx.save()
 ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';ctx.filter='none';ctx.fillStyle=color(a.color,'#000000')
 ctx.fillRect(x,y,Math.ceil(edge(b.x+b.w,w))-x,Math.ceil(edge(b.y+b.h,h))-y)
 ctx.restore()
}

/** Draw one non-mosaic annotation on a 2D context of w×h pixels. */
export function drawAnnotation(ctx,w,h,a){
 if(!a||BAKED_TYPES.includes(a.type))return
 if(a.type==='redact'){drawRedaction(ctx,w,h,a);return}
 const lw=strokeOf(w,h,a.size),X=v=>v*w,Y=v=>v*h
 ctx.save()
 if(a.rot){const c=layerCenter(a,w,h);ctx.translate(c.x,c.y);ctx.rotate(a.rot*Math.PI/180);ctx.translate(-c.x,-c.y)}
 ctx.strokeStyle=ctx.fillStyle=a.color;ctx.lineWidth=lw;ctx.lineJoin='round';ctx.lineCap='round'
 if(a.type==='rect'){const b=boxOf(a);ctx.strokeRect(X(b.x),Y(b.y),X(b.w),Y(b.h))}
 else if(a.type==='spotlight'){
  const b=boxOf(a)
  ctx.fillStyle='#000000';ctx.globalAlpha=int(a.opacity,10,90,60)/100
  ctx.beginPath();ctx.rect(0,0,w,h);ctx.rect(X(b.x),Y(b.y),X(b.w),Y(b.h));ctx.fill('evenodd')
 }
 else if(a.type==='highlight'){const b=boxOf(a);ctx.globalAlpha=HIGHLIGHT_ALPHA;ctx.fillRect(X(b.x),Y(b.y),X(b.w),Y(b.h))}
 else if(a.type==='pen'){
  const pts=a.points||[]
  ctx.beginPath();pts.forEach(([x,y],i)=>i?ctx.lineTo(X(x),Y(y)):ctx.moveTo(X(x),Y(y)));ctx.stroke()
 }else if(a.type==='bubble')drawBubble(ctx,w,h,a,lw)
 else if(a.type==='arrow'||a.type==='numberedArrow'){
  const x1=X(a.x1),y1=Y(a.y1),x2=X(a.x2),y2=Y(a.y2),ang=Math.atan2(y2-y1,x2-x1)
  const head=Math.min(Math.max(lw*3.5,8),Math.hypot(x2-x1,y2-y1)*.8)
  const bx=x2-Math.cos(ang)*head*.8,by=y2-Math.sin(ang)*head*.8
  ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(bx,by);ctx.stroke()
  ctx.beginPath();ctx.moveTo(x2,y2)
  ctx.lineTo(x2-Math.cos(ang-Math.PI/7)*head,y2-Math.sin(ang-Math.PI/7)*head)
  ctx.lineTo(x2-Math.cos(ang+Math.PI/7)*head,y2-Math.sin(ang+Math.PI/7)*head)
  ctx.closePath();ctx.fill()
  if(a.type==='numberedArrow')drawNumber(ctx,x1,y1,lw,a.n)
 }else if(a.type==='text'){
  const px=Math.max(8,lw*6)
  ctx.font='bold '+px+'px "Microsoft JhengHei", sans-serif';ctx.textAlign='left';ctx.textBaseline='top'
  ctx.lineWidth=Math.max(1,px/8);ctx.strokeStyle='#ffffff';ctx.strokeText(a.text,X(a.x1),Y(a.y1))
  ctx.fillText(a.text,X(a.x1),Y(a.y1))
 }else if(a.type==='number')drawNumber(ctx,X(a.x1),Y(a.y1),lw,a.n)
 ctx.restore()
}
export function drawAnnotations(ctx,w,h,list){for(const a of list||[])drawAnnotation(ctx,w,h,a)}
/**
 * Pixelate normalized regions in place. `scratch(w,h)` must return a 2D-capable canvas;
 * drawing at reduced size then scaling up without smoothing gives the mosaic cells.
 */
export function pixelate(ctx,canvas,w,h,regions,size,scratch){
 const cell=mosaicCell(w,h,size)
 for(const r of regions||[]){
  const x=Math.max(0,Math.floor(r.x*w)),y=Math.max(0,Math.floor(r.y*h))
  const rw=Math.min(w-x,Math.ceil(r.w*w)),rh=Math.min(h-y,Math.ceil(r.h*h))
  if(rw<1||rh<1)continue
  const sw=Math.max(1,Math.ceil(rw/cell)),sh=Math.max(1,Math.ceil(rh/cell))
  const tmp=scratch(sw,sh),tctx=tmp.getContext('2d')
  tctx.imageSmoothingEnabled=true;tctx.drawImage(canvas,x,y,rw,rh,0,0,sw,sh)
  ctx.save();ctx.imageSmoothingEnabled=false;ctx.drawImage(tmp,0,0,sw,sh,x,y,rw,rh);ctx.restore()
 }
}

// ---- Adjustments and request (#04 contract) ----------------------------------------------
export const ADJUST_DEFAULT=Object.freeze({brightness:0,contrast:0,flipX:false,flipY:false})
export function normalizeAdjust(a={}){
 return {brightness:int(a.brightness,-100,100,0),contrast:int(a.contrast,-100,100,0),flipX:a.flipX===true,flipY:a.flipY===true}
}
export const isNeutral=a=>{const n=normalizeAdjust(a);return !n.brightness&&!n.contrast&&!n.flipX&&!n.flipY}
/** CSS/canvas filter approximating the Rust adjustment (preview and dev fallback only). */
export function cssFilter(a){
 const n=normalizeAdjust(a),f=[]
 if(n.brightness)f.push(`brightness(${(1+n.brightness/100).toFixed(2)})`)
 if(n.contrast)f.push(`contrast(${(1+n.contrast/100).toFixed(2)})`)
 return f.join(' ')||'none'
}

/** Build the process_picture request. Adjustments are sent only when they differ from neutral. Throws Error('invalid'). */
export function buildRequest({src,width,format,quality,mask,brightness,contrast,flipX,flipY,effects}){
 if(typeof src!=='string'||!/^data:image\/(png|jpeg|gif|webp);base64,/.test(src))throw new Error('invalid')
 const r={src,width:int(width,1,LIMITS.maxSide,NaN),format:format!=='auto'&&FORMATS.includes(format)?format:'',quality:int(quality,1,100,NaN)}
 if(!Number.isInteger(r.width)||!r.format||!Number.isInteger(r.quality))throw new Error('invalid')
 if(mask){if(!/^data:image\/png;base64,/.test(mask))throw new Error('invalid');r.mask=mask}
 const a=normalizeAdjust({brightness,contrast,flipX,flipY})
 if(a.brightness)r.brightness=a.brightness
 if(a.contrast)r.contrast=a.contrast
 if(a.flipX)r.flipX=true
 if(a.flipY)r.flipY=true
 const fx=normalizeEffects(effects)
 if(fx)r.effects=fx
 return r
}
/** True when a Tauri command is not registered (older build); real processing errors return false. */
export const isMissingCommand=e=>/command\s+\S+\s+not found|unknown command|not allowed by|plugin\s+\S+\s+not found/i.test(String(e?.message??e))

export function acceptFile(f){
 if(!f||!ACCEPT.test(f.type||''))return 'type'
 if(f.size>LIMITS.fileBytes)return 'size'
 return ''
}
export const altFromName=name=>String(name||'').replace(/\.[a-z0-9]{1,5}$/i,'').replace(/[_-]+/g,' ').trim().slice(0,200)
export const mimeOf=src=>/^data:(image\/[a-z0-9.+-]+)[;,]/i.exec(src||'')?.[1]?.toLowerCase()||''
export const formatOf=src=>({'image/png':'png','image/jpeg':'jpeg','image/webp':'webp','image/avif':'avif'})[mimeOf(src)]||'png'

/**
 * Advice shown in the editor. 'avif-input': the picture is already AVIF, so editing decodes it in
 * WebView and re-encodes (generation loss) — restore the original first if one is kept.
 * 'avif-output': AVIF is slower to encode and best produced once from the original.
 */
export function advice(src,format,hasOriginal){
 const out=[]
 if(mimeOf(src)==='image/avif')out.push(hasOriginal?'avif-restore':'avif-input')
 if(format==='avif')out.push('avif-output')
 return out
}

/** Only these attributes ever reach the editor / published HTML. */
export function publishAttrs(a){
 const out={src:String(a.src)}
 if(a.alt)out.alt=String(a.alt)
 if(a.title)out.title=String(a.title)
 return out
}

// ---- Automatic paste presets --------------------------------------------------------------
// When enabled, images pasted into the editor are processed with the chosen preset (incl. the
// watermark/logo it defines). Disabled by default; failures always fall back to the original.
// 貼上自動套用範本：預設關閉，失敗時一律保留原圖。
export const AUTO_KEY='olw.picture.autopaste'
const normalizeAuto=v=>{
 const n={enabled:v?.enabled===true,preset:typeof v?.preset==='string'&&v.preset?v.preset.slice(0,80):'web1200'}
 const sites=normalizeSites(v?.sites)
 if(Object.keys(sites).length)n.sites=sites
 return n
}
export function loadAutoPaste(storage){
 try{return normalizeAuto(JSON.parse(storage?.getItem(AUTO_KEY)||'{}'))}
 catch{return {enabled:false,preset:'web1200'}}
}
export function saveAutoPaste(storage,v){
 const n=normalizeAuto(v)
 storage.setItem(AUTO_KEY,JSON.stringify(n));return n
}
// Per-site (per account) choices. preset: '' = follow the global setting, 'none' = never process
// pasted images for this site, otherwise a preset id (enables auto paste for that site even when
// the global switch is off). avif:false = this site cannot serve AVIF, so AVIF output becomes WebP.
// 各網站（帳號）設定：preset 空字串沿用全域、'none' 停用、其餘為範本；avif:false 時改輸出 WebP。
export const SITE_LIMIT=100
export const validAccountId=id=>typeof id==='string'&&id.length>0&&id.length<=120
export function normalizeSite(v){
 const n={}
 if(typeof v?.preset==='string'&&v.preset)n.preset=v.preset.slice(0,80)
 if(v?.avif===false)n.avif=false
 return n
}
export function normalizeSites(v){
 if(!v||typeof v!=='object'||Array.isArray(v))return {}
 const out={}
 for(const [k,site] of Object.entries(v).slice(0,SITE_LIMIT)){const n=normalizeSite(site);if(validAccountId(k)&&Object.keys(n).length)out[k]=n}
 return out
}
/** Change one site's choice (an empty result removes the entry); returns the saved settings. */
export function saveSiteAutoPaste(storage,accountId,patch){
 if(!validAccountId(accountId))throw new Error('account')
 const a=loadAutoPaste(storage),sites={...(a.sites||{})}
 const n=normalizeSite({...(sites[accountId]||{}),...patch})
 if(Object.keys(n).length)sites[accountId]=n;else delete sites[accountId]
 return saveAutoPaste(storage,{...a,sites})
}
/** The effective {enabled,preset,avif,site} for an account (site = true when a site choice applies). */
export function siteAutoPaste(storage,accountId){
 const a=loadAutoPaste(storage),site=validAccountId(accountId)?a.sites?.[accountId]:null
 const avif=site?.avif!==false
 if(site?.preset==='none')return {enabled:false,preset:a.preset,avif,site:true}
 if(site?.preset)return {enabled:true,preset:site.preset,avif,site:true}
 return {enabled:a.enabled,preset:a.preset,avif,site:false}
}
/**
 * Output format a site can show: AVIF becomes WebP when the site has no AVIF support; 'auto'
 * stays automatic (the optimizer only picks PNG or WebP). 依網站相容性調整輸出格式。
 */
export const compatibleFormat=(format,{avif=true}={})=>format==='avif'&&avif===false?'webp':format
/** Next format to try when the encoder for `format` is missing; '' = none. AVIF falls back to WebP. */
export const fallbackFormat=format=>format==='avif'?'webp':''
/**
 * Settings for automatic paste (optionally for one account), or null when disabled / the preset is gone.
 * Optional `presetId` (from the image workflow) picks the preset explicitly: 'none' never processes,
 * an unknown id falls back to the site/global choice. Absent = legacy behaviour.
 * 選用 presetId 可明確指定範本（'none' 不處理，找不到時沿用網站／全域設定）。
 */
export function autoPasteSettings(storage,src,accountId,presetId){
 const a=siteAutoPaste(storage,accountId)
 const pick=typeof presetId==='string'?presetId.slice(0,80):''
 if(pick==='none')return null
 const all=allPresets(storage),chosen=pick?all.find(x=>x.id===pick):null
 if(!chosen&&!a.enabled)return null
 const p=chosen||all.find(x=>x.id===a.preset)
 if(!p)return null
 const fmt=formatOf(src)
 const s=applyPreset(normalizePreset({width:8192,format:fmt==='avif'?'png':fmt,quality:90}),p)
 return {...s,format:compatibleFormat(s.format,a)}
}
/** Paste sources worth processing: base64 stills (animated GIF, SVG and remote URLs are left untouched). */
export const autoPastable=src=>typeof src==='string'&&src.length<=LIMITS.outputChars&&/^data:image\/(png|jpeg|webp|avif);base64,/i.test(src)

export async function digest(text){
 const data=new TextEncoder().encode(text)
 const buf=await globalThis.crypto.subtle.digest('SHA-256',data)
 return Array.from(new Uint8Array(buf),b=>b.toString(16).padStart(2,'0')).join('')
}

// ---- Local original store ---------------------------------------------------------------
// Originals are kept outside the document, keyed by the processed data URL (hashed locally).
// Nothing is written into image attributes, so publishing cannot leak them.
// 原圖只存在本機（SQLite 或 WebView IndexedDB），不寫入 HTML 屬性。

export function memoryBackend(){
 const m=new Map()
 return {get:async k=>m.get(k),put:async(k,v)=>{m.set(k,v)},del:async k=>{m.delete(k)},all:async()=>[...m.entries()].map(([key,v])=>({key,...v}))}
}
export function indexedDbBackend(name='olw-picture-originals'){
 const open=()=>new Promise((ok,fail)=>{const r=indexedDB.open(name,1);r.onupgradeneeded=()=>r.result.createObjectStore('o');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error)})
 const run=(mode,fn)=>open().then(db=>new Promise((ok,fail)=>{const tx=db.transaction('o',mode),req=fn(tx.objectStore('o'));tx.oncomplete=()=>{db.close();ok(req?.result)};tx.onerror=tx.onabort=()=>{db.close();fail(tx.error)}}))
 return {
  get:k=>run('readonly',s=>s.get(k)),put:(k,v)=>run('readwrite',s=>s.put(v,k)),del:k=>run('readwrite',s=>s.delete(k)),
  all:()=>open().then(db=>new Promise((ok,fail)=>{const out=[],req=db.transaction('o').objectStore('o').openCursor();req.onsuccess=()=>{const c=req.result;if(c){out.push({key:c.key,...c.value});c.continue()}else{db.close();ok(out)}};req.onerror=()=>{db.close();fail(req.error)}}))
 }
}
export function originalStore(backend,limit=LIMITS.originals){
 return {
  async find(src){if(typeof src!=='string')return null;const r=await backend.get(await digest(src));return r?.original||null},
  async findRecipe(src){
   if(typeof src!=='string')return null
   const record=await backend.get(await digest(src))
   return record?.recipe?.version===1?{source:record.recipeSource||record.original,recipe:record.recipe}:null
  },
  /** Remember `original` for `result`. Re-edits keep the earliest original. */
  async remember(result,original,recipe,earliest){
   if(typeof result!=='string'||typeof original!=='string'||result===original)return
   const key=await digest(result),existing=await backend.get(key)
   if(!recipe&&existing?.recipe)return
   const first=earliest||await this.find(original)||original
   const record={original:first,created:Date.now()}
   if(recipe){
    record.recipe=recipe
    if(original!==first)record.recipeSource=original
   }
   await backend.put(key,record)
   const all=await backend.all()
   if(all.length>limit)for(const r of all.sort((a,b)=>a.created-b.created).slice(0,all.length-limit))await backend.del(r.key)
  },
  async clear(){for(const r of await backend.all())await backend.del(r.key)}
 }
}
/**
 * Permanent originals through the #01 SQLite commands (`keep_original({src,original})`,
 * `get_original({src})`), falling back to `fallback` (IndexedDB) when the commands are missing or
 * have no entry, so originals saved by earlier builds stay reachable.
 * `get_original` resolves `null` only when nothing is stored. Any other failure (busy database,
 * disk, damaged entry) rejects with ORIGINAL_UNAVAILABLE: treating it as "no original" would
 * record the processed picture as the original for good, because the first entry wins.
 * Proven damage has its own codes: ORIGINAL_DAMAGED (this entry) and LIBRARY_DAMAGED (SQLite).
 * Only `{acceptDamaged:true}`, passed after the user confirmed, reads past ORIGINAL_DAMAGED (a
 * copy in `fallback`, else null); the damaged entry itself is never changed or removed.
 * 只有明確查無資料才使用備援；讀取失敗一律中止，避免把加工圖永久記成原圖。
 */
export const ORIGINAL_UNAVAILABLE='original-unavailable'
export const ORIGINAL_DAMAGED='damaged-original',LIBRARY_DAMAGED='damaged-library'
const isDamaged=e=>String(e?.message??e)===ORIGINAL_DAMAGED
const unavailable=cause=>new Error([ORIGINAL_DAMAGED,LIBRARY_DAMAGED].find(c=>c===String(cause?.message??cause))||ORIGINAL_UNAVAILABLE,{cause})
/** The code of a failed original read (one of the three above), or ''. */
export const originalError=e=>[ORIGINAL_UNAVAILABLE,ORIGINAL_DAMAGED,LIBRARY_DAMAGED].find(c=>c===String(e?.message??e))||''
// Rust rejects sources that are not data URLs as `invalid`; those can never have an entry.
const neverStored=(e,src)=>String(e?.message??e)==='invalid'&&!/^data:/i.test(src)
export function hybridOriginals(invoke,fallback){
 let native=typeof invoke==='function'
 const call=async(cmd,args)=>{
  if(!native)return {missing:true}
  try{return {value:await invoke(cmd,args)}}
  catch(e){if(isMissingCommand(e)){native=false;return {missing:true}}throw e}
 }
 /**
  * Earlier original of a newly pasted `src`. When SQLite explicitly has none and only the local
  * fallback is unreadable, `src` counts as an original if `isNew()` proves it or SQLite already
  * records it as the original of `result`. Anything else stays ORIGINAL_UNAVAILABLE.
  * 只有 SQLite 明確查無資料且能證明是新圖時，才略過備援讀取失敗。
  */
 const findPasted=async(store,src,result,isNew)=>{
  let r
  try{r=await call('get_original',{src})}catch(e){throw unavailable(e)}
  if(r.missing||r.value!==null)return store.find(src)
  try{return await fallback.find(src)}
  catch(e){
   let saved
   try{saved=await call('get_original',{src:result})}catch(error){throw unavailable(error)}
   if(saved.value===src||(!saved.missing&&await isNew()===true))return null
   throw unavailable(e)
  }
 }
 return {
  async find(src,{acceptDamaged=false}={}){
   if(typeof src!=='string')return null
   let r
   try{r=await call('get_original',{src})}
   catch(e){if(!neverStored(e,src)&&!(acceptDamaged&&isDamaged(e)))throw unavailable(e);r={missing:true}}
   if(typeof r.value==='string'&&r.value)return r.value
   if(!r.missing&&r.value!=null)throw unavailable(r.value)
   try{return await fallback.find(src)}catch(e){throw unavailable(e)}
  },
  async findRecipe(src){return fallback.findRecipe?fallback.findRecipe(src).catch(()=>null):null},
  /** `isNew` (new pastes only): async check that `original` was never seen by Writer before. */
  async remember(result,original,recipe,{isNew,acceptDamaged=false}={}){
   if(typeof result!=='string'||typeof original!=='string'||result===original)return
   const pasted=typeof isNew==='function'
   const earliest=(pasted?await findPasted(this,original,result,isNew):await this.find(original,{acceptDamaged}))||original
   let recipeError=null
   if(recipe){
    try{await fallback.remember(result,original,recipe,earliest===result?original:earliest)}
    // A new paste can do without its re-edit recipe as long as SQLite keeps the original below.
    catch(e){if(!pasted||earliest===result)throw e;recipeError=e}
   }
   if(earliest===result)return
   const r=await call('keep_original',{src:result,original:earliest})
   if(r.missing&&recipeError)throw recipeError
   if(r.missing&&!recipe)await fallback.remember(result,earliest)
  },
  get native(){return native}
 }
}
let shared=null
/** IndexedDB (or in-memory) originals only; Picture.jsx wraps this with the native SQLite store. */
export function originals(){
 if(!shared)shared=originalStore(typeof indexedDB!=='undefined'?indexedDbBackend():memoryBackend())
 return shared
}

// ---- #05 alpha13: layers, highlighter, freehand, speech bubble ---------------------------
// Every annotation is a layer: it can be selected, moved, edited, reordered or deleted until
// the picture is applied. Highlighter is a translucent box (the mask is alpha-blended by Rust).
// 每個標註都是可選取、移動、編輯、調整順序與刪除的圖層；套用前都可修改。
export const HIGHLIGHT_ALPHA=.38
const round4=v=>Math.round(v*1e4)/1e4
/** Freehand points: [[x,y]…] fractions, clamped, near-duplicates dropped, at most LIMITS.penPoints (evenly thinned). */
export function penPoints(list){
 const out=[]
 for(const q of Array.isArray(list)?list:[]){
  const x=Number(Array.isArray(q)?q[0]:q?.x),y=Number(Array.isArray(q)?q[1]:q?.y)
  if(!Number.isFinite(x)||!Number.isFinite(y))continue
  const pt=[round4(Math.min(1,Math.max(0,x))),round4(Math.min(1,Math.max(0,y)))],last=out[out.length-1]
  if(!last||Math.hypot(pt[0]-last[0],pt[1]-last[1])>=.002)out.push(pt)
 }
 if(out.length<=LIMITS.penPoints)return out
 const k=(out.length-1)/(LIMITS.penPoints-1)
 return Array.from({length:LIMITS.penPoints},(_,i)=>out[Math.round(i*k)])
}
/** Measure helper tolerant of contexts without measureText (tests, OffscreenCanvas stubs). */
const measure=(ctx,s,px)=>{const m=typeof ctx?.measureText==='function'?ctx.measureText(s):null;return typeof m?.width==='number'?m.width:[...s].reduce((n,c)=>n+(c.charCodeAt(0)>0x2e80?px:px*.55),0)}
/** Wrap text into lines no wider than maxWidth; spaces separate Latin words, CJK breaks per character. */
export function wrapLines(text,maxWidth,width){
 const lines=[]
 for(const para of String(text??'').split(/\r?\n/)){
  const tokens=para.match(/\s+|[A-Za-z0-9_'’.,!?;:()\-]+|./gu)||['']
  let line=''
  const push=()=>{lines.push(line.trimEnd());line=''}
  for(const tok of tokens){
   if(width(line+tok)<=maxWidth||!line.trim()){
    if(width(tok)>maxWidth&&!/^\s+$/.test(tok)){for(const ch of tok){if(line&&width(line+ch)>maxWidth)push();line+=ch}}
    else line+=tok
   }else{push();line=/^\s+$/.test(tok)?'':tok}
  }
  push()
 }
 return lines.slice(0,20)
}
/** Speech bubble: rounded white box with a colored border, a tail to (tx,ty) and wrapped text. */
export function drawBubble(ctx,w,h,a,lw=strokeOf(w,h,a.size)){
 const b=boxOf(a),x=b.x*w,y=b.y*h,bw=b.w*w,bh=b.h*h,r=Math.min(bw,bh)*.18
 const tx=a.tx*w,ty=a.ty*h,cx=x+bw/2,cy=y+bh/2
 // Tail base sits on the box edge closest to the tail tip.
 const horiz=Math.abs(tx-cx)/bw>Math.abs(ty-cy)/bh
 const base=Math.max(6,Math.min(bw,bh)*.22)
 const ex=horiz?(tx<cx?x:x+bw):Math.min(x+bw-r-base/2,Math.max(x+r+base/2,tx))
 const ey=horiz?Math.min(y+bh-r-base/2,Math.max(y+r+base/2,ty)):(ty<cy?y:y+bh)
 ctx.lineWidth=Math.max(1,lw*.6)
 ctx.beginPath()
 if(typeof ctx.roundRect==='function')ctx.roundRect(x,y,bw,bh,r);else ctx.rect(x,y,bw,bh)
 ctx.fillStyle='#ffffff';ctx.fill();ctx.strokeStyle=a.color;ctx.stroke()
 const inside=tx>=x&&tx<=x+bw&&ty>=y&&ty<=y+bh
 if(!inside){
  ctx.beginPath()
  if(horiz){ctx.moveTo(ex,ey-base/2);ctx.lineTo(tx,ty);ctx.lineTo(ex,ey+base/2)}
  else{ctx.moveTo(ex-base/2,ey);ctx.lineTo(tx,ty);ctx.lineTo(ex+base/2,ey)}
  ctx.fillStyle='#ffffff';ctx.fill();ctx.stroke()
  // Cover the border segment between the tail and the box.
  ctx.beginPath()
  if(horiz){ctx.moveTo(ex,ey-base/2+ctx.lineWidth);ctx.lineTo(ex,ey+base/2-ctx.lineWidth)}
  else{ctx.moveTo(ex-base/2+ctx.lineWidth,ey);ctx.lineTo(ex+base/2-ctx.lineWidth,ey)}
  ctx.strokeStyle='#ffffff';ctx.lineWidth=ctx.lineWidth*1.6;ctx.stroke()
 }
 const pad=Math.max(2,Math.min(bw,bh)*.1),px=Math.max(10,lw*3)
 ctx.font='bold '+px+'px "Microsoft JhengHei", sans-serif';ctx.fillStyle=a.color;ctx.textAlign='center';ctx.textBaseline='top'
 const lines=wrapLines(a.text,Math.max(1,bw-2*pad),s=>measure(ctx,s,px)),lh=px*1.25
 const top=cy-lines.length*lh/2
 lines.forEach((l,i)=>{if(top+i*lh+px<=y+bh+px*.3)ctx.fillText(l,cx,top+i*lh,Math.max(1,bw-2*pad))})
}

let layerSeq=0
export const newLayerId=()=>'L'+Date.now().toString(36)+'-'+(++layerSeq)
/** Give every layer a stable id (needed for selection) without changing anything else. */
export const withIds=list=>(list||[]).map(a=>a&&a.id?a:{...a,id:newLayerId()})
/**
 * Approximate bounds of a layer in fractions of a w×h output, for hit testing and the selection
 * outline. Text and numbers are point annotations, so their size depends on the pixel stroke.
 */
export function layerBox(a,w=1000,h=1000){
 if(!a)return null
 if(a.type==='magnify'){
  const L=magnifierLayout(a,w,h),b=boxOf(a),lx=(L.x-L.r)/w,ly=(L.y-L.r)/h,x=Math.min(b.x,lx),y=Math.min(b.y,ly)
  return {x,y,w:Math.max(b.x+b.w,(L.x+L.r)/w)-x,h:Math.max(b.y+b.h,(L.y+L.r)/h)-y}
 }
 if(a.type==='number'||a.type==='numberedArrow'){
  const r=numberRadius(strokeOf(w,h,a.size)),rx=r/w,ry=r/h
  const x=Math.min(a.x1-rx,a.type==='number'?a.x1:a.x2),y=Math.min(a.y1-ry,a.type==='number'?a.y1:a.y2)
  return {x,y,w:Math.max(a.x1+rx,a.type==='number'?a.x1:a.x2)-x,h:Math.max(a.y1+ry,a.type==='number'?a.y1:a.y2)-y}
 }
 if(a.type==='text'){const px=Math.max(8,strokeOf(w,h,a.size)*6);return {x:a.x1,y:a.y1,w:Math.min(1,measure(null,a.text,px)/w),h:px*1.2/h}}
 const b=boxOf(a)
 if(a.type==='bubble'){const x=Math.min(b.x,a.tx),y=Math.min(b.y,a.ty);return {x,y,w:Math.max(b.x+b.w,a.tx)-x,h:Math.max(b.y+b.h,a.ty)-y}}
 return b
}
/** Centre of a layer's unrotated bounds in pixels (the rotation pivot). */
export function layerCenter(a,w=1000,h=1000){const b=layerBox({...a,rot:0},w,h);return {x:(b.x+b.w/2)*w,y:(b.y+b.h/2)*h}}
/** Rotate a fraction point by `deg` around a pixel pivot in a w×h picture (aspect-correct). */
export function rotatePoint(x,y,deg,c,w=1000,h=1000){
 if(!deg)return [x,y]
 const t=deg*Math.PI/180,dx=x*w-c.x,dy=y*h-c.y,cos=Math.cos(t),sin=Math.sin(t)
 return [(c.x+dx*cos-dy*sin)/w,(c.y+dx*sin+dy*cos)/h]
}
/** Axis-aligned bounds of a layer as drawn, rotation included (fractions). 含旋轉的外框。 */
export function rotatedBox(a,w=1000,h=1000){
 const b=layerBox(a,w,h)
 if(!b||!a.rot)return b
 const c=layerCenter(a,w,h),pts=[[b.x,b.y],[b.x+b.w,b.y],[b.x,b.y+b.h],[b.x+b.w,b.y+b.h]].map(([x,y])=>rotatePoint(x,y,a.rot,c,w,h))
 const xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]),x=Math.min(...xs),y=Math.min(...ys)
 return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y}
}
/**
 * Magnifier geometry in pixels: the square source area around the region ({sx,sy,side}), the lens
 * centre/radius kept inside the picture ({x,y,r}) and the region rectangle. 放大鏡幾何（像素）。
 */
export function magnifierLayout(a,w,h){
 const b=boxOf(a),min=Math.min(w,h)
 const zoom=num(a.zoom,1.5,6,2)
 const regionSide=Math.max(1,Math.min(min,Math.max(b.w*w,b.h*h)))
 const r=Math.min(min/2,Math.max(2,regionSide*zoom/2))
 const side=Math.min(regionSide,2*r/zoom)
 const sx=Math.min(w-side,Math.max(0,(b.x+b.w/2)*w-side/2)),sy=Math.min(h-side,Math.max(0,(b.y+b.h/2)*h-side/2))
 return {sx,sy,side,r,x:Math.min(w-r,Math.max(r,a.tx*w)),y:Math.min(h-r,Math.max(r,a.ty*h)),region:{x:b.x*w,y:b.y*h,w:b.w*w,h:b.h*h}}
}
const segDist=(px,py,x1,y1,x2,y2)=>{const dx=x2-x1,dy=y2-y1,l=dx*dx+dy*dy,k=l?Math.max(0,Math.min(1,((px-x1)*dx+(py-y1)*dy)/l)):0;return Math.hypot(px-x1-k*dx,py-y1-k*dy)}
/**
 * Topmost layer under (x,y). Returns {id,index,part} where part is 'tail' for a bubble's tail tip,
 * otherwise 'body'; null when nothing is hit. `tol` is in fractions.
 */
export function hitTest(list,px,py,{w=1000,h=1000,tol=.012}={}){
 for(let i=(list?.length||0)-1;i>=0;i--){
  const a=list[i];if(!a)continue
  // Test rotated layers in their own (unrotated) frame. 旋轉圖層以其未旋轉座標判斷。
  const [x,y]=a.rot?rotatePoint(px,py,-a.rot,layerCenter(a,w,h),w,h):[px,py]
  if(a.type==='magnify'){
   const L=magnifierLayout(a,w,h),b=boxOf(a)
   // The (smaller) region wins where the lens overlaps it. 鏡片與區域重疊時優先選取區域。
   if(x>=b.x-tol&&x<=b.x+b.w+tol&&y>=b.y-tol&&y<=b.y+b.h+tol)return {id:a.id,index:i,part:'body'}
   if(Math.hypot(x*w-L.x,y*h-L.y)<=L.r+tol*Math.min(w,h))return {id:a.id,index:i,part:'tail'}
   continue
  }
  if(a.type==='bubble'&&Math.hypot(x-a.tx,y-a.ty)<=tol*1.5)return {id:a.id,index:i,part:'tail'}
  if(a.type==='arrow'||a.type==='numberedArrow'){
   const lw=strokeOf(w,h,a.size),slop=tol*Math.min(w,h)
   const badge=a.type==='numberedArrow'&&Math.hypot((x-a.x1)*w,(y-a.y1)*h)<=numberRadius(lw)+slop
   if(badge||segDist(x*w,y*h,a.x1*w,a.y1*h,a.x2*w,a.y2*h)<=slop+lw)return {id:a.id,index:i,part:'body'}
   continue
  }
  if(a.type==='pen'){const p=a.points||[];for(let k=1;k<p.length;k++)if(segDist(x,y,p[k-1][0],p[k-1][1],p[k][0],p[k][1])<=tol+strokeOf(w,h,a.size)/Math.min(w,h))return {id:a.id,index:i,part:'body'};continue}
  const b=layerBox(a,w,h)
  if(a.type==='rect'){
   // An outline: hit near any edge only, so boxes drawn around content do not steal clicks inside.
   const t=tol+strokeOf(w,h,a.size)/Math.min(w,h),inX=x>=b.x-t&&x<=b.x+b.w+t,inY=y>=b.y-t&&y<=b.y+b.h+t
   if(inX&&inY&&(Math.abs(x-b.x)<=t||Math.abs(x-b.x-b.w)<=t||Math.abs(y-b.y)<=t||Math.abs(y-b.y-b.h)<=t))return {id:a.id,index:i,part:'body'}
   continue
  }
  if(x>=b.x-tol&&x<=b.x+b.w+tol&&y>=b.y-tol&&y<=b.y+b.h+tol)return {id:a.id,index:i,part:'body'}
 }
 return null
}
/** Move a whole layer (or a bubble's tail) by dx,dy fractions, keeping it inside the picture. */
export function moveLayer(a,dx,dy,part='body'){
 if(!a)return a
 if(part==='tail'&&(a.type==='bubble'||a.type==='magnify'))return {...a,tx:round4(Math.min(1,Math.max(0,a.tx+dx))),ty:round4(Math.min(1,Math.max(0,a.ty+dy)))}
 const xs=[a.x1,a.x2],ys=[a.y1,a.y2]
 if(a.type==='bubble'||a.type==='magnify'){xs.push(a.tx);ys.push(a.ty)}
 dx=Math.min(1-Math.max(...xs),Math.max(-Math.min(...xs),Number(dx)||0))
 dy=Math.min(1-Math.max(...ys),Math.max(-Math.min(...ys),Number(dy)||0))
 const m={...a,x1:round4(a.x1+dx),y1:round4(a.y1+dy),x2:round4(a.x2+dx),y2:round4(a.y2+dy)}
 if(a.type==='bubble'||a.type==='magnify'){m.tx=round4(a.tx+dx);m.ty=round4(a.ty+dy)}
 if(a.type==='pen')m.points=a.points.map(([x,y])=>[round4(x+dx),round4(y+dy)])
 return m
}
/** Apply an edit (color, size, text, n…) to one layer; invalid edits leave the list unchanged. */
export function updateLayer(list,id,patch){
 return (list||[]).map(a=>{if(a.id!==id)return a;const n=normalizeAnnotation({...a,...patch,type:a.type,id:a.id});return n||a})
}
export const removeLayer=(list,id)=>(list||[]).filter(a=>a.id!==id)
// Pixel-sampling layers sit below overlays. Opaque redactions cover the entire stack.
export const layerStage=a=>a?.type==='redact'?2:BAKED_TYPES.includes(a?.type)?0:1
export const paintOrder=list=>[...(list||[])].sort((a,b)=>layerStage(a)-layerStage(b))
/** Move a layer up (dir>0, towards the front) or down in the stack; 'front'/'back' jump to the end. */
export function reorderLayer(list,id,dir){
 const a=list?.find(a=>a.id===id)
 if(!a)return [...(list||[])]
 const peers=list.filter(b=>layerStage(b)===layerStage(a)),i=peers.indexOf(a)
 peers.splice(i,1)
 const j=dir==='front'?peers.length:dir==='back'?0:Math.min(peers.length,Math.max(0,i+(dir>0?1:-1)))
 peers.splice(j,0,a)
 let at=0
 return list.map(b=>layerStage(b)===layerStage(a)?peers[at++]:b)
}
export const LAYER_NAMES=Object.freeze({arrow:['箭頭','Arrow'],rect:['方框','Rectangle'],text:['文字','Text'],number:['編號','Number'],mosaic:['馬賽克','Mosaic'],blur:['區域模糊','Region blur'],highlight:['螢光筆','Highlighter'],pen:['手繪','Freehand'],bubble:['對話框','Speech bubble'],magnify:['放大鏡','Magnifier'],spotlight:['聚光','Spotlight'],numberedArrow:['編號箭頭','Numbered arrow'],redact:['實色遮蔽','Opaque redaction']})
export function layerLabel(a,t){
 const base=t(...(LAYER_NAMES[a?.type]||['圖層','Layer']))
 if(a?.type==='number'||a?.type==='numberedArrow')return base+' '+a.n
 if(a?.type==='text'||a?.type==='bubble')return base+'：'+String(a.text).slice(0,24)
 return base
}

// ---- Output size comparison ----------------------------------------------------------------
/** Decoded byte size of a base64 data URL (0 for anything else). */
export function dataUrlBytes(src){
 const m=/^data:[^,]*;base64,([A-Za-z0-9+/=]*)$/.exec(typeof src==='string'?src:'')
 if(!m)return 0
 const b=m[1],pad=b.endsWith('==')?2:b.endsWith('=')?1:0
 return Math.max(0,Math.floor(b.length*3/4)-pad)
}
export function formatBytes(n){
 n=Math.max(0,Number(n)||0)
 return n<1024?n+' B':n<1024*1024?(n/1024).toFixed(n<10240?1:0)+' KB':(n/1048576).toFixed(n<10485760?2:1)+' MB'
}
/** {before,after,saved,percent}: percent is the size change (negative = smaller). */
export function sizeComparison(before,after){
 const a=dataUrlBytes(before),b=dataUrlBytes(after)
 return {before:a,after:b,saved:a-b,percent:a?Math.round((b-a)/a*1000)/10:0}
}

// ---- #06 effects pass-through -----------------------------------------------------------------
// #06 owns the native effects and their validation. Here an optional `effects` object is only
// trimmed to the known keys and forwarded; when every effect is off nothing is sent, so earlier
// output stays byte-identical. 效果由 #06 原生實作；此處僅轉送已知欄位，全部關閉時不送出。
export const EFFECT_KEYS=Object.freeze(['blur','sharpen','saturation','border','radius','shadow','color'])
const off=v=>v==null||v===false||v===0||v===''||(typeof v==='number'&&!Number.isFinite(v))
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v)
export function normalizeEffects(e){
 if(!plain(e))return undefined
 const out={}
 for(const k of EFFECT_KEYS){
  const v=e[k]
  if(off(v))continue
  if(typeof v==='number'||typeof v==='boolean'||typeof v==='string')out[k]=typeof v==='string'?v.slice(0,40):v
  else if(plain(v)){const c=JSON.parse(JSON.stringify(v));if(Object.keys(c).length&&c.enabled!==false)out[k]=c}
 }
 // A color alone does nothing; only send it with an effect that uses it.
 const keys=Object.keys(out).filter(k=>k!=='color')
 return keys.length?out:undefined
}

// ---- Collage / stitching ------------------------------------------------------------------
// 拼圖／長圖：水平、垂直或格狀排列，絕不放大，超出上限時等比縮小。
export const COLLAGE_LAYOUTS=Object.freeze(['horizontal','vertical','grid'])
export function normalizeCollage(c={}){
 return {layout:COLLAGE_LAYOUTS.includes(c?.layout)?c.layout:'vertical',gap:int(c?.gap,0,LIMITS.collageGap,8),
  background:color(c?.background,'#ffffff'),columns:int(c?.columns,0,6,0)}
}
/**
 * Layout for images of the given sizes. Images are scaled to the smallest common height
 * (horizontal) or width (vertical, grid cells) and never upscaled; the whole collage is then
 * shrunk to fit maxWidth, LIMITS.maxSide and LIMITS.maxPixels. Grid tiles are contained in cells.
 */
export function collageLayout(sizes,opts={},maxWidth=LIMITS.maxSide){
 const list=(sizes||[]).filter(s=>s?.width>0&&s?.height>0).slice(0,LIMITS.collage)
 if(list.length<1)return null
 const o=normalizeCollage(opts),g=o.gap,n=list.length
 let W,H,tiles
 if(o.layout==='horizontal'){
  const ht=Math.min(...list.map(s=>s.height));let x=0
  tiles=list.map((s,i)=>{const w=Math.max(1,Math.round(s.width*ht/s.height)),t={index:i,x,y:0,width:w,height:ht};x+=w+g;return t})
  W=x-g;H=ht
 }else if(o.layout==='vertical'){
  const wd=Math.min(...list.map(s=>s.width));let y=0
  tiles=list.map((s,i)=>{const h=Math.max(1,Math.round(s.height*wd/s.width)),t={index:i,x:0,y,width:wd,height:h};y+=h+g;return t})
  W=wd;H=y-g
 }else{
  const cols=Math.min(n,o.columns||Math.ceil(Math.sqrt(n))),rows=Math.ceil(n/cols)
  const cw=Math.min(...list.map(s=>s.width)),aspect=list.reduce((k,s)=>k+s.height/s.width,0)/n,ch=Math.max(1,Math.round(cw*aspect))
  tiles=list.map((s,i)=>{
   const k=Math.min(cw/s.width,ch/s.height),w=Math.max(1,Math.round(s.width*k)),h=Math.max(1,Math.round(s.height*k))
   const cx=(i%cols)*(cw+g),cy=Math.floor(i/cols)*(ch+g)
   return {index:i,x:cx+Math.floor((cw-w)/2),y:cy+Math.floor((ch-h)/2),width:w,height:h}
  })
  W=cols*cw+(cols-1)*g;H=rows*ch+(rows-1)*g
 }
 let k=Math.min(1,int(maxWidth,1,LIMITS.maxSide,LIMITS.maxSide)/W,LIMITS.maxSide/H,Math.sqrt(LIMITS.maxPixels/(W*H)))
 if(k<1)tiles=tiles.map(t=>({index:t.index,x:Math.floor(t.x*k),y:Math.floor(t.y*k),width:Math.max(1,Math.floor(t.width*k)),height:Math.max(1,Math.floor(t.height*k))}))
 return {width:Math.max(1,Math.floor(W*k)),height:Math.max(1,Math.floor(H*k)),tiles,scale:k,...o}
}
/** Paint a collage layout with drawable images (same order as the sizes given to collageLayout). */
export function drawCollage(ctx,layout,images){
 if(!layout)return
 ctx.save();ctx.fillStyle=layout.background;ctx.fillRect(0,0,layout.width,layout.height);ctx.imageSmoothingQuality='high'
 for(const t of layout.tiles){const img=images[t.index];if(img)ctx.drawImage(img,t.x,t.y,t.width,t.height)}
 ctx.restore()
}

// ---- Bulk watermark ---------------------------------------------------------------------------
/** Settings that only add the watermark/logo: same width (up to the limit) and source format. */
export function watermarkOnly(s,src,width){
 const fmt=formatOf(src)
 const {targetKB,...settings}=s||{}
 return {...settings,width:int(width,1,LIMITS.maxSide,LIMITS.maxSide),format:fmt==='avif'?'png':fmt,quality:Math.max(int(settings.quality,1,100,90),90)}
}
export const hasWatermark=(s,logo)=>!!(s?.mark||(s?.logo&&logo))

/** Serializable editor state, stored locally alongside the source needed to replay it. */
export function pictureRecipe(s,{crop,angle,rotation,...edits}={},logoSrc=''){
 const {id,name,...settings}=normalizePreset(s)
 const annotations=withIds((edits.annotations||[]).slice(0,LIMITS.annotations).map(normalizeAnnotation).filter(Boolean))
 const degrees=normalizeImageRotation(rotation)
 return {version:1,settings,crop:normalizeCrop(crop),angle:int(angle,0,3,0),...(degrees?{rotation:degrees}:{}),adjust:normalizeAdjust(edits),
  annotations,effects:normalizeEffects(edits.effects),logoSrc:settings.logo&&validLogo(logoSrc)?logoSrc:''}
}
