// Pure helpers for Backup.jsx (alpha 15, section 15). No DOM, no Tauri.
// 備份對話框的純函式：密碼與排程檢查、錯誤訊息、檢查結果摘要。

export const MIN_PASSWORD=8
export const MAX_PASSWORD=1024
export const MIN_HOURS=1
export const MAX_HOURS=24*30
export const EXTENSION='olwbak'
export const SCHEDULE_CHOICES=[6,12,24,72,168]
/** Opt-in rotation of scheduled backups (0 = off). Same rules as backup.rs. */
export const MIN_KEEP=3
export const MAX_KEEP=365
export const KEEP_CHOICES=[0,3,7,14,30]

/** Human readable size, e.g. 1.5 MB. */
export function formatBytes(n){
 n=Number(n)||0
 if(n<1024)return `${Math.max(0,Math.round(n))} B`
 const units=['KB','MB','GB','TB']
 let v=n,i=-1
 do{v/=1024;i++}while(v>=1024&&i<units.length-1)
 return `${v>=10?Math.round(v):Math.round(v*10)/10} ${units[i]}`
}

/** Local date-time text for a millisecond timestamp ('' when unknown). */
export function formatTime(ms,locale){
 if(!ms)return ''
 const d=new Date(Number(ms))
 return Number.isNaN(d.getTime())?'':d.toLocaleString(locale||undefined,{dateStyle:'medium',timeStyle:'short'})
}

/** Error code for a new backup password, or '' when acceptable. Same rules as backup.rs. */
export function passwordProblem(password,confirm){
 const n=[...String(password||'')].length
 if(n<MIN_PASSWORD)return 'password-short'
 if(n>MAX_PASSWORD)return 'password-long'
 if(confirm!==undefined&&confirm!==password)return 'password-mismatch'
 return ''
}

export function hoursValid(hours){
 const h=Number(hours)
 return Number.isInteger(h)&&h>=MIN_HOURS&&h<=MAX_HOURS
}

/** 0 (off) or MIN_KEEP..MAX_KEEP. */
export function keepValid(keep){
 const k=Number(keep)
 return Number.isInteger(k)&&(k===0||(k>=MIN_KEEP&&k<=MAX_KEEP))
}

/** Same rule as backup::due. */
export function isDue(schedule,now=Date.now()){
 if(!schedule?.enabled||!hoursValid(schedule.hours))return false
 return now-(Number(schedule.last)||0)>=schedule.hours*3600000
}

/** Next scheduled run (ms) or 0 when disabled. */
export function nextRun(schedule,now=Date.now()){
 if(!schedule?.enabled||!hoursValid(schedule.hours))return 0
 return schedule.last?Math.max(now,schedule.last+schedule.hours*3600000):now
}

/**
 * Checks a typed archive location: either a bare backup file name or an
 * absolute Windows path (drive or UNC) to a .olwbak file.
 */
export function archiveProblem(raw){
 const s=String(raw||'').trim()
 if(!s)return 'path'
 if(!s.toLowerCase().endsWith('.'+EXTENSION))return 'path'
 if(/[\\/:]/.test(s))return absoluteProblem(s)
 return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s)?'':'path'
}

/** '' when `raw` is an absolute local folder path we may send to Rust. */
export function absoluteProblem(raw){
 const s=String(raw||'').trim()
 if(!s||s.length>4096||s.includes('\0'))return 'path'
 if(/^\\\\[?.]\\/.test(s))return 'path'
 if(!/^[A-Za-z]:[\\/]/.test(s)&&!/^\\\\[^\\/]+[\\/][^\\/]+/.test(s))return 'path'
 if(s.split(/[\\/]/).includes('..'))return 'path'
 return ''
}

