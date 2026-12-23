import React,{useEffect,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {storageNotices,canTrust,canReturnToDefaults,recoveryErrorText} from './recovery.js'
import './backup.css'
import './StorageStatus.css'
import {useFocusKeeper} from './focus-keeper.js'

/**
 * StorageStatus({t,info,refresh}) — alpha 43 #7 safety banner for the data
 * location: offline library (disk missing, swapped, unverified, read-only
 * portable data), low free space and recovery results. `info` is optional
 * (`storage_info` result); without it the banner loads it. Renders nothing
 * when there is nothing to say.
 * 資料位置安全提示：離線資料庫原因、磁碟空間不足與復原結果；沒有事項時不顯示。
 */
export function StorageStatus({t,info:given,refresh}){
 const [info,setInfo]=useState(given||null),[busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[sure,setSure]=useState(false)
 const [banner,keep]=useFocusKeeper(busy)
 useEffect(()=>{if(given)setInfo(given);else invoke('storage_info').then(setInfo).catch(()=>{})},[given])
 const lines=storageNotices(t,info)
 if(!lines.length&&!msg)return null
 const act=async fn=>{keep();setBusy(true);setMsg('');try{await fn()}catch(e){setMsg(recoveryErrorText(t,e))}finally{setBusy(false)}}
 const reload=async()=>{const v=await invoke('storage_info');setInfo(v);refresh?.(v)}
 const trust=()=>act(async()=>{await invoke('storage_trust',{confirm:true});setSure(false);setMsg(t('已信任這個位置。請重新啟動 Writer。','The location is trusted. Restart Writer.'))})
 const defaults=()=>act(async()=>{
  await invoke('storage_plan',{plan:{mode:'default',paths:info.defaults,copy:false}})
  await reload()
  setMsg(t('已排定改回 Windows 預設位置（不複製）。請關閉所有 Writer 視窗後重新啟動；原設定會保留備查。','Switch back to the Windows defaults (no copy) is scheduled. Close every Writer window and start again; the old setting is kept aside.'))
 })
 const ask=open=>{setSure(open);keep(open?'trust-cancel':'trust-ask')}
 return <div className="olw-storage-status" aria-live="polite" ref={banner}>
  {lines.map((l,i)=><p key={i} role={l.level==='error'?'alert':'status'} className={'olw-storage-'+l.level}>{l.text}</p>)}
  {info?.offline&&<div className="row">
   {canTrust(info)&&(sure
    ?<><span>{t('確定這是正確的資料磁碟？','Is this definitely the right data disk?')}</span><button name="trust-cancel" disabled={busy} onClick={()=>ask(false)}>{t('取消','Cancel')}</button><button className="danger" disabled={busy} onClick={trust}>{t('信任並在重啟後使用','Trust and use after restart')}</button></>
    :<button name="trust-ask" disabled={busy} onClick={()=>ask(true)}>{t('信任這個位置…','Trust this location…')}</button>)}
   {canReturnToDefaults(info)&&<button disabled={busy} onClick={defaults}>{t('改回 Windows 預設位置','Switch back to Windows defaults')}</button>}
  </div>}
  {msg&&<p role="status">{msg}</p>}
 </div>
}
