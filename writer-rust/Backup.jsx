import React,{useEffect,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import {formatBytes,formatTime,passwordProblem,hoursValid,nextRun,archiveProblem,absoluteProblem,errorText,checkSummary,problemText,summarize,SCHEDULE_CHOICES,
 KEEP_CHOICES,keepValid,keepLabel,previewSummary,spaceProblem,capacityLines,restoreStep,
 packageProblem,exportStep,exportLines,migrationSummary,reenterText,
 failureText,completenessText,createdMessage,scheduleWarning,purgeRisk} from './backup.js'
import {collectSettings} from './portable-settings.js'
import {Recovery} from './Recovery.jsx'
import './backup.css'

/**
 * Backup({t,close,draft,refresh,maintenance}) — portable backups of the drafts
 * library. `maintenance` is optional: when given, a button calls it (parent
 * opens the Maintenance dialog). `refresh` is called after a backup or restore.
 * Restores always go to a new folder; current data is never overwritten.
 * Alpha 27: restore wizard (choose → preview → verify → confirm), storage
 * usage, opt-in rotation of scheduled backups into a Retired folder (still
 * restorable; deleting needs explicit confirmation) and database upkeep.
 * Alpha 43: optional `recover` opens the damaged database recovery wizard at
 * once (pass it when the library failed to load). The storage safety banner
 * is `StorageStatus.jsx` (mounted by the parent).
 */
const STEPS=[['choose','選擇備份','Choose'],['inspect','預覽內容','Preview'],['verify','完整驗證','Verify'],['confirm','確認還原','Confirm'],['done','完成','Done']]
/** What an archive lacks, one line each. */
function Missing({t,problems}){
 return problems?.length>0?<ul className="olw-backup-missing">{problems.map(p=><li key={p}>{problemText(t,p)}</li>)}</ul>:null
}
export function Backup({t,close,draft,refresh,maintenance,recover}){
 const [view,setView]=useState(null),[busy,setBusy]=useState(''),[msg,setMsg]=useState(null)
 const [encrypt,setEncrypt]=useState(false),[pw,setPw]=useState(''),[pw2,setPw2]=useState(''),[dest,setDest]=useState('')
 const [selected,select]=useState(''),[external,setExternal]=useState(''),[openPw,setOpenPw]=useState(''),[exportTo,setExportTo]=useState('')
 const [agree,setAgree]=useState(false),[check,setCheck]=useState(null),[restored,setRestored]=useState(null)
 const [enabled,setEnabled]=useState(false),[hours,setHours]=useState(24),[keep,setKeep]=useState(0)
 const [inspected,setInspected]=useState(null),[capacity,setCapacity]=useState(null),[earlier,setEarlier]=useState(null)
 const [purgeOk,setPurgeOk]=useState(false),[vacuum,setVacuum]=useState(false),[optimized,setOptimized]=useState(null),[verified,setVerified]=useState(false)
 const [migrate,setMigrate]=useState(false)
 const [recovery,setRecovery]=useState(!!recover)

 const load=async()=>{
  try{const o=await invoke('backup_list');setView(o);setEnabled(o.schedule.enabled);setHours(o.schedule.hours);setKeep(Number(o.schedule.keep)||0)}
  catch(e){setMsg({error:errorText(t,e)})}
 }
 useEffect(()=>{load()},[])

 const run=async(kind,fn,describe=errorText)=>{
  setBusy(kind);setMsg(null)
  try{await fn()}catch(e){setMsg({error:describe(t,e)})}finally{setBusy('')}
 }
 const target=selected||external.trim()
 const targetInfo=view?.backups.find(b=>b.name===selected)
 const targetProblem=selected?'':archiveProblem(external)
 const pwProblem=encrypt?passwordProblem(pw,pw2):''
 const destProblem=dest.trim()?absoluteProblem(dest):''
 const list=summarize(view?.backups)
 const retired=summarize(view?.retired)
 const step=restoreStep({target,problem:targetProblem,inspected,verified,agree,restored})
 const reset=()=>{setCheck(null);setRestored(null);setAgree(false);setInspected(null);setVerified(false)}
 const restoreSpace=inspected&&capacity?spaceProblem(inspected.bytes,capacity.free):''

 const create=()=>run('create',async()=>{
  const info=await invoke('backup_create',{password:encrypt?pw:null,dest:dest.trim()||null})
  setPw('');setPw2('')
  setMsg(createdMessage(t,info))
  await load();refresh?.()
 },failureText)
 const inspect=()=>run('inspect',async()=>{
  setInspected(null)
  const p=await invoke('backup_inspect',{path:target,password:openPw||null})
  setInspected(p)
  try{setCapacity(await invoke('backup_capacity'))}catch{}
 })
 const verify=()=>run('verify',async()=>{
  setCheck(null)
  setVerified(false)
  const c=await invoke('backup_verify',{path:target,password:openPw||null})
  setCheck(c);setVerified(!!c.ok)
 })
 const restore=()=>run('restore',async()=>{
  const r=await invoke('backup_restore',{path:target,password:openPw||null})
  setRestored(r);setCheck(r.check);setAgree(false);setOpenPw('')
  refresh?.()
 })
 const exportCopy=()=>run('export',async()=>{
  const to=await invoke('backup_export',{name:selected,dest:exportTo.trim()})
  setMsg({ok:t(`已匯出到 ${to}`,`Exported to ${to}`)})
 })
 const integrity=()=>run('integrity',async()=>{setCheck(null);setCheck(await invoke('backup_integrity'))})
 const usage=()=>run('capacity',async()=>{setCapacity(await invoke('backup_capacity'))})
 const showEarlier=()=>run('earlier',async()=>{setEarlier(await invoke('backup_restored'))})
 const optimize=()=>run('optimize',async()=>{
  const r=await invoke('drafts_optimize',{vacuum})
  setOptimized(r);setVacuum(false)
  setMsg({ok:t(`資料庫已最佳化：${formatBytes(r.before.database)} → ${formatBytes(r.after.database)}，重建索引 ${r.reindexed} 篇。`,`Database optimized: ${formatBytes(r.before.database)} → ${formatBytes(r.after.database)}, ${r.reindexed} articles re-indexed.`)})
 })
 const rotateNow=()=>run('rotate',async()=>{
  const moved=await invoke('backup_rotate')
  setMsg({ok:t(`已將 ${moved.length} 份較舊的自動備份移到 Retired 資料夾。`,`Moved ${moved.length} older scheduled backups to the Retired folder.`)})
  await load()
 })
 const unretire=name=>run('unretire',async()=>{
  await invoke('backup_unretire',{name})
  setMsg({ok:t(`已移回備份資料夾：${name}`,`Moved back to the backup folder: ${name}`)});await load()
 })
 const purge=()=>run('purge',async()=>{
  const names=retired.items.map(i=>i.name)
  const removed=await invoke('backup_purge_retired',{names,confirm:true})
  setPurgeOk(false)
  setMsg({ok:t(`已永久刪除 ${removed.length} 份已輪替的自動備份。`,`Permanently deleted ${removed.length} retired scheduled backups.`)});await load()
 })
 const saveSchedule=()=>run('schedule',async()=>{
  const args={enabled,hours:Number(hours)}
  if(keep!==(Number(view?.schedule?.keep)||0))args.keep=keep
  await invoke('backup_schedule_set',args)
  setMsg({ok:t('排程已儲存。','Schedule saved.')});await load()
 })

 const disabled=!!busy
 return <Modal close={close} locked={disabled}><div className="olw-backup" aria-busy={disabled}>
  <h2>{t('備份與還原','Backup and restore')}</h2>
  {draft&&<p className="olw-backup-note">{t('備份包含已儲存的文章、歷史版本、附件與發佈狀態；目前文章尚未儲存的修改不會包含在內。帳號密碼永遠不會被備份。','Backups contain saved articles, history, attachments and publish state; unsaved changes in the open article are not included. Account passwords are never backed up.')}</p>}
  {msg&&<div role={msg.ok?'status':'alert'} className={msg.error?'olw-backup-error':msg.warn?'olw-backup-warning':'success'}>{msg.error||msg.warn||msg.ok}<Missing t={t} problems={msg.problems}/></div>}
  {recovery&&<Recovery t={t}/>}

  <section aria-labelledby="olw-backup-create">
   <h3 id="olw-backup-create">{t('建立備份','Create a backup')}</h3>
   <label className="olw-backup-check"><input type="checkbox" checked={encrypt} disabled={disabled} onChange={e=>setEncrypt(e.target.checked)}/>{t('加密（AES-256；忘記密碼將無法還原）','Encrypt (AES-256; a forgotten password cannot be recovered)')}</label>
   {encrypt&&<div className="fields">
    <label>{t('密碼','Password')}<input type="password" autoComplete="new-password" value={pw} disabled={disabled} onChange={e=>setPw(e.target.value)}/></label>
    <label>{t('確認密碼','Confirm password')}<input type="password" autoComplete="new-password" value={pw2} disabled={disabled} onChange={e=>setPw2(e.target.value)}/></label>
   </div>}
   <label>{t('儲存位置（留空＝備份資料夾）','Save to folder (empty = backup folder)')}<input value={dest} disabled={disabled} placeholder={view?.folder||''} onChange={e=>setDest(e.target.value)}/></label>
   {encrypt&&pw&&pwProblem&&<p className="olw-backup-error">{errorText(t,pwProblem)}</p>}
   {destProblem&&<p className="olw-backup-error">{errorText(t,destProblem)}</p>}
   <div className="row"><button className="publish" disabled={disabled||!!pwProblem||!!destProblem} onClick={create}>{busy==='create'?t('備份中…','Backing up…'):t('立即備份','Back up now')}</button></div>
  </section>

  <section aria-labelledby="olw-backup-list">
   <h3 id="olw-backup-list">{t('現有備份與還原','Backups and restore')} <small>{t(`${list.count} 份，共 ${formatBytes(list.bytes)}`,`${list.count}, ${formatBytes(list.bytes)} total`)}</small></h3>
   {view&&<p className="olw-backup-folder">{view.folder}</p>}
   <ol className="olw-backup-steps" aria-label={t('還原步驟','Restore steps')}>
    {STEPS.map(([id,zh,en],i)=>{const at=STEPS.findIndex(s=>s[0]===(step==='ready'?'confirm':step));return <li key={id} className={i<at?'done':i===at?'current':''} aria-current={i===at?'step':undefined}>{t(zh,en)}</li>})}
   </ol>
   {list.count===0?<p>{t('尚無備份。','No backups yet.')}</p>:
   <ul className="olw-backup-items" role="listbox" aria-label={t('備份清單','Backup list')}>
    {list.items.map(b=><li key={b.name} role="option" aria-selected={selected===b.name} tabIndex={0}
     className={selected===b.name?'selected':''}
     onClick={()=>{select(selected===b.name?'':b.name);reset()}}
     onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.currentTarget.click()}}}>
     <span className="olw-backup-name">{b.name}</span>
     <span>{formatTime(b.modified)} · {formatBytes(b.size)}{b.encrypted?' · 🔒':''}{b.scheduled?' · '+t('自動','auto'):''} · <span className={b.completeness==='partial'?'olw-backup-partial':undefined}>{completenessText(t,b.completeness)}</span></span>
    </li>)}
   </ul>}
   {!selected&&<label>{t('或指定其他備份檔（完整路徑）','Or another backup file (full path)')}<input value={external} disabled={disabled} placeholder="D:\\Backups\\writer-backup.olwbak" onChange={e=>{setExternal(e.target.value);reset()}}/></label>}
   {(target&&!targetProblem)&&<div className="olw-backup-actions">
    {(targetInfo?.encrypted||!selected)&&<label>{t('備份密碼（未加密可留空）','Backup password (empty if not encrypted)')}<input type="password" autoComplete="off" value={openPw} disabled={disabled} onChange={e=>setOpenPw(e.target.value)}/></label>}
    <div className="row">
     <button disabled={disabled} onClick={inspect}>{busy==='inspect'?t('讀取中…','Reading…'):t('預覽內容','Preview contents')}</button>
     <button disabled={disabled} onClick={verify}>{busy==='verify'?t('驗證中…','Verifying…'):t('驗證','Verify')}</button>
    </div>
    {inspected&&<p className="olw-backup-note" role="status">{previewSummary(t,inspected)}{inspected.encrypted?' · 🔒':''}</p>}
    {inspected?.completeness==='partial'&&<div className="olw-backup-warning" role="status">{t('這是部分備份，還原後會缺少以下內容：','This is a partial backup; a restore will lack:')}<Missing t={t} problems={inspected.problems}/></div>}
    {restoreSpace&&<p className="olw-backup-error">{errorText(t,restoreSpace)}</p>}
    <label className="olw-backup-check"><input type="checkbox" checked={agree} disabled={disabled} onChange={e=>setAgree(e.target.checked)}/>{t('我了解還原會建立新的資料夾，目前的文章不會被覆寫或刪除。','I understand restoring creates a new folder; current articles are not overwritten or deleted.')}</label>
    <div className="row"><button className="publish" disabled={disabled||!agree} onClick={restore}>{busy==='restore'?t('還原中…','Restoring…'):t('還原到新資料夾','Restore to a new folder')}</button></div>
    {selected&&<div className="row">
     <input aria-label={t('匯出到資料夾','Export to folder')} placeholder={t('匯出到資料夾（完整路徑）','Export to folder (full path)')} value={exportTo} disabled={disabled} onChange={e=>setExportTo(e.target.value)}/>
     <button disabled={disabled||!!absoluteProblem(exportTo)} onClick={exportCopy}>{t('匯出','Export')}</button>
    </div>}
   </div>}
   {external&&!selected&&targetProblem&&<p className="olw-backup-error">{errorText(t,targetProblem)}</p>}
   {restored&&<div className="olw-backup-done">
    <p className="success" role="status">{t(`已還原到：${restored.folder}`,`Restored to: ${restored.folder}`)}</p>
    <p className="olw-backup-note">{t('目前的文章未被更動。若要改用還原的文章庫，請在「儲存位置」設定中把文章資料夾指向上面的資料夾，或從中複製需要的文章。','Current articles were not changed. To use the restored library, point the drafts folder to the folder above in Storage settings, or copy what you need from it.')}</p>
   </div>}
   <div className="row"><button disabled={disabled} onClick={showEarlier}>{t('先前的還原','Earlier restores')}</button></div>
   {earlier&&(earlier.length===0?<p className="olw-backup-note">{t('尚無還原資料夾。','No restore folders yet.')}</p>:
    <ul className="olw-backup-earlier">{earlier.map(r=><li key={r.name}><span className="olw-backup-name">{r.folder}</span><span>{formatTime(r.modified)} · {t(`${r.drafts} 篇文章、${r.history} 個版本`,`${r.drafts} articles, ${r.history} versions`)}</span></li>)}</ul>)}
  </section>

  {check&&<section className="olw-backup-check-result" aria-live="polite">
   <p className={!check.ok?'olw-backup-error':check.completeness==='partial'?'olw-backup-warning':'success'}>{checkSummary(t,check)}{check.bytes?` · ${formatBytes(check.bytes)}`:''}</p>
   {check.problems?.length>0&&<ul>{check.problems.map(p=><li key={p}>{problemText(t,p)}</li>)}</ul>}
  </section>}

  <section aria-labelledby="olw-backup-schedule">
   <h3 id="olw-backup-schedule">{t('自動備份','Scheduled backups')}</h3>
   <p className="olw-backup-note">{t('自動備份不加密，存放在備份資料夾，且不會自動刪除舊備份。','Scheduled backups are unencrypted, stored in the backup folder, and old backups are never deleted automatically.')}</p>
   <div className="row">
    <label className="olw-backup-check"><input type="checkbox" checked={enabled} disabled={disabled} onChange={e=>setEnabled(e.target.checked)}/>{t('啟用','Enabled')}</label>
    <select aria-label={t('間隔','Interval')} value={hours} disabled={disabled} onChange={e=>setHours(Number(e.target.value))}>
     {[...new Set([...SCHEDULE_CHOICES,Number(hours)])].filter(hoursValid).sort((a,b)=>a-b).map(h=><option key={h} value={h}>{h%24===0?t(`每 ${h/24} 天`,`Every ${h/24} day${h===24?'':'s'}`):t(`每 ${h} 小時`,`Every ${h} hours`)}</option>)}
    </select>
    <button disabled={disabled||!hoursValid(hours)||!keepValid(keep)} onClick={saveSchedule}>{t('儲存排程','Save schedule')}</button>
   </div>
   <label>{t('輪替（選用）','Rotation (optional)')}
    <select aria-label={t('輪替','Rotation')} value={keep} disabled={disabled} onChange={e=>setKeep(Number(e.target.value))}>
     {[...new Set([...KEEP_CHOICES,keep])].filter(keepValid).sort((a,b)=>a-b).map(k=><option key={k} value={k}>{keepLabel(t,k)}</option>)}
    </select>
   </label>
   {keep>0&&<p className="olw-backup-note">{t('手動備份永遠不會被輪替；被輪替的備份只會移到 Retired 資料夾，不會刪除。部分備份另外計算份數，不會取代完整備份。','Manual backups are never rotated; rotated backups only move to the Retired folder and are not deleted. Partial backups are counted separately and never replace complete ones.')}</p>}
   {scheduleWarning(t,view)&&<p role="alert" className={view.failed?'olw-backup-error':'olw-backup-warning'}>{scheduleWarning(t,view)}</p>}
   {view?.schedule?.enabled&&<p className="olw-backup-note">{t('上次：','Last: ')}{formatTime(view.schedule.last)||t('尚未執行','never')} · {t('下次：','Next: ')}{formatTime(nextRun(view.schedule))}</p>}
  </section>

  {(retired.count>0||view?.schedule?.keep>0)&&<section aria-labelledby="olw-backup-retired">
   <h3 id="olw-backup-retired">{t('已輪替的備份','Retired backups')} <small>{t(`${retired.count} 份，共 ${formatBytes(retired.bytes)}`,`${retired.count}, ${formatBytes(retired.bytes)} total`)}</small></h3>
   <p className="olw-backup-note">{t('這些自動備份仍可驗證與還原（在上方輸入完整路徑），或移回備份資料夾。','These scheduled backups can still be verified and restored (enter the full path above) or moved back to the backup folder.')}</p>
   {retired.count>0&&<ul className="olw-backup-items olw-backup-retired">{retired.items.map(b=><li key={b.name}>
    <span className="olw-backup-name">{b.name}</span>
    <span>{formatTime(b.modified)} · {formatBytes(b.size)} · {completenessText(t,b.completeness)}</span>
    <span className="row"><button disabled={disabled} onClick={()=>{select('');setExternal(b.path);reset()}}>{t('用於還原','Use for restore')}</button><button disabled={disabled} onClick={()=>unretire(b.name)}>{t('移回','Move back')}</button></span>
   </li>)}</ul>}
   <div className="row">
    {view?.schedule?.keep>0&&<button disabled={disabled} onClick={rotateNow}>{t('立即輪替','Rotate now')}</button>}
   </div>
   {retired.count>0&&<>
    {purgeRisk(view)&&<p className="olw-backup-warning">{t('備份資料夾中沒有確認完整的備份。刪除前請先建立一份完整備份，或把需要的移回。','The backup folder holds no confirmed complete backup. Create a complete one, or move back what you need, before deleting.')}</p>}
    <label className="olw-backup-check"><input type="checkbox" checked={purgeOk} disabled={disabled} onChange={e=>setPurgeOk(e.target.checked)}/>{t(`我確定要永久刪除這 ${retired.count} 份已輪替的備份（無法復原）。`,`I want to permanently delete these ${retired.count} retired backups (cannot be undone).`)}</label>
    <div className="row"><button className="danger" disabled={disabled||!purgeOk} onClick={purge}>{t('永久刪除已輪替備份','Delete retired backups')}</button></div>
   </>}
  </section>}

  <section aria-labelledby="olw-backup-usage">
   <h3 id="olw-backup-usage">{t('儲存空間與資料庫','Storage and database')}</h3>
   <div className="row">
    <button disabled={disabled} onClick={usage}>{busy==='capacity'?t('計算中…','Measuring…'):t('查看使用量','Show usage')}</button>
    <label className="olw-backup-check"><input type="checkbox" checked={vacuum} disabled={disabled} onChange={e=>setVacuum(e.target.checked)}/>{t('同時壓縮（較久）','Also compact (slower)')}</label>
    <button disabled={disabled} onClick={optimize}>{busy==='optimize'?t('最佳化中…','Optimizing…'):t('最佳化資料庫','Optimize database')}</button>
   </div>
   {capacity&&<ul className="olw-backup-usage">{capacityLines(t,capacity).map(l=><li key={l}>{l}</li>)}</ul>}
   {capacity&&!capacity.fits&&<p className="olw-backup-error">{errorText(t,'space')}</p>}
   {optimized&&<p className="olw-backup-note">{t('最佳化不會刪除文章或歷史版本。','Optimizing never deletes articles or history versions.')}</p>}
  </section>

  <section aria-labelledby="olw-backup-migrate">
   <h3 id="olw-backup-migrate">{t('移轉到另一台電腦（選用）','Move to another computer (optional)')}</h3>
   <p className="olw-backup-note">{t('建立一個移轉檔，在新電腦上還原到新的獨立資料夾。帳號密碼與金鑰永遠不會被移轉；一般備份仍然完全不含帳號。','Create a migration file and restore it on the new computer into a new, independent folder. Account passwords and keys are never moved; ordinary backups still contain no accounts at all.')}</p>
   {migrate?<MigrationWizard t={t} busy={busy} run={run} setMsg={setMsg} folder={view?.folder} refresh={refresh}/>:
    <div className="row"><button disabled={disabled} onClick={()=>setMigrate(true)}>{t('開啟移轉精靈…','Open migration wizard…')}</button></div>}
  </section>

  <div className="row olw-backup-footer">
   <button disabled={disabled} onClick={integrity}>{busy==='integrity'?t('檢查中…','Checking…'):t('檢查目前資料完整性','Check current data')}</button>
   <button disabled={disabled} aria-expanded={recovery} onClick={()=>setRecovery(v=>!v)}>{recovery?t('隱藏復原精靈','Hide recovery wizard'):t('資料庫復原精靈…','Database recovery wizard…')}</button>
   {maintenance&&<button disabled={disabled} onClick={()=>maintenance()}>{t('資料維護…','Maintenance…')}</button>}
   <button disabled={disabled} onClick={close}>{t('關閉','Close')}</button>
  </div>
 </div></Modal>
}

