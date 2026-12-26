// Alpha 43 #7: pure helpers for the damaged database recovery wizard and the
// storage safety banner. No DOM, no Tauri.
// 復原精靈與資料位置安全提示的純函式：狀態文字、步驟、來源清單與錯誤訊息。

/** Wizard steps: [id, 中文, English]. */
export const RECOVERY_STEPS=[
 ['diagnose','檢查資料庫','Diagnose'],
 ['choose','選擇來源','Choose source'],
 ['restore','還原並驗證','Restore & verify'],
 ['stage','確認替換','Confirm replacement'],
 ['restart','重新啟動','Restart']
]

/** States from `recovery_status.database` that need the wizard. */
export function needsRecovery(status){
 return !!status&&['damaged','missing','unreadable'].includes(status.database)
}

/** One line describing the live database. */
export function databaseText(t,status){
 if(!status)return ''
 const n=status.drafts
 switch(status.database){
  case 'ok':return t(`資料庫正常（${n??0} 篇文章）。`,`Database is healthy (${n??0} articles).`)
  case 'damaged':return t('資料庫已損毀，無法安全使用。請從備份或升級前快照還原。','The database is damaged and cannot be used safely. Restore it from a backup or a pre-upgrade snapshot.')
  case 'missing':return t('找不到資料庫檔案。若原本有文章，請從備份還原。','The database file is missing. If you had articles, restore them from a backup.')
  case 'newer':return t('資料庫由較新版本的 Writer 建立；請改用新版，不要以舊版覆寫。','The database was written by a newer Writer. Use the newer version instead of replacing it.')
  case 'busy':return t('資料庫正被其他 Writer 視窗使用，請關閉其他視窗後再檢查。','Another Writer window is using the database. Close it and check again.')
  case 'unreadable':return t('無法讀取資料庫（權限或磁碟問題）。','The database cannot be read (permissions or disk problem).')
  default:return String(status.database)
 }
}

/**
 * Every restore source, newest first within each kind:
 * archives, retired archives, pre-upgrade snapshots, earlier restores.
 */
export function sourcesOf(status){
 if(!status)return []
 const out=[]
 for(const a of status.archives||[])out.push({kind:'archive',key:'a:'+a.path,name:a.name,path:a.path,modified:a.modified,size:a.size,encrypted:!!a.encrypted,completeness:a.completeness})
 for(const a of status.retired||[])out.push({kind:'retired',key:'r:'+a.path,name:a.name,path:a.path,modified:a.modified,size:a.size,encrypted:!!a.encrypted,completeness:a.completeness})
 for(const s of status.snapshots||[])out.push({kind:'snapshot',key:'s:'+s.name,name:s.name,path:s.path,modified:s.modified,size:s.size,from:s.from})
 for(const r of status.restored||[])out.push({kind:'restored',key:'d:'+r.folder,name:r.name,path:r.folder,modified:r.modified,drafts:r.drafts})
 return out
}

export function kindText(t,kind){
 return {archive:t('備份','Backup'),retired:t('已輪替備份','Retired backup'),snapshot:t('升級前快照','Pre-upgrade snapshot'),restored:t('先前還原','Earlier restore')}[kind]||kind
}

/**
 * Short label for the source list. Nothing has been read yet at this point, so
 * no source is ever called verified: an archive's verdict comes from its name.
 * 清單上的標示：尚未讀取任何內容，備份的判定只來自檔名，一律註明尚未驗證。
 */
export function sourceHint(t,source){
 if(source.kind==='snapshot')return t('僅資料庫，不含附件 · 尚待驗證','Database only, no attachments · not verified')
 if(source.kind==='restored')return t('完整性未知 · 尚待驗證','Completeness unknown · not verified')
 if(source.completeness==='complete')return t('檔名標示完整 · 尚待驗證','Named as complete · not verified')
 if(source.completeness==='partial')return t('檔名標示部分 · 尚待驗證','Named as partial · not verified')
 return t('未記錄是否完整 · 尚待驗證','Completeness not recorded · not verified')
}

