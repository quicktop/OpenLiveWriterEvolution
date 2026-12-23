import React,{useEffect,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import './accounts.css'

// Error codes from src/accounts.rs, network::test_connection and network::transfer.
export const messages={
 url:['請使用 HTTPS 網址，勿包含帳密、查詢字串或片段。','Use HTTPS without credentials, query or fragment.'],
 settings:['請填入 WordPress 使用者名稱與應用程式密碼。','Enter the WordPress username and application password.'],
 name:['請輸入帳號名稱（最多 120 字）。','Enter an account name (up to 120 characters).'],
 account:['已記住的密碼只適用原本的網站、使用者、上傳方式與主機指紋，請重新輸入密碼。','Remembered passwords only apply to the original site, user, upload route and host key. Enter the password again.'],
 vault:['無法以 Windows 資料保護解密已記住的密碼，請重新輸入。','Windows data protection could not unlock the remembered password. Enter it again.'],
 full:['帳號數量已達上限。','Too many accounts.'],
 busy:['帳號資料忙碌中，請稍後再試。','Accounts are busy. Try again.'],
 disk:['無法讀寫本機帳號資料。','Cannot read or save local account data.'],
 auth:['WordPress 拒絕登入或寫入。','WordPress refused authentication or write access.'],
 blocked:['網站主機或防火牆擋下了連線（HTTP 403），與帳號密碼無關。請主機商或防火牆外掛放行 Writer 與 wp-json。','The host or a firewall blocked the connection (HTTP 403). This is not a password problem. Ask your host, or set your security plugin, to allow Writer and wp-json.'],
 network:['連線失敗，請檢查網站網址。','Connection failed. Check your site URL.'],
 ftp:['請檢查 FTP 主機、連接埠、帳密、目錄、權限及加密模式。','Check FTP host, port, credentials, directory, permissions and TLS mode.'],
 sftp:['請檢查 SFTP 主機、連接埠、帳密與現有目錄。','Check the SFTP host, port, credentials and existing directory.'],
 tls:['FTPS 加密失敗（伺服器不支援 AUTH TLS、憑證不受信任或 PROT P 失敗），未改用明文傳送。','FTPS encryption failed (no AUTH TLS, untrusted certificate or PROT P refused). Nothing was sent in clear text.'],
 hostkey:['SFTP 需要釘選伺服器指紋（SHA256:…）。請按「取得伺服器指紋」，與主機商公布的指紋比對後再釘選。','SFTP needs a pinned server fingerprint (SHA256:…). Use “Fetch server fingerprint”, compare it with the one your host publishes, then pin it.'],
 fingerprint:['伺服器指紋與釘選值不符，已中止且未送出密碼。可能是主機更換金鑰，也可能遭到攔截，請向主機商確認。','The server key does not match the pinned fingerprint. Stopped before sending the password. The host may have changed keys, or the connection may be intercepted: check with your host.'],
 upload:['圖片上傳失敗或無法確認，已停止且不會自動重試。','The picture upload failed or could not be confirmed. Stopped without retrying.'],
 verify:['圖片已上傳，但公開網址未提供相同內容，請檢查「圖片公開網址」。','The picture was uploaded, but the public URL does not serve the same file. Check the public image base.'],
 image:['無法準備要上傳的圖片。','Cannot prepare the picture for upload.'],
 http:['請確認網站支援 wp-json 與目前帳號的權限。','Check wp-json support and account permissions.'],
 response:['網站未回傳可用的 REST 內容。','Unexpected REST response.']
}
export const routePorts={ftp:21,ftps:21,sftp:22}
const blank={site:'',user:'',password:'',route:'wp',host:'',port:21,folder:'',public:'',login:'',secret:'',fingerprint:'',verify:false}
const fresh=()=>({id:'',name:'',settings:{...blank},remember:false,stored:{password:false,secret:false}})
const code=e=>String(e?.message||e||'')
const hostOf=s=>{try{return new URL(s).host}catch{return s}}

/** Normalised "SHA256:<43 base64>" or '' (same rules as src/accounts.rs). */
export function normalizePin(raw){
 let s=String(raw||'').trim()
 if(/^sha256:/i.test(s))s=s.slice(7)
 s=s.replace(/=+$/,'')
 return /^[A-Za-z0-9+/]{43}$/.test(s)?'SHA256:'+s:''
}
/**
 * Applies one field edit. Changing what a remembered password is bound to clears the
 * typed password; a new pin keeps the typed SFTP password but no longer offers the
 * remembered one. Switching routes moves the port between 21 and 22 only from a default.
 */
export function edit(settings,k,v){
 const s={...settings,[k]:v}
 let forget=false
 if(['site','user'].includes(k))s.password=''
 if(['site','user','route','host','login','port'].includes(k))s.secret=''
 if(k==='fingerprint')forget=true
 if(k==='route'){
  const from=routePorts[settings.route]
  if(routePorts[v]&&(Number(settings.port)===from||!settings.port||settings.route==='wp'))s.port=routePorts[v]
  if(v!=='sftp')s.fingerprint=''
  if(v==='wp')s.verify=false
 }
 return {settings:s,forget}
}
/** What is sent to account_save / test_connection / sftp_host_key. */
export function payload(c){
 const file=c.route!=='wp'
 return {...c,port:file?Number(c.port):21,fingerprint:c.route==='sftp'?String(c.fingerprint||'').trim():'',verify:file&&!!c.verify}
}

export function Accounts({t,close}){
 const [list,setList]=useState(null),[a,setA]=useState(fresh),[busy,wait]=useState(false),[msg,say]=useState(''),[ok,note]=useState(''),[sure,confirmDelete]=useState(false),[offered,offer]=useState('')
 const initial=React.useRef(a)
 const latest=React.useRef(a)
 latest.current=a
 const [leave,setLeave]=useState(null)
 function guard(run){
  if(busy)return
  if(JSON.stringify(initial.current)===JSON.stringify(a))run()
  else setLeave(()=>run)
 }
 function dismiss(){guard(()=>{load();close()})}
 const c=a.settings
 const pinned=normalizePin(c.fingerprint)
 async function reload(select){
  const all=await invoke('accounts')
  setList(all)
  if(select!==undefined)load(all.find(x=>x.id===select))
  else if(all.length&&initial.current===latest.current)load(all.find(x=>x.id===localStorage.writerAccount)||all[0])
 }
 function load(x){initial.current=x?{...x,settings:{...blank,...x.settings}}:fresh();setA(initial.current);offer('')}
 useEffect(()=>{reload().catch(e=>say(code(e)))},[])
 function pick(id){guard(()=>{load(list.find(x=>x.id===id));say('');note('');confirmDelete(false)})}
 function change(k,v){
  const r=edit(c,k,v)
  setA({...a,settings:r.settings,stored:r.forget?{...a.stored,secret:false}:a.stored})
  if(k==='host'||k==='port'||k==='route')offer('')
  note('');confirmDelete(false)
 }
 function field(k,z,e,type='text',placeholder=''){
  const secret=k==='password'||k==='secret'
  const kept=secret&&a.id&&a.remember&&a.stored?.[k]&&!c[k]
  return <label>{t(z,e)}<input required={!secret&&k!=='folder'&&k!=='public'&&k!=='fingerprint'} value={c[k]??''} type={type} autoComplete={secret?'new-password':'off'} spellCheck={false}
   placeholder={kept?t('已記住，留空沿用','Remembered — leave blank to keep'):placeholder} onChange={e=>change(k,e.target.value)}/></label>
 }
 async function run(job){
  if(busy)return
  wait(true);say('');note('')
  try{await job()}catch(e){say(code(e))}finally{wait(false)}
 }
 const save=e=>{e.preventDefault();run(async()=>{
  const saved=await invoke('account_save',{account:{id:a.id,name:a.name,settings:payload(c),remember:a.remember}})
  await reload(saved.id)
  note(t('已儲存','Saved'))
 })}
 const test=()=>run(async()=>{
  // accountId lets the backend fill a remembered password only for the identical endpoint/user/route/pin.
  await invoke('test_connection',{settings:payload(c),accountId:a.id||null})
  note(t('連線成功','Connection succeeded'))
 })
 // Reads the key the server presents; no user name or password is sent.
 const fetchKey=()=>run(async()=>{offer(await invoke('sftp_host_key',{settings:payload(c)}))})
 const remove=()=>{if(!sure){confirmDelete(true);return}run(async()=>{
  await invoke('account_delete',{id:a.id})
  confirmDelete(false);await reload('')
  note(t('已刪除','Deleted'))
 })}
 const file=c.route!=='wp',sftp=c.route==='sftp'
 const server=sftp?['SFTP','SFTP']:['FTP','FTP']
 return <Modal close={dismiss} locked={busy}><h2>{t('帳號管理','Accounts')}</h2>
 <div className="accounts">
  <ul role="listbox" aria-label={t('帳號','Accounts')}>
   {(list||[]).map(x=><li key={x.id}><button type="button" aria-selected={x.id===a.id} className={x.id===a.id?'on':''} disabled={busy} onClick={()=>pick(x.id)}>
    <b>{x.name}</b><small>{x.settings.user} · {hostOf(x.settings.site)}{x.settings.route&&x.settings.route!=='wp'?' · '+x.settings.route.toUpperCase():''}</small></button></li>)}
   <li><button type="button" className={a.id?'':'on'} disabled={busy} onClick={()=>pick('')}>+ {t('新增帳號','New account')}</button></li>
  </ul>
  <form onSubmit={save}><fieldset disabled={busy||!list}>
   <div className="fields">
    <label className="wide">{t('帳號名稱','Account name')}<input required maxLength={120} value={a.name} onChange={e=>{setA({...a,name:e.target.value});note('')}}/></label>
    {field('site','WordPress 安裝網址','WordPress installation URL','url','https://example.org/')}
    {field('user','使用者名稱','Username')}
    {field('password','應用程式密碼','Application password','password')}
    <label>{t('圖片上傳至','Send images to')}<select value={c.route} onChange={e=>change('route',e.target.value)}>
     <option value="wp">{t('WordPress 媒體庫','WordPress media')}</option>
     <option value="sftp">SFTP (SSH)</option>
     <option value="ftps">FTPS (explicit TLS)</option>
     <option value="ftp">FTP</option></select></label>
    {file&&<>{field('host',server[0]+' 主機',server[1]+' host','text',sftp?'sftp.example.org':'ftp.example.org')}{field('port','連接埠','Port','number')}{field('login',server[0]+' 帳號',server[1]+' username')}{field('secret',server[0]+' 密碼',server[1]+' password','password')}{field('folder','現有目錄','Existing directory','text',sftp?'/var/www/images':'/images')}{field('public','圖片公開網址','Public image base','url','https://cdn.example.org/images/')}</>}
    {sftp&&<div className="wide pin">
     {field('fingerprint','伺服器指紋（SHA256）','Server fingerprint (SHA256)','text','SHA256:…')}
     <div className="row"><button type="button" onClick={fetchKey}>{t('取得伺服器指紋','Fetch server fingerprint')}</button></div>
     {offered&&<div className={'offer'+(pinned&&pinned!==offered?' mismatch':'')} role="status">
      <code>{offered}</code>
      {pinned===offered?<span className="success">{t('與釘選值相同','Matches the pinned fingerprint')}</span>:<>
       <p className="warn">{pinned?t('與已釘選的指紋不同！可能是主機更換金鑰，也可能遭到攔截。請先向主機商確認。','Differs from the pinned fingerprint! The host may have changed keys, or the connection may be intercepted. Check with your host first.')
        :t('首次連線：請與主機商（控制台或 ssh-keyscan）公布的指紋逐字比對，相符才釘選。','First connection: compare it character by character with the fingerprint your host publishes (control panel or ssh-keyscan). Pin it only if it matches.')}</p>
       <button type="button" onClick={()=>{change('fingerprint',offered);offer('')}}>{t('比對相符，釘選此指紋','It matches — pin this fingerprint')}</button></>}
     </div>}
    </div>}
   </div>
   {c.route==='ftp'&&<p className="warn">{t('一般 FTP 以明文傳送帳密及圖片，建議使用 SFTP 或 FTPS。','Plain FTP sends unencrypted credentials and images. Prefer SFTP or FTPS.')}</p>}
   {sftp&&!pinned&&<p className="warn">{t('未釘選指紋前不會連線上傳；只會讀取伺服器指紋，不送出帳密。','Nothing is uploaded until a fingerprint is pinned; fetching it sends no user name or password.')}</p>}
   {file&&<label className="confirm"><input type="checkbox" checked={!!c.verify} onChange={e=>change('verify',e.target.checked)}/>{t('上傳後以公開網址驗證內容（每張圖片一次 HTTPS 請求，不帶帳密）','Verify each upload through its public URL (one HTTPS request per picture, no credentials)')}</label>}
   <label className="confirm"><input type="checkbox" checked={a.remember} onChange={e=>{setA({...a,remember:e.target.checked});note('')}}/>{t('記住密碼（以 Windows 資料保護加密，只綁定此網站、使用者、上傳方式與主機指紋）','Remember passwords (encrypted with Windows data protection, bound to this site, user, upload route and host key)')}</label>
   {!a.remember&&a.id&&(a.stored?.password||a.stored?.secret)&&<p className="warn">{t('儲存後將刪除已記住的密碼。','Saving will erase the remembered passwords.')}</p>}
   <div className="row">
    {a.id&&<button type="button" className={sure?'danger':''} onClick={remove}>{sure?t('確定刪除？','Really delete?'):t('刪除','Delete')}</button>}
    <button type="button" onClick={test}>{busy?t('處理中…','Working…'):t('測試連線','Test connection')}</button>
    <button className="primary">{t('儲存帳號','Save account')}</button>
   </div>
  </fieldset></form>
 </div>
 {msg&&<p className="warn" role="alert">{t(...(messages[msg]||messages.http))}</p>}
 {ok&&<p className="success" role="status">{ok}</p>}
 <button disabled={busy} onClick={dismiss}>{t('關閉','Close')}</button>
 {leave&&<Modal close={()=>setLeave(null)}><h2>{t('帳號變更尚未儲存','Unsaved account changes')}</h2>
 <div className="row"><button type="button" className="primary" onClick={()=>setLeave(null)}>{t('繼續編輯','Keep editing')}</button>
 <button type="button" name="discard-account" onClick={()=>{setLeave(null);leave()}}>{t('放棄變更','Discard changes')}</button></div></Modal>}
 </Modal>
}
