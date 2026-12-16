import React,{useEffect,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'

export function AccountTransfer({t,close}){
 const [accounts,setAccounts]=useState([]),[id,select]=useState(''),[file,setFile]=useState(null)
 const [password,setPassword]=useState(''),[repeat,confirm]=useState('')
 const [busy,setBusy]=useState(false),[status,say]=useState('')
 useEffect(()=>{invoke('accounts').then(setAccounts).catch(()=>say(t('讀取帳號失敗','Could not load accounts')))},[])
 async function submit(){
   setBusy(true);say('')
   try{
     if(file&&file.size>1048576)throw Error()
     const result=await invoke('account_transfer',{password,id:file?null:id,file:file?await file.text():null})
     if(!file){
       const a=document.createElement('a')
       a.href=URL.createObjectURL(new Blob([result],{type:'application/octet-stream'}))
       a.download='Writer-'+id+'.olwaccount'
       a.click()
       setTimeout(()=>URL.revokeObjectURL(a.href),30000)
     }
     say(file?t('已新增帳號 ','Account added ')+result:t('已要求下載，請確認檔案已儲存。','Download requested. Check that the file was saved.'))
     setPassword('');confirm('')
   }catch{say(t('無法搬移。請確認密碼、檔案及本機帳號。','Transfer failed. Check the password, file and local account.'))}
   finally{setBusy(false)}
 }
 return <Modal close={()=>{if(!busy)close()}}><h2>{t('加密搬移帳號','Transfer encrypted account')}</h2>
 <div style={{display:'grid',gap:12,maxWidth:470}}>
 <p>{t('匯出包含已記住的密碼，不含 SSH 私鑰。請分開保管搬移密碼與檔案。匯入只新增帳號，並用目前 Windows 使用者重新加密。','Includes saved passwords but excludes SSH keys. Keep the transfer password separate. Imports create a new account protected by the current Windows user.')}</p>
 <select disabled={busy} value={id} onChange={e=>{select(e.target.value);setFile(null);say('');setPassword('');confirm('')}}>
 <option value="">{t('匯入加密檔案','Import encrypted file')}</option>
 {accounts.map(a=><option key={a.id} value={a.id}>{t('匯出 ','Export ')}{a.name}</option>)}</select>
 {!id&&<input disabled={busy} type="file" accept=".olwaccount" onChange={e=>setFile(e.target.files[0])}/>}
 <input type="password" disabled={busy} autoComplete="off" maxLength={1024} value={password} placeholder={t('搬移密碼（至少 8 字）','Transfer password (8+ characters)')} onChange={e=>setPassword(e.target.value)}/>
 {!!id&&<input type="password" disabled={busy} autoComplete="off" value={repeat} placeholder={t('確認密碼','Confirm password')} onChange={e=>confirm(e.target.value)}/>}
 <div role="status">{status}</div>
 <button className="primary" disabled={busy||[...password].length<8||(id?password!==repeat:!file)} onClick={submit}>{id?t('加密並匯出','Encrypt and export'):t('解密並新增帳號','Decrypt and add account')}</button>
 <button onClick={close} disabled={busy}>{t('關閉','Close')}</button></div></Modal>
}
