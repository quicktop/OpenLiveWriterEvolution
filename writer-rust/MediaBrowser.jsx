import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {mediaHtml} from './media-browser'
import './MediaBrowser.css'

export function MediaBrowser({t,close,insert}){
 const [accounts,setAccounts]=useState([]),[id,setId]=useState('')
 const [search,setSearch]=useState(''),[results,setResults]=useState(null)
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(null),[refused,setRefused]=useState(false)
 const request=useRef(0),pending=useRef(''),panel=useRef(null),field=useRef(null)
 function loadAccounts(){
  const token=++request.current
  setFailed(null)
  invoke('accounts').then(all=>{
   if(token!==request.current)return
   const available=all.filter(a=>a.settings?.site)
   setAccounts(available)
   let saved
   try{saved=localStorage.writerAccount}catch{}
   setId((available.find(a=>a.id===saved)||available[0])?.id||'')
  }).catch(()=>{if(token===request.current)setFailed('accounts')})
 }
 useEffect(()=>{loadAccounts();return ()=>{request.current++}},[])
 useLayoutEffect(()=>{
  const opener=document.activeElement,aside=panel.current
  field.current.focus()
  return ()=>{
   const active=document.activeElement
   if((active===document.body||aside.contains(active))&&opener?.isConnected)opener.focus()
  }
 },[])
 // Paging and retry remove the focused button; without this Escape stops working.
 useLayoutEffect(()=>{if(document.activeElement===document.body)field.current.focus()},[busy,results,failed])
 function switchSite(next){
  request.current++;pending.current=''
  setId(next);setResults(null);setBusy(false);setFailed(null);setRefused(false)
 }
 async function browse(page,query){
  const account=accounts.find(a=>a.id===id)
  const key=JSON.stringify([id,page,query])
  // A newer request replaces a slow one; an identical one would only fetch the same thumbnails again.
  if(!account||pending.current===key)return
  pending.current=key
  const token=++request.current
  setBusy(true);setFailed(null);setRefused(false)
  try{
   const data=await invoke('media_library',{accountId:id,settings:account.settings,page,search:query})
   if(token===request.current)setResults({...data,query})
  }catch{
   if(token===request.current){setResults(null);setFailed({page,query})}
  }finally{if(token===request.current){pending.current='';setBusy(false)}}
 }
 const heading=t('WordPress 媒體庫','WordPress media library')
 const shown=(results?.items||[]).map(item=>({item,html:mediaHtml(item)})).filter(x=>x.html)
 return <aside ref={panel} className="media-browser" role="dialog" aria-label={heading} onKeyDown={e=>{
  // Escape that cancels a Chinese input composition must not close the panel.
  if(e.key==='Escape'&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.stopPropagation();close()}
 }}>
  <header><h2>{heading}</h2><button type="button" onClick={close}>{t('關閉','Close')}</button></header>
  <label>{t('網站','Site')} <select value={id} onChange={e=>switchSite(e.target.value)} disabled={!accounts.length}>
   {!accounts.length&&<option value="">{t('沒有已儲存的帳號','No saved accounts')}</option>}
   {accounts.map(a=><option key={a.id} value={a.id}>{a.name||a.settings.site}</option>)}
  </select></label>
  <form onSubmit={e=>{e.preventDefault();browse(1,search)}}>
   <input ref={field} aria-label={t('搜尋媒體','Search media')} value={search} maxLength={200} onChange={e=>setSearch(e.target.value)}/>
   <button type="submit" disabled={!id}>{t('搜尋','Search')}</button>
  </form>
  {failed&&<div className="media-browser-error">
   <p role="alert">{t('無法讀取媒體庫。請檢查網站與帳號。','Could not load media. Check the site and account.')}</p>
   <button type="button" onClick={()=>failed==='accounts'?loadAccounts():browse(failed.page,failed.query)}>{t('重試','Retry')}</button>
  </div>}
  {refused&&<p role="alert">{t('目前無法插入。請切換到編輯或原始碼檢視，或等目前的工作完成。','Could not insert. Switch to the editor or source view, or wait for the current task to finish.')}</p>}
  {busy?<p role="status">{t('讀取中…','Loading…')}</p>:results&&<>
   {!shown.length&&<p>{results.items.length
    ?t('這一頁的圖片網址不是 HTTPS，無法插入。','The pictures on this page have no HTTPS address and cannot be inserted.')
    :t('找不到圖片','No images found')}</p>}
   <ul>{shown.map(({item,html})=>{
    const title=item.title||item.alt||'#'+item.id
    return <li key={item.id}><button type="button" draggable onDragStart={e=>{
     e.dataTransfer.effectAllowed='copy'
     e.dataTransfer.setData('text/html',html)
    }} onClick={()=>setRefused(insert(html)===false)} aria-label={t(`插入 ${title}`,`Insert ${title}`)}>
     {item.thumb&&<img draggable={false} src={item.thumb} alt=""/>}<span>{title}</span>
    </button></li>
   })}</ul>
   <footer>
    <button type="button" disabled={results.page<=1} onClick={()=>browse(results.page-1,results.query)}>{t('上一頁','Previous')}</button>
    <span>{results.page} / {results.pages}</span>
    <button type="button" disabled={results.page>=results.pages} onClick={()=>browse(results.page+1,results.query)}>{t('下一頁','Next')}</button>
   </footer>
  </>}
 </aside>
}