/** Check.problems codes that mean content is absent. */
const LOSS=/^(attachment-|state-unsafe:|skipped-more:|missing-blob|bad-image-refs:)/

/**
 * What is known about the selected source: `{state,title,missing,other,steps}`
 * with `state` = pending | complete | partial | unknown. Only the `check`
 * returned by a restore of this source can move it away from `pending`.
 * 只有本次對這個來源實際還原所得的 check 才能脫離「尚待驗證」。
 */
export function integrityOf(t,source,restored){
 if(!source)return null
 const check=restored&&!restored.unverified?restored.check:null
 const problems=check?.problems||[]
 const missing=problems.filter(p=>LOSS.test(p)),other=problems.filter(p=>!LOSS.test(p))
 const state=!check?'pending'
  :check.completeness==='partial'||missing.length?'partial'
  :check.completeness==='complete'&&!other.includes('count-mismatch')?'complete':'unknown'
 const archive=source.kind==='archive'||source.kind==='retired'
 const title={
  pending:t('尚待驗證：還沒有檢查這個來源的內容。','Not verified yet: the contents of this source have not been checked.'),
  complete:t('完整：備份記錄沒有略過任何項目，檔案雜湊與資料庫檢查通過。','Complete: the backup records nothing left out, and file hashes and the database check passed.'),
  partial:t('部分：有內容缺少，還原無法找回下列項目。','Partial: some content is missing, and restoring cannot bring it back from this source.'),
  unknown:source.kind==='snapshot'
   ?t('完整性未知：資料庫檢查通過，但快照不含附件與發佈狀態。','Completeness unknown: the database check passed, but a snapshot holds no attachments or publish state.')
   :t('完整性未知：可讀取的部分通過檢查，但沒有記錄能證明內容齊全。','Completeness unknown: what could be read passed the checks, but nothing proves that all content is there.')
 }[state]
 const steps=[]
 if(state==='pending'){
  if(source.encrypted)steps.push(t('需要密碼：輸入建立這份備份時使用的密碼。Writer 不儲存密碼；若已忘記，請改選其他來源。','A password is required: enter the one used to create this backup. Writer does not store it; if it is lost, choose another source.'))
  if(archive){
   steps.push(t('按「還原並驗證」檢查實際內容；只會寫入新資料夾。','Choose "Restore and verify" to check the actual contents; it only writes into a new folder.'))
   if(source.completeness!=='complete')steps.push(t('清單中若有檔名標示完整的備份，可優先驗證那一份。','If the list has a backup named as complete, consider verifying that one first.'))
  }else if(source.kind==='snapshot')steps.push(t('按「還原並驗證」檢查資料庫。需要附件時，請改用 .olwbak 備份。','Choose "Restore and verify" to check the database. If you need attachments, use an .olwbak backup instead.'))
  else steps.push(t('先前還原不會在這裡重新檢查；排定替換時只檢查資料庫，不檢查附件。要確認附件，請改選原本的 .olwbak 備份重新驗證。','An earlier restore is not re-checked here; scheduling it checks only the database, not attachments. To check attachments, choose the original .olwbak backup and verify it.'))
 }else if(state==='partial'){
  steps.push(t('先改選其他備份並驗證，找出不缺這些項目的來源。','First verify another backup to find a source that does not lack these items.'))
  steps.push(t('若仍使用這個來源，請找回原始圖片；重新啟動後，逐篇檢查文章並重新插入缺少的圖片。','If you still use this source, find the original pictures; after the restart, check the articles and insert the missing pictures again.'))
 }else if(state==='unknown'){
  steps.push(t('重新啟動後，請檢查含圖片的文章；確認無誤前保留備份與 Damaged 資料夾。','After the restart, check articles that contain pictures; keep your backups and the Damaged folder until you are satisfied.'))
 }else steps.push(t('可在下方確認並排定替換。','You can confirm and schedule the replacement below.'))
 return {state,title,missing,other,steps}
}

