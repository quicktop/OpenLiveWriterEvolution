import React,{useEffect,useRef,useState} from 'react'
import {Modal,Settings,AutoPasteSettings,loadImage,processPicture,readClipboardImages,readFile,originalStore,useLogo,drawWatermarks} from './Picture'
import {LIMITS,normalizePreset,acceptFile,altFromName,publishAttrs,watermarkOnly,hasWatermark,collageLayout,drawCollage,normalizeCollage,COLLAGE_LAYOUTS,pictureRecipe,validLogo,
 siteAutoPaste,allPresets,applyPreset,compatibleFormat,validAccountId,outputSize,ORIGINAL_UNAVAILABLE,ORIGINAL_DAMAGED,LIBRARY_DAMAGED} from './picture-tools.js'
import './PictureBatch.css'

let seq=0
const canvasOf=(w,h)=>{const c=document.createElement('canvas');c.width=Math.max(1,w);c.height=Math.max(1,h);return c}

/**
 * Bulk watermark: add the watermark text/logo of `s` to each {src,alt} without changing its size or
 * format. Resolves to [{src,alt,error}] in the same order; failures keep the input src and set error.
 * The parent can use this for pictures already in the post. 批次浮水印：保留尺寸與格式，只加上浮水印。
 */
export async function watermarkImages(images,s,{logo=null,keep=true,onProgress,signal}={}){
 const out=[],pending=[]
 for(const [i,item] of (images||[]).entries()){
  if(signal?.aborted){out.push({src:item.src,alt:item.alt||'',error:'cancel'});onProgress?.(i+1);continue}
  try{
   const img=await loadImage(item.src)
   if(signal?.aborted){out.push({src:item.src,alt:item.alt||'',error:'cancel'});onProgress?.(i+1);continue}
   const settings=watermarkOnly(s,item.src,img.width)
   const src=await processPicture(img,item.src,{...settings,crop:100,angle:0,logo:s.logo?logo:null,fallback:true,signal})
   if(signal?.aborted){out.push({src:item.src,alt:item.alt||'',error:'cancel'});onProgress?.(i+1);continue}
   if(keep&&src!==item.src)pending.push({i,item,src,settings})
   out.push({src,alt:item.alt||'',error:''})
  }catch(e){out.push({src:item.src,alt:item.alt||'',error:String(e?.message||e)})}
  onProgress?.(i+1)
 }
 // Cancellation applies to the whole batch until the first original is committed.
 if(signal?.aborted)return (images||[]).map(item=>({src:item.src,alt:item.alt||'',error:'cancel'}))
 for(const {i,item,src,settings} of pending){
  try{await originalStore().remember(src,item.src,pictureRecipe(settings,{},validLogo(logo?.src)?logo.src:''))}
  catch(e){out[i]={src:item.src,alt:item.alt||'',error:String(e?.message||e)}}
 }
 return out
}

/** Render a collage of loaded images to a PNG data URL (null when there is nothing to draw). */
export function renderCollage(images,opts,maxWidth){
 const layout=collageLayout(images,opts,maxWidth)
 if(!layout)return null
 const c=canvasOf(layout.width,layout.height)
 drawCollage(c.getContext('2d'),layout,images)
 return {src:c.toDataURL('image/png'),layout}
}

const MODES=[['each','逐張處理','Each picture'],['watermark','批次浮水印','Bulk watermark'],['collage','拼圖／長圖','Collage / stitch']]
const LAYOUT_NAMES={horizontal:['水平拼接','Side by side'],vertical:['垂直長圖','Vertical strip'],grid:['格狀拼圖','Grid']}

