import React,{useEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Globe,RefreshCw,Search,Download,History,Tags,Save,Trash2,CalendarClock,FileText} from 'lucide-react'
import {Modal} from './Picture'
import {compare,hunks} from './article-center.js'
import {STATUS_FILTERS,SETTABLE,itemArgs,linksOnImport,toUtc,when,countText,statusProblem,statusLabel,errorText,acfText,acfChanges,termPayload,termProblem,termTree,descendants,confirmText} from './site-manager.js'
import './SiteManager.css'

const SHOWN=400
const ACCOUNT_KEY='siteManagerAccount'
const remembered=()=>{try{return localStorage.getItem(ACCOUNT_KEY)||''}catch{return ''}}
const remember=id=>{try{localStorage.setItem(ACCOUNT_KEY,id)}catch{}}

/** Accessible confirmation shown inside the dialog; Escape or Cancel declines. */
function Confirm({t,ask,done}){
 const no=useRef()
 useEffect(()=>{no.current?.focus()},[ask])
 return <div className="sm-confirm" role="alertdialog" aria-modal="true" aria-labelledby="sm-confirm-text" onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();e.preventDefault();done(false)}}}>
  <p id="sm-confirm-text">{ask.text}</p>
  <div className="sm-actions"><button type="button" ref={no} onClick={()=>done(false)}>{t('取消','Cancel')}</button><button type="button" className={ask.danger?'danger':'primary'} onClick={()=>done(true)}>{ask.danger?t('永久刪除','Delete permanently'):t('確定寫入','Write')}</button></div>
 </div>
}

/**
 * WordPress site manager: pages, drafts / scheduled / private items, custom post types, revision
 * comparison, taxonomy terms and ACF fields. Reads only on explicit actions; every write asks for
 * confirmation and is sent once. open(draft) receives the new local draft.
 */
