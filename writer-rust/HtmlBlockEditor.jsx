import {DialogClose} from './DialogClose.jsx'
import React,{useEffect,useMemo,useRef,useState} from 'react'
import {blockPreview,blockWarnings,warningText} from './html-block-preview.js'
import './HtmlBlockEditor.css'

const HISTORY=200,MERGE_MS=700

/**
 * Editor for one protected (raw) HTML block, e.g. a nested table the WYSIWYG editor keeps as-is.
 * HTML source on the left, live inert preview on the right (iframe sandbox="", CSP forbids every
 * load; scripts never run and nothing is fetched). The source is passed to apply(source) exactly
 * as written; when apply returns (or resolves to) false or throws, the dialog stays open.
 * Otherwise close() is called. Props: t(zh,en), html (original block), apply, close.
 */
export function HtmlBlockEditor({t,html,apply,close,delay=250}){
 const original=useRef(String(html??'')).current
 const [hist,setHist]=useState({stack:[original],at:0,typing:false})
 const source=hist.stack[hist.at]
 const [view,setView]=useState(original)
 const [busy,setBusy]=useState(false),[ask,setAsk]=useState(null),[message,setMessage]=useState('')
 const [wrap,setWrap]=useState(true)
 const dialog=useRef(null),text=useRef(null),live=useRef(true),lastEdit=useRef(0)
 const dirty=source!==original
 const removing=!source.trim()

 useEffect(()=>{
  live.current=true
  const d=dialog.current
  if(d&&!d.open)d.showModal?.()
  text.current?.focus()
  return ()=>{live.current=false;if(d?.open)d.close?.()}
 },[])
 useEffect(()=>{const id=setTimeout(()=>setView(source),delay);return ()=>clearTimeout(id)},[source,delay])

 const lang=t('zh-Hant','en')
 const doc=useMemo(()=>blockPreview(view,{lang}),[view,lang])
 const findings=useMemo(()=>blockWarnings(view),[view])

 function commit(next,typing){
  const now=Date.now(),merge=typing&&now-lastEdit.current<MERGE_MS
  lastEdit.current=typing?now:0
  setHist(h=>{
   const stack=h.stack.slice(0,h.at+1)
   if(stack[stack.length-1]===next)return h
   if(merge&&h.typing&&stack.length>1)stack[stack.length-1]=next
   else stack.push(next)
   while(stack.length>HISTORY)stack.splice(1,1) // keep the original as the oldest entry
   return {stack,at:stack.length-1,typing}
  })
  setAsk(null);setMessage('')
 }
 const undo=()=>{lastEdit.current=0;setHist(h=>h.at>0?{...h,at:h.at-1,typing:false}:h);setAsk(null)}
 const redo=()=>{lastEdit.current=0;setHist(h=>h.at<h.stack.length-1?{...h,at:h.at+1,typing:false}:h);setAsk(null)}
 const revert=()=>commit(original,false)

 async function requestApply(){
  if(busy)return
  if(!dirty){setMessage(t('沒有變更。','No changes.'));return}
  const errors=blockWarnings(source).filter(w=>w.level==='error')
  if((removing||errors.length)&&ask!=='apply'){setAsk('apply');setMessage('');return}
  setBusy(true);setAsk(null);setMessage('')
  let result,failure=''
  try{result=await apply(source)}catch(e){result=false;failure=String(e?.message||e||'')}
  if(!live.current)return
  setBusy(false)
  if(result===false){
   setMessage(failure?t(`套用失敗：${failure}`,`Could not apply: ${failure}`):t('未套用，可繼續編輯。','Not applied; you can keep editing.'))
   return
  }
  close()
 }
 function cancel(){
  if(busy)return
  if(dirty&&ask!=='discard'){setAsk('discard');return}
  close()
 }
 function keys(e){
  const mod=e.ctrlKey||e.metaKey,k=e.key.toLowerCase()
  if(mod&&k==='enter'){e.preventDefault();requestApply()}
  else if(mod&&!e.altKey&&k==='z'){e.preventDefault();e.shiftKey?redo():undo()}
  else if(mod&&!e.altKey&&k==='y'){e.preventDefault();redo()}
 }

 const lines=source?source.split('\n').length:0
 const errors=findings.some(w=>w.level==='error')
 return <dialog ref={dialog} className="hblock" aria-busy={busy} onCancel={e=>{e.preventDefault();cancel()}}><DialogClose close={cancel} locked={busy}/>
  <h2>{t('編輯 HTML 區塊','Edit HTML block')}</h2>
  <div className="hblock-toolbar" role="toolbar">
   <button type="button" onClick={undo} disabled={busy||hist.at===0}>{t('復原','Undo')}</button>
   <button type="button" onClick={redo} disabled={busy||hist.at>=hist.stack.length-1}>{t('重做','Redo')}</button>
   <button type="button" onClick={revert} disabled={busy||!dirty}>{t('還原為原始內容','Revert to original')}</button>
   <button type="button" aria-pressed={wrap} onClick={()=>setWrap(w=>!w)}>{t('自動換行','Wrap lines')}</button>
   <span className="hblock-stats">{t(`${source.length} 字元・${lines} 行`,`${source.length} chars · ${lines} lines`)}{dirty?t('・已修改',' · modified'):''}</span>
  </div>
  <div className="hblock-body">
   <div className="hblock-pane">
    <span className="hblock-label" id="hblock-source-label">{t('HTML 原始碼','HTML source')}</span>
    <textarea ref={text} className="hblock-source" aria-labelledby="hblock-source-label" value={source} readOnly={busy}
     spellCheck={false} autoCapitalize="off" autoComplete="off" wrap={wrap?'soft':'off'}
     onChange={e=>commit(e.target.value,true)} onKeyDown={keys}/>
   </div>
   <div className="hblock-pane">
    <span className="hblock-label">{t('即時預覽','Live preview')}</span>
    {doc
     ?<iframe className="hblock-preview" title={t('HTML 區塊預覽','HTML block preview')} sandbox="" referrerPolicy="no-referrer" srcDoc={doc}/>
     :<div className="hblock-empty" role="note">{t('此區塊沒有可顯示的視覺內容（例如只有指令碼、嵌入物件或遠端圖片）。','Nothing visual to show (for example only scripts, embeds or remote images).')}</div>}
   </div>
  </div>
  <ul className="hblock-findings" aria-live="polite">
   {findings.map((w,i)=><li key={w.code+i} className={'hblock-'+w.level}>{warningText(w,t)}</li>)}
   <li className="hblock-info">{t('預覽在隔離框架中顯示：不執行指令碼、不連網、連結與表單無作用。','The preview is isolated: no scripts, no network, links and forms are inert.')}</li>
  </ul>
  {ask==='apply'&&<p className="hblock-ask" role="alert">{removing
   ?t('原始碼已清空。確定要刪除此區塊嗎？刪除後可在編輯器按 Ctrl+Z 復原。','The source is empty. Delete this block? Press Ctrl+Z in the editor to undo the deletion.')
   :t('原始碼有結構問題，套用後可能影響文章其餘部分。再按一次「仍要套用」確認。','The source has structural problems that may affect the rest of the post. Press “Apply anyway” to confirm.')}</p>}
  {ask==='discard'&&<p className="hblock-ask" role="alert">{t('變更尚未套用。再按一次「放棄變更」關閉，或繼續編輯。','Changes are not applied. Press “Discard changes” to close, or keep editing.')}</p>}
  <div className="hblock-footer">
   <span className="hblock-status" role="status">{busy?t('套用中…','Applying…'):message}</span>
   <button type="button" onClick={cancel} disabled={busy}>{ask==='discard'?t('放棄變更','Discard changes'):t('取消','Cancel')}</button>
   <button type="button" className={'hblock-apply'+(errors?' hblock-risky':'')} onClick={requestApply} disabled={busy||!dirty}>
    {ask==='apply'?(removing?t('刪除此區塊','Delete block'):t('仍要套用','Apply anyway')):t('套用','Apply')}
   </button>
  </div>
 </dialog>
}

export default HtmlBlockEditor
