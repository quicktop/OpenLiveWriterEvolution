import React,{useEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {mediaHtml} from './media-browser'
import './MediaBrowser.css'

export function MediaBrowser({t,close,insert}){
 const [accounts,setAccounts]=useState([]),[id,setId]=useState('')
 const [search,setSearch]=useState(''),[results,setResults]=useState(null)
 const [busy,setBusy]=useState(false),[error,setError]=useState(false)
 const request=useRef(0)
 useEffect(()=>{
  let alive=true
  invoke('accounts').then(all=>{
   if(!alive)return
   const available=all.filter(a=>a.settings?.site)
   setAccounts(available)
   let saved
   try{saved=localStorage.writerAccount}catch{}
   setId((available.find(a=>a.id===saved)||available[0])?.id||'')
  }).catch(()=>{if(alive)setError(true)})
  return ()=>{alive=false;request.current++}
 },[])
 function switchSite(next){
  request.current++
  setId(next);setResults(null);setBusy(false);setError(false)
 }
 async function browse(page,query){
  const account=accounts.find(a=>a.id===id)
  if(!account||busy)return
  const token=++request.current
  setBusy(true);setError(false)
  try{
   const data=await invoke('media_library',{accountId:id,settings:account.settings,page,search:query})
   if(token===request.current)setResults({...data,query})
  }catch{
   if(token===request.current){setResults(null);setError(true)}
  }finally{if(token===request.current)setBusy(false)}
 }
 const heading=t('WordPress 媒體庫','WordPress media library')
 return <aside className="media-browser" role="dialog" aria-label={heading} onKeyDown={e=>{
  if(e.key==='Escape'){e.stopPropagation();close()}
 }}>
  <header><h2>{heading}</h2><button type="button" onClick={close}>{t('關閉','Close')}</button></header>
  <label>{t('網站','Site')} <select value={id} onChange={e=>switchSite(e.target.value)} disabled={!accounts.length}>
   {!accounts.length&&<option value="">{t('沒有已儲存的帳號','No saved accounts')}</option>}
   {accounts.map(a=><option key={a.id} value={a.id}>{a.name||a.settings.site}</option>)}
  </select></label>
  <form onSubmit={e=>{e.preventDefault();browse(1,search)}}>
   <input aria-label={t('搜尋媒體','Search media')} value={search} maxLength={200} onChange={e=>setSearch(e.target.value)}/>
   <button type="submit" disabled={!id||busy}>{t('搜尋','Search')}</button>
  </form>
  {error&&<p role="alert">{t('無法讀取媒體庫。請檢查網站與帳號。','Could not load media. Check the site and account.')}</p>}
  {busy?<p role="status">{t('讀取中…','Loading…')}</p>:results&&<>
   {!results.items.length&&<p>{t('找不到圖片','No images found')}</p>}
   <ul>{results.items.map(item=>{
    const html=mediaHtml(item)
    if(!html)return null
    const title=item.title||item.alt||'#'+item.id
    return <li key={item.id}><button type="button" draggable onDragStart={e=>{
     e.dataTransfer.effectAllowed='copy'
     e.dataTransfer.setData('text/html',html)
    }} onClick={()=>insert(html)} aria-label={t(`插入 ${title}`,`Insert ${title}`)}>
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
