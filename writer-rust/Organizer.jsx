import React,{useEffect,useMemo,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import {statusLabel} from './article-center.js'
import {blankFilter,calendarEvents,filterRows,monthDate,monthDays,organizerRows,revisionsDiff,timestamp} from './organizer.js'
import './Organizer.css'

const PAGE=40
const empty={metadata:{entries:{},folders:{}},local:[],remote:[],sites:{},unavailable:[]}

export default function Organizer({t,draft,close,open}){
 const locale=t('zh-TW','en-US')
 const loadError=t('??????????','Could not read the organizer.')
 const [filter,setFilter]=useState(blankFilter),[folder,setFolder]=useState(''),[folderName,setFolderName]=useState('')
 const [calendar,setCalendar]=useState(false),[month,setMonth]=useState(()=>monthDate(new Date(),0))
 const [snapshot,setSnapshot]=useState(empty),[metadata,setMetadata]=useState(empty.metadata)
 const [selected,setSelected]=useState(draft?.id?'local:'+draft.id:''),[tags,setTags]=useState('')
 const [busy,setBusy]=useState(''),[loading,setLoading]=useState(true),[error,setError]=useState('')
 const [versions,setVersions]=useState([]),[before,setBefore]=useState(1),[after,setAfter]=useState(0),[limit,setLimit]=useState(PAGE)
 const mounted=useRef(false),mutation=useRef(0),working=useRef(false)
 const query=calendar?'':filter.query.trim()
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
 useEffect(()=>{
  let active=true
  const stamp=mutation.current
  setLoading(true)
  setError('')
  const timer=setTimeout(async()=>{
   try{
    const result=await invoke('organizer_load',{query})
    if(!active)return
    setSnapshot(result)
    if(stamp===mutation.current&&!working.current)setMetadata(result.metadata)
   }catch{
    if(active)setError(t('無法讀取文章整理器。','Could not read the organizer.'))
   }finally{
    if(active)setLoading(false)
   }
  },query?200:0)
  return()=>{active=false;clearTimeout(timer)}
 },[query,loadError])

 const rows=useMemo(()=>organizerRows(snapshot),[snapshot])
 const shown=useMemo(()=>filterRows(rows,metadata.entries,filter),[rows,metadata.entries,filter])
 const row=rows.find(item=>item.key===selected)
 const labels=metadata.entries[selected]
 const siteLabel=site=>snapshot.sites[site]||site
 const title=item=>item.title||t('未命名','Untitled')
 const dateLabel=date=>new Date(date).toLocaleString(locale)
 const scheduled=useMemo(()=>calendar?calendarEvents(filterRows(rows,metadata.entries,{...filter,site:''}),localStorage):[],[calendar,rows,metadata.entries,filter])
 const events=filter.site?scheduled.filter(event=>event.site===filter.site):scheduled
 const days=monthDays(month)
 const comparison=useMemo(()=>revisionsDiff(versions[before],versions[after]),[versions,before,after])
 const sites=[...new Set([...Object.keys(snapshot.sites),...rows.map(item=>item.site),...scheduled.map(event=>event.site),filter.site])].filter(Boolean).sort()
 const availableTags=[...new Set([...rows.flatMap(item=>item.tags),...Object.values(metadata.entries).flatMap(item=>item.tags),filter.tag])].filter(Boolean).sort()

 useEffect(()=>{setLimit(PAGE)},[filter,calendar])
 useEffect(()=>{setTags((labels?.tags||[]).join(', '))},[selected,labels])
 useEffect(()=>{setVersions([]);setBefore(1);setAfter(0)},[selected])

 async function run(name,job){
  if(working.current)return
  working.current=true
  setBusy(name)
  setError('')
  try{await job()}catch{
   if(mounted.current)setError(t('操作失敗，請確認資料仍存在後再試一次。','The action failed. Check that the data is still available and try again.'))
  }finally{
   working.current=false
   if(mounted.current)setBusy('')
  }
 }
 function change(update,onSaved){
  return run('write',async()=>{
   const next=await invoke('organizer_update',{change:update})
   mutation.current++
   if(mounted.current){setMetadata(next);onSaved?.()}
  })
 }
 function editFilter(update){
  setFolder('')
  setFilter(current=>({...current,...update}))
 }
 function chooseFolder(name){
  setFolder(name)
  setFolderName(name)
  setFilter({...blankFilter,...metadata.folders[name]})
 }
 function showDraft(item){
  return run('open',async()=>{
   const [fullDraft]=await invoke('organizer_draft',{id:item.id,versions:false})
   if(mounted.current&&fullDraft?.id===item.id&&typeof fullDraft.html==='string')open(fullDraft)
  })
 }
 function loadVersions(item){
  return run('versions',async()=>{
   const history=await invoke('organizer_draft',{id:item.id,versions:true})
   if(mounted.current)setVersions(history)
  })
 }
 function cacheStatus(item){
  return <span>{statusLabel(t,item.status)} · {item.cachedAt
   ?t('快取於 ','Cached ')+dateLabel(item.cachedAt*1000)
   :t('快取日期不明','Cache date unknown')}</span>
 }
 function eventButton(event){
  return <button type="button" key={event.key} disabled={!!busy} onClick={()=>setSelected(event.row.key)}>
   {event.date?new Date(event.date).toLocaleTimeString(locale,{hour:'2-digit',minute:'2-digit'})+' ':''}{title(event.row)}
   <small>{siteLabel(event.site)} · {event.row.source==='remote'
    ?cacheStatus(event.row)
    :t('本機計畫','Local plan')+' · '+statusLabel(t,event.status)}</small>
  </button>
 }

 return <Modal close={close}>
  <div className="writer-organizer">
   <h2>{t('文章整理器','Organizer')}</h2>
   <div className="org-controls">
    <button type="button" aria-pressed={!calendar} onClick={()=>setCalendar(false)}>{t('搜尋','Search')}</button>
    <button type="button" aria-pressed={calendar} onClick={()=>setCalendar(true)}>{t('發布行事曆','Publishing calendar')}</button>
    {!calendar&&<input aria-label={t('搜尋標題與全文','Search titles and article text')} placeholder={t('搜尋標題與全文','Search titles and article text')} maxLength={200} value={filter.query} onChange={e=>editFilter({query:e.target.value})}/>}
    <label>{t('網站','Site')} <select value={filter.site} onChange={e=>editFilter({site:e.target.value})}>
     <option value="">{t('所有網站','All sites')}</option>
     {sites.map(site=><option key={site} value={site}>{siteLabel(site)}</option>)}
    </select></label>
    <label>{t('來源','Source')} <select value={filter.source} onChange={e=>editFilter({source:e.target.value})}>
     <option value="">{t('全部','All')}</option>
     <option value="local">{t('本機草稿','Local drafts')}</option>
     <option value="remote">{t('WordPress 快取','Cached WordPress')}</option>
    </select></label>
    <label>{t('標籤','Tag')} <select value={filter.tag} onChange={e=>editFilter({tag:e.target.value})}>
     <option value="">{t('全部','All')}</option>
     {availableTags.map(tag=><option key={tag} value={tag}>{tag}</option>)}
    </select></label>
    <label><input type="checkbox" checked={filter.starred} onChange={e=>editFilter({starred:e.target.checked})}/>{t('星號','Starred')}</label>
    <label><input type="checkbox" checked={filter.archived} onChange={e=>editFilter({archived:e.target.checked})}/>{t('封存','Archived')}</label>
   </div>
   {!calendar&&<div className="org-controls">
    <label>{t('智慧資料夾','Smart folder')} <select value={folder} onChange={e=>chooseFolder(e.target.value)}>
     <option value="">{t('自訂篩選','Custom filters')}</option>
     {Object.keys(metadata.folders).sort().map(name=><option key={name} value={name}>{name}</option>)}
    </select></label>
    <input aria-label={t('資料夾名稱','Folder name')} placeholder={t('資料夾名稱','Folder name')} maxLength={80} value={folderName} onChange={e=>setFolderName(e.target.value)}/>
    <button type="button" disabled={!!busy||!folderName.trim()} onClick={()=>change({kind:'save_folder',name:folderName,filter},()=>setFolder(folderName.trim()))}>{t('儲存目前搜尋','Save current search')}</button>
    {folder&&<button type="button" disabled={!!busy} onClick={()=>change({kind:'delete_folder',name:folder},()=>{setFolder('');setFolderName('')})}>{t('移除資料夾','Remove folder')}</button>}
   </div>}
   {snapshot.unavailable.length>0&&<small>{t('沒有可用的 WordPress 快取：','No usable WordPress cache for ')}{snapshot.unavailable.join(', ')}</small>}
   {error&&<p role="alert">{error}</p>}
   {loading?<p role="status">{t('載入中…','Loading…')}</p>:calendar?<section>
    <div className="org-controls">
     <button type="button" onClick={()=>setMonth(monthDate(month,-1))}>{t('上個月','Previous month')}</button>
     <strong>{month.toLocaleDateString(locale,{year:'numeric',month:'long'})}</strong>
     <button type="button" onClick={()=>setMonth(monthDate(month,1))}>{t('下個月','Next month')}</button>
    </div>
    <div className="org-calendar">
     {days.slice(0,7).map((_,i)=><strong key={i}>{new Date(2024,0,7+i).toLocaleDateString(locale,{weekday:'short'})}</strong>)}
     {Array.from({length:days[0].getDay()},(_,i)=><div aria-hidden="true" key={'blank'+i}/>)}
     {days.map(day=><div className="org-day" key={day.getDate()}>
      <time dateTime={day.toLocaleDateString('sv-SE')}>{day.getDate()}</time>
      {events.filter(event=>event.date&&new Date(event.date).toDateString()===day.toDateString()).map(eventButton)}
     </div>)}
    </div>
    {events.some(event=>!event.date)&&<section className="org-undated">
     <h3>{t('快取中缺少排程日期','Cached schedule date unavailable')}</h3>
     {events.filter(event=>!event.date).map(eventButton)}
    </section>}
   </section>:<section className="org-results" aria-label={t('搜尋結果','Search results')}>
    {shown.slice(0,limit).map(item=><button type="button" key={item.key} disabled={!!busy} aria-pressed={item.key===selected} onClick={()=>setSelected(item.key)}>
     <strong>{metadata.entries[item.key]?.starred?'★ ':''}{title(item)}</strong>
     <small>{item.source==='local'?t('本機草稿','Local draft'):item.account}{item.site&&(' · '+item.site)}</small>
     {item.source==='remote'&&<small>{cacheStatus(item)}</small>}
     {item.excerpt&&<span>{item.excerpt}</span>}
    </button>)}
    {shown.length>limit&&<button type="button" onClick={()=>setLimit(limit+PAGE)}>{t('顯示更多','Show more')}</button>}
    {shown.length===0&&<p>{t('沒有符合的文章。','No matching articles.')}</p>}
   </section>}
   {row&&!loading&&<section className="org-detail" aria-label={t('文章詳細資料','Article details')}>
    <h3>{title(row)}</h3>
    {row.pending&&<p>{t('上次發布結果未確認。','Last publish outcome is unconfirmed.')}</p>}
    <div className="org-controls">
     {row.source==='local'&&<>
      <button type="button" disabled={!!busy} onClick={()=>showDraft(row)}>{t('開啟草稿','Open draft')}</button>
      <button type="button" disabled={!!busy} onClick={()=>loadVersions(row)}>{t('版本比較','Compare versions')}</button>
     </>}
     <button type="button" disabled={!!busy} aria-pressed={!!labels?.starred} onClick={()=>change({kind:'star',key:selected,value:!labels?.starred})}>{t('星號','Star')}</button>
     <button type="button" disabled={!!busy} onClick={()=>change({kind:'archive',key:selected,value:!labels?.archived})}>{labels?.archived?t('取消封存','Unarchive'):t('封存','Archive')}</button>
     <input aria-label={t('本機標籤，以逗號分隔','Local tags separated by commas')} value={tags} onChange={e=>setTags(e.target.value)}/>
     <button type="button" disabled={!!busy} onClick={()=>change({kind:'tags',key:selected,tags:tags.split(/[,，]/).map(s=>s.trim()).filter(Boolean)})}>{t('儲存標籤','Save tags')}</button>
    </div>
    {versions.length===1&&<p>{t('只有一個已儲存版本。','There is one saved version.')}</p>}
    {versions.length>1&&<>
     <div className="org-controls">{[[t('從','From'),before,setBefore],[t('到','To'),after,setAfter]].map(([label,index,set])=><label key={label}>
      {label} <select value={index} onChange={e=>set(Number(e.target.value))}>
       {versions.map((version,i)=><option key={i} value={i}>{version.revision} · {dateLabel(timestamp(version.updated))}</option>)}
      </select>
     </label>)}</div>
     {comparison&&<div className="org-diff">
      {!comparison.title&&<p>{versions[before].title} → {versions[after].title}</p>}
      {comparison.spacing&&<p>{t('HTML 有格式間距差異。','HTML spacing differs.')}</p>}
      {comparison.exact&&<p>{t('內容相同。','Contents match.')}</p>}
      {!comparison.html&&<pre>{comparison.lines.map((line,i)=><span key={i} data-op={line.op}>
       {line.count===undefined?line.op+' '+line.text:t('… 未變更行數 ','… unchanged lines ')+line.count}
      </span>)}</pre>}
     </div>}
    </>}
   </section>}
  </div>
 </Modal>
}
