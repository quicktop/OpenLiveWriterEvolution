import {blockPictures} from './existing-images.js'
import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {mapImageSources} from './fidelity'

// The map only contains URLs explicitly requested for this open document, or read back from
// the local disk cache (which itself only holds pictures fetched with consent earlier).
// Never feed its display values to Tiptap's model, saving or publishing.
// 顯示用對照表：只含本文件明確要求下載或本機快取中的圖片，絕不寫回文章模型。
export function webImages(html){
 const urls=new Set()
 if(/https:\/\//i.test(html))mapImageSources(html,src=>{if(/^https:\/\//i.test(src))urls.add(src)})
 return [...urls]
}

// ---- Disk cache preferences (α37 #3) ---------------------------------------------------
export const CACHE_KEY='olw.articleImages.cache'
const clampInt=(v,min,max,d)=>{const n=Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.round(n))):d}
/** {enabled, maxAgeHours (0 = always refresh when allowed), limitMb}. 快取偏好設定。 */
export function normalizeCachePrefs(v){
 v=v&&typeof v==='object'?v:{}
 return {enabled:v.enabled!==false,maxAgeHours:clampInt(v.maxAgeHours,0,8760,168),limitMb:clampInt(v.limitMb,16,4096,256)}
}
export function cachePrefs(storage=globalThis.localStorage){
 try{return normalizeCachePrefs(JSON.parse(storage?.getItem(CACHE_KEY)||'{}'))}catch{return normalizeCachePrefs()}
}
export function saveCachePrefs(storage,v){
 const n=normalizeCachePrefs(v)
 storage?.setItem(CACHE_KEY,JSON.stringify(n))
 return n
}
const missing=e=>/command\s+\S+\s+not found|unknown command|not allowed by/i.test(String(e?.message??e))

/** Lazy loading bounds: automatic local cache reads, display memory and worker counts. */
export const LIMITS=Object.freeze({batch:40,lazy:120,memory:64*1024*1024,workers:3,sources:1000})
/** Wait after the `online` event: name lookup often needs a moment longer. */
export const ONLINE_DELAY=1000

/**
 * Resolve one HTTPS picture. `mode`: 'offline' (disk cache only, never the network),
 * 'prefer' or 'refresh' (network allowed: the caller has consent). Older builds without the
 * cache command fall back to `article_image` for network modes. Resolves to
 * {src,stale,cached} or throws the command error ('miss' = not cached).
 */
export async function resolveImage(url,{accountId=null,mode='offline',prefs=cachePrefs(),source='web'}={}){
 if(prefs.enabled){
  try{
   const r=await invoke('article_image_cached',{ask:{url,accountId,source,mode,consent:mode!=='offline',maxAgeHours:prefs.maxAgeHours,limitMb:prefs.limitMb}})
   if(typeof r?.src!=='string')throw Error('media')
   return {src:r.src,stale:!!r.stale,cached:!!r.cached,stored:r.stored!==false}
  }catch(e){if(!missing(e))throw e}
 }
 if(mode==='offline'||source!=='web')throw Error('miss')
 return {src:await invoke('article_image',{url,consent:true}),stale:false,cached:false,stored:false}
}

const TRANSFER_ERRORS=['secret','passphrase','auth','hostkey','fingerprint','tls','vault','key','ftp','sftp','plaintext','policy','settings']
const TRANSFER_ROUTES=['ftp','ftps','sftp']
const sizeOf=v=>v?.length||0

// ---- Originals over the account's transfer route (α41 #3) ------------------------------
// Automatic use needs the per-account opt-in stored by Rust (`article_original_policy_set`);
// Rust re-checks it on every call, refuses it after a route change (no silent downgrade) and
// refuses plain FTP without its own explicit consent. Only URLs under the saved public
// prefix are ever mapped to a remote file. 原圖：逐帳號明確啟用，明文 FTP 需另外同意。
export const ORIGINAL_BATCH=40
export const ORIGINAL_MODES=Object.freeze(['off','prefer','fallback'])
/** The account's opt-in, or null (no account, or a build without the command). */
export async function originalPolicy(accountId){
 if(!accountId)return null
 try{return await invoke('article_original_policy',{accountId})}catch(e){if(missing(e))return null;throw e}
}
/** Store the opt-in. Plain FTP needs `plaintext: true` (explicit consent), else Rust refuses. */
export function setOriginalPolicy(accountId,mode,plaintext=false){
 if(!accountId||!ORIGINAL_MODES.includes(mode))return Promise.reject(Error('mode'))
 return invoke('article_original_policy_set',{accountId,mode,plaintext:plaintext===true})
}
/** Mode that applies automatically: the opt-in only counts for the route it was given for. */
export function autoMode(policy,route){
 const r=String(route||'').toLowerCase()
 if(!policy||!TRANSFER_ROUTES.includes(r)||String(policy.route||'').toLowerCase()!==r||policy.changed)return 'off'
 if(r==='ftp'&&policy.plaintext!==true)return 'off'
 return ORIGINAL_MODES.includes(policy.mode)?policy.mode:'off'
}
/**
 * Read originals in chunks of at most ORIGINAL_BATCH (one connection per chunk). Stops at the
 * first fatal error (credentials, host key, TLS, consent). Resolves to {items, error};
 * throws Error('unsupported') on builds without `article_originals`.
 */
