import React,{useEffect,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import './transfer-manager.css'

// Error codes from src/network/manager.rs and src/network/key.rs.
export const transferMessages={
 settings:['帳號設定不完整或不是 FTP／FTPS／SFTP 帳號。','The account settings are incomplete or not an FTP/FTPS/SFTP account.'],
 account:['找不到帳號，或已記住的密碼不適用目前設定，請重新輸入密碼。','Account not found, or the remembered password does not match its settings. Enter the password again.'],
 secret:['請輸入密碼，或為 SFTP 指定私密金鑰。','Enter the password, or choose a private key for SFTP.'],
 passphrase:['此私密金鑰受密碼保護，請輸入金鑰密碼（不會儲存）。','This private key is protected. Enter its passphrase (never stored).'],
 key:['找不到私密金鑰檔，或檔案不是可用的私密金鑰（需為本機絕對路徑、64 KB 以內）。','Private key not found or not a usable private key (local absolute path, up to 64 KB).'],
 ppk:['不支援 PuTTY .ppk 格式，請以 PuTTYgen「Export OpenSSH key」轉換。','PuTTY .ppk keys are not supported. Convert with PuTTYgen “Export OpenSSH key”.'],
 public:['選到的是公開金鑰，請選擇私密金鑰檔。','That is a public key. Choose the private key file.'],
 hostkey:['SFTP 需要先在「帳號管理」釘選伺服器指紋，未連線。','SFTP needs a pinned server fingerprint in Accounts first. Nothing was contacted.'],
 fingerprint:['伺服器指紋與釘選值不符，已中止且未送出任何憑證。','The server key does not match the pinned fingerprint. Stopped before sending credentials.'],
 tls:['FTPS 加密失敗，未改用明文連線。','FTPS encryption failed. Nothing was sent in clear text.'],
 auth:['伺服器拒絕登入。','The server refused the login.'],
 ftp:['FTP 連線失敗，請檢查主機、連接埠與網路。','FTP connection failed. Check host, port and network.'],
 sftp:['SFTP 連線失敗，請檢查主機、連接埠與網路。','SFTP connection failed. Check host, port and network.'],
 path:['資料夾不存在或無法讀寫。','The folder does not exist or cannot be accessed.'],
 name:['資料夾名稱無效（單一名稱，不含 / \\ : * ? " < > |，不以 - 開頭或以句點、空白結尾）。','Invalid folder name (one name, no / \\ : * ? " < > |, not starting with - or ending with a dot or space).'],
 exists:['已有同名項目（不分大小寫），未變更任何內容。','An entry with that name already exists (any case). Nothing was changed.'],
 outside:['只能在帳號的上傳資料夾內建立資料夾。','Folders can only be created inside the account upload folder.'],
 confirm:['請先勾選確認。','Tick the confirmation first.'],
 busy:['忙碌中，請稍後再試。','Busy. Try again.'],
 disk:['無法讀寫本機設定。','Cannot read or save local settings.'],
 url:['請輸入有效的 HTTPS CDN 基底網址。','Enter a valid HTTPS CDN base URL.']
}
export const routeLabel={ftp:'FTP',ftps:'FTPS',sftp:'SFTP'}
const code=e=>String(e?.message||e||'')

/** Same rules as manager.rs `normalize`; null when invalid. */
export function normalizeRemote(raw){
 const s=String(raw??'')
 if(s.length>1024||/[\u0000-\u001f\u007f\\]/.test(s))return null
 const out=[]
 for(const seg of s.split('/')){
  if(seg===''||seg==='.')continue
  if(seg==='..'){if(!out.length)return null;out.pop();continue}
  out.push(seg)
 }
 return (s.startsWith('/')?'/':'')+out.join('/')
}
/** `base` joined with `rel` (absolute `rel` wins); null when invalid. */
export function joinRemote(base,rel){
 if(String(rel).startsWith('/')||!base)return normalizeRemote(rel)
 return normalizeRemote(rel?`${base.replace(/\/+$/,'')}/${rel}`:base)
}
export function parentPath(path){return path==='/'||!path?path:joinRemote(path,'..')??path}
export function insidePath(base,path){
 if(base==='/')return path.startsWith('/')
 if(!base)return !path.startsWith('/')
 return path===base||path.startsWith(base+'/')
}
/** Same rules as manager.rs `valid_name`. */
export function validFolderName(name){
 const n=String(name??'')
 return n.length>0&&n.length<=255&&n!=='.'&&n!=='..'&&!/^[- ]/.test(n)&&!/[. ]$/.test(n)&&!/[\u0000-\u001f\u007f/\\:*?"<>|]/.test(n)
}
/** Relative upload name for `transfer::upload` (mirrors manager.rs `upload_path`); null outside base. */
export function relativeUpload(base,chosen,file){
 const b=normalizeRemote(base),c=normalizeRemote(chosen)
 if(b==null||c==null||!validFolderName(file)||!insidePath(b,c))return null
 const rest=c.slice(b.length).replace(/^\/+/,'')
 return rest?`${rest}/${file}`:file
}
/** Breadcrumb segments of an absolute path: [{label,path}]. */
export function crumbs(path){
 if(!path)return []
 const abs=path.startsWith('/'),parts=path.split('/').filter(Boolean)
 const out=abs?[{label:'/',path:'/'}]:[]
 parts.forEach((p,i)=>out.push({label:p,path:(abs?'/':'')+parts.slice(0,i+1).join('/')}))
 return out
}
/** Folder name suggestion from a draft: slug (ASCII) or YYYY-MM. */
export function suggestFolder(draft,now=new Date()){
 const src=String(draft?.slug||draft?.title||'')
 const slug=src.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,60).replace(/-+$/,'')
 if(slug&&validFolderName(slug))return slug
 return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`
}
export function formatSize(n){
 if(n==null)return ''
 if(n<1024)return `${n} B`
 const u=['KB','MB','GB','TB'];let v=n,i=-1
 do{v/=1024;i++}while(v>=1024&&i<u.length-1)
 return `${v<10?v.toFixed(1):Math.round(v)} ${u[i]}`
}
/** Arguments for `transfer_list` / `transfer_mkdir`. Secrets only when typed. */
export function askFor(profile,path,{secret='',passphrase='',name,confirm}={}){
 const ask={account:profile.id,path:path||''}
 if(secret)ask.secret=secret
 if(passphrase)ask.passphrase=passphrase
 if(name!==undefined){ask.name=name;ask.confirm=confirm===true}
 return ask
}

/**
 * Manual FTP / FTPS / SFTP browser for file-route accounts. Reads are side-effect free;
 * the only write is creating one folder after explicit confirmation. `pick` (optional)
 * receives {account, base, path, relative} for the upload hook (manager.rs `upload`).
 */
export function TransferManager({t,close,draft,pick}){
 const [profiles,setProfiles]=useState(null),[id,setId]=useState(''),[secret,setSecret]=useState(''),[passphrase,setPassphrase]=useState('')
 const [keyPath,setKeyPath]=useState(''),[listing,setListing]=useState(null),[busy,wait]=useState(false),[msg,say]=useState(''),[ok,note]=useState('')
 const [folder,setFolder]=useState(''),[sure,setSure]=useState(false),[jump,setJump]=useState('')
 const [uploadOptions,setUploadOptions]=useState({folders:'flat',cdn:''})
 const profile=profiles?.find(p=>p.id===id)
 const err=e=>{const c=code(e);say(c)}
 async function reload(keep){
  const all=await invoke('transfer_profiles')
  setProfiles(all)
  const next=all.find(p=>p.id===keep)?keep:(all[0]?.id||'')
  setId(next)
  setKeyPath(all.find(p=>p.id===next)?.key?.path||'')
  loadUploadOptions(all.find(p=>p.id===next))
 }
 function loadUploadOptions(p){
  setUploadOptions({folders:p?.uploadOptions?.folders||'flat',cdn:p?.uploadOptions?.cdn||'',pattern:p?.uploadOptions?.pattern||''})
 }
 useEffect(()=>{reload('').catch(err)},[])
 function choose(v){setId(v);setListing(null);setSecret('');setPassphrase('');say('');note('');setSure(false);const p=profiles.find(p=>p.id===v);setKeyPath(p?.key?.path||'');loadUploadOptions(p)}
 async function run(f){wait(true);say('');note('');try{await f()}catch(e){err(e)}finally{wait(false)}}
 const open=path=>run(async()=>{const l=await invoke('transfer_list',{ask:askFor(profile,path,{secret,passphrase})});setListing(l);setJump(l.path);setSure(false)})
 const saveKey=clear=>run(async()=>{
  const info=await invoke('transfer_key',{account:id,path:clear?null:keyPath})
  await reload(id)
  if(clear)setKeyPath('')
  note(clear?t('已移除金鑰路徑','Key path removed'):info?.encrypted?t('已記住金鑰路徑（需輸入金鑰密碼）','Key path saved (passphrase required)'):t('已記住金鑰路徑','Key path saved'))
 })
 const mkdir=()=>run(async()=>{
  const l=await invoke('transfer_mkdir',{ask:askFor(profile,listing.path,{secret,passphrase,name:folder,confirm:sure})})
  setListing(l);setSure(false);note(t(`已建立資料夾「${folder}」`,`Created folder “${folder}”`));setFolder('')
 })
 const saveOptions=()=>run(async()=>{
  await invoke('transfer_key',{account:id,options:{folders:uploadOptions.folders,cdn:uploadOptions.cdn,...(uploadOptions.pattern?.trim()?{pattern:uploadOptions.pattern.trim()}:{})}})
  await reload(id)
  note(t('已儲存發佈路徑設定','Publishing paths saved'))
 })
 const can=!!profile&&!busy
 const keyLocked=!!profile?.key?.encrypted
 const nameOk=validFolderName(folder)
 return <Modal close={close} locked={busy}><div className="xfer" aria-busy={busy}>
  <h2>{t('檔案傳輸管理','Transfer manager')}</h2>
  {profiles&&!profiles.length&&<p className="xfer-empty">{t('尚無 FTP／FTPS／SFTP 帳號，請先在「帳號管理」新增並設定上傳方式。','No FTP/FTPS/SFTP accounts yet. Add one in Accounts and choose a file upload route.')}</p>}
  {!!profiles?.length&&<>
   <div className="xfer-profile">
    <label>{t('連線設定檔','Connection profile')}<select value={id} disabled={busy} onChange={e=>choose(e.target.value)}>
     {profiles.map(p=><option key={p.id} value={p.id}>{`${p.name} — ${routeLabel[p.route]} ${p.host}:${p.port}`}</option>)}
    </select></label>
    {profile&&<p className="xfer-meta">{routeLabel[profile.route]} · {profile.login}@{profile.host}:{profile.port} · {t('上傳資料夾','Upload folder')}: {profile.folder||t('登入資料夾','login folder')}
     {profile.route==='sftp'&&<> · {profile.pinned?t('已釘選指紋','fingerprint pinned'):<strong className="xfer-warn">{t('未釘選指紋','no pinned fingerprint')}</strong>}</>}
     {profile.route==='ftp'&&<> · <strong className="xfer-warn">{t('未加密','unencrypted')}</strong></>}</p>}
   </div>
   {profile&&<div className="fields xfer-auth">
    <label>{profile.stored?t('密碼（已記住，可留空）','Password (remembered, may be blank)'):t('密碼（僅用於本次，不儲存）','Password (this session only, not stored)')}
     <input type="password" autoComplete="off" value={secret} disabled={busy} onChange={e=>setSecret(e.target.value)}/></label>
    {profile.route==='sftp'&&<label>{t('私密金鑰檔（本機絕對路徑，只記住路徑）','Private key file (local absolute path; only the path is kept)')}
     <span className="xfer-inline"><input value={keyPath} spellCheck={false} disabled={busy} placeholder="C:\Users\…\.ssh\id_rsa" onChange={e=>setKeyPath(e.target.value)}/>
      <button type="button" disabled={busy||!keyPath.trim()} onClick={()=>saveKey(false)}>{t('記住','Save')}</button>
      {profile.key&&<button type="button" disabled={busy} onClick={()=>saveKey(true)}>{t('移除','Remove')}</button>}</span>
     {profile.keyError&&<span className="xfer-warn" role="alert">{t(...(transferMessages[profile.keyError]||['金鑰無法使用','Key unusable']))}</span>}</label>}
    {profile.route==='sftp'&&profile.key&&<p>{keyLocked
     ?t('發佈前，請在圖片上傳佇列輸入金鑰密碼並先上傳。','Before publishing, stage the images using the key passphrase.')
     :t('發佈與圖片上傳會使用此帳號的私密金鑰。','Publishing and staging use this account’s private key.')}</p>}
    {profile.route==='sftp'&&keyLocked&&<label>{t('金鑰密碼（不儲存）','Key passphrase (never stored)')}
     <input type="password" autoComplete="off" value={passphrase} disabled={busy} onChange={e=>setPassphrase(e.target.value)}/></label>}
   </div>}
   {profile&&<div className="fields">
    <label>{t('自動上傳子資料夾','Automatic upload subfolders')}
     <select value={uploadOptions.folders} disabled={busy||!!uploadOptions.pattern?.trim()}
      onChange={e=>setUploadOptions({...uploadOptions,folders:e.target.value})}>
      <option value="flat">{t('帳號上傳資料夾','Account upload folder')}</option>
      <option value="date">{t('年／月','Year / month')}</option>
      <option value="post">{t('文章名稱','Post slug')}</option>
      <option value="date_post">{t('年／月／文章名稱','Year / month / post slug')}</option>
     </select>
    </label>
    <label>{t('CDN 基底網址（選填）','CDN base URL (optional)')}
     <input type="url" placeholder="https://cdn.example.com/media/" value={uploadOptions.cdn} disabled={busy}
      onChange={e=>setUploadOptions({...uploadOptions,cdn:e.target.value})}/>
    </label>
    <label style={{gridColumn:'1/-1'}}>{t('自訂上傳路徑（留空沿用自動子資料夾）','Custom upload path (blank for automatic folders)')}
     <input maxLength={240} value={uploadOptions.pattern||''} disabled={busy} placeholder="images/{year}/{month}/{slug}/{seq}.{ext}"
      onChange={e=>setUploadOptions({...uploadOptions,pattern:e.target.value})}/>
     <small>{t('相對於帳號目錄，須含 {seq} 並以 .{ext} 結尾。可用 {year}、{month}、{day}、{date}、{slug}。已上傳的圖片沿用原網址。','Relative to the account folder. Include {seq} and end with .{ext}. Supports {year}, {month}, {day}, {date}, {slug}. Existing uploads keep their URL.')}</small>
    </label>
    <button type="button" disabled={busy} onClick={saveOptions}>{t('儲存發佈路徑','Save publishing paths')}</button>
   </div>}
   <div className="row xfer-go">
    <button type="button" disabled={!can} onClick={()=>open('')}>{listing?t('回到上傳資料夾','Back to upload folder'):t('連線並瀏覽','Connect and browse')}</button>
   </div>
  </>}
  {listing&&<section className="xfer-browser" aria-label={t('遠端資料夾','Remote folder')}>
   <nav className="xfer-crumbs" aria-label={t('路徑','Path')}>
    <button type="button" disabled={!can||listing.path==='/'} onClick={()=>open(parentPath(listing.path))} title={t('上一層','Up')} aria-label={t('上一層','Up')}>↑</button>
    {crumbs(listing.path).map(c=><button type="button" key={c.path} disabled={!can} className="xfer-crumb" onClick={()=>open(c.path)}>{c.label}</button>)}
    <form className="xfer-jump" onSubmit={e=>{e.preventDefault();const p=normalizeRemote(jump);if(p==null)say('path');else open(p)}}>
     <input value={jump} aria-label={t('前往路徑','Go to path')} spellCheck={false} disabled={busy} onChange={e=>setJump(e.target.value)}/>
     <button type="submit" disabled={!can}>{t('前往','Go')}</button></form>
   </nav>
   {!listing.inside&&<p className="xfer-note">{t('此位置不在帳號的上傳資料夾內：僅能瀏覽。','This location is outside the account upload folder: browse only.')}</p>}
   <ul className="xfer-list" role="list">
    {!listing.entries.length&&<li className="xfer-none">{t('（空資料夾）','(empty folder)')}</li>}
    {listing.entries.map(e=><li key={e.name} className={'xfer-'+e.kind}>
     {e.kind==='dir'?<button type="button" disabled={!can} onClick={()=>open(joinRemote(listing.path,e.name))}><span aria-hidden="true">📁</span> {e.name}</button>
      :<span><span aria-hidden="true">{e.kind==='link'?'🔗':'📄'}</span> {e.name}</span>}
     <span className="xfer-size">{formatSize(e.size)}</span>
     <span className="xfer-date">{e.modified?new Date(e.modified*1000).toLocaleString():''}</span>
    </li>)}
   </ul>
   {listing.truncated&&<p className="xfer-note">{t('項目過多，只顯示前 2000 項。','Too many entries; showing the first 2000.')}</p>}
   {listing.inside&&<fieldset className="xfer-mkdir"><legend>{t('建立資料夾','Create folder')}</legend>
    <span className="xfer-inline"><input value={folder} disabled={busy} aria-label={t('新資料夾名稱','New folder name')} aria-invalid={!!folder&&!nameOk} onChange={e=>{setFolder(e.target.value);setSure(false)}}/>
     {draft&&<button type="button" disabled={busy} onClick={()=>{setFolder(suggestFolder(draft));setSure(false)}}>{t('依文章建議','Suggest from post')}</button>}</span>
    <label className="confirm"><input type="checkbox" checked={sure} disabled={busy||!nameOk} onChange={e=>setSure(e.target.checked)}/>
     {t(`確認在 ${listing.path} 建立「${folder}」（只建立新資料夾，不覆寫任何項目）`,`Create “${folder}” in ${listing.path} (new folder only, nothing is overwritten)`)}</label>
    <div className="row"><button type="button" disabled={!can||!nameOk||!sure} onClick={mkdir}>{t('建立','Create')}</button></div>
   </fieldset>}
   {pick&&listing.inside&&<div className="row"><button type="button" className="publish" disabled={busy} onClick={()=>pick({account:id,base:listing.base,path:listing.path,relative:relativeUpload(listing.base,listing.path,'file').replace(/\/?file$/,'')})}>{t('使用此資料夾上傳','Upload to this folder')}</button></div>}
  </section>}
  {busy&&<p className="xfer-note" role="status">{t('處理中…','Working…')}</p>}
  {msg&&<p className="error" role="alert">{t(...(transferMessages[msg]||[`錯誤：${msg}`,`Error: ${msg}`]))}</p>}
  {ok&&<p className="success" role="status">{ok}</p>}
  <div className="row"><button type="button" disabled={busy} onClick={close}>{t('關閉','Close')}</button></div>
 </div></Modal>
}
