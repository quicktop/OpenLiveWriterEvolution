import {NewCategories} from './NewCategories.jsx'
import React,{useEffect,useMemo,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {ChevronDown,ChevronRight,RefreshCw,CalendarClock} from 'lucide-react'
import {accountBinding,postAccount,rememberPostAccount,publishPreferencesKey,readPublishPreferences,
 writePublishPreferences,categoryTree,fromPost,mergeRemoteForm,termNames,tagChoices,addTag} from './publish-options'
import './PostProperties.css'

export function PostProperties({id,t,more,accounts,reload}){
 const compact='(max-height:520px), (max-width:720px)'
 const preferred=()=>localStorage.getItem('writer.properties.closed')==='1'
 const [collapsed,collapse]=useState(()=>preferred()||!!window.matchMedia?.(compact)?.matches)
 useEffect(()=>{
  const media=window.matchMedia?.(compact)
  const adjust=()=>collapse(media.matches||preferred())
  media?.addEventListener?.('change',adjust)
  return ()=>media?.removeEventListener?.('change',adjust)
 },[])
 const [context,setContext]=useState(null)
 useEffect(()=>{
  if(!id||reload)return
  let active=true
  Promise.all([invoke('accounts'),invoke('remote',{id})]).then(([all,remote])=>{
   if(!active)return
   const choices=all.filter(a=>!remote.site||publishPreferencesKey(id,a.settings.site)===publishPreferencesKey(id,remote.site))
   setContext({choices,remote,account:postAccount(id,choices,remote)})
  }).catch(()=>{if(active)setContext({failed:true})})
  return ()=>{active=false}
 },[id,reload])
 const a=context?.account
 const Toggle=collapsed?ChevronRight:ChevronDown
 const label=t('文章屬性','Post properties')
 return <section className="post-props" aria-label={label}>
  <button className="pp-fold" aria-label={label} title={label} aria-expanded={!collapsed} onClick={()=>{
   collapse(!collapsed);localStorage.setItem('writer.properties.closed',collapsed?'0':'1')
  }}><Toggle size={15}/>{collapsed&&label}</button>
  {!collapsed&&<>
   {!id?<span>{t('儲存草稿後可設定分類、標籤及排程','Save a draft to set categories, tags and schedule')}</span>
    :!context||reload?<span>{t('讀取中…','Loading…')}</span>
    :context.failed?<span role="alert">{t('無法讀取文章屬性','Could not read post properties')}</span>
    :<>
     {context.choices.length?<select className="pp-site" aria-label={t('網站帳號','Site account')} title={a?.settings.site} value={a?.id||''} onChange={e=>{
      const account=context.choices.find(x=>x.id===e.target.value)
      try{rememberPostAccount(id,account);setContext({...context,account})}catch{setContext({failed:true})}
     }}>
      {!a&&<option disabled value="">{t('選擇網站','Select site')}</option>}
      {context.choices.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
     </select>:<button onClick={accounts}>{t('設定網站帳號','Set up site account')}</button>}
     {a&&<Fields key={accountBinding(a)} t={t} id={id} account={a} remote={context.remote}/>}
    </>}
   <button className="pp-more" disabled={!more} onClick={more||undefined}>{t('更多設定…','More settings…')}</button>
  </>}
 </section>
}

function Fields({t,id,account,remote}){
 const key=publishPreferencesKey(id,account.settings.site)
 const [prefs,update]=useState(()=>readPublishPreferences(localStorage,key))
 const [meta,setMeta]=useState(null),[loading,setLoading]=useState(false),[problem,warn]=useState('')
 const [panel,show]=useState(''),[filter,search]=useState('')
 const host=useRef(null),input=useRef(null),seq=useRef(0)
 const post=remote.kind==='post'&&!remote.pending?remote.post||0:0
 const linked=!!remote.post||remote.pending
 const ready=!linked||!!meta?.post
 const tree=useMemo(()=>categoryTree(meta?.categories),[meta])
 const form=mergeRemoteForm(fromPost(meta?.post,meta||{}),prefs.form,prefs.touched)
 const names=[...form.categories.map(id=>tree.find(c=>c.id===id)?.name||'#'+id),...termNames(form.newCategories)]
 const active=termNames(form.tags)
 const known=meta?.tags||[]
 const complete=known.some(x=>x.name.toLowerCase()===active.at(-1)?.toLowerCase())
 const tagInput=complete?form.tags+',':form.tags
 const suggestions=tagChoices(tagInput,known)
 async function refresh(){
  const token=++seq.current
  setLoading(true);warn('')
  try{
   const result=await invoke('publish_options',{settings:account.settings,accountId:account.id,id})
   if(token===seq.current)setMeta({...result,online:true})
  }catch{if(token===seq.current)warn('network')}
  finally{if(token===seq.current)setLoading(false)}
 }
 useEffect(()=>{
  const token=++seq.current
  invoke('cached_terms',{accountId:account.id,post}).catch(()=>null).then(cache=>{
   if(token!==seq.current)return
   if(cache)setMeta(cache)
   if(post&&account.stored?.password&&sessionStorage.getItem('writer.open.'+id)===accountBinding(account))refresh()
  })
  const sync=e=>{if(e.key===key)update(readPublishPreferences(localStorage,key))}
  window.addEventListener('storage',sync)
  return ()=>{seq.current++;window.removeEventListener('storage',sync)}
 },[])
 useEffect(()=>{
  if(!panel)return
  const outside=e=>{if(!host.current?.contains(e.target))show('')}
  document.addEventListener('pointerdown',outside,true)
  return ()=>document.removeEventListener('pointerdown',outside,true)
 },[panel])
 function edit(field,patch){
  const previous=readPublishPreferences(localStorage,key)
  const next={...previous,form:{...mergeRemoteForm(form,previous.form,previous.touched),...patch},touched:new Set(previous.touched).add(field)}
  try{
   if(!key)throw Error()
   rememberPostAccount(id,account)
   writePublishPreferences(localStorage,key,next)
   update(next);if(problem==='disk')warn('')
  }catch{warn('disk')}
 }
 function toggle(name){
  show(panel===name?'':name)
  if(name==='cats'&&panel!=='cats'&&!meta?.online&&!loading&&account.stored?.password)refresh()
 }
 const reloadText=t('讀取網站分類與標籤（唯讀）','Load categories and tags (read-only)')
 const status=problem==='disk'?t('設定未儲存','Not saved'):problem?t('讀取失敗，請檢查帳號','Check account'):loading?t('讀取中…','Loading…'):!ready?t('請讀取網站資料','Load site data'):meta&&!meta.online?t('快取','Cached'):''
 const tagLabel=t('標籤','Tags')
 return <div className="pp-fields" ref={host} onKeyDown={e=>{if(e.key==='Escape'){show('');e.stopPropagation()}}} onBlur={e=>{if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget))show('')}}>
  <button className="pp-refresh" onClick={refresh} disabled={loading||remote.pending} title={reloadText} aria-label={reloadText}><RefreshCw size={14}/>{status}</button>
  {(!linked||!remote.kind||remote.kind==='post')&&<>
   <div className="pp-categories">
    <button disabled={!ready} aria-expanded={panel==='cats'} onClick={()=>toggle('cats')} title={names.join(', ')}>
     <span>{t('分類','Categories')}{names.length?' · '+names.join(', '):''}</span><ChevronDown size={14}/>
    </button>
    {panel==='cats'&&<div className="pp-popup">
     <input type="search" placeholder={t('搜尋分類','Search categories')} value={filter} onChange={e=>search(e.target.value)}/>
     <div className="pp-list">{tree.filter(c=>c.name.toLowerCase().includes(filter.trim().toLowerCase())).map(c=>
      <label key={c.id} style={{paddingInlineStart:Math.min(6,c.depth)*14+5}}><input type="checkbox" checked={form.categories.includes(c.id)} onChange={e=>edit('categories',{categories:e.target.checked?[...form.categories,c.id]:form.categories.filter(x=>x!==c.id)})}/><span>{c.name}</span></label>)}
      {!tree.length&&<button disabled={loading} onClick={refresh}>{reloadText}</button>}
     </div>
   <NewCategories t={t} form={form} tree={tree} change={patch=>edit('categories',patch)}/>
    </div>}
   </div>
   <div className="pp-tags">
    <input ref={input} disabled={!ready} aria-label={tagLabel} value={form.tags} placeholder={t('標籤，以逗號分隔','Tags, comma separated')} onFocus={()=>{show('tags');if(!meta?.online&&!loading&&account.stored?.password)refresh()}} onClick={()=>show('tags')} onChange={e=>{edit('tags',{tags:e.target.value});show('tags')}}/>
    {panel==='tags'&&<div className="pp-popup">
     {active.length>0&&<div>{active.map(tag=><button key={tag} onClick={()=>edit('tags',{tags:active.filter(x=>x!==tag).join(', ')+ (active.length>1?', ':'')})}>{tag} ×</button>)}</div>}
     {!!form.tagIds.length&&<div>{t('另保留未列出的標籤','Also keeping unlisted tags')} {form.tagIds.map(id=>'#'+id).join(', ')}</div>}
     {suggestions.length>0?<><small>{meta?.online?t('熱門標籤與建議','Popular tags and suggestions'):t('快取標籤','Cached tags')}</small><div>{suggestions.map(x=><button key={x.id} onMouseDown={e=>e.preventDefault()} onClick={()=>{edit('tags',{tags:addTag(tagInput,x.name)});input.current.focus()}}>{x.name}</button>)}</div></>:null}
     {!meta?.online&&<button disabled={loading} onClick={refresh}>{reloadText}</button>}
    </div>}
   </div>
  </>}
  <div className="pp-date">
   <button title={t('設定發布日期，不會送出文章','Set publication date without posting')} disabled={!ready} aria-expanded={panel==='date'} onClick={()=>toggle('date')}><CalendarClock size={15}/><span>{form.date?form.date.replace('T',' '):linked&&!prefs.touched.has('date')?t('保留日期','Keep date'):t('立即發布','Publish now')}</span><ChevronDown size={13}/></button>
   {panel==='date'&&<div className="pp-popup">
    <label>{t('排程時間（本機時間）','Schedule (local time)')}<input type="datetime-local" value={form.date} onChange={e=>edit('date',{date:e.target.value})}/></label>
    {form.date&&<button onClick={()=>edit('date',{date:''})}>{t('清除排程','Clear schedule')}</button>}
    <small>{t('僅儲存設定。請到發布視窗選擇發布並確認。','Settings only. Select Publish and confirm in the publish dialog.')}</small>
   </div>}
  </div>
 </div>
}
