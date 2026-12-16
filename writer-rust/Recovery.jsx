import React,{useEffect,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {formatBytes,formatTime} from './backup.js'
import {RECOVERY_STEPS,needsRecovery,databaseText,sourcesOf,kindText,recoveryStep,readyFolder,recoveryErrorText} from './recovery.js'

/**
 * Recovery({t,onStatus}) — alpha 43 #7 damaged database recovery wizard.
 * Works without the article library: every command it uses reads the live
 * database read-only or not at all. Diagnose → choose a backup, retired
 * backup, pre-upgrade snapshot or earlier restore → restore into a new folder
 * and verify → stage the replacement → restart. The damaged files are moved
 * to `Drafts/Damaged`, never deleted. `onStatus(status)` is optional.
 * 損毀資料庫復原精靈：不需要開啟文章資料庫即可使用；損毀檔案只會被移到 Damaged 保存。
 */
export function Recovery({t,onStatus}){
 const [status,setStatus]=useState(null),[busy,setBusy]=useState(''),[error,setError]=useState('')
 const [source,choose]=useState(null),[password,setPassword]=useState(''),[restored,setRestored]=useState(null)
 const [agree,setAgree]=useState(false),[staged,setStaged]=useState(null)
 const run=async(kind,fn)=>{setBusy(kind);setError('');try{await fn()}catch(e){setError(recoveryErrorText(t,e))}finally{setBusy('')}}
 const check=()=>run('check',async()=>{const s=await invoke('recovery_status');setStatus(s);onStatus?.(s)})
 useEffect(()=>{check()},[])
 const sources=sourcesOf(status)
 const step=recoveryStep({status,source,restored,staged})
 const at=RECOVERY_STEPS.findIndex(s=>s[0]===step)
 const pick=s=>{choose(s);setRestored(s&&readyFolder(s)?{folder:readyFolder(s),check:{ok:true,drafts:s.drafts}}:null);setAgree(false);setPassword('')}
 const restore=()=>run('restore',async()=>{
  const r=source.kind==='snapshot'
   ?await invoke('recovery_snapshot_restore',{name:source.name})
   :await invoke('backup_restore',{path:source.path,password:source.encrypted?password:null})
  setPassword('')
  if(!r.check?.ok)throw 'integrity'
  setRestored(r)
 })
 const stage=()=>run('stage',async()=>{const p=await invoke('recovery_stage',{folder:restored.folder});setStaged(p);await check()})
 const cancel=()=>run('cancel',async()=>{await invoke('recovery_cancel');setStaged(null);setRestored(null);choose(null);await check()})

 const disabled=!!busy
 const pending=staged||status?.pending

 return <section className="olw-recovery" aria-labelledby="olw-recovery-title" aria-busy={disabled}>
  <h3 id="olw-recovery-title">{t('資料庫復原精靈','Database recovery wizard')}</h3>
  <ol className="olw-backup-steps" aria-label={t('步驟','Steps')}>
   {RECOVERY_STEPS.map(([id,zh,en],i)=><li key={id} className={i<at?'done':i===at?'current':''} aria-current={i===at?'step':undefined}>{t(zh,en)}</li>)}
  </ol>
  {error&&<p role="alert" className="olw-backup-error">{error}</p>}
  {status&&<div className={'olw-recovery-state '+(needsRecovery(status)?'bad':status.database==='ok'?'good':'warn')} role="status">
   <strong>{databaseText(t,status)}</strong>
   {status.problems?.length>0&&<details><summary>{t('技術細節','Details')}</summary><ul>{status.problems.slice(0,20).map((p,i)=><li key={i}>{p}</li>)}</ul></details>}
   <button disabled={disabled} onClick={check}>{busy==='check'?t('檢查中…','Checking…'):t('重新檢查','Check again')}</button>
  </div>}

  {pending?<div className="olw-recovery-pending" role="status">
   <strong>{t('已排定替換。重新啟動 Writer 後，會先把目前資料庫移到 Damaged 資料夾保存，再換成還原的資料。','Replacement scheduled. When Writer restarts it first moves the current database to the Damaged folder, then puts the restored copy in place.')}</strong>
   <p className="olw-backup-folder">{pending.folder}</p>
   <div className="row">
    <button disabled={disabled} onClick={cancel}>{t('取消替換','Cancel replacement')}</button>
    <p>{t('請先儲存其他文章，關閉所有 Writer 視窗後再開啟程式。','Save your other drafts, close all Writer windows and start Writer again.')}</p>
   </div>
  </div>:status&&<>
   <h4>{t('1. 選擇還原來源','1. Choose what to restore')}</h4>
   {sources.length===0?<p className="olw-backup-note">{t('找不到備份、升級前快照或先前還原。請在上方「還原」區輸入其他位置的 .olwbak 備份檔。','No backups, pre-upgrade snapshots or earlier restores were found. Enter a .olwbak file from another location in the restore section.')}</p>:
   <ul className="olw-backup-items" role="listbox" aria-label={t('還原來源','Restore sources')}>
    {sources.map(s=><li key={s.key} role="option" tabIndex={0} aria-selected={source?.key===s.key} className={source?.key===s.key?'selected':''}
     onClick={()=>!disabled&&pick(s)} onKeyDown={e=>{if((e.key==='Enter'||e.key===' ')&&!disabled){e.preventDefault();pick(s)}}}>
     <span className="olw-backup-name">{s.name}</span>
     <span>{kindText(t,s.kind)} · {formatTime(s.modified)}{s.size?` · ${formatBytes(s.size)}`:''}{s.encrypted?' · '+t('已加密','encrypted'):''}{s.drafts!=null?' · '+t(`${s.drafts} 篇`,`${s.drafts} articles`):''}</span>
    </li>)}
   </ul>}

   {source&&!readyFolder(source)&&<>
    <h4>{t('2. 還原到新資料夾並驗證','2. Restore into a new folder and verify')}</h4>
    <p className="olw-backup-note">{t('還原一律寫到新的 Restored 資料夾，不會碰目前的資料庫。','A restore always goes into a new Restored folder and never touches the current database.')}</p>
    {source.encrypted&&<label>{t('備份密碼','Backup password')}<input type="password" autoComplete="off" value={password} disabled={disabled} onChange={e=>setPassword(e.target.value)}/></label>}
    <button disabled={disabled||(source.encrypted&&!password)||!!restored} onClick={restore}>{busy==='restore'?t('還原並驗證中…','Restoring and verifying…'):t('還原並驗證','Restore and verify')}</button>
   </>}

   {restored&&<>
    <h4>{t('3. 確認替換','3. Confirm the replacement')}</h4>
    <p role="status" className="success">{t(`已驗證：${restored.check?.drafts??'?'} 篇文章。`,`Verified: ${restored.check?.drafts??'?'} articles.`)}</p>
    <p className="olw-backup-folder">{restored.folder}</p>
    <label className="olw-backup-check"><input type="checkbox" checked={agree} disabled={disabled} onChange={e=>setAgree(e.target.checked)}/>
     {t('我了解：重新啟動時目前的資料庫會被移到 Damaged 資料夾（不會刪除），並以這份還原資料取代；目前缺少的附件與發佈狀態會補上，現有檔案不覆寫。','I understand: on restart the current database moves to the Damaged folder (not deleted) and is replaced by this restored copy; missing attachments and publish state are added, existing files are not overwritten.')}</label>
    <button className="primary" disabled={disabled||!agree} onClick={stage}>{t('排定替換','Schedule replacement')}</button>
   </>}
  </>}
 </section>
}
