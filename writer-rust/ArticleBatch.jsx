import React,{useEffect,useMemo,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {batchCandidates,runBatch,applyBatch,batchSummary,loadBatch,saveBatch,normalizeBatch,BATCH_FORMATS} from './article-batch.js'
import './ArticleBatch.css'

const REASONS={
 responsive:['響應式圖片（srcset／picture）不處理','Responsive picture (srcset/picture) left alone'],
 gif:['GIF 可能含動畫，不處理','GIF may be animated; left alone'],
 avif:['AVIF 來源無法解碼','AVIF sources cannot be decoded'],
 web:['網站圖片未納入','Web picture not included'],
 consent:['網站圖片尚未載入，不會自動下載','Web picture not loaded; never downloaded here'],
 limit:['超過單次處理上限','Over the per-run limit'],
 cancel:['已取消','Cancelled'],
}
const FORMAT_NAMES={keep:['保留原格式','Keep format'],jpeg:['JPEG','JPEG'],webp:['WebP','WebP'],png:['PNG','PNG'],avif:['AVIF','AVIF']}
const STATUS={ok:['已處理','Done'],unchanged:['未變小，保留原圖','Not smaller; kept'],skipped:['略過','Skipped'],fail:['失敗','Failed']}
const kb=n=>Math.max(0,Math.round((n||0)/1024)).toLocaleString()+' KB'
const shortName=src=>/^data:/i.test(src)?src.slice(0,22)+'…':src.length>64?'…'+src.slice(-60):src

/**
 * Batch resize / reformat every picture of the open article (α37 #3).
 * `draft.html` is the full article; `images` is the display map of useArticleImages (web
 * pictures are only used when already loaded and included). `apply(fullHtml)` receives the
 * whole article with just the changed src attributes; it is not called when the article
 * changed during processing. 文章圖片批次縮放／轉檔。
 */
export function ArticleBatch({t,draft,images,close,apply}){
 const html=draft?.html||''
 const latest=useRef(html);latest.current=html
 const [opts,setOpts]=useState(()=>loadBatch(globalThis.localStorage))
 const [busy,setBusy]=useState(false),[progress,setProgress]=useState([0,0])
 const [result,setResult]=useState(null),[warn,setWarn]=useState('')
 const ctl=useRef(null),box=useRef(null)
 // aria-modal panel without a <dialog>: take focus, keep Tab inside and give it back on close.
 useEffect(()=>{
  const opener=document.activeElement
  box.current.focus()
  return ()=>{if(opener?.isConnected)opener.focus()}
 },[])
 // The button that had focus is replaced or disabled when a run starts or ends.
 useEffect(()=>{if(!box.current.contains(document.activeElement)||document.activeElement.disabled)box.current.focus()},[busy,result])
 useEffect(()=>()=>ctl.current?.abort(),[])
 const list=useMemo(()=>batchCandidates(html,images,opts),[html,images,opts])
 const ready=list.filter(c=>!c.reason).length
 const put=patch=>{setResult(null);setOpts(o=>saveBatch(globalThis.localStorage,{...o,...patch}))}
 // Numbers are normalized when leaving the field so typing is not clamped mid-way.
 const type=patch=>{setResult(null);setOpts(o=>({...o,...patch}))}
 useEffect(()=>{if(result&&result.html!==html){setResult(null);setWarn(t('文章已變更，請重新處理。','The article changed; process again.'))}},[html])
 useEffect(()=>{
  const key=e=>{
   if(e.key==='Escape'&&!busy){e.preventDefault();close()}
   if(e.key!=='Tab')return
   const all=[...box.current.querySelectorAll('button,input,select')].filter(x=>!x.disabled)
   const at=all.indexOf(document.activeElement),edge=e.shiftKey?0:all.length-1
   if(at<0||at===edge){e.preventDefault();(all[e.shiftKey?all.length-1:0]||box.current).focus()}
  }
  document.addEventListener('keydown',key)
  return ()=>document.removeEventListener('keydown',key)
 },[busy,close])
 async function run(){
  const snapshot=html,abort=new AbortController()
  ctl.current=abort
  setBusy(true);setWarn('');setResult(null);setProgress([0,ready])
  try{
   const rows=await runBatch(snapshot,images,saveBatch(globalThis.localStorage,opts),{invoke,signal:abort.signal,onProgress:(n,m)=>{if(!abort.signal.aborted)setProgress([n,m])}})
   if(abort.signal.aborted)return
   setResult({html:snapshot,rows})
   if(!rows.some(r=>r.status==='ok'))setWarn(t('沒有圖片需要變更。','No picture needs changing.'))
  }catch(e){if(!abort.signal.aborted)setWarn(t('批次處理失敗：','Batch processing failed: ')+String(e?.message??e))}
  finally{if(!abort.signal.aborted)setBusy(false)}
 }
 function cancel(){ctl.current?.abort();setBusy(false);setWarn(t('已取消。','Cancelled.'))}
 function commit(){
  if(!result)return
  if(latest.current!==result.html){setResult(null);setWarn(t('文章在處理期間已變更，請重新處理。','The article changed while processing; process again.'));return}
  let next
  try{next=applyBatch(result.html,result.rows)}
  catch{setWarn(t('無法套用：圖片位置已變更。','Could not apply: pictures moved.'));return}
  apply(next);close()
 }
 const sum=result&&batchSummary(result.rows)
 const rows=result?.rows||list.map(c=>({...c,status:c.reason?'skipped':''}))
 return <div className="article-batch-backdrop" role="presentation">
  <div className="article-batch" ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('文章圖片批次處理','Batch article pictures')}>
   <h2>{t('文章圖片批次縮放／轉檔','Batch resize / convert article pictures')}</h2>
   <p className="ab-note">{t('只會替換圖片的 src，保留尺寸屬性、連結、圖說與區塊版面；響應式圖片不處理。','Only each picture’s src changes; size attributes, links, captions and block layout are kept. Responsive pictures are left alone.')}</p>
   <div className="ab-options">
    <label>{t('最大寬度','Max width')}<input type="number" min="64" max="8192" value={opts.width} disabled={busy} onChange={e=>type({width:e.target.value})} onBlur={e=>put({width:e.target.value})}/></label>
    <label>{t('格式','Format')}<select value={opts.format} disabled={busy} onChange={e=>put({format:e.target.value})}>
     {BATCH_FORMATS.map(f=><option key={f} value={f}>{t(...FORMAT_NAMES[f])}</option>)}</select></label>
    <label>{t('品質','Quality')}<input type="number" min="1" max="100" value={opts.quality} disabled={busy} onChange={e=>type({quality:e.target.value})} onBlur={e=>put({quality:e.target.value})}/></label>
    <label className="ab-check"><input type="checkbox" checked={opts.onlySmaller} disabled={busy} onChange={e=>put({onlySmaller:e.target.checked})}/>{t('只在檔案變小時替換','Replace only when smaller')}</label>
    <label className="ab-check"><input type="checkbox" checked={opts.includeWeb} disabled={busy} onChange={e=>put({includeWeb:e.target.checked})}/>{t('納入已載入的網站圖片（發布時會重新上傳）','Include loaded web pictures (re-uploaded when publishing)')}</label>
   </div>
   <ol className="ab-list">
    {rows.map(r=><li key={r.index} className={'ab-'+(r.status||'ready')}>
     <span className="ab-name" title={r.src}>{r.index+1}. {shortName(r.src)}</span>
     <span className="ab-state">{r.status==='skipped'?t(...(REASONS[r.reason]||STATUS.skipped)):
      r.status==='fail'?t(...STATUS.fail)+(r.error?' ('+r.error+')':''):
      r.status==='ok'?t(...STATUS.ok)+' '+kb(r.before)+' → '+kb(r.after):
      r.status==='unchanged'?t(...STATUS.unchanged):t('待處理','Ready')}</span>
    </li>)}
   </ol>
   {!list.length&&<p className="ab-note">{t('這篇文章沒有圖片。','This article has no pictures.')}</p>}
   {busy&&<p className="ab-progress" role="status">{t(`處理中 ${progress[0]} / ${progress[1]}…`,`Processing ${progress[0]} / ${progress[1]}…`)}</p>}
   {sum&&<p className="ab-summary" role="status">{t(`完成 ${sum.ok}、未變更 ${sum.unchanged}、略過 ${sum.skipped}、失敗 ${sum.fail}`,`Done ${sum.ok}, unchanged ${sum.unchanged}, skipped ${sum.skipped}, failed ${sum.fail}`)}{sum.ok?' · '+kb(sum.before)+' → '+kb(sum.after):''}</p>}
   {warn&&<p className="ab-warn" role="alert">{warn}</p>}
   <div className="ab-actions">
    {busy?<button type="button" onClick={cancel}>{t('取消處理','Cancel')}</button>:
     <button type="button" disabled={!ready} onClick={run}>{t('開始處理','Process')} ({ready})</button>}
    <button type="button" className="ab-apply" disabled={busy||!sum?.ok} onClick={commit}>{t('套用到文章','Apply to article')}{sum?.ok?' ('+sum.ok+')':''}</button>
    <button type="button" disabled={busy} onClick={close}>{t('關閉','Close')}</button>
   </div>
  </div>
 </div>
}
export {normalizeBatch}
