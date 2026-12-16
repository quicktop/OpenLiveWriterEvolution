import React,{useEffect,useMemo,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import DOMPurify from 'dompurify'
import {excerpt,facets,localRows,mergePage,sameSite,searchArgs,when} from './article-center.js'
import {errorText,statusLabel} from './site-manager.js'
import {MAX_BATCH,applyBulk,bulkPlan,canSchedule,copyAsLocal,emptyFilter,nextScheduleSlots,
 readLibraryView,readSiteCache,saveLibraryView,siteRows,thumbnailSource,visibleRows} from './site-library.js'
import './SiteLibrary.css'

const LOCAL=':local:'
const PAGE=60
const blankForm={categories:'',tags:'',author:'',date:''}
const initialView=()=>readLibraryView(localStorage)
const titleOf=(row,t)=>row?.title||t('未命名','Untitled')

function Thumbnail({row,remote}){
 const src=useMemo(()=>thumbnailSource(row,remote),[row,remote])
 const ref=useRef(null),[preview,setPreview]=useState(null)
 const external=src?.startsWith('https:')
 useEffect(()=>{
   if(!external||!ref.current)return
   let live=true
   const observer=new IntersectionObserver(entries=>{
     if(!entries.some(x=>x.isIntersecting))return
     observer.disconnect()
     if(live)invoke('library_thumbnail',{url:src,consent:true})
       .then(data=>{if(live)setPreview({src,data})}).catch(()=>{})
   })
   observer.observe(ref.current)
   return ()=>{live=false;observer.disconnect()}
 },[src,external])
 if(!src)return null
 if(external&&preview?.src!==src)return <span ref={ref} aria-hidden="true" style={{display:'inline-block',width:32,height:32}}/>
 return <img src={external?preview.data:src} alt="" loading="lazy" referrerPolicy="no-referrer"/>

}

export function SiteLibrary({t,close,open,draft}){
 const [view,setView]=useState(initialView)
 const {filter,folders}=view
 const [folderName,setFolderName]=useState('')
 const [accounts,setAccounts]=useState(null),[cache,setCache]=useState({})
 const [local,setLocal]=useState([]),[localMore,setLocalMore]=useState(false),[localLoading,setLocalLoading]=useState(false)
 const [selected,setSelected]=useState(draft?.id?LOCAL+draft.id:'')
 const [localDraft,setLocalDraft]=useState(null)
 const [remoteThumbs,setRemoteThumbs]=useState(false),[limit,setLimit]=useState(PAGE)
 const [checks,setChecks]=useState([]),[batch,setBatch]=useState(false)
 const [form,setForm]=useState(blankForm),[review,setReview]=useState(null),[results,setResults]=useState(null)
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[alert,setAlert]=useState('')
 const [destination,setDestination]=useState(''),[calendar,setCalendar]=useState(false)
 const [dragging,setDragging]=useState(false)
 const active=useRef(false),working=useRef(false),dragKey=useRef('')
 const [localOffset,setLocalOffset]=useState(0)
 const localVisible=!filter.site||filter.site===LOCAL
 const en=t('zh-TW','en-US')==='en-US'

 useEffect(()=>{
  active.current=true
  let live=true
  invoke('accounts').then(async all=>{
   const available=(Array.isArray(all)?all:[]).filter(account=>typeof account?.id==='string'&&account.id)
    .map(({id,name,settings})=>({id,name:name||settings?.site||id,site:settings?.site}))
   const entries=await readSiteCache(invoke,available)
   if(live){setAccounts(available);setCache(Object.fromEntries(entries))}
  }).catch(()=>{if(live){setAccounts([]);setAlert(t('無法讀取網站帳號。','Could not load site accounts.'))}})
  return ()=>{live=false;active.current=false}
 },[])
 useEffect(()=>{
  if(!localVisible)return
  let live=true
  const args=searchArgs(filter.query,localOffset,PAGE)
  setLocalLoading(true)
  const timer=setTimeout(async()=>{
   try{
    const page=localRows(await invoke('search_drafts',args))
    if(live){setLocal(rows=>mergePage(rows,page,args.offset));setLocalMore(page.length===PAGE)}
   }catch(e){if(live){setLocalMore(false);setAlert(errorText(t,e))}}
   finally{if(live)setLocalLoading(false)}
  },filter.query?200:0)
  return ()=>{live=false;clearTimeout(timer)}
 },[filter.query,localOffset,localVisible,draft?.id,draft?.revision])
 useEffect(()=>{
  let live=true
  setLocalDraft(null)
  if(selected.startsWith(LOCAL)){
   const id=selected.slice(LOCAL.length)
   invoke('load_draft',{id}).then(row=>{if(live&&row?.id===id)setLocalDraft(row)})
    .catch(e=>{if(live)setAlert(errorText(t,e))})
  }
  return ()=>{live=false}
 },[selected,draft?.revision])

 const rows=useMemo(()=>Object.values(cache).flatMap(entry=>entry.rows),[cache])
 const options=useMemo(()=>facets(rows.filter(row=>!filter.site||row.accountId===filter.site)),[rows,filter.site])
 const shown=useMemo(()=>visibleRows(rows,filter),[rows,filter])
 const post=shown.find(row=>row.key===selected)
 const detail=post||localDraft
 const accountName=id=>accounts?.find(account=>account.id===id)?.name||id
 const account=accounts?.find(account=>account.id===filter.site)
 const selectedRows=shown.filter(row=>checks.includes(row.key))
 const stale=selectedRows.some(row=>cache[row.accountId]?.stale)
 const destinations=(accounts||[]).filter(item=>item.id!==post?.accountId&&item.site&&
  !sameSite(item.site,accounts?.find(account=>account.id===post?.accountId)?.site))
 const slots=nextScheduleSlots()

 function changeView(next){
  setView(next)
  try{saveLibraryView(localStorage,next)}catch{
   setAlert(t('無法儲存文章庫檢視。','Could not save the library view.'))
  }
 }
 function setFilter(update){
  const next={...filter,...update}
  if(next.query!==filter.query){setLocal([]);setLocalMore(false);setLocalOffset(0)}
  changeView({...view,filter:next});setLimit(PAGE);setSelected('');setChecks([])
  setBatch(false);setReview(null);setDestination('')
 }
 function chooseSite(site){
  setFilter({site,status:'',category:'',tag:''})
 }
 function saveFolder(){
  const name=folderName.trim()
  if(!name)return
  changeView({...view,folders:[...folders.filter(folder=>folder.name!==name),{name,filter}]})
  setFolderName('')
 }
 function inspect(key){
  setSelected(key);setDestination('')
 }
 async function run(job,onFailure){
  if(working.current)return
  working.current=true;setBusy(true);setAlert('');setNotice('')
  try{await job()}
  catch(e){if(active.current){if(onFailure)onFailure(e);else setAlert(errorText(t,e))}}
  finally{working.current=false;if(active.current)setBusy(false)}
 }
 function sync(){
  if(!account)return
  const id=account.id
  return run(async()=>{
   const posts=await invoke('sync_posts',{accountId:id})
   if(!Array.isArray(posts))throw Error('response')
   if(!active.current)return
   setCache(current=>({...current,[id]:{rows:siteRows(id,posts)}}))
   setChecks([]);setBatch(false)
   setNotice(t('已更新網站快取。','Site cache refreshed.'))
  })
 }
 function prepare(items,values){
  if(working.current||review||items.some(row=>cache[row.accountId]?.stale))return
  setAlert('')
  try{setReview({plan:bulkPlan(items,values),titles:items.map(row=>titleOf(row,t))});setResults(null)}
  catch(e){
   setAlert(e.message==='date'?t('請為已排程的文章輸入未來時間。','Choose a future time for scheduled posts.'):
    e.message==='version'?t('請先同步網站以取得文章的最新版本。','Sync the site to get current post versions.'):
    t('請選取同一個網站的文章並輸入有效的變更。','Select posts from one site and enter valid changes.'))
  }
 }
 function commit(){
  if(!review)return
  const {plan,titles}=review
  if(plan.changes.date_gmt&&Date.parse(plan.changes.date_gmt+'Z')<=Date.now()){
   setReview(null);setAlert(t('請重新選擇未來的排程時間。','Choose a new future schedule time.'));return
  }
  const invalidate=()=>{
   setCache(current=>({...current,[plan.accountId]:{...current[plan.accountId],stale:true}}))
   setChecks([]);setBatch(false);setReview(null)
  }
  return run(async()=>{
   const records=await applyBulk(invoke,plan,true)
   if(!active.current)return
   invalidate();setResults({records,titles})
  },()=>{
   invalidate();setResults(null)
   setAlert(t('未收到網站確認。請先同步並檢查結果。','WordPress did not confirm the changes. Sync and check the results.'))
  })
 }
 function copy(){
  const target=destinations.find(item=>item.id===destination)
  if(!post||!target)return
  return run(async()=>{
   const saved=await copyAsLocal(invoke,post,html=>DOMPurify.sanitize(html,{
    FORBID_TAGS:['style','iframe','object','svg','math','form'],FORBID_ATTR:['srcset'],
   }))
   if(!saved?.id||typeof saved.html!=='string')throw Error('response')
   if(active.current){setDestination('');open(saved)}
  })
 }
 function drop(event,date){
  event.preventDefault()
  const key=dragKey.current
  dragKey.current='';setDragging(false)
  const row=shown.find(item=>item.key===key)
  if(row&&canSchedule(row))prepare([row],{date})
 }
 function toggleCheck(row,checked){
  setChecks(current=>checked?[...current,row.key]:current.filter(key=>key!==row.key))
 }
 const blocked=busy||!!review
 const localResults=localVisible&&!filter.status&&!filter.category&&!filter.tag?local:[]
 const unconfirmed=results?.records.some(result=>!result.ok)
 const scheduledLabel=date=>when(date,en)
 const filterFields=[
  ['status',t('狀態','Status'),options.status,value=>statusLabel(t,value)],
  ['category',t('分類','Category'),options.categories,value=>value],
  ['tag',t('標籤','Tag'),options.tags,value=>value],
 ]
 return <section className="site-library" aria-label={t('文章庫','Site library')}>
  <div className="site-library-bar">
   <h2>{t('文章庫','Site library')}</h2>
   <button type="button" aria-expanded={calendar} onClick={()=>setCalendar(!calendar)}>{t('排程','Schedule')}</button>
   <label><input type="checkbox" checked={remoteThumbs} onChange={e=>setRemoteThumbs(e.target.checked)}/>
    {t('載入遠端縮圖（本次開啟）','Load remote thumbnails for this session')}</label>
   <button type="button" disabled={busy} onClick={close}>{t('關閉','Close')}</button>
  </div>
  <div className="site-library-panes">
   <nav aria-label={t('網站與資料夾','Sites and folders')}>
    <button type="button" aria-pressed={!filter.site} disabled={blocked} onClick={()=>chooseSite('')}>{t('所有網站與草稿','All sites and drafts')}</button>
    <button type="button" aria-pressed={filter.site===LOCAL} disabled={blocked} onClick={()=>chooseSite(LOCAL)}>{t('本機草稿','Local drafts')}</button>
    {accounts===null&&<p role="status">{t('讀取快取中…','Reading cached posts…')}</p>}
    {accounts?.map(item=><button type="button" key={item.id} aria-pressed={filter.site===item.id} disabled={blocked}
     title={item.site} onClick={()=>chooseSite(item.id)}>{item.name} ({cache[item.id]?.rows.length||0})</button>)}
    <h3>{t('搜尋資料夾','Search folders')}</h3>
    {folders.map(folder=><div className="site-library-folder" key={folder.name}>
     <button type="button" disabled={blocked} onClick={()=>setFilter({...emptyFilter,...folder.filter})}>{folder.name}</button>
     <button type="button" disabled={blocked} aria-label={t(`刪除資料夾 ${folder.name}`,`Delete folder ${folder.name}`)}
      onClick={()=>changeView({...view,folders:folders.filter(item=>item!==folder)})}>×</button>
    </div>)}
    <form onSubmit={event=>{event.preventDefault();saveFolder()}}>
     <input value={folderName} maxLength={80} aria-label={t('資料夾名稱','Folder name')}
      placeholder={t('資料夾名稱','Folder name')} onChange={event=>setFolderName(event.target.value)}/>
     <button type="submit" disabled={blocked||!folderName.trim()}>{t('儲存目前篩選','Save current filters')}</button>
    </form>
   </nav>
   <section aria-label={t('文章清單','Post list')}>
    <div className="site-library-controls">
     <input type="search" value={filter.query} disabled={blocked} maxLength={200}
      aria-label={t('搜尋文章','Search posts')} placeholder={t('搜尋文章','Search posts')}
      onChange={event=>setFilter({query:event.target.value})}/>
     {account&&<button type="button" disabled={blocked} onClick={sync}>{t('同步網站','Sync site')}</button>}
    </div>
    {accounts?.length>0&&filter.site!==LOCAL&&<div className="site-library-controls">
     {filterFields.map(([key,label,values,display])=><label key={key}>{label}<select disabled={blocked}
      value={filter[key]} onChange={event=>setFilter({[key]:event.target.value})}>
      <option value="">{t('全部','All')}</option>
      {filter[key]&&!values.some(item=>item.value===filter[key])&&<option value={filter[key]}>{display(filter[key])}</option>}
      {values.map(({value,count})=><option key={value} value={value}>{display(value)} ({count})</option>)}
     </select></label>)}
    </div>}
    {account&&cache[account.id]?.error&&<p>{t('無法讀取快取，請選擇「同步網站」。','Cache unavailable. Select Sync site to refresh it.')}</p>}
    {account&&cache[account.id]?.stale&&<p>{t('請同步網站以確認更新結果。','Sync the site to verify the changes.')}</p>}
    {selectedRows.length>0&&<div className="site-library-controls">
     <button type="button" disabled={blocked||stale} onClick={()=>{setBatch(true);setForm(blankForm);setResults(null)}}>
      {t(`批次編輯（${selectedRows.length}）`,`Batch edit (${selectedRows.length})`)}</button>
     <button type="button" disabled={blocked} onClick={()=>{setChecks([]);setBatch(false)}}>{t('清除選取','Clear selection')}</button>
    </div>}
    {!shown.length&&!localResults.length&&!localLoading&&<p>{t('沒有符合條件的文章。','No matching posts.')}</p>}
    <ul>
     {shown.slice(0,limit).map(row=><li key={row.key}>
      <input type="checkbox" aria-label={t(`選取 ${titleOf(row,t)}`,`Select ${titleOf(row,t)}`)}
       checked={checks.includes(row.key)}
       disabled={blocked||cache[row.accountId]?.stale||
        (!checks.includes(row.key)&&(checks.length>=MAX_BATCH||(selectedRows.length>0&&selectedRows[0].accountId!==row.accountId)))}
       onChange={event=>toggleCheck(row,event.target.checked)}/>
      <button type="button" aria-pressed={row.key===selected} disabled={blocked} onClick={()=>inspect(row.key)}
       draggable={calendar&&!blocked&&!cache[row.accountId]?.stale&&canSchedule(row)}
       onDragStart={event=>{dragKey.current=row.key;setDragging(true);event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',titleOf(row,t))}}
       onDragEnd={()=>{dragKey.current='';setDragging(false)}}>
       <Thumbnail row={row} remote={remoteThumbs}/>
       <span><strong>{titleOf(row,t)}</strong><small>{accountName(row.accountId)} · {statusLabel(t,row.status)} · {when(row.updated,en)}</small></span>
      </button>
     </li>)}
     {localResults.map(row=><li key={LOCAL+row.id}><button type="button" disabled={blocked}
      aria-pressed={selected===LOCAL+row.id} onClick={()=>inspect(LOCAL+row.id)}>
      <span><strong>{titleOf(row,t)}</strong><small>{t('本機草稿','Local draft')} · {when(row.updated,en)}</small></span>
     </button></li>)}
    </ul>
    {shown.length>limit&&<button type="button" onClick={()=>setLimit(limit+PAGE)}>{t('更多網站文章','More site posts')}</button>}
    {localVisible&&localMore&&!filter.status&&!filter.category&&!filter.tag&&<button type="button" disabled={localLoading}
     onClick={()=>setLocalOffset(local.length)}>{t('更多本機草稿','More local drafts')}</button>}
   </section>
   <section aria-label={t('文章詳細資料','Post details')}>
    {detail&&<>
     <h3>{titleOf(detail,t)}</h3>
     {post&&<p>{accountName(post.accountId)} · {statusLabel(t,post.status)}{post.date?' · '+scheduledLabel(post.date):''}</p>}
     <Thumbnail row={detail} remote={!!post&&remoteThumbs}/>
     <p>{excerpt(detail.html,500)}</p>
    </>}
    {localDraft&&<button type="button" disabled={blocked} onClick={()=>open(localDraft)}>{t('開啟草稿','Open draft')}</button>}
    {post&&destinations.length>0&&<div className="site-library-copy">
     <label>{t('複製到網站','Copy to site')}<select disabled={blocked} value={destination} onChange={event=>setDestination(event.target.value)}>
      <option value="">{t('選擇目的站','Select destination')}</option>
      {destinations.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
     </select></label>
     {destination&&<>
      <p>{t('建立一份未連結的本機草稿。請在發佈時手動選擇目的站。',
       'Creates an unlinked local draft. Select the destination manually when you publish.')}</p>
      <button type="button" disabled={blocked} onClick={copy}>{t('建立本機副本','Create local copy')}</button>
     </>}
    </div>}
    {calendar&&<div className="site-library-calendar">
     <h3>{t('改期至上午 9:00（本機時間）','Reschedule to 9:00 AM (local time)')}</h3>
     <p>{t('將已排程的文章拖到日期，或先選取文章再按日期。','Drag a scheduled post to a date, or select a post and press a date.')}</p>
     <div className="site-library-controls">
      {slots.map(slot=><button key={slot.value} type="button"
       disabled={blocked||(!dragging&&(!canSchedule(post)||cache[post.accountId]?.stale))}
       onDragOver={event=>{if(dragKey.current){event.preventDefault();event.dataTransfer.dropEffect='move'}}}
       onDrop={event=>drop(event,slot.value)}
       onClick={()=>{if(canSchedule(post))prepare([post],{date:slot.value})}}>
       {slot.date.toLocaleDateString(en?'en-US':'zh-TW',{weekday:'short',month:'short',day:'numeric'})}
      </button>)}
     </div>
    </div>}
    {batch&&!review&&selectedRows.length>0&&<form className="site-library-batch" onSubmit={event=>{event.preventDefault();prepare(selectedRows,form)}}>
     <h3>{t('批次更新 WordPress','Batch update WordPress')}</h3>
     <p>{t('分類與標籤輸入網站的項目 ID，以逗號分隔。標籤輸入 - 可清空。空白欄位保留原值。',
      'Enter site term IDs separated by commas. Use - to clear tags. Blank fields keep their current values.')}</p>
     {[[ 'categories',t('分類 ID','Category IDs')],['tags',t('標籤 ID','Tag IDs')],['author',t('作者 ID','Author ID')]].map(([key,label])=>
      <label key={key}>{label}<input value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/></label>)}
     {selectedRows.every(canSchedule)&&<label>{t('新時間（本機時間）','New time (local time)')}
      <input type="datetime-local" value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></label>}
     <button type="submit" disabled={busy||stale}>{t('檢視變更','Review changes')}</button>
     <button type="button" onClick={()=>setBatch(false)}>{t('取消','Cancel')}</button>
    </form>}
    {review&&<div className="site-library-review" aria-label={t('確認網站更新','Confirm site update')}>
     <h3>{t('確認寫入 WordPress','Confirm WordPress update')}</h3>
     <p>{accountName(review.plan.accountId)} · {accounts?.find(item=>item.id===review.plan.accountId)?.site}</p>
     <ul>{review.titles.map((title,index)=><li key={review.plan.items[index].id}>#{review.plan.items[index].id} {title}</li>)}</ul>
     <dl>{Object.entries(review.plan.changes).map(([key,value])=>
      <React.Fragment key={key}><dt>{{categories:t('取代分類','Replace categories'),tags:t('取代標籤','Replace tags'),
       author:t('作者 ID','Author ID'),date_gmt:t('新排程','New schedule')}[key]}</dt>
       <dd>{key==='date_gmt'?scheduledLabel(value):Array.isArray(value)?value.join(', ')||t('全部清除','Clear all'):value}</dd>
      </React.Fragment>)}</dl>
     <button type="button" disabled={busy} onClick={commit}>{t('確認更新網站','Confirm site update')}</button>
     <button type="button" disabled={busy} onClick={()=>setReview(null)}>{t('取消','Cancel')}</button>
    </div>}
    {results&&<div role={unconfirmed?'alert':'status'}>
     <p>{t('更新結果。請同步網站查看最新內容。','Update results. Sync the site to see current content.')}</p>
     <ul>{results.records.map((result,index)=><li key={result.id}>#{result.id} {results.titles[index]} ·
      {' '}{result.ok?t('已更新','Updated'):errorText(t,result.error)}</li>)}</ul>
    </div>}
    {alert&&<p role="alert">{alert}</p>}
    {notice&&<p role="status">{notice}</p>}
   </section>
  </div>
 </section>
}

export default SiteLibrary