/** Current wizard step from the wizard state. */
export function recoveryStep({status,source,restored,staged}){
 if(staged||status?.pending)return 'restart'
 if(restored)return 'stage'
 if(source)return 'restore'
 if(status)return 'choose'
 return 'diagnose'
}

/** The folder to stage for a source, when it needs no restore first. */
export function readyFolder(source){
 return source?.kind==='restored'?source.path:''
}

/** Status bar text for a failed autosave. Autosave keeps retrying, so it stores the text once the disk is back. */
export function saveErrorText(t,code){
 if(code==='volume-missing')return t('資料磁碟已移除，請重新接上，接回後會自動儲存','Data disk removed. Reconnect it and your text saves automatically')
 if(code==='volume-swapped')return t('這不是原本的資料磁碟，請換回原磁碟，接回後會自動儲存','Different data disk. Reconnect the original one and your text saves automatically')
 return t('儲存失敗，稍後重試','Save failed, retrying')
}

/** Bilingual text for an error code from the storage or recovery commands. */
export function recoveryErrorText(t,code){
 const c=String(code??'')
 const known={
  integrity:t('還原的資料未通過完整性檢查，已拒絕使用。','The restored data failed the integrity check and was refused.'),
  version:t('還原的資料由較新版本的 Writer 建立，這個版本無法使用。','The restored data was written by a newer Writer and cannot be used by this version.'),
  space:t('磁碟空間不足。請釋放空間後再試。','Not enough free disk space. Free some space and try again.'),
  path:t('不是這個資料庫的還原資料夾或有效檔案。','Not a restore folder or valid file of this library.'),
  busy:t('另一項備份或還原正在進行，請稍候。','Another backup or restore is running. Please wait.'),
  volume:t('資料磁碟已移除或被更換，已停止寫入。','The data disk was removed or replaced. Writing stopped.'),
  'volume-missing':t('資料磁碟已移除，已停止寫入。','The data disk was removed. Writing stopped.'),
  'volume-swapped':t('偵測到不同的資料磁碟，已停止寫入。','A different data disk was detected. Writing stopped.'),
  missing:t('找不到檔案或資料夾。','File or folder not found.'),
  exists:t('目的地已存在。','The destination already exists.'),
  password:t('密碼不正確，或備份開頭已損毀。請重新輸入，或改選其他來源。','Wrong password, or the start of the backup is damaged. Enter it again or choose another source.'),
  'password-required':t('這份備份已加密，請輸入密碼。','This backup is encrypted; enter its password.'),
  corrupt:t('備份內容已損毀或遭到修改，未使用任何資料。請改選其他來源。','The backup is damaged or was modified; nothing was used. Choose another source.'),
  truncated:t('備份檔不完整（可能未複製完成）。請重新複製，或改選其他來源。','The backup file is incomplete (maybe not fully copied). Copy it again or choose another source.'),
  format:t('這不是 Writer 備份檔。請改選其他來源。','This is not a Writer backup file. Choose another source.'),
  offline:t('離線模式只能改回 Windows 預設位置（不複製）。','In offline mode you can only switch back to the Windows defaults (without copying).'),
  confirm:t('請先勾選確認。','Please confirm first.'),
  mode:t('目前狀態不能執行此操作。','Not possible in the current state.'),
  'snapshot-space':t('磁碟空間不足，無法建立升級前快照；資料庫未升級，原資料不受影響。','Not enough space for the pre-upgrade snapshot. The database was not upgraded and is unchanged.'),
  'snapshot-path':t('無法建立升級前快照資料夾；資料庫未升級。','Cannot create the pre-upgrade snapshot folder. The database was not upgraded.'),
  'snapshot-disk':t('寫入升級前快照失敗；資料庫未升級。','Writing the pre-upgrade snapshot failed. The database was not upgraded.'),
  'snapshot-damaged':t('資料庫已損毀，無法建立升級前快照；請使用復原精靈。','The database is damaged and could not be snapshotted. Use the recovery wizard.'),
  'snapshot-version':t('升級前快照版本不符；資料庫未升級。','Pre-upgrade snapshot version mismatch. The database was not upgraded.'),
  'newer-drafts':t('復原已取消。排定替換後有新草稿或草稿變更，Writer 已保留目前的資料庫。','Recovery was cancelled because Writer detected newer drafts or changes to existing drafts after scheduling. Writer kept the current database.')
 }
 return known[c]||t(`操作失敗（${c||'未知錯誤'}）。`,`Operation failed (${c||'unknown error'}).`)
}