const EXPORT_STEPS=[['options','選擇內容','Contents'],['consent','同意','Consent'],['ready','建立','Create'],['done','完成','Done']]
const IMPORT_STEPS=STEPS

/**
 * Alpha 39 #7: opt-in migration wizard. Export writes a verified `.olwmig`
 * package (drafts, images, optional allowlisted settings and optional
 * credential-free account profiles); import restores one into a new,
 * independent folder and lists the profiles whose passwords must be entered
 * again. Nothing loads until the wizard is opened; both directions need an
 * explicit consent tick.
 */
function MigrationWizard({t,busy,run,setMsg,folder,refresh}){
 const [mode,setMode]=useState('export')
 const [withSettings,setWithSettings]=useState(true),[withAccounts,setWithAccounts]=useState(false)
 const [encrypt,setEncrypt]=useState(true),[pw,setPw]=useState(''),[pw2,setPw2]=useState(''),[dest,setDest]=useState('')
 const [consent,setConsent]=useState(false),[created,setCreated]=useState(null)
 const [packages,setPackages]=useState(null),[target,setTarget]=useState(''),[openPw,setOpenPw]=useState('')
 const [inspected,setInspected]=useState(null),[check,setCheck]=useState(null),[verified,setVerified]=useState(false)
 const [useSettings,setUseSettings]=useState(true),[useAccounts,setUseAccounts]=useState(true),[into,setInto]=useState('')
 const [agree,setAgree]=useState(false),[migrated,setMigrated]=useState(null)
 const disabled=!!busy
 const loadPackages=()=>run('packages',async()=>{setPackages(await invoke('migration_list'))})
 useEffect(()=>{if(mode==='import'&&!packages)loadPackages()},[mode])

 const xStep=exportStep({encrypt,pw,pw2,dest,consent,created})
 const pwProblem=encrypt?passwordProblem(pw,pw2):''
 const destProblem=dest.trim()?absoluteProblem(dest):''
 const create=()=>run('migration-create',async()=>{
  const r=await invoke('migration_create',{password:encrypt?pw:null,dest:dest.trim()||null,settings:withSettings?collectSettings():null,accounts:withAccounts,consent:true})
  setPw('');setPw2('');setConsent(false);setCreated(r)
  setMsg(createdMessage(t,r.info,true))
 })

 const problem=packageProblem(target)
 const intoProblem=into.trim()?absoluteProblem(into):''
 const iStep=restoreStep({target,problem,inspected,verified,agree,restored:migrated})
 const reset=()=>{setInspected(null);setCheck(null);setVerified(false);setAgree(false);setMigrated(null)}
 const portable=inspected?.portable||{}
 const inspect=()=>run('migration-inspect',async()=>{
  setInspected(null)
  const p=await invoke('migration_inspect',{path:target.trim(),password:openPw||null})
  setInspected(p);setUseSettings(!!p.portable?.settings);setUseAccounts(!!p.portable?.accounts)
 })
 const verify=()=>run('migration-verify',async()=>{
  setCheck(null);setVerified(false)
  const c=await invoke('migration_verify',{path:target.trim(),password:openPw||null})
  setCheck(c);setVerified(!!c.ok)
 })
 const restore=()=>run('migration-restore',async()=>{
  const r=await invoke('migration_restore',{path:target.trim(),password:openPw||null,settings:useSettings&&!!portable.settings,
   accounts:useAccounts&&!!portable.accounts,consent:true,dest:into.trim()||null})
  setMigrated(r);setCheck(r.check);setAgree(false);setOpenPw('')
  refresh?.()
 })
 const steps=(list,step)=>{const at=list.findIndex(s=>s[0]===(step==='ready'&&list===IMPORT_STEPS?'confirm':step))
  return <ol className="olw-backup-steps olw-migrate-steps" aria-label={t('移轉步驟','Migration steps')}>
   {list.map(([id,zh,en],i)=><li key={id} className={i<at?'done':i===at?'current':''} aria-current={i===at?'step':undefined}>{t(zh,en)}</li>)}
  </ol>}

 return <div className="olw-migrate">
  <div className="olw-migrate-modes" role="tablist" aria-label={t('移轉方向','Direction')}>
   <button role="tab" aria-selected={mode==='export'} className={mode==='export'?'selected':''} disabled={disabled} onClick={()=>setMode('export')}>{t('從這台電腦匯出','Export from this computer')}</button>
   <button role="tab" aria-selected={mode==='import'} className={mode==='import'?'selected':''} disabled={disabled} onClick={()=>setMode('import')}>{t('在這台電腦還原','Restore on this computer')}</button>
  </div>
  {mode==='export'?<div className="olw-migrate-panel" role="tabpanel">
   {steps(EXPORT_STEPS,xStep)}
   <label className="olw-backup-check"><input type="checkbox" checked={withSettings} disabled={disabled} onChange={e=>{setWithSettings(e.target.checked);setConsent(false)}}/>{t('包含可攜設定（白名單；不含帳號與密碼）','Include portable settings (allowlist; no accounts or passwords)')}</label>
   <label className="olw-backup-check"><input type="checkbox" checked={withAccounts} disabled={disabled} onChange={e=>{setWithAccounts(e.target.checked);setConsent(false)}}/>{t('包含帳號設定檔（不含任何密碼或金鑰；新電腦需重新輸入）','Include account profiles (no password or key; re-enter them on the new computer)')}</label>
   <label className="olw-backup-check"><input type="checkbox" checked={encrypt} disabled={disabled} onChange={e=>{setEncrypt(e.target.checked);setConsent(false)}}/>{t('加密移轉檔（建議）','Encrypt the migration file (recommended)')}</label>
   {encrypt&&<div className="fields">
    <label>{t('移轉檔密碼','Migration file password')}<input type="password" autoComplete="new-password" value={pw} disabled={disabled} onChange={e=>setPw(e.target.value)}/></label>
    <label>{t('確認密碼','Confirm password')}<input type="password" autoComplete="new-password" value={pw2} disabled={disabled} onChange={e=>setPw2(e.target.value)}/></label>
   </div>}
   {encrypt&&pw&&pwProblem&&<p className="olw-backup-error">{errorText(t,pwProblem)}</p>}
   <label>{t('儲存位置（留空＝備份資料夾）','Save to folder (empty = backup folder)')}<input value={dest} disabled={disabled} placeholder={folder||''} onChange={e=>setDest(e.target.value)}/></label>
   {destProblem&&<p className="olw-backup-error">{errorText(t,destProblem)}</p>}
   <ul className="olw-migrate-lines">{exportLines(t,{settings:withSettings,accounts:withAccounts,encrypt}).map(l=><li key={l}>{l}</li>)}</ul>
   <label className="olw-backup-check"><input type="checkbox" checked={consent} disabled={disabled||xStep==='options'} onChange={e=>setConsent(e.target.checked)}/>{t('我同意將上列內容寫入移轉檔，並會自行妥善保管這個檔案。','I agree to write the contents listed above into a migration file and will keep the file safe.')}</label>
   <div className="row"><button className="publish" disabled={disabled||xStep!=='ready'} onClick={create}>{busy==='migration-create'?t('建立中…','Creating…'):t('建立移轉檔','Create migration file')}</button></div>
   {created&&<div className="olw-backup-done" role="status">
    <p className="success">{created.info.path}</p>
    <p className="olw-backup-note">{t(`可攜設定 ${created.portable.settings} 項、帳號設定檔 ${created.portable.accounts} 個；略過 ${created.dropped} 項不在白名單的設定。`,`${created.portable.settings} portable settings, ${created.portable.accounts} account profiles; ${created.dropped} settings not on the allowlist were left out.`)}</p>
    <p className="olw-backup-note">{t('把這個檔案複製到新電腦，在新電腦開啟此精靈並選擇「在這台電腦還原」。','Copy this file to the new computer, open this wizard there and choose "Restore on this computer".')}</p>
   </div>}
  </div>:<div className="olw-migrate-panel" role="tabpanel">
   {steps(IMPORT_STEPS,iStep)}
   {packages?.length>0&&<ul className="olw-backup-items" role="listbox" aria-label={t('移轉檔清單','Migration files')}>
    {packages.map(b=><li key={b.name} role="option" aria-selected={target===b.name} tabIndex={0} className={target===b.name?'selected':''}
     onClick={()=>{setTarget(target===b.name?'':b.name);reset()}}
     onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.currentTarget.click()}}}>
     <span className="olw-backup-name">{b.name}</span><span>{formatTime(b.modified)} · {formatBytes(b.size)}{b.encrypted?' · 🔒':''} · {completenessText(t,b.completeness)}</span>
    </li>)}
   </ul>}
   <label>{t('移轉檔（名稱或完整路徑）','Migration file (name or full path)')}<input value={target} disabled={disabled} placeholder="E:\writer-migration.olwmig" onChange={e=>{setTarget(e.target.value);reset()}}/></label>
   {target&&problem&&<p className="olw-backup-error">{errorText(t,problem)}</p>}
   {target&&!problem&&<>
    <label>{t('移轉檔密碼（未加密可留空）','Migration file password (empty if not encrypted)')}<input type="password" autoComplete="off" value={openPw} disabled={disabled} onChange={e=>setOpenPw(e.target.value)}/></label>
    <div className="row">
     <button disabled={disabled} onClick={inspect}>{busy==='migration-inspect'?t('讀取中…','Reading…'):t('預覽移轉檔','Preview migration file')}</button>
     <button disabled={disabled||!inspected} onClick={verify}>{busy==='migration-verify'?t('驗證中…','Verifying…'):t('完整驗證','Verify all')}</button>
    </div>
    {inspected&&<p className="olw-backup-note" role="status">{migrationSummary(t,inspected)}{inspected.encrypted?' · 🔒':''}</p>}
    {inspected?.completeness==='partial'&&<div className="olw-backup-warning" role="status">{t('這是部分移轉檔，還原後會缺少以下內容：','This is a partial migration file; a restore will lack:')}<Missing t={t} problems={inspected.problems}/></div>}
    {inspected&&portable.accounts>0&&<p className="olw-backup-note">{t('帳號設定檔：','Account profiles: ')}{(portable.names||[]).join(t('、',', '))}</p>}
    {check&&<p className={!check.ok?'olw-backup-error':check.completeness==='partial'?'olw-backup-warning':'success'}>{checkSummary(t,check)}</p>}
    {check?.problems?.length>0&&<ul className="olw-migrate-lines">{check.problems.map(p=><li key={p}>{problemText(t,p)}</li>)}</ul>}
    {verified&&<>
     {portable.settings>0&&<label className="olw-backup-check"><input type="checkbox" checked={useSettings} disabled={disabled} onChange={e=>setUseSettings(e.target.checked)}/>{t('還原可攜設定到新資料夾的 settings.json','Restore portable settings into settings.json of the new folder')}</label>}
     {portable.accounts>0&&<label className="olw-backup-check"><input type="checkbox" checked={useAccounts} disabled={disabled} onChange={e=>setUseAccounts(e.target.checked)}/>{t('重建帳號設定檔（不含密碼，之後需重新輸入）','Recreate account profiles (without passwords; enter them again later)')}</label>}
     <label>{t('還原到（留空＝Restored 資料夾；會在其中建立新資料夾）','Restore into (empty = Restored folder; a new folder is created inside)')}<input value={into} disabled={disabled} onChange={e=>setInto(e.target.value)}/></label>
     {intoProblem&&<p className="olw-backup-error">{errorText(t,intoProblem)}</p>}
     <label className="olw-backup-check"><input type="checkbox" checked={agree} disabled={disabled} onChange={e=>setAgree(e.target.checked)}/>{t('我同意還原到新的獨立資料夾；目前的文章、設定與帳號都不會被修改。','I agree to restore into a new, independent folder; current articles, settings and accounts are not changed.')}</label>
     <div className="row"><button className="publish" disabled={disabled||!agree||!!intoProblem} onClick={restore}>{busy==='migration-restore'?t('還原中…','Restoring…'):t('還原到新的獨立資料夾','Restore into a new independent folder')}</button></div>
    </>}
   </>}
   {migrated&&<div className="olw-backup-done" role="status">
    <p className="success">{t(`已還原到：${migrated.folder}`,`Restored to: ${migrated.folder}`)}</p>
    <p className="olw-backup-note">{t(`要使用這些文章，請在「儲存位置」設定中把文章資料夾指向：${migrated.drafts}`,`To use these articles, point the drafts folder in Storage settings to: ${migrated.drafts}`)}</p>
    {migrated.settings_file&&<p className="olw-backup-note">{t(`可攜設定（${migrated.settings} 項）：${migrated.settings_file}`,`Portable settings (${migrated.settings}): ${migrated.settings_file}`)}</p>}
    {migrated.reenter?.length>0&&<p className="olw-migrate-reenter" role="alert">{reenterText(t,migrated.reenter)}</p>}
    {migrated.skipped>0&&<p className="olw-backup-error">{t(`${migrated.skipped} 個帳號設定檔無法驗證，已略過。`,`${migrated.skipped} account profiles failed validation and were left out.`)}</p>}
   </div>}
  </div>}
 </div>
}