export async function readOriginals(accountId,urls,{trigger='manual',confirm=false,plaintext=false,refresh=false,inline=false,limitMb,signal,onChunk,chunk=ORIGINAL_BATCH}={}){
 const items=[],size=Math.max(1,Math.min(ORIGINAL_BATCH,chunk|0||ORIGINAL_BATCH))
 let error=null
 for(let i=0;i<urls.length&&!signal?.aborted;i+=size){
  let r
  try{r=await invoke('article_originals',{batch:{accountId,urls:urls.slice(i,i+size),trigger,confirm:confirm===true,plaintext:plaintext===true,refresh:!!refresh,inline:!!inline,limitMb}})}
  catch(e){if(missing(e))throw Error('unsupported');throw e}
  if(!Array.isArray(r?.items))throw Error('unsupported')
  items.push(...r.items)
  onChunk?.(items.length,urls.length,r)
  if(r?.error){error=r.error;break}
 }
 return {items,error}
}

/**
 * Explicit whole-article offline download of originals (or `refresh: true` to download them
 * again). Only matched URLs of an FTP/FTPS/SFTP account; plain FTP also needs
 * `plaintext: true`. Resolves to {saved, cached, failed, skipped, error, route, items}.
 * 整篇文章原圖離線下載／重新下載。
 */
export async function downloadArticleOriginals(html,accountId,{draftId=null,refresh=false,plaintext=false,onProgress,signal,storage}={}){
 const urls=webImages(String(html||'')).slice(0,LIMITS.sources)
 const out={saved:0,cached:0,failed:0,skipped:0,error:null,route:null,items:[]}
 if(!urls.length)return out
 if(!accountId&&!draftId)throw Error('account')
 const info=await invoke('article_sources',{draftId,accountId:accountId||null,urls})
 const route=String(info?.route||'').toLowerCase()
 if(!TRANSFER_ROUTES.includes(route))throw Error('settings')
 const own=(info.urls||[]).filter(u=>urls.includes(u))
 out.route=route;out.skipped=urls.length-own.length
 if(route==='ftp'&&plaintext!==true)throw Error('plaintext')
 const prefs=cachePrefs(storage??globalThis.localStorage)
 const {items,error}=await readOriginals(info.accountId,own,{trigger:'manual',confirm:true,plaintext,refresh,inline:false,limitMb:prefs.limitMb,signal,chunk:8,onChunk:(n,total)=>onProgress?.(n,total)})
 for(const i of items){if(!i.ok||i.stored===false)out.failed++;else if(i.cached)out.cached++;else out.saved++}
 out.skipped+=own.length-items.length
 out.error=error;out.items=items
 return out
}

// ---- Display memory for large posts ------------------------------------------------------
// Pictures are held as data URLs for display only. When LIMITS.memory is reached the least
// recently used pictures that can be read back from the disk cache (and are not visible) are
// released; `touch(visibleUrls)` reads released pictures back when they scroll into view.
export const PLACEHOLDER='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
/** LRU release plan: which entries of `map` (oldest first) to drop so `size` fits `limit`. */
export function releasePlan(map,size,limit,{keep,backed,pinned}={}){
 const out=[]
 let next=size
 for(const [k,v] of map){
  if(next<=limit)break
  if(k===keep||pinned?.has(k)||!backed?.has(k))continue
  out.push(k);next-=sizeOf(v)
 }
 return {release:out,size:next,fits:next<=limit}
}

const ORIGINAL_JOBS={original:'manual','auto-original':'prefer','fallback-original':'fallback'}
const isOriginalJob=m=>m in ORIGINAL_JOBS

