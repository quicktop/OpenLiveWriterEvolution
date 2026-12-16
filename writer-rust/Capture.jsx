import React,{useEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import './Capture.css'

/**
 * Screen capture dialog (contract #07). Nothing is captured until the user presses Capture.
 * Modes: whole desktop or one display, a region of it (captured first, then selected with the
 * mouse or the X/Y/W/H fields and cropped natively), or one window. Optional delay; Writer hides
 * itself while capturing unless unticked.
 * insert({src,alt}) receives a PNG data URL; the dialog then calls close(). The parent offers editing.
 * 螢幕擷取：只有按下「擷取」才會擷取；結果以 PNG data URL 交給 insert({src,alt})。
 *
 * Backend: capture_targets, capture_take({request}), capture_crop({rect}), capture_clear (src/capture.rs).
 */

export const MODES=['screen','region','window']
/** Delay choices in seconds (the backend accepts up to 10 s). */
export const DELAYS=[0,3,5,10]

const int=v=>Math.round(Number(v))

/** A desktop/frame rectangle with whole, positive sizes; throws 'region' otherwise. */
export function cleanRect(r){
 const o={x:int(r?.x),y:int(r?.y),width:int(r?.width),height:int(r?.height)}
 if(!Object.values(o).every(Number.isFinite)||o.width<1||o.height<1)throw 'region'
 return o
}

/** Builds the capture_take request from the dialog state; throws an error code when invalid. */
export function captureRequest({mode,delay=0,hide=true,window=null,area=null}){
 if(!MODES.includes(mode))throw 'mode'
 const d=int(delay)
 if(!DELAYS.includes(d))throw 'delay'
 const r={mode:mode==='window'?'window':'screen',delay:d*1000,hide:!!hide,keep:mode==='region'}
 if(mode==='window'){
  if(typeof window!=='string'||!/^-?[1-9]\d{0,20}$/.test(window))throw 'window'
  r.window=window
 }else if(area)r.area=cleanRect(area)
 return r
}

/** Keeps only well-formed parts of capture_targets' answer. */
export function normalizeTargets(v){
 const rect=r=>{try{return cleanRect(r)}catch{return null}}
 const desktop=rect(v?.desktop)
 const displays=(Array.isArray(v?.displays)?v.displays:[]).map(d=>{const r=rect(d);return r&&{...r,primary:!!d.primary}}).filter(Boolean)
 const windows=(Array.isArray(v?.windows)?v.windows:[])
  .filter(w=>typeof w?.id==='string'&&/^-?\d+$/.test(w.id)&&typeof w.title==='string'&&w.title.trim())
  .map(w=>({id:w.id,title:w.title.trim(),...(rect(w)||{x:0,y:0,width:0,height:0})}))
 return {desktop,displays,windows}
}

/** Accepts only PNG data URLs with a positive size from the backend. */
export function normalizeShot(v){
 if(typeof v?.src!=='string'||!v.src.startsWith('data:image/png;base64,'))throw 'failed'
 const width=int(v.width),height=int(v.height)
 if(!(width>0&&height>0))throw 'failed'
 return {src:v.src,width,height,x:int(v.x)||0,y:int(v.y)||0}
}

/** Pointer position (client px) to picture px, for a picture drawn into `box`. */
export function toImagePoint(clientX,clientY,box,size){
 const sx=box?.width>0?size.width/box.width:0,sy=box?.height>0?size.height/box.height:0
 return {x:(clientX-(box?.left||0))*sx,y:(clientY-(box?.top||0))*sy}
}

/** The rectangle spanned by two picture points, clipped to the picture. */
export function selection(a,b,size){
 const cx=v=>Math.min(size.width,Math.max(0,Math.round(v))),cy=v=>Math.min(size.height,Math.max(0,Math.round(v)))
 const x1=cx(Math.min(a.x,b.x)),x2=cx(Math.max(a.x,b.x)),y1=cy(Math.min(a.y,b.y)),y2=cy(Math.max(a.y,b.y))
 return {x:x1,y:y1,width:x2-x1,height:y2-y1}
}

/** Clamps a typed or nudged rectangle into the picture, at least 1×1. */
export function clampRect(r,size){
 const n=v=>Number.isFinite(Number(v))?Math.round(Number(v)):0
 const x=Math.min(size.width-1,Math.max(0,n(r.x))),y=Math.min(size.height-1,Math.max(0,n(r.y)))
 return {x,y,width:Math.min(size.width-x,Math.max(1,n(r.width))),height:Math.min(size.height-y,Math.max(1,n(r.height)))}
}

/** Arrow keys move the selection (Shift: 10 px); with Alt they resize it. Returns null for other keys. */
export function nudge(r,key,{shift=false,alt=false}={},size){
 const step=shift?10:1
 const d={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[key]
 if(!d||!r)return null
 return clampRect(alt?{...r,width:r.width+d[0],height:r.height+d[1]}:{...r,x:r.x+d[0],y:r.y+d[1]},size)
}

const pad=n=>String(n).padStart(2,'0')
export function defaultAlt(t,date=new Date()){
 return t('螢幕擷取 ','Screenshot ')+`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function displayLabel(t,d,i){
 return t(`螢幕 ${i+1}`,`Display ${i+1}`)+(d.primary?t('（主要）',' (primary)'):'')+` · ${d.width}×${d.height}`
}

const ERRORS={
 unsupported:['此系統不支援螢幕擷取。','Screen capture is not supported on this system.'],
 busy:['已有擷取進行中，請稍候。','Another capture is in progress. Please wait.'],
 delay:['延遲時間無效。','Invalid delay.'],
 mode:['擷取模式無效。','Invalid capture mode.'],
 window:['找不到這個視窗，請重新整理清單後再選。','That window is no longer available. Refresh the list and choose again.'],
 minimized:['視窗已最小化，請先還原再擷取。','The window is minimised. Restore it, then capture again.'],
 region:['請選擇至少 1×1 像素的範圍。','Select an area of at least 1×1 pixel.'],
 'too-large':['畫面太大，請改選單一螢幕或較小的範圍。','The picture is too large. Choose a single display or a smaller area.'],
 none:['擷取的畫面已釋放，請重新擷取。','The captured screen was released. Capture again.'],
}
/** User text for an error code; unknown backend strings are never shown verbatim. */
export function errorText(t,e){
 const code=typeof e==='string'?e:e?.message
 const m=ERRORS[code]
 return m?t(m[0],m[1]):t('擷取失敗，請再試一次。','Capture failed. Please try again.')
}

const pct=v=>`${v*100}%`

export function Capture({t,close,insert}){
 const [mode,setMode]=useState('screen')
 const [delay,setDelay]=useState(0)
 const [hide,setHide]=useState(true)
 const [targets,setTargets]=useState({desktop:null,displays:[],windows:[]})
 const [display,setDisplay]=useState('all')
 const [win,setWin]=useState('')
 const [busy,setBusy]=useState(null)
 const [error,setError]=useState(null)
 const [shot,setShot]=useState(null)
 const [rect,setRect]=useState(null)
 const [result,setResult]=useState(null)
 const [alt,setAlt]=useState(()=>defaultAlt(t))
 const [left,setLeft]=useState(0)
 const alive=useRef(true),stage=useRef(),drag=useRef(null),timer=useRef()
 useEffect(()=>{
  alive.current=true
  return ()=>{alive.current=false;clearInterval(timer.current);Promise.resolve().then(()=>invoke('capture_clear')).catch(()=>{})}
 },[])

 async function load(){
  setBusy('targets')
  try{
   const r=normalizeTargets(await invoke('capture_targets'))
   if(!alive.current)return
   setTargets(r)
   setWin(w=>r.windows.some(x=>x.id===w)?w:'')
   setDisplay(d=>d==='all'||r.displays[+d]?d:'all')
  }catch(e){if(alive.current)setError(e)}
  finally{if(alive.current)setBusy(null)}
 }
 useEffect(()=>{load()},[])

 function countdown(seconds){
  clearInterval(timer.current)
  setLeft(seconds)
  if(seconds>0)timer.current=setInterval(()=>setLeft(s=>{if(s<=1){clearInterval(timer.current);return 0}return s-1}),1000)
 }

 async function capture(){
  let request
  try{request=captureRequest({mode,delay,hide,window:win,area:display==='all'?null:targets.displays[+display]})}
  catch(e){setError(e);return}
  setError(null);setResult(null);setShot(null);setRect(null);setBusy('capture');countdown(delay)
  try{
   const s=normalizeShot(await invoke('capture_take',{request}))
   if(!alive.current)return
   if(mode==='region'){setShot(s);setRect({x:0,y:0,width:s.width,height:s.height})}
   else{setResult(s);setAlt(defaultAlt(t))}
  }catch(e){if(alive.current)setError(e)}
  finally{clearInterval(timer.current);if(alive.current){setLeft(0);setBusy(null)}}
 }

 async function crop(){
  let r
  try{r=cleanRect(rect)}catch(e){setError(e);return}
  setError(null);setBusy('crop')
  try{
   const s=normalizeShot(await invoke('capture_crop',{rect:r}))
   if(alive.current){setResult(s);setAlt(defaultAlt(t))}
  }catch(e){if(alive.current)setError(e)}
  finally{if(alive.current)setBusy(null)}
 }

 function done(){
  if(!result)return
  insert({src:result.src,alt:alt.trim()||defaultAlt(t)})
  close()
 }

 const point=e=>toImagePoint(e.clientX,e.clientY,stage.current.getBoundingClientRect(),shot)
 function down(e){
  if(!shot||busy||e.button>0)return
  e.preventDefault()
  stage.current.setPointerCapture?.(e.pointerId)
  drag.current=point(e)
  setRect({x:Math.round(drag.current.x),y:Math.round(drag.current.y),width:0,height:0})
 }
 function move(e){if(drag.current)setRect(selection(drag.current,point(e),shot))}
 function up(e){
  if(!drag.current)return
  const r=selection(drag.current,point(e),shot)
  drag.current=null
  setRect(r.width>0&&r.height>0?r:null)
 }
 function key(e){
  if(e.key==='Enter'&&rect){e.preventDefault();crop();return}
  const r=nudge(rect,e.key,{shift:e.shiftKey,alt:e.altKey},shot)
  if(r){e.preventDefault();setRect(r)}
 }
 const field=(k,v)=>setRect(r=>clampRect({...(r||{x:0,y:0,width:shot.width,height:shot.height}),[k]:v},shot))

 const working=!!busy&&busy!=='targets'
 const canCapture=!working&&(mode!=='window'||!!win)
 const label=k=>({x:'X',y:'Y',width:t('寬','W'),height:t('高','H')})[k]

 return <Modal close={close} locked={busy==='capture'}>
  <div className="cap" aria-busy={working}>
   <h2 id="cap-title">{t('螢幕擷取','Screen capture')}</h2>

   {!result&&!shot&&<>
    <fieldset className="cap-modes" disabled={working}>
     <legend>{t('擷取範圍','What to capture')}</legend>
     {MODES.map(m=><label key={m} className={'cap-mode'+(mode===m?' cap-on':'')}>
      <input type="radio" name="cap-mode" value={m} checked={mode===m} onChange={()=>{setMode(m);setError(null)}}/>
      {{screen:t('整個畫面','Full screen'),region:t('選取範圍','Region'),window:t('視窗','Window')}[m]}
     </label>)}
    </fieldset>

    <div className="cap-options">
     {mode!=='window'&&targets.displays.length>1&&<label>{t('螢幕','Display')}
      <select value={display} disabled={working} onChange={e=>setDisplay(e.target.value)}>
       <option value="all">{t('所有螢幕','All displays')}</option>
       {targets.displays.map((d,i)=><option key={i} value={String(i)}>{displayLabel(t,d,i)}</option>)}
      </select>
     </label>}
     {mode==='window'&&<div className="cap-windows">
      <label>{t('視窗','Window')}
       <select value={win} disabled={working} onChange={e=>setWin(e.target.value)} aria-describedby="cap-win-note">
        <option value="">{targets.windows.length?t('選擇視窗…','Choose a window…'):t('沒有可擷取的視窗','No windows to capture')}</option>
        {targets.windows.map(w=><option key={w.id} value={w.id}>{w.title}</option>)}
       </select>
      </label>
      <button type="button" disabled={working||busy==='targets'} onClick={load}>{t('重新整理','Refresh')}</button>
      <small id="cap-win-note" className="cap-note">{t('最小化的視窗不會列出。','Minimised windows are not listed.')}</small>
     </div>}
     <label>{t('延遲','Delay')}
      <select value={String(delay)} disabled={working} onChange={e=>setDelay(+e.target.value)}>
       {DELAYS.map(d=><option key={d} value={String(d)}>{d?t(`${d} 秒`,`${d} s`):t('不延遲','None')}</option>)}
      </select>
     </label>
     <label className="cap-check"><input type="checkbox" checked={hide} disabled={working} onChange={e=>setHide(e.target.checked)}/>{t('擷取時隱藏 Writer','Hide Writer while capturing')}</label>
    </div>
    {mode==='region'&&<p className="cap-note">{t('先擷取整個畫面，再拖曳選取要保留的範圍。','The screen is captured first; then drag to select the part to keep.')}</p>}
   </>}

   {busy==='capture'&&<p className="cap-status" role="status">{left>0?t(`${left} 秒後擷取…`,`Capturing in ${left} s…`):t('擷取中…','Capturing…')}</p>}
   {busy==='crop'&&<p className="cap-status" role="status">{t('裁切中…','Cropping…')}</p>}
   {error&&<p className="cap-error" role="alert">{errorText(t,error)}</p>}

   {shot&&!result&&<div className="cap-region">
    <p className="cap-note">{t('拖曳選取範圍；方向鍵移動（Shift 一次 10 像素），Alt+方向鍵調整大小，Enter 裁切。','Drag to select. Arrow keys move (Shift: 10 px), Alt+arrows resize, Enter crops.')}</p>
    <div className="cap-stage" ref={stage} tabIndex={0} role="group" aria-label={t('選取擷取範圍','Select capture area')}
     onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={()=>{drag.current=null}} onKeyDown={key}>
     <img src={shot.src} alt={t('擷取的畫面','Captured screen')} draggable={false}/>
     {rect&&<div className="cap-sel" style={{left:pct(rect.x/shot.width),top:pct(rect.y/shot.height),width:pct(rect.width/shot.width),height:pct(rect.height/shot.height)}}/>}
    </div>
    <div className="cap-fields">
     {['x','y','width','height'].map(k=><label key={k}>{label(k)}
      <input type="number" min={k==='width'||k==='height'?1:0} value={rect?rect[k]:''} disabled={working} onChange={e=>field(k,e.target.value)}/>
     </label>)}
     <span className="cap-size">{shot.width}×{shot.height}</span>
    </div>
   </div>}

   {result&&<div className="cap-result">
    <div className="cap-preview"><img src={result.src} alt={t('擷取結果預覽','Capture preview')}/></div>
    <p className="cap-size">{result.width}×{result.height} PNG</p>
    <label>{t('替代文字','Alt text')}<input value={alt} onChange={e=>setAlt(e.target.value)} maxLength={300}/></label>
   </div>}

   <div className="row">
    <button type="button" disabled={busy==='capture'} onClick={close}>{t('取消','Cancel')}</button>
    {(shot||result)&&<button type="button" disabled={working} onClick={()=>{setResult(null);setShot(null);setRect(null);setError(null);invoke('capture_clear').catch(()=>{})}}>{t('重新擷取','Retake')}</button>}
    {shot&&result&&<button type="button" disabled={working} onClick={()=>setResult(null)}>{t('重新選取','Reselect')}</button>}
    {!shot&&!result&&<button type="button" className="primary" disabled={!canCapture} onClick={capture}>{t('擷取','Capture')}</button>}
    {shot&&!result&&<button type="button" className="primary" disabled={working||!rect} onClick={crop}>{t('裁切','Crop')}</button>}
    {result&&<button type="button" className="primary" disabled={working} onClick={done}>{t('插入','Insert')}</button>}
   </div>
  </div>
 </Modal>
}