/** Small live preview of the collage layout (scaled to fit 360px). */
function CollagePreview({t,items,collage,settings,logo}){
 const ref=useRef(null)
 const width=settings.width
 useEffect(()=>{
  const el=ref.current;if(!el)return
  const imgs=items.map(i=>i.img),layout=collageLayout(imgs,collage,width)
  if(!layout){el.width=el.height=1;return}
  const k=Math.min(1,360/Math.max(layout.width,layout.height))
  el.width=Math.max(1,Math.round(layout.width*k));el.height=Math.max(1,Math.round(layout.height*k))
  const ctx=el.getContext('2d');ctx.save();ctx.scale(el.width/layout.width,el.height/layout.height)
  drawCollage(ctx,layout,imgs);drawWatermarks(ctx,layout.width,layout.height,settings,logo);ctx.restore()
 },[items,collage,width,settings,logo])
 const layout=collageLayout(items.map(i=>i.img),collage,width)
 return <figure className="collage-preview"><canvas ref={ref} aria-label={t('拼圖預覽','Collage preview')}/>
  {layout&&<figcaption>{t(`輸出約 ${layout.width}×${layout.height}`,`About ${layout.width}×${layout.height}`)}</figcaption>}</figure>
}

function itemSettings(item,s,mode){
 return mode==='watermark'?watermarkOnly(s,item.src,item.img.width):s
}