export function useArticleImages(html,session,t,draftId,accountId,hideNotice){
 const urls=useMemo(()=>webImages(html),[html])
 const [state,set]=useState({}),seq=useRef(0),cur=useRef({}),running=useRef(null),owner=useRef(session)
 const visible=useRef(new Set()),backed=useRef(new Set())
 // attempted: pictures already tried automatically; blocked: visible ones that do not fit in
 // memory next to the other visible ones; fails: failed loads, so the button tries others first.
 const attempted=useRef(new Set()),blocked=useRef(new Set()),fails=useRef(new Map()),view=useRef('')
 const {images,busy,failed,profile,originals,stale,released,policy}=state.session===session?state:{}
 const signature=JSON.stringify(urls)
 const snapshot=()=>cur.current.session===session?cur.current:{}
 const commit=next=>{cur.current=next;set(next)}
 const isOwn=(info,url)=>!!(info?.urls?.includes(url)||info?.webOnly?.includes(url))
 // Automatic jobs for one picture. Own-site pictures (matched to the account) may use the
 // network; everything else is only read back from the local cache. Third-party hosts need
 // the explicit button.
 function jobsFor(url,info,pol){
  const {images,originals,released}=snapshot(),jobs=[]
  if(released?.has(url))return jobs
  const route=String(info?.route||'').toLowerCase(),auto=autoMode(pol,route),mapped=!!info?.urls?.includes(url)
  if(!images?.has(url))jobs.push({url,mode:!isOwn(info,url)?'offline':mapped&&auto==='prefer'&&!originals?.has(url)?'auto-original':'prefer'})
  if(mapped&&TRANSFER_ROUTES.includes(route)&&auto!=='prefer'&&!originals?.has(url))jobs.push({url,mode:'cached-original'})
  return jobs
 }
 // At most LIMITS.lazy pictures up front; the rest follow when they become visible (`touch`).
 const plan=(list,info,pol)=>{
  const found=list.map(url=>jobsFor(url,info,pol)).filter(j=>j.length).slice(0,LIMITS.lazy).flat()
  return [...found.filter(j=>j.mode!=='cached-original'),...found.filter(j=>j.mode==='cached-original')]
 }
 // Another post or account abandons the running load; editing the same post does not.
 useEffect(()=>()=>{seq.current++;running.current=null},[session,draftId,accountId])
 useEffect(()=>{
  if(owner.current!==session){
   owner.current=session;view.current=''
   for(const r of [visible,backed,attempted,blocked,fails])r.current.clear()
  }
  if(!urls.length){seq.current++;running.current=null;commit({});return}
  if(!draftId&&!accountId)return
  let live=true
  const timer=setTimeout(async()=>{
   let info=null
   try{info=await invoke('article_sources',{draftId,accountId,urls:urls.slice(0,LIMITS.sources)})}catch{}
   if(!live)return
   const route=String(info?.route||'').toLowerCase()
   let pol=null
   if(info?.accountId&&TRANSFER_ROUTES.includes(route)){try{pol=await originalPolicy(info.accountId)}catch{}}
   while(live&&running.current)await running.current
   if(!live)return
   const jobs=plan(urls,info,pol)
   if(jobs.length)load(jobs,info,pol)
   else commit({...snapshot(),session,profile:info,policy:pol,busy:false})
  },160)
  return ()=>{live=false;clearTimeout(timer)}
 },[signature,session,draftId,accountId])
 // Back online: try the account's own missing pictures again. Third-party pictures still wait
 // for the button. 恢復連線後只自動重試帳號自己網站的圖片。
 useEffect(()=>{
  let live=true,timer=0
  const online=()=>{
   clearTimeout(timer)
   timer=setTimeout(async()=>{
    while(live&&running.current)await running.current
    if(!live)return
    const {profile,policy,images}=snapshot()
    const jobs=plan(urls.filter(u=>isOwn(profile,u)&&!images?.has(u)),profile,policy)
    if(jobs.length)load(jobs,profile,policy)
   },ONLINE_DELAY)
  }
  globalThis.window?.addEventListener('online',online)
  return ()=>{live=false;clearTimeout(timer);globalThis.window?.removeEventListener('online',online)}
 },[signature,session,draftId,accountId])
 // One load at a time: a second one would start from an outdated picture map.
 function load(...args){
  if(running.current)return running.current
  const p=run(...args).finally(()=>{if(running.current===p)running.current=null})
  return running.current=p
 }
 async function run(jobs,info,pol=policy,{plain=false}={}){
  const {images,originals,stale,released}=snapshot()
  const token=seq.current,map=new Map(images),done=new Set(originals),old=new Set(stale),gone=new Set(released)
  const prefs=cachePrefs(),scope=info?.accountId||accountId||null
  const route=String(info?.route||'').toLowerCase(),auto=autoMode(pol,route),own=new Set(info?.urls||[])
  // Downloads are bounded per load. Only real downloads count: pictures that turn out to be on
  // disk do not use up the allowance, and beyond it the disk cache is still read.
  let net=0
  const queue=[...jobs]
  const fallback=[],tried=new Set()
  let size=[...map.values()].reduce((n,v)=>n+sizeOf(v),0),error=''
  const update=busy=>{if(token===seq.current)commit({session,images:new Map(map),originals:new Set(done),stale:new Set(old),released:new Set(gone),busy,profile:info,policy:pol,failed:error})}
  const put=(url,value,{original=false,isStale=false,disk=false}={})=>{
   if(!original&&done.has(url)&&map.has(url))return true
   const plan=releasePlan(map,size+sizeOf(value)-sizeOf(map.get(url)),LIMITS.memory,{keep:url,backed:backed.current,pinned:visible.current})
   if(!plan.fits){
    if(!disk||map.has(url)){error='size';return false}
    // On disk but no room now: keep it as released, to be read when it scrolls into view.
    gone.add(url);backed.current.add(url)
    if(original)done.add(url)
    if(visible.current.has(url)){blocked.current.add(url);error='size'}
    return true
   }
   for(const k of plan.release){map.delete(k);gone.add(k)}
   size=plan.size
   if(original)done.add(url)
   map.delete(url);map.set(url,value)
   gone.delete(url);fails.current.delete(url)
   if(disk)backed.current.add(url);else backed.current.delete(url)
   if(isStale)old.add(url);else old.delete(url)
   if(map.size===1||map.size%4===0)update(true)
   return true
  }
  async function originalsWorker(){
   while(token===seq.current){
    const batch=[];let trigger=null
    for(let k=0;k<queue.length&&batch.length<8;){
     const j=queue[k]
     if(isOriginalJob(j.mode)&&(!trigger||trigger===ORIGINAL_JOBS[j.mode])){trigger=ORIGINAL_JOBS[j.mode];batch.push(j.url);queue.splice(k,1)}else k++
    }
    if(!batch.length)return
    batch.forEach(u=>tried.add(u))
    let r
    try{r=await readOriginals(info.accountId,batch,{trigger,confirm:trigger==='manual',plaintext:trigger==='manual'&&plain===true,inline:true,limitMb:prefs.limitMb})}
    catch(e){
     const code=String(e?.message??e)
     // Builds without the batch command (Rust codes are single words): a manual click falls
     // back to the single-file read with the same confirmation. Never for automatic use.
     r=trigger==='manual'&&(code==='unsupported'||!/^[a-z_]+$/.test(code))?await legacyOriginals(batch):{items:[],error:code}
    }
    if(token!==seq.current)return
    const ok=new Set()
    for(const i of r.items)if(i?.ok&&typeof i.src==='string'&&put(i.url,i.src,{original:true,disk:i.cached||i.stored!==false}))ok.add(i.url)
    const code=r.error||r.items.find(i=>!i?.ok)?.error||''
    // A failed automatic original falls back to the HTTPS picture, never the other way round.
    if(trigger==='prefer')for(const url of batch)if(!ok.has(url))queue.push({url,mode:'prefer'})
    if(code&&trigger!=='prefer')error=code
    if(r.error&&TRANSFER_ERRORS.includes(r.error))for(let k=queue.length-1;k>=0;k--)if(isOriginalJob(queue[k].mode))queue.splice(k,1)
   }
  }
  async function legacyOriginals(batch){
   const items=[]
   for(const url of batch){
    if(token!==seq.current)break
    try{items.push({url,ok:true,src:await invoke('article_original',{url,accountId:info.accountId,confirm:true,cache:prefs.enabled,limitMb:prefs.limitMb}),stored:prefs.enabled})}
    catch(e){const code=String(e?.message??e);items.push({url,ok:false,error:code});if(TRANSFER_ERRORS.includes(code))return {items,error:code}}
   }
   return {items,error:null}
  }
  async function webWorker(){
   while(token===seq.current){
    const i=queue.findIndex(j=>!isOriginalJob(j.mode))
    if(i<0)return
    const job=queue.splice(i,1)[0],{url}=job
    let mode=job.mode,counted=false
    if(mode==='prefer'||mode==='refresh'){
     if(net<LIMITS.batch){net++;counted=true}else mode='offline'
    }
    if(mode===job.mode&&mode!=='cached-original')attempted.current.add(url)
    try{
     if(mode==='cached-original'){
      const r=await resolveImage(url,{accountId:info.accountId,mode:'offline',prefs,source:'original'})
      if(token!==seq.current)return
      put(url,r.src,{original:true,disk:true})
      continue
     }
     const r=await resolveImage(url,{accountId:scope,mode,prefs})
     if(token!==seq.current)return
     if(counted&&r.cached)net--
     put(url,r.src,{isStale:r.stale,disk:r.cached||r.stored})
    }catch(e){
     if(token!==seq.current)return
     const code=String(e?.message??e)
     // A released picture that is no longer on disk (evicted or cleared) must not stay a
     // placeholder: own pictures are loaded again, others return to the button.
     const lost=gone.delete(url)||job.again
     if(lost){
      backed.current.delete(url)
      if(mode==='cached-original'){done.delete(url);queue.push({url,mode:'offline',again:true});continue}
      if(mode==='offline'&&isOwn(info,url)&&net<LIMITS.batch){queue.push({url,mode:'prefer'});continue}
     }
     if(code==='miss'||code==='consent')continue
     if(mode!=='offline'&&own.has(url)&&auto!=='off'&&!tried.has(url)){fallback.push(url);continue}
     fails.current.set(url,(fails.current.get(url)||0)+1)
     error=code
    }
   }
  }
  update(true)
  for(let round=0;round<4&&queue.length&&token===seq.current;round++){
   await Promise.all([originalsWorker(),...Array.from({length:LIMITS.workers},webWorker)])
   for(const url of fallback.splice(0))queue.push({url,mode:'fallback-original'})
  }
  update(false)
 }
 const touch=useCallback(list=>{
  list=list||[]
  visible.current=new Set(list)
  const seen=[...list].sort().join('\n')
  if(view.current!==seen){view.current=seen;blocked.current.clear()}
  const {images,released,originals,profile,policy}=snapshot()
  if(running.current||profile===undefined)return
  const jobs=[]
  for(const url of list){
   if(jobs.length>=LIMITS.lazy)break
   if(images?.has(url)||blocked.current.has(url)||!urls.includes(url))continue
   if(released?.has(url))jobs.push({url,mode:originals?.has(url)?'cached-original':'offline'})
   else if(!attempted.current.has(url))jobs.push(...jobsFor(url,profile,policy))
  }
  if(jobs.length)load(jobs,profile,policy)
 },[released,busy,profile,policy,originals,images,urls])
 const remaining=urls.filter(src=>!images?.has(src)&&!released?.has(src))
 const route=profile?.route?.toUpperCase()
 const candidates=profile&&['FTP','SFTP','FTPS'].includes(route)?profile.urls.filter(src=>urls.includes(src)&&!originals?.has(src)):[]
 const refresh=urls.filter(src=>stale?.has(src)&&images?.has(src))
 const readOriginalsNow=()=>{load(candidates.map(url=>({url,mode:'original'})),profile,policy,{plain:route==='FTP'})}
 const reason=['secret','passphrase','auth','vault'].includes(failed)?t('請確認已儲存的傳輸帳密或金鑰。','Check saved transfer credentials or key.'):
  failed==='plaintext'?t('FTP 原圖需要明確同意以明文傳送帳密。','FTP originals need explicit consent to send credentials unencrypted.'):
  failed==='policy'?t('此帳號未啟用自動讀取原圖，或傳輸方式已變更。','Automatic originals are off for this account, or its transfer route changed.'):
  failed==='size'?t('圖片超過大小限制。','Image size limit exceeded.'):t('部分圖片無法載入。','Some images could not be loaded.')
 // Pictures that keep failing must not keep the others out of the batch.
 const batch=[...remaining].sort((a,b)=>(fails.current.get(a)||0)-(fails.current.get(b)||0)).slice(0,LIMITS.batch)
 const hosts=new Set(batch.map(src=>{try{return new URL(src).host}catch{return ''}}))
 const destination=hosts.size===1?[...hosts][0]:t(`${hosts.size} 個圖片主機`,`${hosts.size} image hosts`)
 const loadButton=!busy&&batch.length>0&&<button type="button" className="load-web-images"
  title={t(`連線至 ${destination} 載入圖片`,`Connect to ${destination} to load images`)}
  onClick={()=>load(batch.map(url=>({url,mode:'prefer'})),profile)}>
  {t('載入網站圖片','Load web images')} ({batch.length}) <bdi>{destination}</bdi>
 </button>
 return {images,profile,originals,stale,released,policy,touch,loadButton,notice:!!urls.length&&!!(busy||remaining.length||candidates.length||refresh.length||failed)&&<div className="ac-images">
  {busy?t('正在載入圖片…','Loading images…'):<>
   {loadButton}
   {!!refresh.length&&<button onClick={()=>load(refresh.map(url=>({url,mode:'refresh'})),profile)}>{t('重新整理過期圖片','Refresh outdated images')} ({refresh.length})</button>}
   {!!candidates.length&&<button onClick={readOriginalsNow} title={route==='FTP'?t('按下即同意以明文 FTP 傳送帳密。','Clicking consents to sending credentials over plain FTP.'):undefined}>
    {route==='FTP'?t('透過 FTP 讀取原圖（明文傳送帳密）','Read originals via FTP (sends credentials unencrypted)'):t('透過 '+route+' 讀取原圖','Read originals via '+route)} ({candidates.length})</button>}
   {failed?reason:remaining.length?t('將連線至外部圖片網站，每次最多 40 張。','Contacts external image hosts for up to 40 images at a time.'):refresh.length?t('部分圖片來自過期的本機快取。','Some images come from an outdated local cache.'):null}
   {!!candidates.length&&route==='FTP'&&t('FTP 會以明文傳送帳密。','FTP sends credentials unencrypted.')}
  </>}
  {hideNotice&&<button type="button" className="image-notice-close" title={t('隱藏圖片提示','Hide image notices')} aria-label={t('隱藏圖片提示','Hide image notices')} onClick={hideNotice}>×</button>}
 </div>}
}