const MESSAGES={
 'password-short':['密碼至少需要 8 個字元。','The password needs at least 8 characters.'],
 'password-long':['密碼太長。','The password is too long.'],
 'password-mismatch':['兩次輸入的密碼不一致。','The passwords do not match.'],
 'password-required':['這份備份已加密，請輸入密碼。','This backup is encrypted; enter its password.'],
 password:['密碼錯誤，或備份的第一段已損毀。','Wrong password, or the start of the backup is damaged.'],
 corrupt:['備份內容已損毀或遭到修改，未使用任何資料。','The backup is damaged or was modified; nothing was used.'],
 truncated:['備份檔不完整（可能未複製完成）。','The backup file is incomplete (maybe not fully copied).'],
 format:['這不是 Writer 備份檔。','This is not a Writer backup file.'],
 version:['這份備份由較新版本建立。','This backup was made by a newer version.'],
 integrity:['資料庫完整性檢查未通過。','The database integrity check failed.'],
 changed:['備份時檔案被修改，請再試一次。','A file changed during the backup; try again.'],
 empty:['目前沒有可備份的文章資料庫。','There is no article database to back up yet.'],
 busy:['另一個備份或還原正在進行，請稍候。','Another backup or restore is running; please wait.'],
 exists:['目的地已有同名檔案，未覆寫。','A file with that name already exists; nothing was overwritten.'],
 path:['位置無效：請輸入完整的本機資料夾或 .olwbak 檔案路徑。','Invalid location: enter a full local folder or .olwbak file path.'],
 missing:['找不到檔案或資料夾。','File or folder not found.'],
 denied:['沒有存取權限。','Access denied.'],
 crypto:['無法使用 Windows 加密服務。','Windows encryption services are unavailable.'],
 'too-large':['資料太大，無法備份。','The data is too large to back up.'],
 schedule:['排程間隔需介於 1 到 720 小時。','The interval must be between 1 and 720 hours.'],
 keep:['保留份數需為 0（關閉）或 3 到 365。','Keep must be 0 (off) or between 3 and 365.'],
 space:['磁碟空間不足，未寫入任何資料。請釋放空間或換一個位置。','Not enough free disk space; nothing was written. Free some space or choose another location.'],
 confirm:['需要明確確認才能刪除。','Deleting needs explicit confirmation.'],
 consent:['需要你明確同意才能建立或還原移轉檔。','Creating or restoring a migration file needs your explicit consent.'],
 secret:['帳號設定檔含有不應移轉的欄位，已停止，未寫入任何資料。','An account profile held a field that must never be moved; stopped, nothing was written.'],
 disk:['磁碟讀寫失敗。','Disk read or write failed.']
}

/** Localised message for an error code or thrown value. */
export function errorText(t,e){
 const code=String(e?.message??e??'')
 const m=MESSAGES[code]
 return m?t(m[0],m[1]):t(`發生錯誤：${code||'未知'}`,`Error: ${code||'unknown'}`)
}

/** One line describing a Check result from Rust. */
export function checkSummary(t,c){
 if(!c)return ''
 const counts=t(`${c.drafts} 篇文章、${c.history} 個歷史版本、${c.attachments} 個附件、${c.remotes} 個發佈狀態`,
  `${c.drafts} articles, ${c.history} history versions, ${c.attachments} attachments, ${c.remotes} publish states`)
  +(c.settings?t(`、${c.settings} 個設定檔`,`, ${c.settings} settings files`):'')
 return (c.ok?t('檢查通過：','Check passed: '):t('發現問題：','Problems found: '))+counts
}