function BatchWatermarkPreview({t,items,settings,mode,logo}){
 const ref=useRef(null),[id,setId]=useState('')
 const item=items.find(i=>String(i.id)===id)||items[0]
 useEffect(()=>{
  if(!item)return
  const s=itemSettings(item,settings,mode),size=outputSize(item.img.width,item.img.height,s.width)
  const el=ref.current,k=Math.min(1,360/Math.max(size.width,size.height))
  const w=el.width=Math.max(1,Math.round(size.width*k)),h=el.height=Math.max(1,Math.round(size.height*k))
  const ctx=el.getContext('2d')
  if(s.format==='jpeg'){ctx.fillStyle='#ffffff';ctx.fillRect(0,0,w,h)}
  ctx.imageSmoothingQuality='high';ctx.drawImage(item.img,0,0,w,h)
  drawWatermarks(ctx,w,h,s,logo,size)
 },[item,settings,mode,logo])
 if(!item)return null
 return <figure className="batch-watermark-preview">
  <canvas ref={ref} aria-label={t('浮水印即時預覽','Live watermark preview')}/>
  <figcaption>{items.length>1?<label>{t('預覽圖片','Preview picture')}
   <select value={item.id} onChange={e=>setId(e.target.value)}>{items.map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</select>
  </label>:item.name}</figcaption>
 </figure>
}
/**
 * Starting settings: the site's own paste preset when `accountId` has one (its watermark and
 * AVIF support), otherwise Web 1200 JPEG. 起始設定：網站有指定範本時沿用該網站的浮水印與格式。
 */
export function batchDefaults(storage,accountId){
 const base=normalizePreset({width:1200,format:'jpeg',quality:85})
 if(!validAccountId(accountId))return base
 const a=siteAutoPaste(storage,accountId)
 const p=a.site&&a.enabled?allPresets(storage).find(x=>x.id===a.preset):null
 const s=p?applyPreset(base,p):base
 return {...s,format:compatibleFormat(s.format,a)}
}
/**
 * Batch picture processing. insert(array of {src,alt}) is awaited once with all successes.
 * Modes: each picture (resize/convert/watermark), bulk watermark only (size and format kept), or
 * collage/stitching (one combined picture). Optional `initialMode`; optional `accountId` (start
 * from that site's preset) and `accounts` (per-site paste presets, see AutoPasteSettings).
 * AVIF output falls back to WebP when this build cannot encode it; originals are kept locally.
 */
export function PictureBatch({t,close,insert,initialMode='each',accountId,accounts}){
 const [items,setItems]=useState([]),[s,setS]=useState(()=>batchDefaults(localStorage,accountId))
 const [busy,setBusy]=useState(false),[done,setDone]=useState(0),[warn,setWarn]=useState(''),[keep,setKeep]=useState(true)
 const [mode,setMode]=useState(()=>MODES.some(m=>m[0]===initialMode)?initialMode:'each'),[collage,setCollage]=useState(()=>normalizeCollage()),[collageAlt,setCollageAlt]=useState('')
 const [loading,setLoading]=useState(0)
 const file=useRef(null),live=useRef(true),working=useRef(false),abort=useRef(null),logo=useLogo()
 useEffect(()=>{
  live.current=true
  return ()=>{live.current=false;abort.current?.abort()}
 },[])
 async function add(files){
  // Nothing joins a run in progress: it would be dropped when the dialog closes. 處理中不接收新圖片。
  if(working.current)return
  const list=Array.from(files||[]),room=LIMITS.batch-items.length
  const bad=list.filter(f=>acceptFile(f)).length
  const ok=list.filter(f=>!acceptFile(f)).slice(0,Math.max(0,room))
  setWarn(bad||list.length-bad>room?t(`已略過 ${bad+Math.max(0,list.length-bad-room)} 個檔案（僅限 5 MB 以下 PNG、JPEG、GIF、WebP，最多 ${LIMITS.batch} 張）。`,`Skipped ${bad+Math.max(0,list.length-bad-room)} file(s) (PNG, JPEG, GIF or WebP up to 5 MB, max ${LIMITS.batch}).`):'')
  setLoading(n=>n+1)
  for(const f of ok){
   try{
    const src=await readFile(f),img=await loadImage(src)
    if(!live.current)return
    setItems(x=>x.length>=LIMITS.batch?x:[...x,{id:++seq,name:f.name,src,img,alt:altFromName(f.name),status:'',error:''}])
   }catch{setWarn(t('部分圖片無法讀取。','Some images could not be read.'))}
  }
  setLoading(n=>n-1)
 }
 const update=(id,patch)=>setItems(x=>x.map(i=>i.id===id?{...i,...patch}:i))
 async function paste(){
  try{const f=await readClipboardImages();if(f.length)add(f);else setWarn(t('剪貼簿沒有圖片。','No image on the clipboard.'))}
  catch{setWarn(t('無法讀取剪貼簿，請在此視窗按 Ctrl+V。','Clipboard access denied. Press Ctrl+V in this dialog.'))}
 }
 // Why the action button is disabled, shown next to it. 按鈕停用原因。
 const widthOk=mode==='watermark'||Number.isInteger(Number(s.width))&&Number(s.width)>=1
 const blocker=loading?t('圖片讀取中…','Reading pictures…'):
  !items.length?'':
  !widthOk?t('最大輸出寬度須為 1 以上的整數。','Max output width must be a whole number of 1 or more.'):
  s.logo&&logo.src&&!logo.img?t('標誌尚未載入；若持續如此，請更換或移除標誌。','The logo has not loaded; if this persists, change or remove it.'):
  mode==='watermark'&&!hasWatermark(s,logo.img)?t('請先設定浮水印文字或標誌。','Set watermark text or a logo first.'):
  mode==='collage'&&items.length<2?t('拼圖至少需要 2 張圖片。','A collage needs at least 2 pictures.'):
  mode==='collage'&&items.length>LIMITS.collage?t(`拼圖最多 ${LIMITS.collage} 張，請移除多餘圖片。`,`A collage takes at most ${LIMITS.collage} pictures; remove some.`):''
 const [committing,setCommitting]=useState(false)
 const lock=value=>{working.current=value;setBusy(value);setCommitting(false)}
 async function run(){
  if(working.current||!live.current)return
  const ctl=new AbortController();abort.current=ctl
  const {signal}=ctl
  lock(true);setDone(0);setWarn('')
  setItems(x=>x.map(i=>({...i,status:'',error:''})))
  const staged=[],results=[]
  const fail=(id,e)=>{
   const m=String(e?.message||e)
   update(id,{status:'fail',error:m==='avif-unavailable'?t('此版本無法輸出 AVIF。','AVIF output is not available in this build.'):
    m===ORIGINAL_DAMAGED?t('這張圖保留的原圖資料已損壞，重試無法修復。請改加入原始檔，或取消勾選「在本機保留原圖」後再處理；損壞的紀錄不會變更。','The retained original of this picture is damaged and retrying will not fix it. Add the source file instead, or clear “Keep originals on this PC” and process again. The damaged record is not changed.'):
    m===LIBRARY_DAMAGED?t('文章資料庫已損壞，重試無法修復。請開啟「備份與還原」檢查資料完整性，並從正常的備份還原。','The article database is damaged and retrying will not fix it. Open “Backups and restore” to check your data and restore from a good backup.'):
    m===ORIGINAL_UNAVAILABLE?t('暫時無法讀取保留的原圖，請稍後再試。','Could not read the retained original. Try again shortly.'):m})
  }
  async function prepare(img,original,base,alt,id){
   const src=await processPicture(img,original,{...base,crop:100,angle:0,logo:s.logo?logo.img:null,fallback:true,signal})
   signal.throwIfAborted()
   staged.push({id,attrs:publishAttrs({src,alt}),original,base})
  }
  try{
   if(mode==='collage'){
    const r=renderCollage(items.map(i=>i.img),collage,s.width)
    if(!r)throw new Error('invalid')
    const img=await loadImage(r.src)
    signal.throwIfAborted()
    const alt=collageAlt.trim()||items.map(i=>i.alt).filter(Boolean).join(t('、',', ')).slice(0,200)
    await prepare(img,r.src,s,alt)
    setDone(items.length)
   }else{
    for(const i of items){
     signal.throwIfAborted()
     update(i.id,{status:'busy',error:''})
     try{
      await prepare(i.img,i.src,itemSettings(i,s,mode),i.alt,i.id)
      update(i.id,{status:'ok'})
     }catch(e){signal.throwIfAborted();fail(i.id,e)}
     setDone(n=>n+1)
    }
   }
   signal.throwIfAborted()
   if(!live.current)return
   // Detach the cancel handler synchronously, before React paints the disabled button.
   abort.current=null
   setCommitting(true)
   for(const row of staged){
    const {id,attrs,original,base}=row
    try{
     if(keep&&attrs.src!==original)await originalStore().remember(attrs.src,original,pictureRecipe(base,{},logo.img?logo.src:''))
     results.push(row)
    }catch(e){
     if(mode==='collage'){
      if(live.current)setWarn(t('無法保存拼圖原圖。','Could not save the original collage.'))
      return
     }
     if(live.current)fail(id,e)
    }
    if(!live.current)return
   }
   if(!results.length){setWarn(t('沒有圖片處理成功。','No image was processed.'));return}
   try{await insert(results.map(r=>r.attrs))}
   catch{if(live.current)setWarn(t('寫入圖片檔失敗，請確認磁碟空間與圖片大小。','Could not save images. Check disk space and file sizes.'));return}
   if(!live.current)return
   if(mode==='collage'||results.length===items.length){close();return}
   const okIds=new Set(results.map(r=>r.id))
   setItems(x=>x.filter(i=>!okIds.has(i.id)))
   setWarn(t(`已插入 ${results.length} 張，以下圖片失敗。`,`Inserted ${results.length}; the images below failed.`))
  }catch(e){
   if(!live.current)return
   if(signal.aborted){
    setItems(x=>x.map(i=>({...i,status:'',error:''})))
    setWarn(t('已取消。','Cancelled.'))
   }else setWarn(t('無法產生拼圖，請減少圖片或縮小寬度。','Could not create the collage; use fewer pictures or a smaller width.')+' ('+String(e?.message||e)+')')
  }finally{
   abort.current=null
   if(live.current)lock(false)
  }
 }
 const putCollage=patch=>setCollage(c=>normalizeCollage({...c,...patch}))
 return <Modal close={close} locked={busy}>
  <div className="batch" onPaste={e=>{const f=Array.from(e.clipboardData?.files||[]);if(f.length){e.preventDefault();add(f)}}} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();add(e.dataTransfer?.files)}}>
  <h2>{t('批次處理圖片','Batch pictures')}</h2>
  <div className="batch-modes" role="radiogroup" aria-label={t('處理方式','Mode')}>
   {MODES.map(([id,zh,en])=><label key={id} className={mode===id?'on':''}><input type="radio" name="batch-mode" value={id} checked={mode===id} disabled={busy} onChange={()=>setMode(id)}/>{t(zh,en)}</label>)}
  </div>
  <div className="row batch-add">
   <button disabled={busy} onClick={()=>file.current.click()}>{t('選擇圖片…','Choose pictures…')}</button>
   <button disabled={busy} onClick={paste}>{t('從剪貼簿貼上','Paste from clipboard')}</button>
   <span>{t('或拖放、按 Ctrl+V','or drop files / press Ctrl+V')}</span>
   <input ref={file} hidden multiple type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={e=>{add(e.target.files);e.target.value=''}}/>
  </div>
  <ul className="batch-list">{items.map(i=><li key={i.id} className={i.status}>
   <img src={i.src} alt=""/>
   <div><small title={i.name}>{i.name} · {i.img.width}×{i.img.height}</small>
   <input aria-label={t('替代文字','Alt text')} placeholder={t('替代文字','Alt text')} value={i.alt} disabled={busy} onChange={e=>update(i.id,{alt:e.target.value})}/>
   {i.error&&<small className="batch-error">{i.error}</small>}</div>
   <button disabled={busy} title={t('移除','Remove')} aria-label={t('移除','Remove')} onClick={()=>setItems(x=>x.filter(y=>y.id!==i.id))}>×</button>
  </li>)}</ul>
  {!items.length&&<p className="batch-empty">{t('尚未加入圖片。','No pictures yet.')}</p>}
  {mode==='watermark'&&<p className="batch-note">{t('浮水印套用至每張圖。圖片尺寸受輸出上限限制，GIF 與 AVIF 會轉為 PNG。','Watermarks apply to each picture. Output size limits apply, and GIF and AVIF convert to PNG.')}</p>}
  {mode==='collage'&&<div className="collage-opts">
   <div className="fields">
    <label>{t('排列方式','Layout')}<select value={collage.layout} disabled={busy} onChange={e=>putCollage({layout:e.target.value})}>{COLLAGE_LAYOUTS.map(k=><option key={k} value={k}>{t(...LAYOUT_NAMES[k])}</option>)}</select></label>
    {collage.layout==='grid'&&<label>{t('欄數（0 為自動）','Columns (0 = auto)')}<input type="number" min="0" max="6" value={collage.columns} disabled={busy} onChange={e=>putCollage({columns:e.target.value})}/></label>}
    <label>{t('間距','Gap')} {collage.gap}px<input type="range" min="0" max="64" value={collage.gap} disabled={busy} onChange={e=>putCollage({gap:+e.target.value})}/></label>
    <label>{t('背景色','Background')}<input type="color" value={collage.background} disabled={busy} onChange={e=>putCollage({background:e.target.value})}/></label>
    <label>{t('拼圖替代文字','Collage alt text')}<input value={collageAlt} disabled={busy} placeholder={t('留白則合併各圖說明','Blank joins the picture alt texts')} onChange={e=>setCollageAlt(e.target.value)}/></label>
   </div>
   {items.length>=2&&widthOk&&<CollagePreview t={t} items={items.slice(0,LIMITS.collage)} collage={collage} settings={s} logo={logo.img}/>}
  </div>}
  <fieldset className="batch-watermark-settings" disabled={busy}>
   <Settings t={t} value={s} set={setS} logo={logo} allowTarget={mode!=='watermark'} allowMaxLabel={mode==='watermark'?t('（此模式忽略寬度與格式）寬度','(ignored in this mode) Width'):undefined}/>
   {mode!=='collage'&&widthOk&&(mode==='watermark'||hasWatermark(s,logo.img))&&<BatchWatermarkPreview t={t} items={items} settings={s} mode={mode} logo={logo.img}/>}
  </fieldset>
  <AutoPasteSettings t={t} accounts={accounts} accountId={accountId}/>
  <label className="check"><input type="checkbox" checked={keep} disabled={busy} onChange={e=>setKeep(e.target.checked)}/>{t('在本機保留原圖（不會發布）','Keep originals on this PC (never published)')}</label>
  <p role="status">{warn}{busy&&` ${done}/${items.length}`}</p>
  {!busy&&blocker&&<p id="batch-blocker" className="batch-blocker" role="status">{blocker}</p>}
  {busy&&<progress max={items.length} value={done}/>}
  <div className="row">{busy?<button type="button" disabled={committing} onClick={()=>abort.current?.abort()}>{t('取消處理','Cancel processing')}</button>:<button onClick={close}>{t('取消','Cancel')}</button>}
  <button className="primary" disabled={busy||!items.length||!!blocker} aria-describedby={!busy&&blocker?'batch-blocker':undefined} onClick={run}>{busy?t('處理中…','Processing…'):mode==='collage'?t(`合併 ${items.length} 張並插入`,`Combine ${items.length} & insert`):t(`處理並插入 ${items.length} 張`,`Process & insert ${items.length}`)}</button></div>
  </div></Modal>
}
