import React,{useEffect,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'

export function PublicationLog({id,t,close}){
 const [rows,set]=useState(null)
 useEffect(()=>{invoke('publication_log',{id}).then(set).catch(()=>set(false))},[id])
 return <Modal close={close}><h2>{t('發布紀錄','Publishing log')}</h2>
 <p>{t('本機保留這篇文章最近 50 次發布與圖片傳輸結果。','The last 50 publishing and image transfer attempts for this draft are kept locally.')}</p>
 {rows===false?t('無法讀取紀錄','Log unavailable'):rows?.length===0?t('尚無紀錄','No entries yet'):rows&&
 <ol className="publication-log">{rows.map((r,i)=><li key={i}>
 <time>{r.time} UTC</time> · {t('版本','Revision')} {r.revision} · {r.stage==='staging'?t('預先上傳','Staging')+' #'+r.index:r.stage} · {r.error||(r.stage==='staging'?r.status:'#'+r.post+' '+(r.status||''))}
 {r.total>0&&<> · {t('圖片','Images')} {r.done}/{r.total}</>}
 {r.durationMs!=null&&<> · {r.durationMs} ms</>}
 {r.error&&<p>{['pending','uncertain'].includes(r.error)?t('請先核對遠端文章或預先上傳佇列，勿直接重送。','Check the remote article or staging queue before retrying.'):r.error==='conflict'?t('請先比對網站版本。','Compare the remote version first.'):t('請檢查網站設定、權限及連線。','Check site settings, permissions and connectivity.')}</p>}
 </li>)}</ol>}
 <button onClick={close}>{t('關閉','Close')}</button></Modal>
}