/**
 * Pictures of a post in the offline cache view: only read from the local disk cache, never the
 * network. The first LIMITS.lazy are read up front, the rest and released ones when `touch`
 * reports them visible. A picture that is not cached is asked for once; a new `version` (after a
 * download) allows another try. 離線檢視：只讀本機快取，捲動時補載。
 */
export function useCachedImages(html,accountId,version=0){
 const urls=useMemo(()=>webImages(html),[html])
 const key=JSON.stringify([accountId||null,urls])
 const [state,set]=useState({}),store=useRef({})
 useEffect(()=>{
  let live=true,running=0,changes=0
  const known=new Set(urls),first=urls.slice(0,LIMITS.lazy),pending=new Set()
  const s=store.current.key===key?store.current:{key,images:new Map(),released:new Set(),size:0,visible:new Set()}
  store.current=s
  // failed: not readable; blocked: visible, but no room next to the other visible pictures.
  const failed=new Set(),blocked=new Set()
  const commit=()=>set({key,images:new Map(s.images),released:new Set(s.released)})
  const wanted=url=>!s.images.has(url)&&!failed.has(url)&&!blocked.has(url)&&!pending.has(url)
  function next(){
   for(const url of s.visible)if(wanted(url))return url
   while(first.length){const url=first.shift();if(wanted(url)&&!s.released.has(url))return url}
  }
  function put(url,src){
   const seen=s.visible.has(url),size=s.size+sizeOf(src)
   // Everything here is on disk. Only a visible picture may push out others.
   const plan=seen?releasePlan(s.images,size,LIMITS.memory,{keep:url,backed:known,pinned:s.visible}):{release:[],size,fits:size<=LIMITS.memory}
   if(!plan.fits){s.released.add(url);if(seen)blocked.add(url);else first.length=0;return}
   for(const k of plan.release){s.images.delete(k);s.released.add(k)}
   s.images.set(url,src);s.released.delete(url);s.size=plan.size
  }
  async function worker(){
   for(let url;live&&(url=next());){
    pending.add(url)
    try{
     const {src}=await resolveImage(url,{accountId,mode:'offline'})
     if(live)put(url,src)
    }catch{if(live){failed.add(url);s.released.delete(url)}}
    pending.delete(url)
    if(live&&++changes%4===0)commit()
   }
  }
  function pump(){
   while(live&&running<LIMITS.workers&&running<urls.length){
    running++
    worker().finally(()=>{running--;if(live&&!running)commit()})
    if(!pending.size)break
   }
  }
  s.touch=list=>{
   const seen=(list||[]).filter(url=>known.has(url))
   if(seen.length!==s.visible.size||seen.some(url=>!s.visible.has(url)))blocked.clear()
   s.visible=new Set(seen)
   for(const url of seen)if(s.images.has(url)){const src=s.images.get(url);s.images.delete(url);s.images.set(url,src)}
   if([...s.visible].some(wanted))pump()
  }
  pump()
  return ()=>{live=false}
 },[key,version])
 const touch=useCallback(list=>store.current.touch?.(list),[])
 const {images,released}=state.key===key?state:{}
 return {images,released,touch}
}

