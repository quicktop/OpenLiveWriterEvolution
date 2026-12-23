import React,{useEffect,useId,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import {isAttachment,splitImages} from './parts'
import {transferMessages} from './TransferManager'
import {localImagePreview,recoveryAddress,referenceCounts,stagingAction,verifiedAssociations} from './staging-recovery.js'
import './Staging.css'

const statuses={
 uploaded:['已上傳','Uploaded'],
 cached:['使用已上傳檔案','Reused staged file'],
 verified:['已驗證公開網址','Public URL verified'],
 unverified:['已上傳，但公開網址未提供相同檔案','Uploaded, but the public URL did not serve identical bytes'],
 verification_pending:['已上傳，等待驗證','Uploaded, awaiting verification'],
 recovered:['已驗證並接回伺服器檔案','Verified and recovered server file'],
}
const errors={
 uncertain:['請在伺服器上查找檔案，再提供公開 HTTPS 網址以驗證並接回。','Find the file on the server, then supply its public HTTPS URL to verify and recover it.'],
 verification_pending:['公開網址未提供相同檔案。請重試驗證，或提供其他公開網址。','The public URL did not serve identical bytes. Retry verification or supply another public URL.'],
 verify:['公開網址未提供相同檔案。','The public URL did not serve identical bytes.'],
 stale:['草稿已更新，請重新整理佇列。','The draft changed. Reload the queue.'],
 site:['草稿已連結至另一個網站。','This draft is linked to another site.'],
 image:['圖片無效或找不到本機附件。','An image is invalid or its local attachment is missing.'],
 settings:['請檢查帳號設定及密碼。','Check account settings and passwords.'],
 blocked:['網站主機或防火牆擋下了連線（HTTP 403），與帳號密碼無關。請主機商或防火牆外掛放行 Writer 與 wp-json。','The host or a firewall blocked the connection (HTTP 403). This is not a password problem. Ask your host, or set your security plugin, to allow Writer and wp-json.'],
 busy:['另一個視窗正在處理這份草稿。','Another window is working on this draft.'],
 pending:['請先處理尚未確認的發佈結果。','Resolve the pending publish outcome first.'],
 url:['請輸入公開的 HTTPS 網址。','Enter a public HTTPS URL.'],
}

export function stagingQueue(saved, includeCounts=false){
 const parts=splitImages(saved.html)
 const counts=referenceCounts(parts.filter((_,index)=>index%2===1))
 const seen=new Set(),files=[]
 for(let i=1;i<parts.length;i+=2){
  if(seen.has(parts[i]))continue
  seen.add(parts[i])
  const file={source:parts[i],index:(i+1)/2}
  files.push(includeCounts?{...file,count:counts.get(file.source)}:file)
 }
 return {id:saved.id,revision:saved.revision,files}
}

export function Staging(props){
 return <StagingDialog key={props.draft.id} {...props}/>
}

function StagingDialog({t,close,draft}){
 const heading=useId()
 const [accounts,setAccounts]=useState([]),[accountId,setAccountId]=useState('')
 const [password,setPassword]=useState(''),[secret,setSecret]=useState('')
 const [profiles,setProfiles]=useState([]),[passphrase,setPassphrase]=useState('')
 const [queue,setQueue]=useState(null),[cursor,setCursor]=useState(0),[log,setLog]=useState([])
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[pausing,setPausing]=useState(false)
 const [verify,setVerify]=useState(false),[error,setError]=useState(''),[recovery,setRecovery]=useState('')
 const active=useRef(false),pause=useRef(false)
 const account=accounts.find(a=>a.id===accountId)
 const profile=profiles.find(p=>p.id===accountId)
 const accountKey='writerStagingAccount:'+draft.id

 const load=async()=>stagingQueue(await invoke('load_draft',{id:draft.id}),true)
 useEffect(()=>{
  let mounted=true
  Promise.all([invoke('accounts'),load()]).then(async([list,next])=>{
   const fileProfiles=list.some(a=>a.settings.route!=='wp')?await invoke('transfer_profiles'):[]
   if(!mounted)return
   setProfiles(fileProfiles)
   setAccounts(list)
   const previous=localStorage.getItem(accountKey)
   setAccountId(previous!==null
    ?(list.find(a=>a.id===previous)?.id||'')
    :(list.find(a=>a.id===localStorage.writerAccount)?.id||list[0]?.id||''))
   setQueue(next)
  }).catch(e=>{if(mounted)setError(e.message||String(e))})
    .finally(()=>{if(mounted)setLoading(false)})
  return ()=>{mounted=false;pause.current=true}
 },[draft.id])

 function reset(){
  setCursor(0);setLog([]);setError('');setRecovery('')
 }
 async function reload(){
  setLoading(true)
  try{setQueue(await load());reset()}
  catch(e){setError(e.message||String(e))}
  finally{setLoading(false)}
 }
 async function run(recoveryUrl=null){
  if(active.current||!queue||!account||cursor>=queue.files.length)return
  active.current=true
  pause.current=false
  setBusy(true);setPausing(false);setError('')
  let index=cursor
  try{
   localStorage.setItem(accountKey,accountId)
   for(;index<queue.files.length&&!pause.current;index++){
    const file=queue.files[index]
    const result=await invoke('stage_image',{job:{
     id:queue.id,revision:queue.revision,accountId,password,secret,passphrase,verify,recoveryUrl,source:file.source,index:file.index,
    }})
    verifiedAssociations.record(queue.id,{...file,...result})
    setLog(entries=>[...entries,{...file,...result}])
    if(result.status==='verification_pending'){
     setError(result.status)
     setRecovery(result.url||'')
     break
    }
    setCursor(index+1)
    if(recoveryUrl){setRecovery('');break}
    if(result.status==='unverified')break
   }
  }catch(e){
   const code=e.message||String(e)
   setError(recoveryUrl?(error||'uncertain'):code)
   setLog(entries=>[...entries,{index:queue.files[index].index,error:code}])
  }finally{
   active.current=false
   setBusy(false);setPausing(false)
  }
 }
 const total=queue?.files.length||0
 const action=stagingAction(error)
 const recoveryUrl=recoveryAddress(recovery)
 const message=code=>(errors[code]||transferMessages[code])?t(...(errors[code]||transferMessages[code])):t('處理失敗','Operation failed')+' ('+code+')'
 return <Modal close={close} locked={busy}>
  <section className="staging-panel" aria-labelledby={heading}>
   <h2 id={heading}>{t('圖片預先上傳','Stage draft images')}</h2>
   <p>{t('從最近儲存的草稿繼續，並重用已上傳的圖片。','Continues from the latest saved draft and reuses staged images.')}</p>
   {!loading&&!accounts.length&&<p>{t('請先在帳號設定新增網站。','Add a site in Accounts to stage images.')}</p>}
   <label>{t('上傳帳號','Upload account')}
    <select value={accountId} disabled={busy||loading} onChange={e=>{
     setAccountId(e.target.value);setPassword('');setSecret('');setPassphrase('');reset()
    }}>
     <option value="">{t('選擇帳號','Select an account')}</option>
     {accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.settings.route}</option>)}
    </select>
   </label>
   {account?.settings.route==='wp'&&!account.stored?.password&&<label>{t('WordPress 應用程式密碼','WordPress application password')}
    <input type="password" autoComplete="off" value={password} disabled={busy} onChange={e=>setPassword(e.target.value)}/>
   </label>}
   {account&&account.settings.route!=='wp'&&!account.stored?.secret&&!profile?.key&&<label>{t('傳輸密碼','Transfer password')}
    <input type="password" autoComplete="off" value={secret} disabled={busy} onChange={e=>setSecret(e.target.value)}/>
   </label>}
   {profile?.key?.encrypted&&<label>{t('金鑰密碼（不儲存）','Key passphrase (never stored)')}
    <input type="password" autoComplete="off" value={passphrase} disabled={busy} onChange={e=>setPassphrase(e.target.value)}/>
   </label>}
   <label className="staging-check"><input type="checkbox" checked={verify||!!account?.settings.verify}
    disabled={busy||!!account?.settings.verify} onChange={e=>setVerify(e.target.checked)}/>
    {t('比對公開網址與本機檔案','Compare public URL bytes with the local file')}
   </label>
   <div className="staging-progress" role="status">
    {loading?t('正在讀取草稿','Loading draft'):t('已處理','Processed')+' '+cursor+' / '+total}
    {total>0&&<progress value={cursor} max={total} aria-label={t('圖片上傳進度','Image staging progress')}/>}
   </div>
   {error&&<p role="alert">{message(error)}</p>}
   {total>0&&<details>
    <summary>{t('待處理的本機圖片','Local images in queue')} · {total}</summary>
    <ol className="staging-log">
     {queue.files.map(({source,index,count})=><li key={index}>
      <img className="staging-thumbnail" src={localImagePreview(source)} alt="" loading="lazy"/>
      {t('來源參照次數','Source references')} · {count}
      {isAttachment(source)&&<div className="staging-url">{source}</div>}
     </li>)}
    </ol>
   </details>}
   {action==='verify'&&<div className="staging-recovery">
    <label>{t('已上傳檔案的公開網址','Public URL of the uploaded file')}
     <input type="url" value={recovery} disabled={busy} onChange={e=>setRecovery(e.target.value)}/>
    </label>
    <button type="button" disabled={busy||!recoveryUrl} onClick={()=>run(recoveryUrl)}>
     {t('驗證並接回','Verify and recover')}
    </button>
   </div>}
   {log.length>0&&<ol className="staging-log" aria-label={t('上傳記錄','Staging log')}>
    {log.map((row,i)=><li key={i}>
     {t('圖片','Image')} {row.index} · {row.error?message(row.error):t(...statuses[row.status])}
     {row.source&&<div className="staging-url">{isAttachment(row.source)
      ?row.source:t('內嵌圖片','Embedded image')}</div>}
     {row.url&&<div className="staging-url">{row.url}</div>}
     {row.source&&row.url&&<div className="staging-comparison">
      <figure><img className="staging-thumbnail" src={localImagePreview(row.source)} alt=""/>
       <figcaption>{t('本機','Local')}</figcaption></figure>
      {['verified','recovered'].includes(row.status)
       ?<figure><img className="staging-thumbnail" src={localImagePreview(row.source)} alt=""/>
        <figcaption>{t('遠端（驗證時的相同位元組）','Remote (same bytes at verification)')}</figcaption></figure>
       :<p>{t('遠端圖片尚未通過位元組比對。','Remote image bytes have yet to be verified.')}</p>}
     </div>}
    </li>)}
   </ol>}
   <div className="staging-actions">
    {busy?<button type="button" disabled={pausing} onClick={()=>{pause.current=true;setPausing(true)}}>
     {pausing?t('正在完成目前操作','Finishing current operation'):t('暫停','Pause')}
    </button>:<button type="button" disabled={loading||!account||cursor>=total||!['stage','retry'].includes(action)}
     onClick={()=>run()}>{action==='retry'?t('重試目前項目','Retry current image'):
      cursor?t('繼續','Resume'):t('開始上傳','Start staging')}</button>}
    <button type="button" disabled={busy||loading} onClick={reload}>{t('重新整理佇列','Reload queue')}</button>
    <button type="button" disabled={busy} onClick={close}>{t('關閉','Close')}</button>
   </div>
  </section>
 </Modal>
}
