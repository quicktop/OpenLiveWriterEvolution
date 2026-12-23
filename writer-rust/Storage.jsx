import React,{useState,useEffect,useRef} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {FolderOpen} from 'lucide-react'
import {collectSettings,restoreSettings} from './portable-settings.js'
import {useFocusKeeper} from './focus-keeper.js'
import './Storage.css'

export function Storage({t,reload}){
 const [info,set]=useState(null),[paths,edit]=useState({}),[mode,choose]=useState('custom')
 const [copy,copying]=useState(true),[busy,block]=useState(false),[message,say]=useState(''),[confirm,ask]=useState(false)
 const file=useRef(),[pane,keep]=useFocusKeeper(busy)
 const errors={
  occupied:t('目的地已有檔案。請選空資料夾，或取消複製以使用已有的 Writer 資料。','Choose empty folders for copying, or turn off copying to use existing Writer data.'),
  overlap:t('請選互不包含的資料夾，附件可使用草稿下的 attachments。','Use separate folders. Images may be in the drafts attachments subfolder.'),
  unchanged:t('位置沒有變更。','No changes.'),
  path:t('請使用本機磁碟上的完整資料夾路徑。','Enter a full local folder path.'),
  link:t('不支援符號連結或重新解析點。','Links and reparse points are unsupported.'),
  config:t('無法讀取設定檔。','Could not read settings.'),
  offline:t('離線模式只能改回 Windows 預設位置（不複製）。','Offline mode only allows returning to the Windows defaults without copying.'),
  busy:t('資料正在使用中。請關閉其他 Writer 視窗後再試。','The data is in use. Close other Writer windows and try again.'),
  disk:t('無法讀寫磁碟，請檢查磁碟連接與權限。','Cannot read or write the disk. Check the drive and permissions.'),
  changed:t('排定切換後，目前位置或程式已改變，請重新安排。','The folders or executable changed after scheduling. Schedule the switch again.'),
  database:t('目的地的資料庫未通過檢查。','The database at the destination failed its check.'),
  dialog:t('無法開啟資料夾選擇視窗，請直接輸入路徑。','Cannot open the folder picker. Type the path instead.'),
  'volume-missing':t('資料磁碟已移除，已停止寫入。','The data disk was removed. Writing stopped.')
 }
 async function run(action){
  keep();block(true);say('')
  try{await action()}catch(e){say(errors[e]||t('操作失敗，請檢查路徑、權限或檔案內容。','Check paths, permissions or file contents.'))}finally{block(false)}
 }
 async function refresh(){
  const v=await invoke('storage_info')
  set(v);edit(v.paths);choose(v.portable?'return':v.offline?'default':'custom');ask(false)
  if(v.offline)copying(false)
 }
 useEffect(()=>{run(refresh)},[])
 const target=mode==='portable'?info?.mobile:mode==='default'?info?.defaults:paths
 const fields=[['drafts',t('草稿與帳號','Drafts and accounts')],['images',t('圖片附件','Image attachments')],['backups',t('備份','Backups')]]
 function change(k,v){
  ask(false)
  edit(p=>({...p,[k]:v,...(k==='drafts'&&p.images===p.drafts+'\\attachments'?{images:v+'\\attachments'}:{})}))
 }
 function apply(cancel=false){
  run(async()=>{
   if(!cancel)await invoke('settings_file',{values:collectSettings()})
   await invoke('storage_plan',{plan:cancel?null:{mode,paths:target,copy}})
   await refresh()
   keep(cancel?'storage-change':'storage-cancel')
  })
 }
 function review(open){ask(open);keep(open?'storage-back':'storage-change')}
 function download(){
  const url=URL.createObjectURL(new Blob([JSON.stringify(collectSettings(),null,2)],{type:'application/json'}))
  const a=document.createElement('a');a.href=url;a.download='settings.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)
 }
 const targets=paths=><dl className="storage-targets">{fields.map(([k,label])=><React.Fragment key={k}><dt>{label}</dt><dd>{paths[k]}</dd></React.Fragment>)}</dl>
 return <div className="storage-pane" ref={pane}>
 {!info&&message&&<button disabled={busy} onClick={()=>run(refresh)}>{t('重試','Retry')}</button>}
 {info&&<>
 {info.offline&&<section className="storage-confirm" role="alert">
 <strong>{t('原文庫暫時無法使用，目前開啟獨立的離線文庫。','Original library unavailable. A separate offline library is open.')}</strong>
 <p>{t('請重新連接原磁碟，關閉所有 Writer 視窗再開啟。離線期間的草稿不會自動合併。','Reconnect the original drive, close all Writer windows and reopen. Offline drafts are not merged automatically.')}</p>
 {Object.values(info.configured||{}).map((path,i)=><div key={i} style={{overflowWrap:'anywhere'}}>{path}</div>)}
 {['swapped','unverified'].includes(info.offline)&&<button disabled={busy} onClick={()=>{if(window.confirm(t('確認上列資料夾屬於你要使用的磁碟？信任後將改用該磁碟的文庫。','Trust the drive containing these folders and use its library on the next start?')))run(async()=>{await invoke('storage_trust',{confirm:true});say(t('已信任，請重新啟動 Writer。','Drive trusted. Restart Writer.'))})}}>{t('信任此磁碟…','Trust this drive…')}</button>}
 </section>}
 <h3>{info.portable?t('目前使用可攜模式','Portable mode active'):t('目前使用的資料夾','Active folders')}</h3>
 {info.warning&&<p role="alert">{t('切換失敗，仍使用原位置。','Switch failed. Original folders remain active.')} {errors[info.warning]||`(${info.warning})`}</p>}
 {fields.concat([['base',t('介面設定','App settings')]]).map(([key,label])=>
 <button key={key} className="storage-path" disabled={busy} onClick={()=>run(()=>invoke('storage_open',{which:key}))}>
 <FolderOpen size={15}/><b>{label}</b><span>{info.paths[key]||info.base}</span></button>)}
 {info.pending?<div className="storage-confirm" role="status">
 <strong>{t('已排定切換。請關閉所有 Writer 視窗，再啟動同一份程式。','Switch scheduled. Close all Writer windows and reopen this executable.')}</strong>
 {info.pending.mode==='return'?<p>{t('回到本機設定','Return to local settings')}</p>:targets(info.pending.paths)}
 <button name="storage-cancel" disabled={busy} onClick={()=>apply(true)}>{t('取消切換','Cancel switch')}</button></div>:<>
 <h3>{t('變更資料儲存位置','Change storage locations')}</h3>
 {info.offline==='readonly'?<p>{t('可攜資料夾無法寫入，目前不能變更位置。請排除唯讀狀態後重新啟動。','The portable folder is not writable, so locations cannot change now. Make it writable and restart.')}</p>:<>
 {info.portable?<p>{t('搬移時請關閉程式，連同 Data、portable.flag 和執行檔一起複製。回到本機模式後會使用本機原有資料，可攜資料保留在 Data。','Close Writer and copy Data, portable.flag and the executable together. Returning to local mode uses the previous local library and keeps Data intact.')}</p>:<>
 <select aria-label={t('儲存模式','Storage mode')} name="storage-mode" value={mode} onChange={e=>{choose(e.target.value);ask(false)}}>
 {!info.offline&&<><option value="custom">{t('自訂資料夾','Custom folders')}</option><option value="portable">{t('可攜模式 · 程式旁的 Data','Portable · Data beside the app')}</option></>}<option value="default">{t('Windows 預設位置','Windows defaults')}</option></select>
 {fields.map(([k,label])=><div className="storage-row" key={k}><label htmlFor={'store-'+k}>{label}</label>
 <input id={'store-'+k} readOnly={mode!=='custom'} title={target[k]} value={target[k]} onChange={e=>change(k,e.target.value)}/>
 {mode==='custom'&&<button disabled={busy} onClick={()=>run(async()=>{const v=await invoke('storage_pick');if(v)change(k,v)})}>{t('瀏覽…','Browse…')}</button>}</div>)}
 {info.offline?<p>{errors.offline}</p>:<><label><input type="checkbox" checked={copy} onChange={e=>{copying(e.target.checked);ask(false)}}/>{t('複製現有資料到新位置，保留原檔','Copy existing data and keep originals')}</label>
 <p>{copy?t('變更的資料夾須為空。複製包含歷史版本、網站帳號與發布紀錄。','Changed folders must be empty. Copies include history, accounts and publishing records.'):t('直接使用目的地資料，不會合併。空資料夾將建立新資料。','Use destination data without merging. Empty folders start fresh.')}</p></>}
 {mode==='portable'&&<p>{t('換電腦後可能需重填密碼及重新指定金鑰。草稿未加密。','Passwords and key paths may need resetting on another PC. Drafts are unencrypted.')}</p>}
 </>}
 {confirm?<div className="storage-confirm" role="group" aria-labelledby="storage-question" onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();review(false)}}}><strong id="storage-question">{t('下次啟動時切換？請先儲存文章，再關閉所有視窗。','Switch on next launch? Save drafts and close all windows first.')}</strong>
 {mode!=='return'&&targets(target)}
 <div><button name="storage-back" disabled={busy} onClick={()=>review(false)}>{t('返回','Back')}</button><button disabled={busy} className="primary" name="storage-confirm" onClick={()=>apply()}>{t('確認切換','Confirm switch')}</button></div></div>:
 <button className="primary" name="storage-change" disabled={busy} onClick={()=>review(true)}>{info.portable?t('回到本機模式…','Return to local mode…'):t('安排切換…','Schedule switch…')}</button>}
 </>}
 </>}
 <h3>{t('設定檔','Settings file')}</h3>
 <p>{t('匯出已套用的偏好、範本與快捷鍵，不含帳號、密碼、草稿或儲存位置。選取設定檔會立即匯入。','Exports applied preferences, templates and shortcuts. Excludes accounts, passwords, drafts and storage paths. Selecting a file applies it immediately.')}</p>
 <div className="storage-actions"><button onClick={download}>{t('匯出設定','Export settings')}</button><button onClick={()=>file.current.click()}>{t('匯入設定…','Import settings…')}</button></div>
 <input hidden type="file" accept=".json" ref={file} onChange={e=>{const f=e.target.files[0];e.target.value='';if(f)run(async()=>{
  if(f.size>6*1024*1024)throw Error()
  restoreSettings(JSON.parse(await f.text()));await invoke('settings_file',{values:collectSettings()});reload();say(t('已匯入。部分設定重新啟動後生效。','Imported. Restart to apply all changes.'))
 })}}/>
 </>}
 {message&&<p className="storage-status" role="alert">{message}</p>}
 </div>
}