/** Localised list for Check.problems. */
export function problemText(t,p){
 const s=String(p)
 if(s.startsWith('attachment-mismatch:'))return t(`附件內容與檔名不符（已略過，未修改）：${s.slice(20)}`,`Attachment content does not match its name (skipped, unchanged): ${s.slice(20)}`)
 if(s==='count-mismatch')return t('文章數量與備份記錄不符。','Article counts differ from the backup record.')
 if(s==='integrity')return t('資料庫完整性檢查未通過。','The database integrity check failed.')
 if(s.startsWith('missing-blob:'))return t(`文章引用的圖片資料遺失（無法自動修復）：${s.slice(13,25)}…`,`A picture used by an article is missing (cannot be repaired automatically): ${s.slice(13,25)}…`)
 if(s.startsWith('missing-blob-more:'))return t(`另有 ${s.slice(18)} 張圖片資料遺失。`,`${s.slice(18)} more pictures are missing.`)
 if(s.startsWith('search-index:'))return t(`${s.slice(13)} 篇文章不在搜尋索引中；「最佳化資料庫」可重建。`,`${s.slice(13)} articles are missing from the search index; "Optimize database" rebuilds it.`)
 if(s.startsWith('bad-image-refs:'))return t('圖片對照資料無法讀取。','Picture reference data cannot be read.')
 if(s==='newer-schema')return t('資料庫由較新版本建立，僅做基本檢查。','The database was made by a newer version; only basic checks ran.')
 if(s==='portable-settings')return t('移轉檔中的設定不符合可攜設定白名單，未使用。','Settings in the migration file are not on the portable allowlist; nothing was used.')
 if(s==='portable-accounts')return t('移轉檔中的帳號設定檔含有不允許的欄位（例如密碼），未使用。','Account profiles in the migration file hold fields that are not allowed (such as passwords); nothing was used.')
 return s
}

/** Backups sorted newest first, with simple totals. */
export function summarize(list){
 const items=[...(list||[])].sort((a,b)=>(b.modified||0)-(a.modified||0)||String(b.name).localeCompare(String(a.name)))
 return {items,count:items.length,bytes:items.reduce((s,i)=>s+(Number(i.size)||0),0),scheduled:items.filter(i=>i.scheduled).length}
}

/** One line for a manifest-only Preview from `backup_inspect`. */
export function previewSummary(t,p){
 if(!p)return ''
 return t(`建立於 ${formatTime(p.created)}：${p.drafts} 篇文章、${p.history} 個歷史版本、${p.attachments} 個附件、${p.remotes} 個發佈狀態、${p.settings||0} 個設定檔；還原需 ${formatBytes(p.bytes)}`,
  `Created ${formatTime(p.created)}: ${p.drafts} articles, ${p.history} history versions, ${p.attachments} attachments, ${p.remotes} publish states, ${p.settings||0} settings files; restoring needs ${formatBytes(p.bytes)}`)
}

/** '' when `bytes` (plus a 16 MB margin) fits in `free`; 'space' otherwise; unknown free space never blocks. */
export function spaceProblem(bytes,free){
 if(free===null||free===undefined)return ''
 return Number(free)>=Number(bytes||0)+16*1024*1024?'':'space'
}

/** Lines describing a Capacity result from Rust. */
export function capacityLines(t,c){
 if(!c)return []
 const s=c.store||{}
 const lines=[
  t(`文章資料庫：${formatBytes(s.database)}（暫存記錄 ${formatBytes(s.wal)}，可回收 ${formatBytes(s.free)}）`,`Article database: ${formatBytes(s.database)} (log ${formatBytes(s.wal)}, reclaimable ${formatBytes(s.free)})`),
  t(`${s.drafts||0} 篇文章、${s.history||0} 個歷史版本、${s.blobs||0} 張內嵌圖片（${formatBytes(s.blob_bytes)}）`,`${s.drafts||0} articles, ${s.history||0} history versions, ${s.blobs||0} embedded pictures (${formatBytes(s.blob_bytes)})`),
  t(`附件：${c.attachments} 個，${formatBytes(c.attachment_bytes)}`,`Attachments: ${c.attachments}, ${formatBytes(c.attachment_bytes)}`),
  t(`備份：${c.backups} 份，${formatBytes(c.backup_bytes)}；已輪替：${c.retired} 份，${formatBytes(c.retired_bytes)}；還原資料夾：${c.restored} 個`,`Backups: ${c.backups}, ${formatBytes(c.backup_bytes)}; retired: ${c.retired}, ${formatBytes(c.retired_bytes)}; restore folders: ${c.restored}`),
  t(`下一次備份約需 ${formatBytes(c.estimate)}`,`Next backup needs about ${formatBytes(c.estimate)}`)
 ]
 if(c.free!=null)lines.push(t(`備份磁碟可用空間：${formatBytes(c.free)} / ${formatBytes(c.total)}`,`Free space on the backup drive: ${formatBytes(c.free)} of ${formatBytes(c.total)}`))
 return lines
}

