import {DialogClose} from './DialogClose.jsx'
import React,{useEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {LIMITS,FORMATS,POSITIONS,POSITION_LABELS,RATIOS,FULL_CROP,BUILTIN_PRESETS,normalizePreset,loadPresets,savePreset,deletePreset,presetName,allPresets,applyPreset,
 loadLogo,saveLogo,validLogo,outputSize,sourceRect,needsRedraw,isFullCrop,rectFromDrag,mirrorRect,drawMark,drawLogo,drawRedaction,normalizeImageRotation,paintOrder,
 normalizeAnnotation,nextNumber,drawAnnotations,normalizeAdjust,isNeutral,cssFilter,buildRequest,isMissingCommand,
 publishAttrs,originals,hybridOriginals,formatOf,advice,loadAutoPaste,saveAutoPaste,autoPasteSettings,autoPastable,boxOf,
 newLayerId,hitTest,moveLayer,layerBox,ORIGINAL_UNAVAILABLE,ORIGINAL_DAMAGED,LIBRARY_DAMAGED,originalError,normalizeEffects,pictureRecipe,dataUrlBytes,formatBytes,
 watermarkHit,watermarkCenter,moveWatermark,resetWatermark,fallbackFormat,saveSiteAutoPaste,siteAutoPaste,validAccountId} from './picture-tools.js'
import {createHistory,recordHistory,undoHistory,redoHistory,canUndo,canRedo,historyShortcut,editsText} from './picture-history.js'
import {autoImageFormat,encodeWithinTarget,MAX_TARGET_KB,normalizeOptimization} from './image-optimizer.js'
import {BAKED_TYPES,blurRegion,layerCenter} from './picture-tools.js'
import {canExportImage,exportLocalImage,seoImageStem} from './image-export.js'
import {clipboardOptions} from './preferences.js'
import {isAttachment} from './parts.js'
import {bakeLayers,bakedLayers,snapTargets,snapMove,drawGuides,duplicateLayer,FRAME_PRESETS,applyFrame,frameOf,
 TRIM_TOLERANCE,trimBounds,trimCrop,pictureRect,layerSelection,selectionBounds,moveLayers} from './picture-transform.js'
import {PictureLayers} from './PictureLayers.jsx'
import {PictureCompare} from './PictureCompare.jsx'
import './PictureBatch.css'

export {formatOf}

export function Modal({children,close,locked=false,hasClose=false}){
 const ref=useRef()
 useEffect(()=>{const d=ref.current;d.showModal();return ()=>d.close()},[])
 return <dialog ref={ref} onCancel={e=>{e.preventDefault();if(!locked)close()}}>{!hasClose&&<DialogClose close={close} locked={locked}/>}{children}</dialog>
}

// ---- Rendering helpers (browser only) ----------------------------------------------------
export function loadImage(src){
 return new Promise((ok,fail)=>{const img=new Image();img.onload=()=>ok(img);img.onerror=()=>fail(new Error('decode'));img.src=src})
}
function canvasOf(w,h){const c=document.createElement('canvas');c.width=Math.max(1,w);c.height=Math.max(1,h);return c}
function drawRect(ctx,img,r,w,h){
 ctx.save();ctx.translate(w/2,h/2)
 // Scale rotation with the output canvas, including its integer rounding.
 if(r.radians)ctx.scale(w/r.width,h/r.height)
 ctx.rotate(r.turn*Math.PI/2+(r.radians||0))
 const baseW=r.radians?r.baseW:w,baseH=r.radians?r.baseH:h
 const dw=r.turn%2?baseH:baseW,dh=r.turn%2?baseW:baseH
 ctx.imageSmoothingQuality='high'
 ctx.drawImage(img,r.sx,r.sy,r.sw,r.sh,-dw/2,-dh/2,dw,dh)
 ctx.restore()
}
function paintRedactions(ctx,w,h,annotations,flips){
 for(const layer of annotations)if(layer?.type==='redact')drawRedaction(ctx,w,h,layer,flips)
}
function flattenWhite(ctx,w,h){
 ctx.save();ctx.globalCompositeOperation='destination-over';ctx.fillStyle='#ffffff';ctx.fillRect(0,0,w,h);ctx.restore()
}
function tonePreview(ctx,source,w,h,adj){
 const copy=canvasOf(w,h)
 copy.getContext('2d').drawImage(source,0,0)
 ctx.clearRect(0,0,w,h)
 ctx.save();ctx.filter=cssFilter(adj);ctx.drawImage(copy,0,0);ctx.restore()
}
/** Draw the cropped/rotated picture with flips and the brightness/contrast preview filter. */
function paintBase(ctx,img,r,w,h,adj){
 const a=normalizeAdjust(adj)
 ctx.save();ctx.filter=cssFilter(a)
 if(a.flipX||a.flipY){ctx.translate(a.flipX?w:0,a.flipY?h:0);ctx.scale(a.flipX?-1:1,a.flipY?-1:1)}
 drawRect(ctx,img,r,w,h)
 ctx.restore()
}
function bakePictureLayers(ctx,canvas,w,h,list,flipX=false,flipY=false){
 const opts={flipX,flipY,scratch:canvasOf}
 for(const layer of list){
  if(layer.type==='blur')blurRegion(ctx,canvas,w,h,mirrorRect(boxOf(layer),flipX,flipY),layer.size,canvasOf)
  else bakeLayers(ctx,canvas,w,h,[layer],opts)
 }
}
/**
 * Crop/rotate at native resolution (bounded by LIMITS) and bake mosaic regions; returns the source
 * data URL for process_picture. Mosaic regions are given in output space, so they are mirrored
 * here because the Rust side flips after this step.
 */
export function prepareSource(img,src,crop,angle,{rotation=0,annotations=[],flipX=false,flipY=false}={}){
 const r=pictureRect(img.width,img.height,crop,angle,rotation)
 const mosaic=bakedLayers(annotations)
 const redactions=(annotations||[]).filter(a=>a?.type==='redact')
 if(!r.radians&&!redactions.length&&!needsRedraw(src,crop,angle,mosaic))return {src,width:r.width,height:r.height}
 const size=outputSize(r.width,r.height,r.width)
 const c=canvasOf(size.width,size.height),ctx=c.getContext('2d')
 drawRect(ctx,img,r,size.width,size.height)
 paintRedactions(ctx,size.width,size.height,redactions,{flipX,flipY})
 bakePictureLayers(ctx,c,size.width,size.height,mosaic,flipX,flipY)
 return {src:c.toDataURL('image/png'),width:size.width,height:size.height}
}

export function drawWatermarks(ctx,w,h,s,logo,output){
 const width=output?.width??w,height=output?.height??h
 if(!s?.mark&&!(s?.logo&&logo))return
 ctx.save()
 if(w!==width||h!==height)ctx.scale(w/width,h/height)
 drawLogo(ctx,width,height,logo,s);drawMark(ctx,width,height,s)
 ctx.restore()
}

function paintOverlays(ctx,w,h,s,logo,annotations,output){
 drawWatermarks(ctx,w,h,s,logo,output)
 drawAnnotations(ctx,w,h,annotations.filter(a=>a?.type!=='redact'))
 paintRedactions(ctx,w,h,annotations)
}
/** Full output size transparent PNG with watermark text, logo and annotations (the #04 mask). */
export function renderMask(w,h,s,{annotations=[],logo=null}={}){
 const marks=(annotations||[]).filter(a=>a&&!BAKED_TYPES.includes(a.type))
 if(!s?.mark&&!(s?.logo&&logo)&&!marks.length)return undefined
 const c=canvasOf(w,h),ctx=c.getContext('2d')
 paintOverlays(ctx,w,h,s,logo,marks)
 return c.toDataURL('image/png')
}
/** Run the whole pipeline: crop/rotate/mosaic → process_picture(resize, adjust, flip, encode, mask). */
/**
 * Options besides the settings: `fallback` (true = when this build cannot encode AVIF, retry
 * as WebP instead of failing) and `onFallback(format)` (told which format was used instead).
 * The source is never modified, so the original can always be kept. 無 AVIF 編碼器時可改用 WebP。
 */
export async function processPicture(img,src,{fallback=false,onFallback,...opts}){
 opts.signal?.throwIfAborted()
 try{return await processOnce(img,src,opts)}
 catch(e){
  opts.signal?.throwIfAborted()
  const next=fallback&&fallbackFormat(opts.format)
  if(!next||!/avif/i.test(String(e?.message||e)))throw e
  const out=await processOnce(img,src,{...opts,format:next})
  onFallback?.(next)
  return out
 }
}
async function processOnce(img,src,{crop=100,angle=0,rotation=0,annotations=[],logo=null,brightness=0,contrast=0,flipX=false,flipY=false,effects,...s}){
 const adj=normalizeAdjust({brightness,contrast,flipX,flipY})
 const prepared=prepareSource(img,src,crop,angle,{rotation,annotations,flipX:adj.flipX,flipY:adj.flipY})
 const size=outputSize(prepared.width,prepared.height,s.width)
 if(!size)throw new Error('invalid')
 const options=normalizeOptimization(s)
 const format=s.format==='auto'?(normalizeImageRotation(rotation)%90?'png':autoImageFormat(img,sourceRect(img.width,img.height,crop,angle))):s.format
 const out=await encodeWithinTarget(async(width,quality)=>{
  const dimensions=outputSize(prepared.width,prepared.height,width)
  const mask=renderMask(dimensions.width,dimensions.height,s,{annotations,logo})
  return encodePicture(img,src,prepared,dimensions,{format,quality,mask,adj,effects,signal:s.signal})
 },{...options,format,width:size.width,signal:s.signal})
 if(out.length>LIMITS.outputChars)throw new Error('output')
 return out
}

async function encodePicture(img,src,prepared,size,{format,quality,mask,adj,effects,signal}){
 // `effects` (#06) is forwarded to Rust unchanged apart from dropping unknown/off keys.
 const request=buildRequest({src:prepared.src,width:size.width,format,quality,mask,...adj,effects})
 let out
 try{out=await invoke('process_picture',{request})}
 catch(e){
  signal?.throwIfAborted()
  if(!isMissingCommand(e))throw e
  // Development fallback when the Rust command is not registered yet. No AVIF encoder in canvas.
  if(format==='avif')throw new Error('avif-unavailable')
  if(request.effects)throw new Error('effects-unavailable')
  const base=prepared.src===src?img:await loadImage(prepared.src)
  signal?.throwIfAborted()
  const c=canvasOf(size.width,size.height),ctx=c.getContext('2d')
  paintBase(ctx,base,{sx:0,sy:0,sw:base.width,sh:base.height,turn:0},size.width,size.height,adj)
  if(format==='jpeg')flattenWhite(ctx,size.width,size.height)
  if(mask)ctx.drawImage(await loadImage(mask),0,0)
  signal?.throwIfAborted()
  out=c.toDataURL('image/'+format,quality/100)
 }
 if(typeof out!=='string'||!out.startsWith('data:image/'))throw new Error('output')
 return out
}
/** Copy an image data URL to the clipboard as PNG (the only image type WebView2 writes). */
export async function copyImage(src){
 const img=await loadImage(src),c=canvasOf(img.width,img.height)
 c.getContext('2d').drawImage(img,0,0)
 const blob=await new Promise((ok,fail)=>c.toBlob(b=>b?ok(b):fail(new Error('encode')),'image/png'))
 await navigator.clipboard.write([new ClipboardItem({'image/png':blob})])
}
/** Read clipboard images via the async API; Ctrl+V paste events are handled separately. */
export async function readClipboardImages(){
 const files=[]
 for(const item of await navigator.clipboard.read()){
  const type=item.types.find(x=>/^image\/(png|jpeg|gif|webp)$/.test(x))
  if(type){const b=await item.getType(type);files.push(new File([b],'clipboard.'+type.split('/')[1],{type}))}
 }
 return files
}
export const readFile=f=>new Promise((ok,fail)=>{const r=new FileReader();r.onload=()=>ok(r.result);r.onerror=()=>fail(r.error);r.readAsDataURL(f)})

// ---- Originals: SQLite through #01 commands, IndexedDB fallback --------------------------
let hybrid=null
export function originalStore(){
 if(!hybrid)hybrid=hybridOriginals(invoke,originals())
 return hybrid
}

/** The account the editor is writing for (read-only; set by the parent UI). */
const currentAccount=()=>{try{const v=localStorage.getItem('writerAccount');return validAccountId(v)?v:''}catch{return ''}}
/**
 * Automatic paste: process a pasted data URL with the user's auto-paste preset, chosen per site.
 * autoPaste(src,accountId[,output]) — accountId picks the site's preset (see AutoPasteSettings);
 * the legacy autoPaste(src,output) form uses the current writer account. `output` overrides
 * format/quality/width. AVIF output falls back to WebP when the site or this build lacks AVIF.
 * Resolves to the processed data URL, or to `src` unchanged when disabled or on any failure; the
 * original is kept locally for restore. `isNew` is the new-paste check of hybridOriginals.remember. 貼上時依網站自動套用範本；停用或失敗時回傳原圖並保留原圖。
 */
export async function autoPaste(src,account,output={},isNew){
 if(account&&typeof account==='object'){output=account;account=output.accountId}
 try{
  if(!autoPastable(src))return src
  const id=validAccountId(account)?account:currentAccount()
  // output.presetId (image workflow #4) picks the preset explicitly; it and exportName are not
  // render options. Absent = the per-site / global choice as before. 指定範本，不屬於輸出參數。
  const presetId=typeof output?.presetId==='string'&&output.presetId?output.presetId:undefined
  const s=autoPasteSettings(localStorage,src,id,presetId)
  if(!s)return src
  const img=await loadImage(src)
  const logoSrc=s.logo?loadLogo(localStorage):''
  const logo=logoSrc?await loadImage(logoSrc).catch(()=>null):null
  const {accountId:_,presetId:_p,exportName:_e,...extra}=output||{}
  const settings={...s,...extra}
  if(settings.format==='avif'&&!siteAutoPaste(localStorage,id).avif)settings.format='webp'
  let used=settings.format
  const out=await processPicture(img,src,{...settings,crop:100,angle:0,logo,fallback:true,onFallback:f=>{used=f}})
  settings.format=used
  if(out!==src)await originalStore().remember(out,src,pictureRecipe(settings,{},logoSrc),{isNew})
  return out
 }catch{return src}
}

/** Logo bitmap stored once in localStorage; `{src,img,set(src)}`. */
export function useLogo(){
 const [src,setSrc]=useState(()=>loadLogo(localStorage)),[img,setImg]=useState(null)
 useEffect(()=>{let live=true;if(src)loadImage(src).then(i=>live&&setImg({src,image:i}),()=>{if(live)setImg(null)});return ()=>{live=false}},[src])
 return {src,img:src&&img?.src===src?img.image:null,set:v=>setSrc(saveLogo(localStorage,v)),restore:setSrc}
}

const positionSelect=(t,value,change,moved=false)=>moved?<select value="moved" onChange={e=>change(e.target.value)}><option value="moved">{t('自訂（已拖曳）','Custom (dragged)')}</option>{POSITIONS.map(k=><option key={k} value={k}>{t(...POSITION_LABELS[k])}</option>)}</select>:<select value={value} onChange={e=>change(e.target.value)}>{POSITIONS.map(k=><option key={k} value={k}>{t(...POSITION_LABELS[k])}</option>)}</select>

// ---- Shared settings panel ---------------------------------------------------------------
export function Settings({t,value,set,allowMaxLabel,logo,allowTarget=true,markInput}){
 const [presets,setPresets]=useState(()=>loadPresets(localStorage)), [name,setName]=useState(''), [logoErr,setLogoErr]=useState('')
 const v=value, put=patch=>set({...v,...patch})
 const all=[...BUILTIN_PRESETS,...presets]
 const file=useRef(null)
 const slider=(label,key,min,max,unit='%')=><label>{label} {v[key]}{unit}<input type="range" min={min} max={max} value={v[key]} onChange={e=>put({[key]:+e.target.value})}/></label>
 async function chooseLogo(f){
  setLogoErr('')
  try{if(!f||!/^image\/(png|jpeg|webp)$/.test(f.type))throw 0;const src=await readFile(f);if(!validLogo(src))throw 0;logo.set(src);put({logo:true})}
  catch{setLogoErr(t('標誌須為 750 KB 以下的 PNG、JPEG 或 WebP。','Logo must be PNG, JPEG or WebP up to 750 KB.'))}
 }
 return <div className="fields">
  <label>{t('範本','Preset')}<div className="row"><select value="" onChange={e=>{const p=all.find(x=>x.id===e.target.value);if(p)set(applyPreset(v,p))}}>
   <option value="">{t('套用範本…','Apply preset…')}</option>{all.map(p=><option key={p.id} value={p.id}>{presetName(p,t)}</option>)}</select>
   {presets.length>0&&<select value="" title={t('刪除範本','Delete preset')} onChange={e=>{if(e.target.value){deletePreset(localStorage,e.target.value);setPresets(loadPresets(localStorage))}}}><option value="">{t('刪除…','Delete…')}</option>{presets.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}</div></label>
  <label>{t('另存為範本（含浮水印與標誌設定）','Save as preset (incl. watermark & logo)')}<div className="row"><input value={name} maxLength={60} placeholder={t('範本名稱','Preset name')} onChange={e=>setName(e.target.value)}/><button disabled={!name.trim()} onClick={()=>{savePreset(localStorage,{...v,name});setPresets(loadPresets(localStorage));setName('')}}>{t('儲存','Save')}</button></div></label>
  <label>{allowMaxLabel||t('最大輸出寬度','Max output width')} (px)<input type="number" min="1" max={LIMITS.maxSide} value={v.width} onChange={e=>put({width:e.target.value})}/></label>
  <label>{t('格式','Format')}<select value={v.format} onChange={e=>put({format:e.target.value})}>{FORMATS.map(f=><option key={f} value={f}>{f==='auto'?t('自動選擇','Automatic'):f.toUpperCase()}</option>)}</select></label>
  {v.format!=='png'&&slider(t('品質','Quality'),'quality',1,100,'')}
  {allowTarget&&<label>{t('目標大小（KB，0 為關閉）','Target size (KB, 0 = off)')}<input type="number" min="0" max={MAX_TARGET_KB} value={v.targetKB??0} onChange={e=>put({targetKB:+e.target.value})}/></label>}
  <label>{t('浮水印文字','Watermark text')}<input ref={markInput} placeholder="©" maxLength={200} value={v.mark} onChange={e=>put({mark:e.target.value})}/></label>
  <label>{t('位置與顏色','Position and color')}<div className="row">{positionSelect(t,v.pos,pos=>set({...resetWatermark(v,'mark'),pos}),!!v.markAt)}<input type="color" value={v.color} onChange={e=>put({color:e.target.value})}/></div></label>
  {slider(t('不透明度','Opacity'),'opacity',5,100)}{slider(t('字體大小','Font size'),'font',1,20)}
  {logo&&<>
   <label className="pic-logo">{t('標誌圖片','Logo image')}<div className="row">
    {logo.src?<img src={logo.src} alt=""/>:<small>{t('尚未選擇','None')}</small>}
    <button onClick={()=>file.current.click()}>{logo.src?t('更換…','Change…'):t('選擇…','Choose…')}</button>
    {logo.src&&<button onClick={()=>{logo.set('');put({logo:false})}}>{t('移除','Remove')}</button>}
    <input ref={file} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{chooseLogo(e.target.files[0]);e.target.value=''}}/></div>
    {logoErr&&<small className="batch-error">{logoErr}</small>}</label>
   <label>{t('標誌位置','Logo position')}<div className="row"><input type="checkbox" className="inline" aria-label={t('使用標誌','Use logo')} disabled={!logo.src} checked={!!v.logo&&!!logo.src} onChange={e=>put({logo:e.target.checked})}/>{positionSelect(t,v.logoPos,logoPos=>set({...resetWatermark(v,'logo'),logoPos}),!!v.logoAt)}</div></label>
   {v.logo&&logo.src&&<>{slider(t('標誌寬度','Logo width'),'logoScale',2,60)}{slider(t('標誌不透明度','Logo opacity'),'logoOpacity',5,100)}</>}
  </>}
 </div>
}
export const defaultSettings=(src,width=1200)=>normalizePreset({width,format:formatOf(src),quality:90})

/**
 * Settings for automatic processing of pasted images (stored locally, off by default).
 * Optional `accounts` ([{id,name}]) adds a per-site row: follow the global preset, never process,
 * or a site-specific preset (e.g. that site's watermark), plus whether the site can show AVIF.
 * `accountId` alone shows just that site. 選用 accounts 可為每個網站指定浮水印範本與 AVIF 相容性。
 */
export function AutoPasteSettings({t,accounts,accountId}){
 const [a,setA]=useState(()=>loadAutoPaste(localStorage))
 const all=allPresets(localStorage),put=patch=>setA(saveAutoPaste(localStorage,{...a,...patch}))
 const putSite=(id,patch)=>setA(saveSiteAutoPaste(localStorage,id,patch))
 const missing=a.enabled&&!all.some(p=>p.id===a.preset)
 const sites=(Array.isArray(accounts)?accounts:validAccountId(accountId)?[{id:accountId}]:[])
  .filter(x=>validAccountId(x?.id)).slice(0,50)
 return <div className="auto-paste">
  <label className="check"><input type="checkbox" checked={a.enabled} onChange={e=>put({enabled:e.target.checked})}/>{t('貼上圖片時自動套用範本','Automatically apply a preset to pasted images')}</label>
  <select aria-label={t('貼上範本','Paste preset')} value={a.preset} disabled={!a.enabled} onChange={e=>put({preset:e.target.value})}>
   {all.map(p=><option key={p.id} value={p.id}>{presetName(p,t)}</option>)}
   {missing&&<option value={a.preset}>{t('（範本已刪除）','(preset deleted)')}</option>}</select>
  <small>{missing?t('範本已不存在，貼上時將保留原圖。','The preset no longer exists; pasted images stay unchanged.'):t('原圖會保留在本機以便還原；動畫 GIF 不受影響。','Originals are kept on this PC for restore; animated GIFs are left as is.')}</small>
  {sites.length>0&&<fieldset className="auto-paste-sites"><legend>{t('各網站的浮水印範本','Watermark preset per site')}</legend>
   {sites.map(site=>{
    const own=a.sites?.[site.id]||{},name=String(site.name||site.id).slice(0,80)
    const gone=own.preset&&own.preset!=='none'&&!all.some(p=>p.id===own.preset)
    return <div key={site.id} className="auto-paste-site">
     <span title={site.id}>{name}</span>
     <select aria-label={t(`${name} 的貼上範本`,`Paste preset for ${name}`)} value={own.preset||''} onChange={e=>putSite(site.id,{preset:e.target.value})}>
      <option value="">{t('沿用上方設定','Same as above')}</option>
      <option value="none">{t('不自動處理','Do not process')}</option>
      {all.map(p=><option key={p.id} value={p.id}>{presetName(p,t)}</option>)}
      {gone&&<option value={own.preset}>{t('（範本已刪除）','(preset deleted)')}</option>}</select>
     <label className="check"><input type="checkbox" checked={own.avif!==false} onChange={e=>putSite(site.id,{avif:e.target.checked?undefined:false})}/>{t('網站可顯示 AVIF','Site can show AVIF')}</label>
    </div>})}
   <small>{t('網站不支援 AVIF 時自動改存 WebP；此版本無法編碼 AVIF 時也會改用 WebP。','When a site cannot show AVIF, WebP is saved instead; WebP is also used when this build cannot encode AVIF.')}</small>
  </fieldset>}
 </div>
}

const TOOLS=[['select','⇱','選取／移動','Select / move'],['crop','✂','裁切','Crop'],['arrow','↗','箭頭','Arrow'],['rect','▭','方框','Rectangle'],['highlight','🖍','螢光筆','Highlighter'],['pen','✎','手繪','Freehand'],
 ['text','T','文字','Text'],['bubble','💬','對話框','Speech bubble'],['number','①','編號','Number'],['numberedArrow','①↗','編號箭頭','Numbered arrow'],['mosaic','▦','馬賽克','Mosaic'],['blur','◌','區域模糊','Region blur'],['redact','■','實色遮蔽','Opaque redaction'],['spotlight','◉','聚光','Spotlight'],['magnify','🔍','放大鏡','Magnifier']]
// Only slider/typing changes merge into one undo step; each layer edit stays its own step.
const SLIDER_KEYS=['s','adj','effects','rotation']
const DRAG_TOOLS=new Set(['arrow','rect','highlight','pen','bubble','mosaic','blur','magnify','spotlight','numberedArrow','redact'])
/** Trim bounds computed in the WebView (older builds or sources Rust cannot decode). */
function trimImage(img){
 const size=outputSize(img.width,img.height,img.width)
 const c=canvasOf(size.width,size.height),ctx=c.getContext('2d',{willReadFrequently:true})
 ctx.drawImage(img,0,0,size.width,size.height)
 return trimBounds(ctx.getImageData(0,0,size.width,size.height).data,size.width,size.height,{tolerance:TRIM_TOLERANCE})
}
const TOOL_COLOR={highlight:'#ffeb3b',redact:'#000000'}
const ADVICE={
 'avif-input':['這張圖已是 AVIF，再次編輯會重新壓縮並損失畫質；建議從原始檔重新插入。','This picture is already AVIF; editing re-compresses it and loses quality. Re-insert it from the original file if possible.'],
 'avif-restore':['這張圖已是 AVIF；建議先「還原原圖」再編輯，以免重複壓縮。','This picture is already AVIF; use “Restore original” before editing to avoid compressing twice.'],
 'avif-output':['AVIF 檔案小但編碼較慢；之後要再修改時，請先還原原圖再輸出。','AVIF is small but slow to encode; to change it later, restore the original first and export again.']
}

const ORIGINAL_ERRORS={
 [ORIGINAL_DAMAGED]:['保留的原圖資料已損壞，重試無法修復。文章未變更。可以目前的圖片繼續編輯，或取消後從原始檔重新插入圖片。','The retained original is damaged and retrying will not fix it. The article was not changed. Continue with the current picture, or cancel and insert the picture again from its source file.'],
 [LIBRARY_DAMAGED]:['文章資料庫已損壞，無法讀取原圖，重試無法修復。文章未變更。請取消後開啟「備份與還原」檢查資料完整性，並從正常的備份還原。','The article database is damaged, so the original cannot be read and retrying will not fix it. The article was not changed. Cancel, then open “Backups and restore” to check your data and restore from a good backup.']
}

// ---- Single picture editor ----------------------------------------------------------------
// Props unchanged ({t,target,close,apply}); optional `Effects` is #06's PictureEffects component
// ({t,value,onChange}) — its value is sent as request.effects.
// 選用 Effects 屬性：由上層傳入 #06 的 PictureEffects，值會原樣轉送為 request.effects。
const samePicture=(a,b)=>['src','reference','original','pos','action'].every(k=>a[k]===b[k])
/**
 * Every picture gets its own editor instance, so a new target never shows or applies the settings,
 * layers or late load result of the previous one. 切換圖片時重新建立編輯器，不沿用前一張的狀態。
 */
export function Picture(props){
 const [current,setCurrent]=useState({target:props.target,id:0})
 // Compared by content: a parent re-render with an equal target must keep the user's edits.
 if(!samePicture(current.target,props.target))setCurrent({target:props.target,id:current.id+1})
 return <PictureEditor key={current.id} {...props}/>
}
function PictureEditor({t,target,close,apply,Effects=null}){
 const [image,setImage]=useState(null),[angle,rotate]=useState(0),[crop,setCrop]=useState(FULL_CROP),[ratio,setRatio]=useState('free')
 const [rotation,setRotation]=useState(0)
 const [s,setS]=useState(()=>defaultSettings(target.src)),[adj,setAdj]=useState(()=>normalizeAdjust()),[effects,setEffects]=useState(undefined)
 const [marks,setMarks]=useState([]),[tool,setTool]=useState(target.action==='crop'?'crop':''),[ink,setInk]=useState('#e53935'),[pen,setPen]=useState(4),[label,setLabel]=useState('')
 const [drag,setDrag]=useState(null),[selection,setSelection]=useState([])
 const [alt,describe]=useState(target.alt||''),[err,error]=useState(''),[busy,setBusy]=useState(false),[note,setNote]=useState('')
 const [keep,setKeep]=useState(true),[original,setOriginal]=useState(null)
 const [source,setSource]=useState(target.src),[savedRecipe,setSavedRecipe]=useState(null)
 const [showOriginal,setShowOriginal]=useState(false),[preview,setPreview]=useState(null)
 // Set only after the user confirmed going on without the damaged original of this picture.
 // 使用者確認後才略過這張圖損壞的原圖紀錄；紀錄本身不會變更。
 const acceptDamaged=useRef(false),[attempt,setAttempt]=useState(0)
 const [hist,setHist]=useState(()=>createHistory(null)),[fellBack,setFellBack]=useState('')
 const [snap,setSnap]=useState(true)
 const [showSaveAs,setShowSaveAs]=useState(target.action==='saveAs')
 const [directory,setDirectory]=useState('')
 const [saveName,setSaveName]=useState(()=>seoImageStem(target.alt||target.title))
 const [savedPath,setSavedPath]=useState('')
 const saveInput=useRef(null),markInput=useRef(null),restoreControl=useRef(null)
 const logo=useLogo()
 const canvas=useRef(null)
 // Loading sets the output width or restores a saved recipe, so everything it writes stays disabled
 // until then (and after a failed load). 載入完成前停用會被載入結果覆寫的設定，避免輸入後遺失。
 const loading=!image
 useEffect(()=>{
  let live=true
  clipboardOptions(currentAccount()).then(options=>{if(live)setDirectory(v=>v||options.exportDirectory||'')})
  return ()=>{live=false}
 },[])
 useEffect(()=>{if(showSaveAs)saveInput.current?.focus()},[showSaveAs])
 useEffect(()=>{
  if(target.action==='crop')canvas.current?.focus()
 },[target.action])
 useEffect(()=>{
  // The field is disabled while loading; do not pull focus from a text the user is already typing.
  if(target.action==='watermark'&&!loading&&!editsText(document.activeElement))markInput.current?.focus()
 },[target.action,loading])
 useEffect(()=>{
  if(target.action==='restore'&&image)restoreControl.current?.focus()
 },[target.action,image])
 const cropping=tool==='crop'
 const rect=image&&pictureRect(image.width,image.height,crop,angle,rotation)
 const full=image&&sourceRect(image.width,image.height,FULL_CROP,angle)
 const size=rect&&outputSize(rect.width,rect.height,s.width)
 const valid=!!size&&Number.isInteger(Number(s.width))&&Number(s.width)>=1&&!(s.logo&&logo.src&&!logo.img)
 const selected=selection.length===1?selection[0]:null
 const select=(id,extend=false)=>setSelection(ids=>{
  if(!id)return []
  if(!extend&&!marks.some(a=>a.id===id))return [id]
  return layerSelection(marks,ids.filter(id=>!id.startsWith('@')),id,extend)
 })
 // '@mark' / '@logo' select the draggable watermark text or logo (layer ids never start with '@').
 const wmPart=selected==='@mark'&&s.mark?'mark':selected==='@logo'&&s.logo&&logo.img?'logo':''
 useEffect(()=>{
  let live=true
  async function open(){
   const store=originalStore()
   const [retained,record]=await Promise.all([store.find(target.src,{acceptDamaged:acceptDamaged.current}),store.findRecipe(target.src)])
   const original=retained||(isAttachment(target.original)&&target.original!==target.reference
    ?await invoke('read_attachment',{src:target.original}).catch(()=>null):null)
   const originalImage=record&&await loadImage(record.source).catch(()=>null)
   const img=originalImage||await loadImage(target.src)
   if(!live)return
   setOriginal(original)
   if(originalImage){
    const recipe=record.recipe
    setSource(record.source)
    setSavedRecipe(recipe)
    setS(recipe.settings);rotate(recipe.angle);setRotation(normalizeImageRotation(recipe.rotation));setCrop(recipe.crop);setAdj(recipe.adjust)
    setMarks(recipe.annotations);setEffects(recipe.effects);logo.restore(recipe.logoSrc)
   }else setS(v=>({...v,width:Math.min(4096,img.width)}))
   setImage(img)
  }
  open().catch(e=>{if(live)error(originalError(e)||'decode')})
  return ()=>{live=false}
 },[attempt])
 // Any change invalidates the processed preview used by the size comparison.
 useEffect(()=>{setPreview(null);setFellBack('')},[image,angle,rotation,crop,s,adj,marks,effects,logo.img])
 useEffect(()=>{setSelection(ids=>{
  const live=ids.filter(id=>id.startsWith('@')||marks.some(a=>a.id===id))
  return live.length===ids.length?ids:live
 })},[marks])
 // Reversible history of every edit (settings, crop, rotation, adjustments, layers, effects).
 // Drags are recorded once, when they end. 每次編輯都可復原／重做；拖曳結束時才記錄一步。
 const dragged=useRef(false),mergeMarks=useRef(false),sliderStep=useRef(false)
 useEffect(()=>{
  if(!image||drag)return
  const merge=!dragged.current;dragged.current=false
  // Layer slider drags (size, rotation, zoom) fold into one step, but never into the step of an
  // earlier non-slider layer edit. 圖層滑桿連續拖曳合併為一步，但不併入前一個非滑桿的編輯。
  const slider=mergeMarks.current;mergeMarks.current=false
  const keys=slider&&sliderStep.current?[...SLIDER_KEYS,'marks']:SLIDER_KEYS;sliderStep.current=slider
  setHist(h=>recordHistory(h,{s,crop,angle,rotation,adj,marks,effects},{coalesce:merge,coalesceKeys:keys}))
 },[image,s,crop,angle,rotation,adj,marks,effects,drag])
 const changeMarks=(list,o)=>{if(o?.merge)mergeMarks.current=true;setMarks(list)}
 useEffect(()=>{
  if(!valid)return
  const el=canvas.current,view=cropping?full:rect
  const k=Math.min(1,640/Math.max(view.width,view.height))
  const w=el.width=Math.max(1,Math.round(view.width*k)),h=el.height=Math.max(1,Math.round(view.height*k))
  const ctx=el.getContext('2d');ctx.clearRect(0,0,w,h)
  const draft=drag?.mode==='draw'?normalizeAnnotation({type:tool,...drag,color:ink,size:pen,text:label,n:nextNumber(marks)}):null
  const layers=draft?[...marks,draft]:marks
  const toneAfterSampling=!cropping&&(adj.brightness||adj.contrast)&&layers.some(a=>BAKED_TYPES.includes(a.type))
  paintBase(ctx,image,view,w,h,toneAfterSampling?{flipX:adj.flipX,flipY:adj.flipY}:adj)
  if(cropping){
   // The crop is stored before flipping; the preview shows the flipped picture, so mirror it for display.
   const d=drag?rectFromDrag(drag.x1,drag.y1,drag.x2,drag.y2,RATIOS[ratio],full.width/full.height):mirrorRect(crop,adj.flipX,adj.flipY)
   ctx.save();ctx.fillStyle='#0008';ctx.beginPath();ctx.rect(0,0,w,h);ctx.rect(d.x*w,d.y*h,d.w*w,d.h*h);ctx.fill('evenodd')
   ctx.strokeStyle='#fff';ctx.setLineDash([6,4]);ctx.lineWidth=2;ctx.strokeRect(d.x*w,d.y*h,d.w*w,d.h*h);ctx.restore()
   return
  }
  paintRedactions(ctx,w,h,layers)
  bakePictureLayers(ctx,el,w,h,layers)
  if(toneAfterSampling)tonePreview(ctx,el,w,h,adj)
  if(s.format==='jpeg')flattenWhite(ctx,w,h)
  paintOverlays(ctx,w,h,s,logo.img,layers,size)
  if(draft&&['mosaic','blur'].includes(draft.type)){ctx.save();ctx.strokeStyle='#fff';ctx.setLineDash([4,3]);const b=boxOf(draft);ctx.strokeRect(b.x*w,b.y*h,b.w*w,b.h*h);ctx.restore()}
  if(wmPart){
   const c=watermarkCenter(wmPart,s,logo.img,size.width,size.height)
   ctx.save();ctx.lineWidth=1.5;ctx.setLineDash([5,3]);ctx.strokeStyle='#15877a'
   if(c)ctx.strokeRect(c.x*w-8,c.y*h-8,16,16)
   ctx.restore()
  }
  if(drag?.guides)drawGuides(ctx,w,h,drag.guides)
  for(const current of marks.filter(a=>selection.includes(a.id))){
   const b=layerBox(current,w,h)
   ctx.save()
   if(current.rot){const c=layerCenter(current,w,h);ctx.translate(c.x,c.y);ctx.rotate(current.rot*Math.PI/180);ctx.translate(-c.x,-c.y)}
   ctx.lineWidth=1.5;ctx.setLineDash([5,3]);ctx.strokeStyle='#ffffff';ctx.strokeRect(b.x*w-3,b.y*h-3,b.w*w+6,b.h*h+6)
   ctx.strokeStyle='#15877a';ctx.lineDashOffset=4;ctx.strokeRect(b.x*w-3,b.y*h-3,b.w*w+6,b.h*h+6);ctx.restore()
  }
 },[image,angle,rotation,crop,s,adj,marks,drag,tool,valid,logo.img,ratio,selection,ink,pen,label,wmPart])
 const point=e=>{const r=canvas.current.getBoundingClientRect();return {x:Math.min(1,Math.max(0,(e.clientX-r.left)/r.width)),y:Math.min(1,Math.max(0,(e.clientY-r.top)/r.height))}}
 const dims=()=>({w:canvas.current?.width||1000,h:canvas.current?.height||1000})
 const addLayer=a=>{if(!a)return false;const l={...a,id:newLayerId()};setMarks(m=>m.length>=LIMITS.annotations?m:[...m,l]);return true}
 function chooseTool(id){
  const next=tool===id?'':id
  setTool(next);if(next&&next!=='select')select(null)
  if(TOOL_COLOR[next])setInk(TOOL_COLOR[next]);else if(TOOL_COLOR[tool]&&ink===TOOL_COLOR[tool])setInk('#e53935')
 }
 function down(e){
  if(busy||showOriginal||!valid)return
  const p=point(e)
  if(!tool||tool==='select'){
   const ordered=paintOrder(marks)
   const hit=hitTest(ordered,p.x,p.y,dims())
   const extend=e.shiftKey||e.ctrlKey||e.metaKey
   if(extend){if(hit)select(hit.id,true);return}
   if(hit){
    const {w,h}=dims()
    const ids=selection.includes(hit.id)?selection:layerSelection(marks,[],hit.id)
    const selectedLayers=marks.filter(a=>ids.includes(a.id)),part=ids.length>1?'body':hit.part
    setSelection(ids);e.currentTarget.setPointerCapture?.(e.pointerId)
    setDrag({mode:'move',ids,part,x0:p.x,y0:p.y,original:marks,targets:snapTargets(marks,ids,w,h),box:selectionBounds(selectedLayers,w,h)});return
   }
   // Not on a layer: the watermark text or logo can be dragged anywhere on the picture.
   const {width:w,height:h}=size,part=watermarkHit(s,logo.img,p.x,p.y,w,h)
   select(part?'@'+part:null)
   if(part){e.currentTarget.setPointerCapture?.(e.pointerId);setDrag({mode:'wm',part,x0:p.x,y0:p.y,original:s,start:watermarkCenter(part,s,logo.img,w,h)})}
   return
  }
  if(tool==='text'||tool==='number'){
   if(!addLayer(normalizeAnnotation({type:tool,x1:p.x,y1:p.y,color:ink,size:pen,text:label,n:nextNumber(marks)}))&&tool==='text')setNote(t('請先輸入要加入的文字。','Type the text to add first.'))
   return
  }
  e.currentTarget.setPointerCapture?.(e.pointerId)
  setDrag({mode:cropping?'crop':'draw',x1:p.x,y1:p.y,x2:p.x,y2:p.y,points:tool==='pen'?[[p.x,p.y]]:undefined})
 }
 function move(e){
  if(!drag)return
  const p=point(e)
  if(drag.mode==='move'){
   // Snap the layer's edges/centre to the picture and other layers; hold Alt to move freely.
   let dx=p.x-drag.x0,dy=p.y-drag.y0,guides=null
   if(snap&&!e.altKey&&drag.part==='body'){const r=snapMove(drag.box,dx,dy,drag.targets);dx=r.dx;dy=r.dy;guides=r.guides}
   if(drag.part==='body')setMarks(moveLayers(drag.original,drag.ids,dx,dy,dims()))
   else setMarks(drag.original.map(a=>a.id===drag.ids[0]?moveLayer(a,dx,dy,drag.part):a))
   setDrag(d=>d&&{...d,guides});return
  }
  if(drag.mode==='wm'){setS(v=>moveWatermark(v,drag.part,drag.start,p.x-drag.x0,p.y-drag.y0));return}
  setDrag(d=>d&&{...d,x2:p.x,y2:p.y,points:d.points&&d.points.length<LIMITS.penPoints*4?[...d.points,[p.x,p.y]]:d.points})
 }
 function up(){
  if(!drag)return
  const d=drag;setDrag(null);dragged.current=true
  if(d.mode==='move'||d.mode==='wm')return
  if(d.mode==='crop'){
   const r=rectFromDrag(d.x1,d.y1,d.x2,d.y2,RATIOS[ratio],full.width/full.height)
   if(r.w>=.02&&r.h>=.02)setCrop(mirrorRect(r,adj.flipX,adj.flipY))
   return
  }
  if(!DRAG_TOOLS.has(tool))return
  const a=normalizeAnnotation({type:tool,...d,color:ink,size:pen,text:label,n:nextNumber(marks)})
  if(!addLayer(a)&&tool==='bubble'&&!label.trim())setNote(t('請先輸入對話框文字。','Type the bubble text first.'))
 }
 function cancelDrag(){
  if(drag?.mode==='move')setMarks(drag.original)
  if(drag?.mode==='wm')setS(drag.original)
  setDrag(null)
 }
 function undo(){const h=undoHistory(hist);if(h!==hist){setHist(h);restore(h.present)}}
 function redo(){const h=redoHistory(hist);if(h!==hist){setHist(h);restore(h.present)}}
 function restore(v){setS(v.s);setCrop(v.crop);rotate(v.angle);setRotation(v.rotation);setAdj(v.adj);setMarks(v.marks);setEffects(v.effects);setPreview(null)}
 function shortcut(e){
  const k=historyShortcut(e)
  if(!k||busy||drag||editsText(e.target))return
  e.preventDefault();e.stopPropagation()
  if(k==='undo')undo();else redo()
 }
 function key(e){
  if(busy||showOriginal||cropping)return
  if(drag){
   if(e.key==='Escape'){e.stopPropagation();e.preventDefault();cancelDrag()}
   return
  }
  if((e.ctrlKey||e.metaKey)&&!e.altKey&&String(e.key).toLowerCase()==='a'){
   e.preventDefault();setSelection(marks.map(a=>a.id));return
  }
  if(wmPart){
   const step=e.shiftKey?.02:.005,d={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[e.key]
   if(e.key==='Escape'){e.stopPropagation();e.preventDefault();select(null)}
   else if(d){e.preventDefault();setS(v=>moveWatermark(v,wmPart,watermarkCenter(wmPart,v,logo.img,size.width,size.height),d[0],d[1]))}
   return
  }
  if(!selection.length)return
  if(selected&&(e.ctrlKey||e.metaKey)&&!e.altKey&&String(e.key).toLowerCase()==='d'){
   e.preventDefault();e.stopPropagation()
   const r=duplicateLayer(marks,selected);if(r.id){setMarks(r.list);select(r.id)}
   return
  }
  if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();setMarks(m=>m.filter(a=>!selection.includes(a.id)))}
  else if(e.key==='Escape'){e.stopPropagation();e.preventDefault();select(null)}
  else{
   const step=e.shiftKey?.02:.005,d={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[e.key]
   if(d){e.preventDefault();setMarks(m=>moveLayers(m,selection,d[0],d[1],dims()))}
  }
 }
 const settings={...s,crop,angle,rotation,...adj,annotations:marks,logo:s.logo?logo.img:null,effects}
 const recipe=pictureRecipe(s,settings,logo.src)
 const signature=JSON.stringify(recipe)
 const unchanged=()=>savedRecipe?signature===JSON.stringify(savedRecipe):
  !rotation&&!s.targetKB&&!s.mark&&!(s.logo&&logo.img)&&!marks.length&&isNeutral(adj)&&!normalizeEffects(effects)&&!needsRedraw(source,crop,angle)&&size.width>=image.width&&s.format===formatOf(source)&&Number(s.quality)===90
 const currentPreview=preview?.signature===signature?preview.src:null
 const render=async()=>currentPreview||(unchanged()?target.src:await processPicture(image,source,{...settings,fallback:true,onFallback:setFellBack}))
 async function commit(){
  setBusy(true);error('')
  try{
   const src=await render()
   if(keep&&src!==target.src)await originalStore().remember(src,source,recipe,{acceptDamaged:acceptDamaged.current})
   await apply(publishAttrs({src,alt}))
  }catch(e){error(String(e?.message||e));setBusy(false)}
 }
 async function copy(){
  setBusy(true);setNote('');error('')
  try{const src=await render();await copyImage(src);setNote(t('已複製到剪貼簿','Copied to clipboard'))}
  catch(e){error(String(e?.message||e))}
  finally{setBusy(false)}
 }
 async function saveAs(event){
  event.preventDefault()
  if(busy||(canUndo(hist)&&!valid))return
  setBusy(true);setSavedPath('');error('')
  try{
   const src=!canUndo(hist)?(canExportImage(target.reference)?target.reference:target.src):await render()
   setSavedPath(await exportLocalImage(invoke,{src,directory,name:saveName}))
  }catch{
   setSavedPath(t('無法另存圖片，請檢查本機資料夾。','Could not save the image. Check the local folder.'))
  }finally{setBusy(false)}
 }
 function continueDamaged(){
  if(busy||!window.confirm(t('要不使用損壞的原圖，以目前的圖片繼續編輯嗎？\n\n若勾選「在本機保留原圖」，套用後會改以目前的圖片作為原圖保留；若本機另有較早的副本，則沿用該副本。損壞的紀錄不會刪除或覆寫。','Continue with the current picture, without the damaged original?\n\nIf “Keep original on this PC” is on, applying keeps the current picture as the original, or an earlier copy if this PC still has one. The damaged record is not deleted or overwritten.')))return
  acceptDamaged.current=true;error('')
  // Not opened yet: load again. Otherwise the edits stay and Apply works again.
  if(!image)setAttempt(n=>n+1)
 }
 async function restoreOriginal(){
  if(busy||!original||!window.confirm(t('要以保留的原圖取代文章中的圖片嗎？','Replace the picture in the article with the retained original?')))return
  setBusy(true);error('')
  try{await apply(publishAttrs({src:original,alt}))}
  catch(e){error(String(e?.message||e))}
  finally{setBusy(false)}
 }
 /** Crop away white/transparent margins (native Rust, WebView fallback); undoable like any crop. */
 async function trimEdges(){
  setNote('');error('')
  try{
   let b
   try{b=await invoke('trim_picture',{request:{src:source,tolerance:TRIM_TOLERANCE}})}
   catch{b=trimImage(image)}
   const c=trimCrop(b,angle)
   if(!c){setNote(t('沒有可裁掉的白邊。','No white edges to trim.'));return}
   setCrop(c);setNote(t('已裁掉白邊；可按復原還原。','White edges trimmed; Undo restores them.'))
  }catch(e){error(String(e?.message||e))}
 }
 async function compare(){
  setBusy(true);error('');setNote('')
  try{const src=await render();setPreview({src,signature})}
  catch(e){error(String(e?.message||e))}
  finally{setBusy(false)}
 }
 const tips=advice(target.src,s.format,!!original)
 const putAdj=patch=>setAdj(a=>normalizeAdjust({...a,...patch}))
 const textTool=tool==='text'||tool==='bubble'
 return <Modal close={close} locked={busy}><div className="pic-editor" onKeyDown={shortcut}><h2>{t('圖片編輯、標註與浮水印','Picture, annotations & watermark')}</h2>
 <div className="pic-tools" role="toolbar" aria-label={t('標註工具','Annotation tools')}>
  {TOOLS.map(([id,icon,zh,en])=><button key={id} className={tool===id?'on':''} aria-pressed={tool===id} title={t(zh,en)} onClick={()=>chooseTool(id)}><span aria-hidden="true">{icon}</span> {t(zh,en)}</button>)}
  <span className="pic-history">
   <button disabled={busy||!canUndo(hist)} title={t('復原（Ctrl+Z）','Undo (Ctrl+Z)')} onClick={undo}><span aria-hidden="true">↶</span> {t('復原','Undo')}</button>
   <button disabled={busy||!canRedo(hist)} title={t('重做（Ctrl+Y）','Redo (Ctrl+Y)')} onClick={redo}><span aria-hidden="true">↷</span> {t('重做','Redo')}</button>
  </span>
 </div>
 <div className="pic-tools sub">
  {cropping?<>
   <select aria-label={t('比例','Aspect ratio')} value={ratio} onChange={e=>setRatio(e.target.value)}>{Object.keys(RATIOS).map(k=><option key={k} value={k}>{k==='free'?t('自由比例','Free'):k}</option>)}</select>
   <button disabled={isFullCrop(crop)} onClick={()=>setCrop(FULL_CROP)}>{t('取消裁切','Reset crop')}</button>
   <button disabled={busy||!image} onClick={trimEdges}>{t('自動裁白邊','Trim white edges')}</button>
   <small>{t('在圖上拖曳選取要保留的範圍。','Drag on the picture to select the area to keep.')}</small>
   {!!rotation&&<small>{t('自由旋轉會在裁切後套用。','Free rotation is applied after cropping.')}</small>}
  </>:<>
   {!['blur','spotlight','mosaic'].includes(tool)&&<input type="color" aria-label={t('標註顏色','Annotation color')} value={ink} onChange={e=>setInk(e.target.value)}/>}
   {!['spotlight','redact'].includes(tool)&&<label className="inline">{tool==='blur'?t('模糊強度','Blur strength'):t('粗細','Size')}<input type="range" min="1" max="20" value={pen} onChange={e=>setPen(+e.target.value)}/></label>}
   {textTool&&<input aria-label={t('標註文字','Annotation text')} placeholder={tool==='bubble'?t('輸入文字後在圖上拖曳','Type, then drag on the picture'):t('輸入文字後點選圖片','Type, then click the picture')} maxLength={LIMITS.textChars} value={label} onChange={e=>setLabel(e.target.value)}/>}
   {tool==='select'&&<label className="inline check"><input type="checkbox" checked={snap} onChange={e=>setSnap(e.target.checked)}/>{t('吸附參考線（按住 Alt 暫停）','Snap to guides (hold Alt to skip)')}</label>}
   {tool==='magnify'&&<small>{t('拖曳框選要放大的區域，再拖曳鏡片調整位置。','Drag around the area to enlarge, then drag the lens to place it.')}</small>}
   {tool==='spotlight'&&<small>{t('拖曳框選要保留亮度的區域。','Drag around the area to keep bright.')}</small>}
   {tool==='redact'&&<small>{t('拖曳以完整覆蓋區域。','Drag to cover an area with solid color.')}</small>}
   {tool==='select'&&<small>{t('按住 Shift 點選多個圖層，拖曳移動；方向鍵微調，Delete 刪除。','Shift-click to select multiple layers. Drag to move, use arrow keys to nudge, and press Delete to remove.')}</small>}
   <button disabled={!marks.length} onClick={()=>setMarks([])}>{t('清除標註','Clear')}</button>
  </>}
 </div>
 <div className="pic-stage">
  <div className={'pic'+(tool?' drawing':'')+(tool==='select'||!tool?' selecting':'')}>
   <canvas ref={canvas} tabIndex={0} aria-label={t('圖片預覽與標註區','Picture preview and annotation area')} onKeyDown={key}
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancelDrag}/>
   {showOriginal&&<img className="pic-original" src={original||target.src} alt={t('原圖','Original')}/>}
  </div>
  <PictureLayers t={t} layers={marks} selected={selected} selection={selection} select={(id,extend)=>{select(id,extend);if(id&&tool&&tool!=='select')setTool('select')}} change={changeMarks} dims={dims()}
   watermark={{mark:!!s.mark,logo:!!(s.logo&&logo.img),markAt:s.markAt,logoAt:s.logoAt}} resetWatermark={part=>setS(v=>resetWatermark(v,part))}/>
 </div>
 <div className="fields">
  <div className="row pic-turn">
   <button disabled={busy||!image} onClick={()=>rotate(v=>(v+1)%4)}>↻ 90°</button>
   <button disabled={loading} aria-pressed={adj.flipX} className={adj.flipX?'on':''} onClick={()=>putAdj({flipX:!adj.flipX})}>⇋ {t('水平翻轉','Flip H')}</button>
   <button disabled={loading} aria-pressed={adj.flipY} className={adj.flipY?'on':''} onClick={()=>putAdj({flipY:!adj.flipY})}>⇵ {t('垂直翻轉','Flip V')}</button>
   <button aria-pressed={showOriginal} className={showOriginal?'on':''} onClick={()=>setShowOriginal(v=>!v)}>◐ {original?t('檢視原圖','Show original'):t('檢視未編輯','Show unedited')}</button>
  </div>
  <div className="pic-image-rotation">
   <label>{t('圖片自由旋轉','Free image rotation')} {rotation}°
    <input type="range" min="-180" max="180" step="0.1" value={rotation} disabled={busy||!image} onChange={e=>setRotation(normalizeImageRotation(e.target.value))}/>
   </label>
   <button disabled={busy||!rotation} onClick={()=>{dragged.current=true;setRotation(0)}}>{t('重設角度','Reset angle')}</button>
  </div>
  <label>{t('外框與陰影','Border & shadow')}<select disabled={loading} value={frameOf(effects)} onChange={e=>setEffects(v=>applyFrame(v,e.target.value))}>
   {FRAME_PRESETS.map(p=><option key={p.id} value={p.id}>{t(...p.name)}</option>)}
   {frameOf(effects)==='custom'&&<option value="custom" disabled>{t('自訂','Custom')}</option>}
  </select></label>
  <label>{t('替代文字','Alt text')}<input value={alt} onChange={e=>describe(e.target.value)}/></label>
  <label>{t('亮度','Brightness')} {adj.brightness}<input type="range" min="-100" max="100" disabled={loading} value={adj.brightness} onChange={e=>putAdj({brightness:+e.target.value})} onDoubleClick={()=>putAdj({brightness:0})}/></label>
  <label>{t('對比','Contrast')} {adj.contrast}<input type="range" min="-100" max="100" disabled={loading} value={adj.contrast} onChange={e=>putAdj({contrast:+e.target.value})} onDoubleClick={()=>putAdj({contrast:0})}/></label>
  <label className="check"><input type="checkbox" checked={keep} onChange={e=>setKeep(e.target.checked)}/>{t('在本機保留原圖（不會發布）','Keep original on this PC (never published)')}</label>
 </div>
 <fieldset disabled={loading} style={{display:'contents'}}>
  {Effects&&<Effects t={t} value={effects} onChange={setEffects}/>}
  <Settings t={t} value={s} set={setS} logo={logo} markInput={markInput}/>
 </fieldset>
 {tips.map(k=><p key={k} className="pic-advice">{t(...ADVICE[k])}</p>)}
 {fellBack&&<p className="pic-advice" role="status">{t(`此版本無法輸出 AVIF，已改用 ${fellBack.toUpperCase()}；原圖仍保留。`,`AVIF is not available in this build, so ${fellBack.toUpperCase()} was used; the original is kept.`)}</p>}
 {currentPreview&&<PictureCompare t={t} before={target.src} after={currentPreview} original={original}/>}
 {currentPreview&&s.targetKB>0&&dataUrlBytes(currentPreview)>s.targetKB*1024&&<p role="status">{t(`最小輸出為 ${formatBytes(dataUrlBytes(currentPreview))}，超過目標大小。`,`Smallest output is ${formatBytes(dataUrlBytes(currentPreview))}, above the target size.`)}</p>}
 <p>{err?(ORIGINAL_ERRORS[err]?t(...ORIGINAL_ERRORS[err]):err===ORIGINAL_UNAVAILABLE?t('暫時無法讀取保留的原圖，文章未變更。請稍後再試，或關閉後重新開啟圖片。','Could not read the retained original. The article was not changed. Try again shortly, or close and reopen the picture.'):err==='avif-unavailable'?t('此版本無法輸出 AVIF，請改用 WebP 或 JPEG。','AVIF output is not available in this build; use WebP or JPEG.'):err==='effects-unavailable'?t('此版本無法套用特效。','Effects are not available in this build.'):t('無法處理，請縮小尺寸或更換圖片。','Cannot process. Reduce the dimensions or try another image.')+' ('+err+')'):valid?t(`輸出 ${size.width}×${size.height}，不會放大。動畫只保留第一格。`,`Output ${size.width}×${size.height}, never upscaled. Animation keeps the first frame only.`):
   !image?t('圖片載入中…','Loading picture…'):
   s.logo&&logo.src&&!logo.img?t('標誌尚未載入；若持續如此，請更換或移除標誌。','The logo has not loaded; if this persists, change or remove it.'):t('最大輸出寬度須為 1 以上的整數。','Max output width must be a whole number of 1 or more.')}{note&&' '+note}</p>
 {showSaveAs&&<form className="pic-save-as" onSubmit={saveAs} aria-label={t('另存圖片','Save image as')}>
  <label>{t('檔名','Filename')}<input ref={saveInput} value={saveName} onChange={e=>setSaveName(e.target.value)}/></label>
  <label>{t('本機資料夾路徑','Local folder path')}<input value={directory} onChange={e=>setDirectory(e.target.value)}/></label>
  <button disabled={busy||(canUndo(hist)&&!valid)||!directory.trim()||!saveName.trim()}>{t('儲存副本','Save copy')}</button>
  {savedPath&&<p role="status">{savedPath}</p>}
 </form>}
 <div className="row">
  {err===ORIGINAL_DAMAGED&&<button disabled={busy} onClick={continueDamaged}>{t('以目前圖片繼續…','Continue with current picture…')}</button>}
  {original&&<button ref={restoreControl} disabled={busy} onClick={restoreOriginal}>{t('還原原圖','Restore original')}</button>}
  {target.action==='restore'&&image&&!original&&<span ref={restoreControl} tabIndex={-1} role="status">{t('本機沒有保留此圖片的原圖。','No original is stored locally for this picture.')}</span>}
  {canExportImage(target.src)&&<button disabled={busy} aria-expanded={showSaveAs} onClick={()=>setShowSaveAs(v=>!v)}>{t('另存圖片','Save image as')}</button>}
  <button disabled={!valid||busy} onClick={compare}>{t('比較輸出大小','Compare output size')}</button>
  <button disabled={!valid||busy} onClick={copy}>{t('複製','Copy')}</button>
  <button disabled={busy} onClick={close}>{t('取消','Cancel')}</button>
  <button className="primary" disabled={!valid||busy} onClick={commit}>{busy?t('處理中…','Processing…'):t('套用至文章','Apply to post')}</button></div></div></Modal>
}