const MARKED='img[data-olw-src]'
/**
 * Report which article pictures are near the viewport (for `touch`). Pictures are found by
 * the `data-olw-src` attribute `showWebImages` sets. Returns a disposer.
 * `viewport`: the scrolling document when the pictures are inside a preview frame.
 * 回報可見圖片，供大型文章釋放／重新讀取。
 */
export function observeImages(root,onVisible,{margin='800px',delay=120,viewport=null}={}){
 if(!root||typeof IntersectionObserver!=='function')return ()=>{}
 const seen=new WeakSet(),shown=new Set()
 let timer=0
 const flush=()=>{
  timer=0
  const out=new Set()
  for(const el of shown){
   if(!el.isConnected){shown.delete(el);continue}
   const s=(el.matches(MARKED)?el:el.querySelector(MARKED))?.getAttribute('data-olw-src')
   if(s)out.add(s)
  }
  onVisible([...out])
 }
 const io=new IntersectionObserver(list=>{
  for(const e of list){if(e.isIntersecting)shown.add(e.target);else shown.delete(e.target)}
  if(!timer)timer=setTimeout(flush,delay)
 },{root:viewport,rootMargin:margin})
 const scan=()=>root.querySelectorAll(MARKED).forEach(img=>{
  // A picture of a protected block is hidden until it is loaded: watch its row instead.
  const el=img.closest('.existing-picture')||img
  if(!seen.has(el)){seen.add(el);io.observe(el)}
 })
 scan()
 const mo=typeof MutationObserver==='function'?new MutationObserver(scan):null
 mo?.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['data-olw-src']})
 return ()=>{io.disconnect();mo?.disconnect();clearTimeout(timer)}
}