function formatSize(n){
 n=Number(n)||0
 if(n<1024*1024)return `${Math.max(1,Math.round(n/1024))} KB`
 if(n<1024*1024*1024)return `${Math.round(n/1024/1024)} MB`
 return `${Math.round(n/1024/1024/1024*10)/10} GB`
}

/**
 * Banner lines from `storage_info`: `[{level:'error'|'warning'|'info', code, text}]`.
 * Offline reasons come first; free-space and recovery notices follow.
 */
export function storageNotices(t,info){
 if(!info)return []
 const out=[]
 const where=info.configured?.drafts?` (${info.configured.drafts})`:''
 const offline={
  missing:t(`找不到資料磁碟或資料夾${where}。為避免寫錯位置，目前使用本機的「離線」暫存資料庫；請接回磁碟後重新啟動 Writer。`,`The data disk or folder is missing${where}. To avoid writing to the wrong place Writer uses a separate local offline library. Reconnect the disk and restart Writer.`),
  swapped:t(`資料位置${where}的磁碟與上次不同。為保護兩邊資料，目前使用本機「離線」資料庫。若確定這是正確的磁碟，可選擇信任。`,`A different disk is mounted at the data location${where}. To protect both, Writer uses a local offline library. Trust it only if this is the right disk.`),
  unverified:t(`無法確認資料位置${where}是原本的 Writer 資料（識別檔遺失）。目前使用本機「離線」資料庫。`,`Writer cannot confirm that${where} still holds its library (marker missing). A local offline library is in use.`),
  readonly:t(`可攜資料夾${where}無法寫入（唯讀媒體或權限不足）。目前使用本機「離線」資料庫，可攜資料未被變更。`,`The portable Data folder${where} is not writable (read-only media or permissions). A local offline library is in use; the portable data was not changed.`)
 }
 if(info.offline)out.push({level:'error',code:'offline-'+info.offline,text:offline[info.offline]||t('目前使用離線資料庫。','An offline library is in use.')})
 for(const n of info.notices||[]){
  const [kind,a,b]=String(n).split(':')
  if(kind==='space'){
   const which=a==='backups'?t('備份','backups'):t('文章資料庫','the library')
   out.push({level:'warning',code:'space',text:t(`${which}所在磁碟只剩 ${formatSize(b)}，請盡快釋放空間以免儲存失敗。`,`Only ${formatSize(b)} free on the disk holding ${which}. Free some space to avoid failed saves.`)})
  }else if(kind==='recovered'){
   const folder=String(n).slice('recovered:'.length)
   out.push({level:'info',code:'recovered',text:t(`已從還原資料替換資料庫。損毀的原檔保存在：${folder}`,`The database was replaced from the restored copy. The damaged files are kept in: ${folder}`)})
  }else if(kind==='recovery-failed'){
   out.push({level:'error',code:'recovery-failed',text:t('套用復原失敗，目前資料庫未被變更。','Applying the recovery failed. The current database was not changed.')+' '+recoveryErrorText(t,a)})
  }else if(kind==='recovery-waiting'){
   out.push({level:'warning',code:'recovery-waiting',text:t('復原尚未套用：請關閉所有 Writer 視窗後再啟動。','Recovery is not applied yet: close every Writer window and start Writer again.')})
  }
 }
 return out
}

/** Whether the offline reason allows "trust this folder". */
export function canTrust(info){
 return !!info&&['swapped','unverified'].includes(info.offline)&&!!info.configured
}

/** Whether the offline reason allows "switch back to Windows defaults". */
export function canReturnToDefaults(info){
 return !!info&&!!info.offline&&info.offline!=='readonly'&&!info.pending
}
