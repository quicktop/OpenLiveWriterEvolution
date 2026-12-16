import React,{useEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import {cachePrefs,saveCachePrefs,imageCacheInfo,clearImageCache,webImages,originalPolicy,setOriginalPolicy,downloadArticleOriginals,LIMITS} from './ArticleImages.jsx'
import './image-cache.css'

// α41 #3: website image cache settings, capacity, thumbnail browsing with individual removal,
// and the per-article originals panel. 網站圖片快取瀏覽與文章原圖離線下載。

export const PAGE=48
const missing=e=>/command\s+\S+\s+not found|unknown command|not allowed by/i.test(String(e?.message??e))

export function formatBytes(n){
 n=Number(n)||0
 if(n<1024)return n+' B'
 if(n<1048576)return (n/1024).toFixed(n<10240?1:0)+' KiB'
 if(n<1073741824)return (n/1048576).toFixed(1)+' MiB'
 return (n/1073741824).toFixed(2)+' GiB'
}
/** "PNG · 1200 × 800 · 245 KiB" (dimensions omitted when the header had none). */
export function describe(item){
 const parts=[]
 if(item?.format)parts.push(String(item.format).toUpperCase())
 if(item?.width>0&&item?.height>0)parts.push(item.width+' × '+item.height)
 if(item?.bytes!=null)parts.push(formatBytes(item.bytes))
 return parts.join(' · ')
}
export const sourceLabel=(source,t)=>source==='original'?t('原圖（傳輸帳號）','Original (transfer account)'):t('網站（HTTPS）','Website (HTTPS)')
const date=s=>s?new Date(s*1000).toLocaleString():''

/** Thumbnail read from the disk cache only while near the viewport; released when it leaves. */
function Thumb({id,alt}){
 const ref=useRef(),[src,setSrc]=useState(null),[bad,setBad]=useState(false)
 useEffect(()=>{
  const el=ref.current
  let live=true,on=false
  const load=()=>invoke('article_image_cache_entry',{id}).then(r=>{if(live&&on&&typeof r?.src==='string')setSrc(r.src)}).catch(()=>{if(live)setBad(true)})
  if(typeof IntersectionObserver!=='function'){on=true;load();return ()=>{live=false}}
  const io=new IntersectionObserver(([e])=>{
   on=e.isIntersecting
   if(on)load();else setSrc(null)
  },{rootMargin:'200px'})
  io.observe(el)
  return ()=>{live=false;io.disconnect()}
 },[id])
 return <div ref={ref} className="ic-thumb">{src?<img src={src} alt={alt} decoding="async" draggable={false}/>:<span>{bad?'×':''}</span>}</div>
}

function Browser({t,prefs,accountId}){
 const [filter,setFilter]=useState('all'),[offset,setOffset]=useState(0)
 const [page,setPage]=useState(null),[selected,setSelected]=useState(()=>new Set())
 const [busy,lock]=useState(false),[error,setError]=useState(''),[reload,again]=useState(0)
 useEffect(()=>{
  let live=true
  const query={offset,limit:PAGE,maxAgeHours:Number(prefs.maxAgeHours)||0}
  if(filter==='web')query.webOnly=true
  if(filter==='original')query.source='original'
  if(filter==='account'&&accountId)query.accountId=accountId
  invoke('article_image_cache_list',{query}).then(r=>{if(live){setPage(r);setError('')}})
   .catch(e=>{if(live)setError(missing(e)?'unsupported':'failed')})
  return ()=>{live=false}
 },[filter,offset,reload,accountId])
 async function remove(ids){
  if(!ids.length)return
  lock(true);setError('')
  try{
   await invoke('article_image_cache_remove',{ids})
   setSelected(s=>{const n=new Set(s);ids.forEach(i=>n.delete(i));return n})
   if(page&&ids.length>=page.items.length&&offset>0)setOffset(Math.max(0,offset-PAGE))
   again(x=>x+1)
  }catch{setError('failed')}finally{lock(false)}
 }
 async function trim(){
  lock(true);setError('')
  try{await invoke('article_image_cache_prune',{limitMb:Number(prefs.limitMb)});again(x=>x+1)}catch{setError('failed')}finally{lock(false)}
 }
 if(error==='unsupported')return <p className="ic-note">{t('此版本無法瀏覽圖片快取。','This build cannot browse the image cache.')}</p>
 const limit=(Number(prefs.limitMb)||256)*1048576,used=page?.bytes||0
 const items=page?.items||[],total=page?.total||0
 const toggle=id=>setSelected(s=>{const n=new Set(s);n.has(id)?n.delete(id):n.add(id);return n})
 return <div className="ic-browser">
  <div className="ic-bar">
   <label>{t('顯示','Show')} <select value={filter} onChange={e=>{setFilter(e.target.value);setOffset(0);setSelected(new Set())}}>
    <option value="all">{t('全部','All')}</option>
    <option value="web">{t('未對應帳號的網站圖片','Website images without account')}</option>
    <option value="original">{t('原圖','Originals')}</option>
    {accountId&&<option value="account">{t('目前帳號','Current account')}</option>}
   </select></label>
   <span className="ic-capacity" title={formatBytes(used)+' / '+formatBytes(limit)}>
    <meter min={0} max={limit} high={limit*0.9} value={Math.min(used,limit)}/>
    {filter==='all'?t('已使用 ','Used ')+formatBytes(used)+' / '+formatBytes(limit):formatBytes(used)}
   </span>
   {filter==='all'&&used>limit&&<button type="button" disabled={busy} onClick={trim}>{t('縮減至容量上限','Trim to capacity')}</button>}
  </div>
  {error==='failed'&&<span role="alert">{t('快取操作失敗','Cache operation failed')}</span>}
  {!page?<p className="ic-note">{t('正在讀取…','Loading…')}</p>:!items.length?<p className="ic-note">{t('沒有快取圖片。','No cached images.')}</p>:
  <ul className="ic-grid">
   {items.map(item=><li key={item.id} className={item.stale?'stale':''}>
    <label className="ic-pick"><input type="checkbox" checked={selected.has(item.id)} onChange={()=>toggle(item.id)}/><span className="sr">{t('選取','Select')}</span></label>
    <Thumb id={item.id} alt={item.url}/>
    <div className="ic-meta">
     <b title={item.url}>{item.url.replace(/^https:\/\//,'')}</b>
     <span>{sourceLabel(item.source,t)}</span>
     <span>{describe(item)}</span>
     <span>{t('下載於 ','Fetched ')+date(item.fetched)}{item.stale&&<em>{t('（已過期）',' (outdated)')}</em>}</span>
    </div>
    <button type="button" disabled={busy} onClick={()=>remove([item.id])}>{t('移除','Remove')}</button>
   </li>)}
  </ul>}
  <div className="ic-bar">
   <button type="button" disabled={busy||!selected.size} onClick={()=>remove([...selected])}>{t('移除選取項目','Remove selected')} ({selected.size})</button>
   <span className="ic-pages">
    <button type="button" disabled={busy||offset===0} onClick={()=>setOffset(Math.max(0,offset-PAGE))}>{t('上一頁','Previous')}</button>
    {total?`${offset+1}–${Math.min(total,offset+PAGE)} / ${total}`:''}
    <button type="button" disabled={busy||offset+PAGE>=total} onClick={()=>setOffset(offset+PAGE)}>{t('下一頁','Next')}</button>
   </span>
  </div>
 </div>
}

export function ImageCache({t,close,accountId=null}){
 const [prefs,set]=useState(()=>cachePrefs()),[stats,info]=useState(null),[tab,setTab]=useState('settings')
 const [busy,lock]=useState(false),[ask,confirm]=useState(false),[error,warn]=useState(false)
 useEffect(()=>{imageCacheInfo(null).then(info).catch(()=>warn(true))},[])
 async function clear(){
  lock(true);warn(false)
  try{await clearImageCache(null,true);info(await imageCacheInfo(null));confirm(false)}
  catch{warn(true)}finally{lock(false)}
 }
 const field=(key,min,max,label)=><label>{label} <input type="number" min={min} max={max} required value={prefs[key]} onChange={e=>set({...prefs,[key]:e.target.value})}/></label>
 return <Modal close={()=>{if(!busy)close()}}>
  <form className={'ic-dialog'+(tab==='browse'?' wide':'')} onSubmit={e=>{
   e.preventDefault()
   try{saveCachePrefs(localStorage,prefs);close()}catch{warn(true)}
  }}>
   <h2>{t('網站圖片快取','Website image cache')}</h2>
   <div className="ic-tabs" role="tablist">
    <button type="button" role="tab" aria-selected={tab==='settings'} onClick={()=>setTab('settings')}>{t('設定','Settings')}</button>
    <button type="button" role="tab" aria-selected={tab==='browse'} onClick={()=>setTab('browse')}>{t('瀏覽快取圖片','Browse cached images')}</button>
   </div>
   {tab==='browse'?<Browser t={t} prefs={prefs} accountId={accountId}/>:<>
    <label><input type="checkbox" checked={prefs.enabled} onChange={e=>set({...prefs,enabled:e.target.checked})}/> {t('重複使用已下載的網站圖片','Reuse downloaded website images')}</label>
    {field('limitMb',16,4096,t('容量上限（MiB）','Capacity (MiB)'))}
    {field('maxAgeHours',0,8760,t('更新間隔（小時）','Refresh interval (hours)'))}
    <small>{t('設為 0 會在允許連線時重新下載。容量上限於下次寫入快取時生效。','Zero refreshes whenever online access is allowed. The size limit applies on the next cache write.')}</small>
    {stats&&<span>{stats.entries} {t('張快取圖片','cached images')} · {(stats.bytes/1048576).toFixed(1)} MiB</span>}
    {ask&&<span>{t('清除所有網站的圖片快取後，離線時可能看不到圖片。草稿附件會保留。','Clearing all websites may make images unavailable offline. Draft attachments will be kept.')}</span>}
   </>}
   {error&&<span role="alert">{t('快取操作失敗','Cache operation failed')}</span>}
   <div>{tab==='settings'&&<button type="button" disabled={busy} onClick={()=>ask?clear():confirm(true)}>{ask?t('確認清除','Confirm clearing'):t('清除快取…','Clear cache…')}</button>}
   <button type="button" disabled={busy} onClick={close}>{t('取消','Cancel')}</button>
   <button className="primary" disabled={busy}>{t('儲存','Save')}</button></div>
  </form>
 </Modal>
}

const POLICY_ERRORS={plaintext:['必須明確同意以明文 FTP 傳送帳密。','Explicit consent to send credentials over plain FTP is required.'],
 settings:['此帳號不是 FTP、FTPS 或 SFTP 帳號。','This account does not use FTP, FTPS or SFTP.'],
 account:['找不到符合本文網站的帳號。','No account matches this post’s website.'],
 unsupported:['此版本不支援讀取原圖。','This build cannot read originals.'],
 auth:['請確認已儲存的傳輸帳密或金鑰。','Check saved transfer credentials or key.'],
 hostkey:['主機金鑰與已釘選的指紋不符。','The host key does not match the pinned fingerprint.'],
 tls:['無法建立 TLS 加密連線，已停止且未傳送帳密。','Could not establish TLS; stopped before sending credentials.']}
const message=(code,t)=>{const m=POLICY_ERRORS[code]||POLICY_ERRORS[{secret:'auth',passphrase:'auth',vault:'auth',key:'auth',fingerprint:'hostkey'}[code]];return m?t(m[0],m[1]):t('操作失敗：','Failed: ')+code}

/**
 * Per-account opt-in for automatic originals, and explicit whole-article offline download or
 * redownload of the article's originals over the account's FTP/FTPS/SFTP route.
 */
export function ArticleOriginals({t,close,html,draftId=null,accountId=null}){
 const [account,setAccount]=useState(accountId),[policy,setPolicy]=useState(null),[matched,setMatched]=useState(null)
 const [mode,setMode]=useState('off'),[consent,setConsent]=useState(false),[runConsent,setRunConsent]=useState(false)
 const [busy,lock]=useState(false),[error,setError]=useState(''),[progress,setProgress]=useState(null),[result,setResult]=useState(null)
 const abort=useRef(null)
 const urls=React.useMemo(()=>webImages(String(html||'')).slice(0,LIMITS.sources),[html])
 useEffect(()=>{
  let live=true
  ;(async()=>{
   try{
    let id=accountId,own=[]
    if(urls.length&&(accountId||draftId)){
     const info=await invoke('article_sources',{draftId,accountId:accountId||null,urls})
     id=info?.accountId||id;own=info?.urls||[]
    }
    if(!live)return
    setAccount(id);setMatched(own)
    if(!id){setError('account');return}
    const p=await originalPolicy(id)
    if(!live)return
    if(!p){setError('unsupported');return}
    setPolicy(p);setMode(p.mode||'off');setConsent(!!p.plaintext)
   }catch(e){if(live)setError(String(e?.message??e))}
  })()
  return ()=>{live=false;abort.current?.abort()}
 },[draftId,accountId,urls.join('\n')])
 const route=String(policy?.route||'').toLowerCase(),plain=route==='ftp',available=!!policy?.available
 async function savePolicy(){
  lock(true);setError('')
  try{const p=await setOriginalPolicy(account,mode,plain&&consent);setPolicy(p);setMode(p.mode)}
  catch(e){setError(String(e?.message??e))}finally{lock(false)}
 }
 async function download(refresh){
  const c=new AbortController();abort.current=c
  lock(true);setError('');setResult(null);setProgress([0,matched?.length||0])
  try{
   const r=await downloadArticleOriginals(html,account,{draftId,refresh,plaintext:plain&&runConsent,signal:c.signal,onProgress:(n,m)=>setProgress([n,m])})
   setResult(r);if(r.error)setError(r.error)
  }catch(e){setError(String(e?.message??e))}
  finally{lock(false);setProgress(null);abort.current=null}
 }
 const needsRun=plain&&!runConsent
 return <Modal close={()=>{if(!busy)close()}} locked={busy}>
  <div className="ic-dialog">
   <h2>{t('文章原圖','Article originals')}</h2>
   {policy&&!available&&<p className="ic-note">{t('此帳號沒有 FTP、FTPS 或 SFTP 傳輸設定，只能使用網站圖片。','This account has no FTP, FTPS or SFTP transfer; only website images are available.')}</p>}
   {policy?.changed&&<p className="ic-warn" role="alert">{t('帳號的傳輸方式已變更，先前的原圖設定已停用，請重新確認。','The account’s transfer route changed; the earlier originals setting is off until you confirm it again.')}</p>}
   {available&&<fieldset disabled={busy}>
    <legend>{t('此帳號自動使用原圖','Automatic originals for this account')} ({route.toUpperCase()})</legend>
    {[['off','不自動讀取（預設）','Never automatically (default)'],
      ['prefer','優先使用相符的原圖','Prefer matched originals'],
      ['fallback','僅在 HTTPS 圖片失敗時改用原圖','Only when the HTTPS image fails']].map(([v,zh,en])=>
     <label key={v}><input type="radio" name="ic-mode" value={v} checked={mode===v} onChange={()=>setMode(v)}/> {t(zh,en)}</label>)}
    {plain&&mode!=='off'&&<label className="ic-warn"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> {t('我同意以明文 FTP 傳送帳密與圖片（未加密）。','I consent to sending credentials and pictures over plain, unencrypted FTP.')}</label>}
    <small>{t('只會讀取位於帳號公開網址下、可對應到伺服器檔案的圖片。變更傳輸方式後需重新啟用。','Only pictures under the account’s public URL that map to a server file are read. Changing the transfer route turns this off.')}</small>
    <div><button type="button" disabled={!account||(plain&&mode!=='off'&&!consent)||(mode===policy.mode&&(!plain||consent===!!policy.plaintext))} onClick={savePolicy}>{t('儲存帳號設定','Save account setting')}</button></div>
   </fieldset>}
   {available&&<fieldset disabled={busy}>
    <legend>{t('離線保存本文原圖','Keep this post’s originals offline')}</legend>
    <span>{matched==null?t('正在比對…','Matching…'):t(`本文 ${urls.length} 張網站圖片中，${matched.length} 張可對應到原圖。`,`${matched.length} of ${urls.length} website images map to originals.`)}</span>
    {plain&&<label className="ic-warn"><input type="checkbox" checked={runConsent} onChange={e=>setRunConsent(e.target.checked)}/> {t('本次下載同意以明文 FTP 傳送帳密。','For this download, send credentials over plain FTP.')}</label>}
    <div>
     <button type="button" className="primary" disabled={!matched?.length||needsRun} onClick={()=>download(false)}>{t('下載整篇原圖','Download all originals')}</button>
     <button type="button" disabled={!matched?.length||needsRun} onClick={()=>download(true)}>{t('全部重新下載','Download again')}</button>
    </div>
   </fieldset>}
   {progress&&<div className="ic-progress"><progress max={progress[1]||1} value={progress[0]}/> {progress[0]} / {progress[1]} <button type="button" onClick={()=>abort.current?.abort()}>{t('停止','Stop')}</button></div>}
   {result&&<div className="ic-result">
    <span>{t(`新下載 ${result.saved}、已在快取 ${result.cached}、失敗 ${result.failed}、略過 ${result.skipped}`,`Downloaded ${result.saved}, already cached ${result.cached}, failed ${result.failed}, skipped ${result.skipped}`)}</span>
    {!!result.items.length&&<ul>{result.items.map(i=><li key={i.url} className={i.ok?'':'bad'} title={i.url}>
     <b>{i.url.replace(/^https:\/\//,'')}</b> {i.ok?describe(i):message(i.error,t)}
    </li>)}</ul>}
   </div>}
   {error&&<span role="alert">{message(error,t)}</span>}
   <div><button type="button" disabled={busy} onClick={close}>{t('關閉','Close')}</button></div>
  </div>
 </Modal>
}