/** Human label for a rotation setting. */
export function keepLabel(t,keep){
 const k=Number(keep)||0
 return k?t(`保留最新 ${k} 份自動備份，較舊的移到 Retired 資料夾（仍可還原）`,`Keep the newest ${k} scheduled backups; move older ones to Retired (still restorable)`):t('不輪替（全部保留）','No rotation (keep everything)')
}

/**
 * Restore wizard step: choose → inspect → verify → confirm → done.
 * `inspected`/`verified` are the results of backup_inspect/backup_verify for
 * the current target; `restored` the backup_restore result.
 */
export function restoreStep({target,problem,inspected,verified,agree,restored}){
 if(restored)return 'done'
 if(!target||problem)return 'choose'
 if(!inspected)return 'inspect'
 if(!verified)return 'verify'
 return agree?'ready':'confirm'
}

// ---- migration wizard (alpha 39 #7) -------------------------------------------------------
// 移轉精靈：建立與還原 .olwmig 移轉檔的純函式。

export const PACKAGE_EXTENSION='olwmig'

/** Like archiveProblem, for a migration package (.olwmig): bare name in the backup folder or a full path. */
export function packageProblem(raw){
 const s=String(raw||'').trim()
 if(!s||!s.toLowerCase().endsWith('.'+PACKAGE_EXTENSION))return 'path'
 if(/[\\/:]/.test(s))return absoluteProblem(s)
 return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s)?'':'path'
}

/**
 * Export step: options → consent → ready → done. Creating needs consent and,
 * when encrypting, an acceptable password.
 */
export function exportStep({encrypt,pw,pw2,dest,consent,created}){
 if(created)return 'done'
 if((encrypt&&passwordProblem(pw,pw2))||(String(dest||'').trim()&&absoluteProblem(dest)))return 'options'
 return consent?'ready':'consent'
}

/** What a package will carry, as a short list of lines. */
export function exportLines(t,{settings,accounts,encrypt}){
 return [
  t('已儲存的文章、所有歷史版本、內嵌圖片與附件、發佈狀態、分類標籤','Saved articles, all history versions, embedded pictures and attachments, publish state, organizer labels'),
  settings?t('可攜設定（介面版面、主題、範本、圖片預設等白名單項目）','Portable settings (allowlisted layout, theme, templates, picture presets and similar)'):'',
  accounts?t('帳號設定檔：網站、使用者名稱、上傳主機與資料夾。不含任何密碼、金鑰或「記住密碼」狀態。','Account profiles: site, user name, upload host and folders. No password, key or "remember" state.'):'',
  encrypt?t('以 AES-256 加密（忘記密碼將無法還原）','Encrypted with AES-256 (a forgotten password cannot be recovered)'):t('未加密：任何取得檔案的人都能讀取文章','Not encrypted: anyone with the file can read the articles')
 ].filter(Boolean)
}

/** One line describing a migration package preview. */
export function migrationSummary(t,p){
 if(!p)return ''
 const q=p.portable||{}
 return previewSummary(t,p)+t(`；可攜設定 ${q.settings||0} 項、帳號設定檔 ${q.accounts||0} 個`,`; ${q.settings||0} portable settings, ${q.accounts||0} account profiles`)
}

/** Prompt listing profiles whose passwords must be entered again on this computer. */
export function reenterText(t,names){
 const list=(names||[]).filter(Boolean)
 if(!list.length)return ''
 return t(`以下帳號設定檔沒有任何密碼，使用前請在「帳號」中重新輸入：${list.join('、')}`,`These account profiles carry no password; enter each one again in Accounts before use: ${list.join(', ')}`)
}