/**
 * Explicit offline download (#6): store the article's HTTPS pictures in the disk cache so
 * they can be shown later without a connection. Only pictures under the account's own
 * public prefix are fetched unless `thirdParty: true` records the user's explicit consent
 * for other hosts. Resolves to {saved, failed, skipped}; throws Error('unsupported') when
 * this build has no disk cache. `refresh: true` downloads again (redownload). Originals over
 * FTP/SFTP are fetched by `downloadArticleOriginals`.
 * 離線下載：預設只下載帳號自己網站的圖片；第三方網站需明確同意。
 */
export async function downloadArticleImages(html,accountId,{draftId=null,thirdParty=false,refresh=false,onProgress,signal,storage}={}){
 const urls=webImages(String(html||'')).slice(0,LIMITS.sources)
 let saved=0,failed=0,skipped=0
 if(!urls.length)return {saved,failed,skipped}
 let info=null
 if(accountId||draftId){try{info=await invoke('article_sources',{draftId,accountId:accountId||null,urls})}catch{}}
 const own=new Set([...(info?.urls||[]),...(info?.webOnly||[])]),scope=info?.accountId||accountId||null
 const queue=urls.filter(u=>own.has(u)||thirdParty===true)
 skipped=urls.length-queue.length
 const base=cachePrefs(storage??globalThis.localStorage),prefs={...base,enabled:true}
 let unsupported=false,count=0
 async function worker(){
  while(queue.length&&!signal?.aborted&&!unsupported){
   const url=queue.shift()
   try{
    const r=await invoke('article_image_cached',{ask:{url,accountId:scope,source:'web',mode:refresh===true?'refresh':'prefer',consent:true,maxAgeHours:prefs.maxAgeHours,limitMb:prefs.limitMb}})
    if(r?.stored===false&&r?.cached===false)failed++;else saved++
   }catch(e){if(missing(e)){unsupported=true;return}failed++}
   onProgress?.(++count,urls.length-skipped)
  }
 }
 await Promise.all(Array.from({length:LIMITS.workers},worker))
 if(unsupported)throw Error('unsupported')
 skipped+=queue.length
 return {saved,failed,skipped}
}