export function SiteManager({t,close,open}){
 const en=t('','en')==='en'
 const untitled=t('（無標題）','(untitled)')
 const alive=useRef(true)
 useEffect(()=>()=>{alive.current=false},[])
 const [accounts,setAccounts]=useState(null),[accountId,setAccountId]=useState('')
 const [site,setSite]=useState(null),[tab,setTab]=useState('content')
 const [busy,setBusy]=useState(''),[msg,setMsg]=useState(null),[ask,setAsk]=useState(null)
 const say=(kind,text)=>alive.current&&setMsg(kind?{kind,text}:null)
 const fail=e=>say('warn',errorText(t,e))

 useEffect(()=>{invoke('accounts').then(all=>{
  if(!alive.current)return
  const list=Array.isArray(all)?all.filter(a=>a&&typeof a.id==='string'&&a.id):[]
  setAccounts(list)
  const keep=remembered()
  setAccountId((list.find(a=>a.id===keep)||list[0])?.id||'')
 },e=>{if(alive.current){setAccounts([]);fail(e)}})},[])

 // A long action that must not overlap another; ignores results after unmount.
 async function task(name,fn){
  if(busy)return
  setBusy(name);say(null)
  try{return await fn()}catch(e){fail(e)}finally{if(alive.current)setBusy('')}
 }
 function confirmWrite(text,run,danger=false){setAsk({accountId,text,run,danger})}
 async function answer(yes){const a=ask;setAsk(null);if(yes&&a&&a.accountId===accountId)await a.run()}

 // ---- Site ----
 function pickAccount(id){setAsk(null);setForm(null);setAccountId(id);setSite(null);setItems(null);setItem(null);setRevs(null);setTerms(null);say(null);if(id)remember(id)}
 const load=()=>task('site',async()=>{
  const s=await invoke('site_types',{accountId})
  if(!alive.current)return
  setSite(s);setKind(s.types?.[0]?.slug||'');setTaxonomy(s.taxonomies?.[0]?.slug||'');setItems(null);setItem(null);setTerms(null)
 })

 // ---- Content ----
 const [kind,setKind]=useState(''),[filter,setFilter]=useState({status:'any',search:''}),[items,setItems]=useState(null),[page,setPage]=useState(1)
 const [item,setItem]=useState(null),[revs,setRevs]=useState(null),[revId,setRevId]=useState(0)
 const [nextStatus,setNextStatus]=useState('draft'),[schedule,setSchedule]=useState(''),[acf,setAcf]=useState({})
 const kindInfo=site?.types?.find(k=>k.slug===kind)
 const list=(p=1)=>task('items',async()=>{
  const r=await invoke('site_items',itemArgs(accountId,kind,{...filter,page:p}))
  if(!alive.current)return
  setItems(r);setPage(r.page||p);setItem(null);setRevs(null)
 })
 const show=id=>task('item',async()=>{
  const r=await invoke('site_item',{accountId,kind,id})
  if(!alive.current)return
  showItem(r)
 })
 function showItem(r){
  setItem(r);setRevs(null);setRevId(0);setNextStatus(SETTABLE.includes(r.status)?r.status:'draft');setSchedule('')
  setAcf(r.acf&&typeof r.acf==='object'?Object.fromEntries(Object.entries(r.acf).map(([k,v])=>[k,acfText(v)])):{})
 }
 const importItem=(revision)=>task('import',async()=>{
  const args={accountId,kind,id:item.id};if(revision)args.revision=revision
  const r=await invoke('site_import',args)
  if(!alive.current||!r?.draft)return
  say('ok',r.linked?t('已匯入為新的已連結草稿。','Imported as a new linked draft.'):t('已匯入為新的本機副本。','Imported as a new local copy.'))
  open?.(r.draft)
 })
 const history=()=>task('revisions',async()=>{
  const r=await invoke('site_revisions',{accountId,kind,id:item.id})
  if(!alive.current)return
  setRevs(Array.isArray(r?.revisions)?r.revisions:[]);setRevId(r?.revisions?.[0]?.id||0)
 })
 function changeStatus(){
  const date=nextStatus==='future'?toUtc(schedule):''
  const problem=statusProblem(nextStatus,date)
  if(problem)return fail(problem)
  confirmWrite(confirmText(t,'status',{name:item.title,status:nextStatus}),()=>task('status',async()=>{
   const args={accountId,kind,id:item.id,status:nextStatus,expect:item.modified||'',confirm:true}
   if(date)args.date=date
   await invoke('site_status',args)
   const r=await invoke('site_item',{accountId,kind,id:item.id})
   if(!alive.current)return
   showItem(r);say('ok',t('狀態已更新。','Status updated.'))
  }))
 }
 function saveAcf(){
  const {fields,error}=acfChanges(item.acf,acf)
  if(error)return say('warn',t(`欄位「${error}」必須是有效的 JSON。`,`Field “${error}” must be valid JSON.`))
  const keys=Object.keys(fields)
  if(!keys.length)return say('warn',t('沒有變更的欄位。','No fields changed.'))
  confirmWrite(confirmText(t,'acf',{name:item.title,count:keys.length,keys:keys.join(', ')}),()=>task('acf',async()=>{
   await invoke('site_acf',{accountId,kind,id:item.id,fields,expect:item.modified||'',confirm:true})
   const r=await invoke('site_item',{accountId,kind,id:item.id})
   if(!alive.current)return
   showItem(r);say('ok',t('ACF 欄位已更新。','ACF fields updated.'))
  }))
 }
 const rev=revs?.find(r=>r.id===revId)
 const diff=rev&&item?compare({title:rev.title,html:rev.html},{title:item.title,html:item.html}):null
 const ops=diff?hunks(diff.diff.ops):[]

 // ---- Taxonomies ----
 const [taxonomy,setTaxonomy]=useState(''),[terms,setTerms]=useState(null),[termSearch,setTermSearch]=useState(''),[form,setForm]=useState(null)
 const taxInfo=site?.taxonomies?.find(x=>x.slug===taxonomy)
 const loadTerms=()=>task('terms',async()=>{
  const r=await invoke('site_terms',{accountId,taxonomy,search:termSearch.trim().slice(0,200),page:1})
  if(!alive.current)return
  setTerms(r);setForm(null)
 })
 function saveTerm(){
  const p=termPayload(form,!!terms?.hierarchical)
  const problem=termProblem(p)
  if(problem)return fail(problem)
  const name=p.name||form.original||''
  confirmWrite(confirmText(t,p.id?'term-edit':'term-new',{name}),()=>task('term',async()=>{
   await invoke('site_term_save',{accountId,taxonomy,term:p,confirm:true})
   if(!alive.current)return
   say('ok',p.id?t('分類項目已更新。','Term updated.'):t('分類項目已新增。','Term created.'))
   const r=await invoke('site_terms',{accountId,taxonomy,search:termSearch.trim().slice(0,200),page:1})
   if(alive.current){setTerms(r);setForm(null)}
  }))
 }
 function deleteTerm(term){
  confirmWrite(confirmText(t,'term-delete',{name:term.name}),()=>task('term',async()=>{
   await invoke('site_term_delete',{accountId,taxonomy,id:term.id,expect:term.name,confirm:true})
   if(!alive.current)return
   say('ok',t('分類項目已刪除。','Term deleted.'))
   setTerms(v=>v&&{...v,terms:v.terms.filter(x=>x.id!==term.id)});setForm(null)
  }),true)
 }
 const tree=termTree(terms?.terms)
 const blocked=form?.id?descendants(terms?.terms||[],form.id):new Set()

 const writing=['status','acf','term','import'].includes(busy)
 const account=accounts?.find(a=>a.id===accountId)
 return <Modal close={close} locked={writing||!!ask}>
 <div className="site-manager">
 <h2><Globe/>{t('網站管理','Site manager')}</h2>
 {accounts&&!accounts.length?<p className="sm-empty">{t('請先在「網站帳號」新增 WordPress 帳號。','Add a WordPress account in Site accounts first.')}</p>:<div className="sm-row">
  <select aria-label={t('帳號','Account')} value={accountId} disabled={!accounts||!!busy} onChange={e=>pickAccount(e.target.value)}>
   {(accounts||[]).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
  </select>
  <button type="button" disabled={!accountId||!!busy} onClick={load} title={t('只有按下時才會連線讀取網站。','Connects only when pressed.')}><RefreshCw className={busy==='site'?'spin':''}/>{site?t('重新載入','Reload'):t('連線讀取','Connect')}</button>
  {site&&<span className="sm-meta">{account?.settings?.site||site.site}</span>}
 </div>}
 {!site&&accounts?.length>0&&<p className="sm-empty">{t('按「連線讀取」載入網站的內容類型與分類法（唯讀）。','Press Connect to load the site’s content types and taxonomies (read-only).')}</p>}
 {site&&<>
 <div className="sm-tabs" role="tablist">
  <button type="button" role="tab" aria-selected={tab==='content'} className={tab==='content'?'on':''} onClick={()=>setTab('content')}><FileText/>{t('內容','Content')}</button>
  <button type="button" role="tab" aria-selected={tab==='terms'} className={tab==='terms'?'on':''} onClick={()=>setTab('terms')}><Tags/>{t('分類法','Taxonomies')}</button>
 </div>

 {tab==='content'&&<div className="sm-panes" role="tabpanel">
  <section className="sm-pane" aria-label={t('項目清單','Items')}>
   <div className="sm-row">
    <select aria-label={t('內容類型','Content type')} value={kind} disabled={!!busy} onChange={e=>{setKind(e.target.value);setItems(null);setItem(null)}}>
     {site.types.map(k=><option key={k.slug} value={k.slug}>{k.name}</option>)}
    </select>
    <select aria-label={t('狀態','Status')} value={filter.status} disabled={!!busy} onChange={e=>setFilter({...filter,status:e.target.value})}>
     {STATUS_FILTERS.map(s=><option key={s} value={s}>{statusLabel(t,s)}</option>)}
    </select>
   </div>
   <div className="sm-row">
    <label className="sm-search"><Search/><input type="search" value={filter.search} maxLength={200} aria-label={t('搜尋','Search')} placeholder={t('搜尋標題與內容','Search title and content')} onChange={e=>setFilter({...filter,search:e.target.value})} onKeyDown={e=>{if(e.key==='Enter')list(1)}}/></label>
    <button type="button" disabled={!kind||!!busy} onClick={()=>list(1)}>{busy==='items'?t('載入中…','Loading…'):t('列出','List')}</button>
   </div>

   <ul className="sm-list" role="listbox" aria-label={t('項目清單','Items')}>
    {(items?.items||[]).slice(0,SHOWN).map(i=><li key={i.id}><button type="button" role="option" aria-selected={item?.id===i.id} className={item?.id===i.id?'on':''} disabled={!!busy} onClick={()=>show(i.id)}>
     <b>{i.title||untitled}</b><small><span className={'sm-status '+i.status}>{statusLabel(t,i.status)}</span> #{i.id} · {when(i.modified,en)}</small></button></li>)}
   </ul>
   {items&&!items.items?.length&&<p className="sm-empty">{t('沒有符合的項目','No matching items')}</p>}
   {items&&items.pages>1&&<div className="sm-row sm-pager">
    <button type="button" disabled={!!busy||page<=1} onClick={()=>list(page-1)}>‹</button><span>{page} / {items.pages}</span><button type="button" disabled={!!busy||page>=items.pages} onClick={()=>list(page+1)}>›</button>
   </div>}
  </section>

  <section className="sm-pane sm-detail" aria-label={t('項目詳細','Item details')}>
   {!item&&<p className="sm-empty">{t('選擇一個項目以檢視、匯入、比對修訂或修改狀態。','Select an item to view, import, compare revisions or change its status.')}</p>}
   {item&&<>
    <h3>{item.title||untitled}</h3>
    <p className="sm-meta"><span className={'sm-status '+item.status}>{statusLabel(t,item.status)}</span> · #{item.id} · {t('修改','Modified')} {when(item.modified,en)}{item.link&&<> · {item.link}</>}</p>
    <div className="sm-actions">
     {item.link&&<button type="button" disabled={!!busy} onClick={()=>task('copy',async()=>{
      try{await navigator.clipboard.writeText(item.link);say('ok',t('已複製網址','URL copied'))}
      catch{say('warn',t('無法複製網址，請選取網址後手動複製。','Could not copy the URL. Select it and copy it manually.'))}
     })}>{t('複製網址','Copy URL')}</button>}
     <button type="button" disabled={!!busy} onClick={()=>importItem()} title={t('建立新的本機草稿，不會修改網站或既有草稿。','Creates a new local draft; the site and existing drafts are not changed.')}><Download/>{busy==='import'?t('匯入中…','Importing…'):linksOnImport(kind,null,!!kindInfo?.linkable)?t('匯入為新草稿（連結）','Import as new draft (linked)'):t('匯入為未連結副本','Import as unlinked copy')}</button>
     <button type="button" disabled={!!busy} onClick={history}><History/>{busy==='revisions'?t('載入中…','Loading…'):t('修訂歷史','Revisions')}</button>
    </div>

    <fieldset className="sm-box"><legend><CalendarClock/>{t('狀態','Status')}</legend>
     <div className="sm-row">
      <select aria-label={t('新狀態','New status')} value={nextStatus} disabled={!!busy} onChange={e=>setNextStatus(e.target.value)}>
       {SETTABLE.map(s=><option key={s} value={s}>{statusLabel(t,s)}</option>)}
      </select>
      {nextStatus==='future'&&<input type="datetime-local" aria-label={t('排程時間','Schedule time')} value={schedule} onChange={e=>setSchedule(e.target.value)}/>}
      <button type="button" disabled={!!busy||(nextStatus===item.status&&nextStatus!=='future')} onClick={changeStatus}><Save/>{t('套用','Apply')}</button>
     </div>
    </fieldset>

    {item.acf&&Object.keys(item.acf).length>0&&<fieldset className="sm-box"><legend>{t('ACF 欄位','ACF fields')}</legend>
     {Object.keys(item.acf).map(k=><label key={k} className="sm-field"><span>{k}</span>
      <textarea rows={typeof item.acf[k]==='string'&&!item.acf[k].includes('\n')?1:3} value={acf[k]??''} disabled={!!busy} onChange={e=>setAcf({...acf,[k]:e.target.value})}/></label>)}
     <p className="sm-meta">{t('非文字欄位以 JSON 編輯；只會送出有變更的欄位。','Non-text fields are edited as JSON; only changed fields are sent.')}</p>
     <div className="sm-actions"><button type="button" disabled={!!busy} onClick={saveAcf}><Save/>{t('儲存 ACF 欄位','Save ACF fields')}</button></div>
    </fieldset>}

    {revs&&<fieldset className="sm-box"><legend><History/>{t('修訂比較','Revision comparison')}</legend>
     {!revs.length?<p className="sm-empty">{t('沒有修訂紀錄','No revisions')}</p>:<>
     <div className="sm-row">
      <select aria-label={t('修訂版','Revision')} value={revId} onChange={e=>setRevId(Number(e.target.value))}>
       {revs.map(r=><option key={r.id} value={r.id}>{when(r.date,en)} · #{r.id}</option>)}
      </select>
      <button type="button" disabled={!!busy||!revId} onClick={()=>importItem(revId)} title={t('修訂版一律匯入為未連結的新草稿。','Revisions are always imported as new unlinked drafts.')}><Download/>{t('匯入此修訂版','Import revision')}</button>
     </div>
     {diff&&<div className="sm-diff">
      <p className="sm-meta">{diff.exact?t('與目前版本完全相同。','Identical to the current version.'):<>{!diff.title&&<span>{t('標題不同。','Titles differ.')} </span>}{!diff.html&&t(`內容：+${diff.diff.added} −${diff.diff.removed} 行（− 修訂版，+ 目前）`,`Content: +${diff.diff.added} −${diff.diff.removed} lines (− revision, + current)`)}</>}</p>
      {!diff.title&&<ol className="sm-ops"><li className="del">{rev.title}</li><li className="add">{item.title}</li></ol>}
      {!diff.html&&<ol className="sm-ops">{ops.slice(0,SHOWN).map((o,i)=>o.op==='…'?<li key={i} className="skip">{t(`… 相同 ${o.count} 行 …`,`… ${o.count} unchanged lines …`)}</li>:<li key={i} className={o.op==='+'?'add':o.op==='-'?'del':''}>{o.text}</li>)}</ol>}
     </div>}</>}
    </fieldset>}
   </>}
  </section>
 </div>}

 {tab==='terms'&&<div className="sm-panes" role="tabpanel">
  <section className="sm-pane" aria-label={t('分類項目','Terms')}>
   <div className="sm-row">
    <select aria-label={t('分類法','Taxonomy')} value={taxonomy} disabled={!!busy} onChange={e=>{setTaxonomy(e.target.value);setTerms(null);setForm(null)}}>
     {site.taxonomies.map(x=><option key={x.slug} value={x.slug}>{x.name}</option>)}
    </select>
    <label className="sm-search"><Search/><input type="search" value={termSearch} maxLength={200} aria-label={t('搜尋分類項目','Search terms')} onChange={e=>setTermSearch(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')loadTerms()}}/></label>
    <button type="button" disabled={!taxonomy||!!busy} onClick={loadTerms}>{busy==='terms'?t('載入中…','Loading…'):t('列出','List')}</button>
   </div>
   <ul className="sm-list" aria-label={t('分類項目','Terms')}>
    {tree.slice(0,SHOWN).map(x=><li key={x.id} className="sm-term" style={{paddingLeft:Math.min(x.depth,6)*14}}>
     <button type="button" disabled={!!busy} className={form?.id===x.id?'on':''} onClick={()=>setForm({id:x.id,name:x.name,original:x.name,slug:x.slug||'',description:x.description||'',parent:x.parent||0})}><b>{x.name}</b><small>{x.slug} · {countText(x.count??0,en)}</small></button>
     <button type="button" className="sm-icon" aria-label={t(`刪除 ${x.name}`,`Delete ${x.name}`)} disabled={!!busy} onClick={()=>deleteTerm(x)}><Trash2/></button>
    </li>)}
   </ul>
   {terms&&!terms.terms?.length&&<p className="sm-empty">{t('沒有分類項目','No terms')}</p>}
   {terms&&terms.pages>1&&<p className="sm-meta">{t('只顯示第一頁，請用搜尋縮小範圍。','Only the first page is shown; search to narrow it down.')}</p>}
   {terms&&<button type="button" disabled={!!busy} onClick={()=>setForm({name:'',slug:'',description:'',parent:0})}>{t('新增分類項目','New term')}</button>}
  </section>
  <section className="sm-pane sm-detail" aria-label={t('分類項目編輯','Term editor')}>
   {!form&&<p className="sm-empty">{t('選擇分類項目以編輯，或新增一個。','Select a term to edit, or create one.')}</p>}
   {form&&<form onSubmit={e=>{e.preventDefault();saveTerm()}}>
    <h3>{form.id?t(`編輯「${form.original}」`,`Edit “${form.original}”`):t(`新增到「${taxInfo?.name||taxonomy}」`,`New in “${taxInfo?.name||taxonomy}”`)}</h3>
    <label className="sm-field"><span>{t('名稱','Name')}</span><input value={form.name} maxLength={200} required={!form.id} onChange={e=>setForm({...form,name:e.target.value})}/></label>
    <label className="sm-field"><span>{t('代稱','Slug')}</span><input value={form.slug} maxLength={200} onChange={e=>setForm({...form,slug:e.target.value})}/></label>
    <label className="sm-field"><span>{t('描述','Description')}</span><textarea rows={3} value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/></label>
    {terms?.hierarchical&&<label className="sm-field"><span>{t('上層','Parent')}</span><select value={form.parent} onChange={e=>setForm({...form,parent:Number(e.target.value)})}>
     <option value={0}>{t('（無）','(none)')}</option>
     {tree.filter(x=>x.id!==form.id&&!blocked.has(x.id)).map(x=><option key={x.id} value={x.id}>{'— '.repeat(Math.min(x.depth,6))}{x.name}</option>)}
    </select></label>}
    <div className="sm-actions"><button type="submit" className="primary" disabled={!!busy}><Save/>{form.id?t('更新','Update'):t('新增','Create')}</button><button type="button" disabled={!!busy} onClick={()=>setForm(null)}>{t('取消','Cancel')}</button></div>
   </form>}
  </section>
 </div>}
 </>}

 {ask&&<Confirm t={t} ask={ask} done={answer}/>}
 {msg&&<p className={msg.kind==='ok'?'success':'warn'} role={msg.kind==='ok'?'status':'alert'}>{msg.text}</p>}
 <div className="row"><button type="button" disabled={writing||!!ask} onClick={close}>{t('關閉','Close')}</button></div>
 </div></Modal>
}
