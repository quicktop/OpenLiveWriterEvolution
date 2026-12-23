import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import DOMPurify from 'dompurify'
import {Modal} from './Picture'
import {DEVICES,collectTheme,themeDocument,themeError} from './theme-preview'
import './ThemePreview.css'

// Draft HTML made inert: no links, forms, embeds or stylesheet tags. The CSP in
// themeDocument additionally blocks every network load from the frame.
const SAFE={FORBID_TAGS:['style','form','iframe','object','embed','svg','math','audio','video','source','link','base','meta','script'],FORBID_ATTR:['href','srcset','action','formaction','ping']}
const sanitize=html=>DOMPurify.sanitize(String(html||''),SAFE)
const when=(t,s)=>s?new Date(s*1000).toLocaleString(t('zh-TW','en-US')):''

/**
 * Site theme preview: the current draft rendered with the CSS of a saved WordPress
 * account's public site, at desktop / tablet / mobile widths. The network is used only
 * when the user presses "Fetch"; otherwise the per-account offline cache is shown.
 * A fetch can be cancelled or the dialog closed at any time: no further requests are
 * sent and the late answer of the request already in flight is discarded.
 */
export function ThemePreview({t,draft,close,resolveHtml}){
 const [accounts,list]=useState([]),[id,select]=useState(''),[theme,setTheme]=useState(null)
 const [custom,setCustom]=useState(''),[device,setDevice]=useState('desktop'),[busy,lock]=useState(''),[reading,setReading]=useState(false)
 const [message,note]=useState(''),[body,setBody]=useState(''),[width,setWidth]=useState(0)
 const live=useRef(true),stage=useRef(null),pick=useRef(0),job=useRef(0)
 useEffect(()=>{live.current=true;return ()=>{live.current=false;job.current++}},[])
 useEffect(()=>{invoke('accounts').then(a=>{if(live.current)list((a||[]).filter(x=>x?.settings?.site))}).catch(()=>live.current&&note(t('無法取得帳號。','Accounts unavailable.')))},[])
 useEffect(()=>{
   let on=true,html=draft?.html||''
   Promise.resolve().then(()=>resolveHtml?resolveHtml(html):html).catch(()=>html).then(v=>{if(on)setBody(sanitize(v))})
   return ()=>{on=false}
 },[draft?.html,resolveHtml])
 useLayoutEffect(()=>{
   const el=stage.current
   if(!el)return
   const measure=()=>setWidth(el.clientWidth||0)
   measure()
   if(typeof ResizeObserver!=='function')return
   const o=new ResizeObserver(measure);o.observe(el);return ()=>o.disconnect()
 },[])

 async function choose(next){
   // Every selection gets its own number, so a late read of an earlier one (even of
   // the same account) is dropped. Fetch waits for the read: it cannot be overtaken.
   const mine=++pick.current
   select(next);setTheme(null);note('');setReading(!!next)
   if(!next)return
   try{
     const cached=await invoke('theme_cache',{accountId:next})
     if(live.current&&pick.current===mine&&cached)setTheme({...cached,source:'cache'})
   }catch{}
   finally{if(live.current&&pick.current===mine)setReading(false)}
 }
 async function fetchTheme(){
   const account=accounts.find(a=>a.id===id)
   if(!account)return
   // Cancel, close and unmount change the number; a stale job may then neither
   // request, save, report nor unlock anything.
   const mine=++job.current,stale=()=>job.current!==mine
   lock('fetch');note('')
   try{
     const got=await collectTheme(account.settings.site,async href=>{
       if(stale())throw 'cancelled'
       return invoke('theme_resource',href?{accountId:id,href}:{accountId:id})
     })
     if(stale())return
     const offline=theme?.source==='cache'?' '+t('改用離線快取。','Using the offline cache.'):''
     // A flaky connection must not replace a fuller saved theme with a partial one.
     if(theme&&got.failed&&got.sheets<theme.sheets){note(t(`有 ${got.failed} 個樣式表未能取得，保留原有樣式；若要改用本次結果，請先清除快取。`,`${got.failed} stylesheet(s) could not be fetched; kept the previous styles. Clear the cache first to use a partial result.`)+offline);return}
     if(!got.css.trim()){note(t('網站首頁沒有可用的樣式表。','No usable stylesheets were found on the homepage.'));return}
     let saved={css:got.css,sheets:got.sheets,saved:Math.floor(Date.now()/1000)}
     const notes=[]
     // The local write is short and not cancellable, so the dialog locks for it.
     lock('save')
     try{saved=await invoke('theme_cache_save',{accountId:id,css:got.css,sheets:got.sheets})}catch{notes.push(t('樣式已取得，但無法存入離線快取。','Styles fetched but could not be cached offline.'))}
     if(stale())return
     setTheme({...saved,source:'live'})
     if(got.missed)notes.push(t(`有 ${got.missed} 個樣式表未能取得，預覽可能不完整。`,`${got.missed} stylesheet(s) could not be fetched; the preview may be incomplete.`))
     if(got.truncated)notes.push(t('樣式超過 4 MB 已截斷，預覽可能不完整。','Styles over 4 MB are too large and were truncated; the preview may be incomplete.'))
     note(notes.join(' '))
   }catch(e){
     if(stale())return
     const why=themeError(typeof e==='string'?e:'',t)
     note(theme?.source==='cache'?why+' '+t('改用離線快取。','Using the offline cache.'):why)
   }finally{if(!stale())lock('')}
 }
 function cancel(){
   job.current++;lock('')
   note(t('已取消讀取。','Fetch cancelled.')+(theme?.source==='cache'?' '+t('改用離線快取。','Using the offline cache.'):''))
 }
 async function forget(){
   // Locked so the result cannot land on another account selected meanwhile.
   lock('clear')
   try{await invoke('theme_cache_clear',{accountId:id});if(live.current){setTheme(null);note(t('已清除此網站的離線快取。','Offline cache cleared for this site.'))}}
   catch{if(live.current)note(t('無法清除快取。','Could not clear the cache.'))}
   finally{if(live.current)lock('')}
 }

 const size=DEVICES.find(d=>d.id===device)||DEVICES[0]
 const scale=width?Math.min(1,width/size.width):1
 const doc=useMemo(()=>themeDocument({title:draft?.title||'',body,css:theme?.css||'',extra:custom,lang:t('zh-Hant','en')}),[draft?.title,body,theme,custom])
 const status=theme?(theme.source==='cache'
   ?t(`離線快取（${when(t,theme.saved)}，${theme.sheets} 個樣式表）`,`Offline cache (${when(t,theme.saved)}, ${theme.sheets} stylesheet(s))`)
   :t(`已取得網站樣式（${theme.sheets} 個樣式表）`,`Site styles fetched (${theme.sheets} stylesheet(s))`))
   :reading?t('讀取離線快取中…','Reading the offline cache…')
   :id?t('尚無此網站的樣式，請按「讀取網站樣式」。','No styles for this site yet. Press “Fetch site styles”.'):''

 // Only local cache writes lock the dialog; a slow site never does.
 const locked=busy==='save'||busy==='clear'
 const dismiss=()=>{job.current++;close()}
 return <Modal close={dismiss} locked={locked}><div className="theme-dialog theme-preview">
  <h2>{t('網站樣式預覽','Theme preview')}</h2>
  <p className="theme-preview-hint">{t('只在按下讀取時以公開、唯讀方式取得網站首頁與同站樣式表；不傳帳密、不跟隨轉址。預覽不執行腳本、不載入外部資源，也不會修改文章。','Fetches the public homepage and same-site stylesheets only when you press Fetch, without credentials or redirects. The preview runs no scripts, loads nothing external and never changes the post.')}</p>
  <div className="theme-preview-bar">
   <select aria-label={t('網站','Site')} disabled={!!busy} value={id} onChange={e=>choose(e.target.value)}>
    <option value="">{t('選擇網站','Select a site')}</option>
    {accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
   </select>
   <button disabled={!id||!!busy||reading} onClick={fetchTheme}>{busy==='fetch'?t('讀取中…','Fetching…'):t('讀取網站樣式','Fetch site styles')}</button>
   {busy==='fetch'&&<button onClick={cancel}>{t('取消讀取','Cancel fetch')}</button>}
   <button disabled={!id||!!busy||!theme} onClick={forget}>{t('清除快取','Clear cache')}</button>
   <div className="theme-preview-devices" role="group" aria-label={t('裝置寬度','Device width')}>
    {DEVICES.map(d=><button key={d.id} aria-pressed={device===d.id} className={device===d.id?'active':''} onClick={()=>setDevice(d.id)} title={`${d.width}px`}>{t(d.zh,d.en)}</button>)}
   </div>
   <button className="primary" disabled={locked} onClick={dismiss}>{t('關閉','Close')}</button>
  </div>
  {(status||message)&&<p className="theme-preview-status" role="status">{status}{status&&message?' · ':''}{message}</p>}
  <div className="theme-preview-stage" ref={stage}>
   <div className="theme-preview-frame" style={{width:size.width*scale}}>
    <iframe title={t('網站樣式預覽','Theme preview')} sandbox="" referrerPolicy="no-referrer" srcDoc={doc}
     style={{width:size.width,height:`${100/scale}%`,transform:`scale(${scale})`}}/>
   </div>
  </div>
  <details className="theme-preview-custom"><summary>{t('附加 CSS（僅本次預覽）','Extra CSS (this preview only)')}</summary>
   <textarea aria-label={t('附加 CSS','Extra CSS')} placeholder="CSS" value={custom} onChange={e=>setCustom(e.target.value)}/>
  </details>
 </div></Modal>
}