/** Local cache size for one account (or the web scope), or null on older builds. */
export async function imageCacheInfo(accountId){
 try{return await invoke('article_image_cache_info',{accountId:accountId||null})}catch{return null}
}
/** Clear one account's cache (or the web scope), or everything with all=true. */
export function clearImageCache(accountId,all=false){
 return invoke('article_image_cache_clear',{accountId:accountId||null,all:!!all})
}

export function forDisplay(html,images){
 return images?.size?mapImageSources(html,src=>images.get(src)):html
}
// ---- Preview frames ------------------------------------------------------------------------
// The frame document keeps the original HTTPS addresses (its CSP blocks them, nothing is
// fetched) and only its live <img> elements get display values. New or released pictures thus
// never reload the frame, and it can report which pictures are visible.
const previewKeys=new WeakMap()
export function showPreviewImages(doc,images,released){
 for(const img of doc?.querySelectorAll?.('img')||[]){
  const src=img.getAttribute('src')||''
  if(/^https:\/\//i.test(src))previewKeys.set(img,src)
  const key=previewKeys.get(img)
  if(!key)continue
  if(img.getAttribute('data-olw-src')!==key)img.setAttribute('data-olw-src',key)
  const gone=!images?.has(key)&&!!released?.has(key),display=images?.get(key)||(gone?PLACEHOLDER:key)
  img.style.minWidth=img.style.minHeight=gone?'48px':''
  if(src!==display)img.setAttribute('src',display)
 }
}
/** Returns bind(frame), to be called on every load of a same-origin preview frame. */
export function usePreviewImages({images,released,touch}={}){
 const [doc,setDoc]=useState(null)
 useEffect(()=>{
  if(!doc?.body)return
  const paint=()=>showPreviewImages(doc,images,released)
  paint()
  if(typeof MutationObserver!=='function')return
  const mo=new MutationObserver(paint)
  mo.observe(doc.body,{subtree:true,childList:true})
  return ()=>mo.disconnect()
 },[doc,images,released])
 useEffect(()=>{if(doc?.body&&touch)return observeImages(doc.body,touch,{viewport:doc})},[doc,touch])
 return useCallback(frame=>setDoc(frame?.contentDocument||null),[])
}
// The parent handles clicks: `.existing-edit` edits, `.existing-details` shows details of
// the occurrence in `closest('[data-picture-index]')` (see protectedTarget).
const DETAILS_STYLE='border:1px solid #c8d8d6;border-radius:5px;padding:4px 10px;background:#fff;color:#33504c;font-size:13px'
export function showWebImages(editor,images,t=(z)=>z,{released}={}){
 if(!editor||editor.isDestroyed)return
 editor.state.doc.descendants((node,pos)=>{
  if(node.type.name==='image'&&/^https:\/\//i.test(node.attrs.src||'')){
   const src=node.attrs.src,el=editor.view.nodeDOM(pos)
   const img=el?.tagName==='IMG'?el:el?.querySelector?.('img')
   // Marked even when not loaded yet, so it can be loaded once it is visible.
   if(img&&img.getAttribute('data-olw-src')!==src)img.setAttribute('data-olw-src',src)
   if(img&&(images?.has(src)||released?.has(src))){
    // Released pictures get a local placeholder, never the remote URL (no silent fetch).
    const display=images?.get(src)||PLACEHOLDER
    img.decoding='async'
    img.classList.toggle('olw-released',display===PLACEHOLDER)
    if(img.getAttribute('src')!==display)img.src=display
   }
  }
  if(node.type.name==='olwRaw'){
   const el=editor.view.nodeDOM(pos)
   if(!el)return
   if(el.pictureSource!==node.attrs.source){
    el.pictureSource=node.attrs.source
    el.querySelectorAll('.existing-picture').forEach(x=>x.remove())
    el.pictureItems=blockPictures(node.attrs.source).map(({src,alt},index)=>{
     const row=document.createElement('div'),img=document.createElement('img'),button=document.createElement('button'),details=document.createElement('button')
     row.className='existing-picture';row.dataset.pictureIndex=index
     img.draggable=false;img.alt=alt;img.hidden=true
     img.loading='lazy';img.decoding='async'
     button.type='button';button.className='existing-edit'
     details.type='button';details.className='existing-details';details.style.cssText=DETAILS_STYLE
     row.append(img,button,details);el.append(row)
     return {src,img,button,details,index}
    })
   }
   for(const {src,img,button,details,index} of el.pictureItems){
    const web=/^https:/i.test(src),gone=web&&!images?.has(src)&&released?.has(src)
    const display=web?images?.get(src)||(gone?PLACEHOLDER:undefined):src
    if(web&&img.getAttribute('data-olw-src')!==src)img.setAttribute('data-olw-src',src)
    img.classList.toggle('olw-released',!!gone)
    if(display&&img.getAttribute('src')!==display)img.src=display
    if(!display&&img.hasAttribute('src'))img.removeAttribute('src')
    img.hidden=!display
    const title=t('編輯圖片','Edit picture')+' '+(index+1)
    if(button.textContent!==title)button.textContent=title
    const info=t('圖片詳細資料','Picture details')+' '+(index+1)
    if(details&&details.textContent!==info)details.textContent=info
    img.title=t('雙擊以裁剪或加上浮水印','Double-click to crop or watermark')
   }
  }
 })
}
