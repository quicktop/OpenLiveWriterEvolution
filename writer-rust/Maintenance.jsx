// #16 文庫維護對話框：歷史保留、未使用附件隔離／還原、完整性檢查。
// Library maintenance dialog. Nothing runs automatically: every change is
// previewed, then confirmed explicitly, and can be restored afterwards.
//
// Maintenance({t, close, refresh, keep})
//   t(zh,en)   翻譯 / translate
//   close()    關閉 / close the dialog
//   refresh()  可省略：套用或還原後通知父層重新載入文章清單 / optional, after any change
//   keep       可省略：目前開啟中的草稿（字串或 {title,html}），其附件一律受保護
//              optional open drafts (strings or {title,html}) whose attachments stay protected
import React,{useCallback,useEffect,useMemo,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture.jsx'
import {DEFAULT_POLICY,POLICY_LIMITS,normalizePolicy,samePolicy,keepTexts,formatBytes,formatTime,batchTime,errorText,integrityRows,confirmText,backendPolicy} from './maintenance.js'
import './maintenance.css'

const storage=()=>{try{return globalThis.localStorage}catch{return undefined}}

export function Maintenance({t,close,refresh,keep}){
 const [tab,setTab]=useState('history')
 const [form,setForm]=useState(DEFAULT_POLICY)
 const [data,setData]=useState(null)
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 const [notice,setNotice]=useState('')
 const [pending,setPending]=useState(null)
 const [ack,setAck]=useState(false)
 const [report,setReport]=useState(null)
 const texts=useCallback(()=>keepTexts({storage:storage(),extra:Array.isArray(keep)?keep:[]}),[keep])

 const load=useCallback(async(policy)=>{
  setBusy(true);setError('');setPending(null)
  try{
   const o=await invoke('maintenance_overview',{policy:policy?backendPolicy(policy):null,keep:texts()})
   setData(o);if(!policy)setForm(normalizePolicy(o.policy))
   return o
  }catch(e){setError(errorText(e,t))}finally{setBusy(false)}
 },[t,texts])
 useEffect(()=>{load()},[])

 const previewed=data&&samePolicy(data.policy,normalizePolicy(form))
 const run=async(fn,done)=>{
  setBusy(true);setError('');setNotice('')
  let msg='',err=''
  try{const r=await fn();if(done)msg=done(r);refresh?.()}
  catch(e){err=errorText(e,t)}
  setPending(null);setAck(false)
  // 不論成敗都重新預覽，避免沿用過期的 token。Always re-preview so no stale token is reused.
  await load(data?.policy)
  if(err)setError(err)
  if(msg)setNotice(msg)
 }
 const apply=()=>{
  if(!pending||!data)return
  const policy=backendPolicy(data.policy)
  if(pending.kind==='archive')return run(()=>invoke('maintenance_archive_history',{policy,at:data.at,token:data.history.token}),
   b=>b?t('已封存舊版本。','Old versions archived.'):t('沒有需要封存的版本。','Nothing to archive.'))
  if(pending.kind==='quarantine')return run(()=>invoke('maintenance_quarantine',{policy,at:data.at,token:data.attachments.token,keep:texts()}),
   r=>t(`已隔離 ${r.moved} 個附件`,`Quarantined ${r.moved} attachments`)+(r.skipped||r.returned?t(`，${r.skipped+r.returned} 個保留原處。`,`; ${r.skipped+r.returned} left in place.`):'.'))
  if(pending.kind==='restoreHistory')return run(()=>invoke('maintenance_restore_history',{batch:pending.batch}),
   n=>t(`已還原 ${n} 個版本。`,`Restored ${n} versions.`))
  if(pending.kind==='restoreFiles')return run(()=>invoke('maintenance_restore_attachments',{batch:pending.batch}),
   r=>t(`已還原 ${r.restored} 個附件`,`Restored ${r.restored} attachments`)+(r.kept?t(`，${r.kept} 個因同名檔案不同而留在隔離區。`,`; ${r.kept} stay in quarantine (a different file has that name).`):'.'))
 }
 const savePolicy=async()=>{
  setBusy(true);setError('')
  try{const p=await invoke('maintenance_save_policy',{policy:backendPolicy(form)});setForm(normalizePolicy(p));setNotice(t('已儲存保留設定。','Retention settings saved.'))}
  catch(e){setError(errorText(e,t))}finally{setBusy(false)}
 }
 const check=async()=>{
  setBusy(true);setError('');setReport(null)
  try{setReport(await invoke('maintenance_integrity'))}catch(e){setError(errorText(e,t))}finally{setBusy(false)}
 }
 const ask=action=>{setPending(action);setAck(false);setNotice('')}
 const rows=useMemo(()=>integrityRows(report,t),[report,t])
 const field=(key,zh,en)=><label key={key}>{t(zh,en)}
  <input type="number" min={POLICY_LIMITS[key][0]} max={POLICY_LIMITS[key][1]} value={form[key]} disabled={busy}
   onChange={e=>setForm(f=>({...f,[key]:e.target.value}))} onBlur={()=>setForm(f=>normalizePolicy(f))}/></label>

 const h=data?.history,a=data?.attachments
 return <Modal close={close} locked={busy}><div className="maint" aria-busy={busy}>
  <h2>{t('文庫維護','Library maintenance')}</h2>
  <p className="maint-lead">{t('所有動作都需要先預覽並確認；資料只會被搬移，不會刪除，可隨時還原。不會連線到任何網站。',
   'Every action is previewed and confirmed first. Data is only moved, never deleted, and can be restored. No site is contacted.')}</p>
  <div className="maint-tabs" role="tablist">
   {[['history','歷史保留','History'],['files','未使用附件','Unused attachments'],['check','完整性檢查','Integrity']].map(([k,zh,en])=>
    <button key={k} role="tab" aria-selected={tab===k} className={tab===k?'on':''} onClick={()=>{setTab(k);setPending(null)}}>{t(zh,en)}</button>)}
  </div>
  {error&&<p className="maint-error" role="alert">{error}</p>}
  {notice&&<p className="maint-notice" role="status">{notice}</p>}

  {tab!=='check'&&<fieldset className="maint-policy">
   <div className="fields">
    {field('keepVersions','每篇至少保留的最新版本數','Newest versions kept per draft')}
    {field('keepDays','保留最近幾天內的版本','Keep versions from the last N days')}
    {field('graceDays','附件寬限天數（較新的不隔離）','Attachment grace period (days)')}
   </div>
   <div className="row">
    <button disabled={busy} onClick={()=>load(normalizePolicy(form))}>{t('預覽','Preview')}</button>
    <button disabled={busy} onClick={savePolicy}>{t('儲存為預設','Save as default')}</button>
   </div>
  </fieldset>}

  {tab==='history'&&h&&<section className="maint-section">
   <p>{t(`可封存 ${h.count} 個舊版本（${formatBytes(h.bytes)}），保留 ${h.kept} 個。目前版本、最新版本與無目前草稿的歷史一律保留。`,
    `${h.count} old versions (${formatBytes(h.bytes)}) can be archived; ${h.kept} stay. Current drafts, newest versions and history without a current draft are always kept.`)}</p>
   {h.items.length>0&&<ul className="maint-list">{h.items.map(v=><li key={v.seq}><b>{v.title||t('（無標題）','(untitled)')}</b> · r{v.revision} · {formatTime(v.updated)} · {formatBytes(v.bytes)}</li>)}
    {h.count>h.items.length&&<li className="maint-more">{t(`還有 ${h.count-h.items.length} 個…`,`${h.count-h.items.length} more…`)}</li>}</ul>}
   <div className="row"><button className="primary" disabled={busy||!previewed||!h.count} onClick={()=>ask({kind:'archive',count:h.count,bytes:h.bytes})}>{t('封存舊版本…','Archive old versions…')}</button></div>
   {data.archives.length>0&&<><h3>{t('歷史封存','History archive')}</h3><ul className="maint-list">{data.archives.map(b=><li key={b.batch}>
    {formatTime(b.archived)} · {t(`${b.count} 個版本`,`${b.count} versions`)} · {formatBytes(b.bytes)}
    <button disabled={busy} onClick={()=>ask({kind:'restoreHistory',batch:b.batch})}>{t('還原','Restore')}</button></li>)}</ul></>}
  </section>}

  {tab==='files'&&a&&<section className="maint-section">
   <p>{t(`未使用附件 ${a.count} 個（${formatBytes(a.bytes)}）。受引用 ${a.referenced} 個、寬限期內 ${a.recent} 個、其他檔案 ${a.other} 個不會被移動。`,
    `${a.count} unused attachments (${formatBytes(a.bytes)}). ${a.referenced} referenced, ${a.recent} within the grace period and ${a.other} other files are never moved.`)}</p>
   <p className="maint-hint">{t('受保護：目前草稿、所有歷史版本、封存、原圖、發佈狀態檔、開啟中的編輯與當機復原內容引用的附件。',
    'Protected: attachments referenced by current drafts, all history, the archive, kept originals, publish state files, open editors and crash-recovery content.')}</p>
   {a.items.length>0&&<ul className="maint-list">{a.items.map(f=><li key={f.name}><code>{f.name.slice(0,12)}…{f.name.slice(f.name.indexOf('.'))}</code> · {formatTime(f.modified)} · {formatBytes(f.bytes)}</li>)}
    {a.count>a.items.length&&<li className="maint-more">{t(`還有 ${a.count-a.items.length} 個…`,`${a.count-a.items.length} more…`)}</li>}</ul>}
   <div className="row"><button className="primary" disabled={busy||!previewed||!a.count} onClick={()=>ask({kind:'quarantine',count:a.count,bytes:a.bytes})}>{t('移入隔離區…','Move to quarantine…')}</button></div>
   {data.quarantine.length>0&&<><h3>{t('隔離區','Quarantine')}</h3><ul className="maint-list">{data.quarantine.map(b=><li key={b.batch}>
    {formatTime(batchTime(b.batch))} · {t(`${b.count} 個檔案`,`${b.count} files`)} · {formatBytes(b.bytes)}
    <button disabled={busy} onClick={()=>ask({kind:'restoreFiles',batch:b.batch})}>{t('還原','Restore')}</button></li>)}</ul></>}
  </section>}

  {tab==='check'&&<section className="maint-section">
   <p>{t('唯讀檢查資料庫、封存檔、內嵌圖片與附件檔案，不會修改任何資料。','Read-only check of the database, archive, inline images and attachment files. Nothing is changed.')}</p>
   <div className="row"><button className="primary" disabled={busy} onClick={check}>{t('執行檢查','Run check')}</button></div>
   {report&&<ul className="maint-report">{rows.map((r,i)=><li key={i} className={'maint-'+r.level}>{r.text}</li>)}</ul>}
   {report&&<p className={report.ok?'maint-notice':'maint-error'}>{report.ok?t('未發現問題。','No problems found.'):t('發現問題：建議先備份，再從還原或隔離區取回檔案。','Problems found: back up first, then restore from history or quarantine.')}</p>}
  </section>}

  {pending&&<div className="maint-confirm" role="alertdialog" aria-label={t('確認','Confirm')}>
   <p>{confirmText(pending,t)}</p>
   <label className="confirm"><input type="checkbox" checked={ack} disabled={busy} onChange={e=>setAck(e.target.checked)}/>{t('我已確認上述內容','I have reviewed this')}</label>
   <div className="row">
    <button disabled={busy} onClick={()=>setPending(null)}>{t('取消','Cancel')}</button>
    <button className="primary" disabled={busy||!ack} onClick={apply}>{t('確認套用','Apply')}</button>
   </div>
  </div>}

  <div className="row maint-foot"><button disabled={busy} onClick={close}>{t('關閉','Close')}</button></div>
 </div></Modal>
}

export default Maintenance
