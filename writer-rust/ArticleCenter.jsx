import React,{useEffect,useMemo,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Search,RefreshCw,Link2,FileText,HardDrive,Cloud,GitCompare,Files,X,Globe,Eye,SquarePen,Copy,ExternalLink,ArrowDown,ArrowUp,ChevronLeft,ChevronRight,ChevronDown} from 'lucide-react'
import {Modal} from './Picture'
import {useArticleImages,webImages,resolveImage,LIMITS} from './ArticleImages.jsx'
import {searchArgs,serverSearchArgs,localRows,remoteRows,facets,filterRemote,textOf,when,compare,hunks,linkState,canReconcile,statusLabel,errorText,code,syncNotes,mergePage,editValues,quickChanges,columns,columnPrefs,COLUMN_PREFS,defaultSort,sortRows} from './article-center.js'
import './ArticleCenter.css'

// Separate session lists by account, content kind, cache mode and batch size.
const cache=new Map()
const counts=[20,50,100,200]
const emptyFilter={query:"",status:"",category:"",tag:"",from:"",through:""}
const countsKey='writer.articleCenter.counts'
function savedCounts(){
 try{return JSON.parse(localStorage.getItem(countsKey))||{}}catch{return {}}
}
function countFor(id){
 const value=savedCounts()[id]
 return counts.includes(value)?value:20
}
function savedColumns(){
 try{return columnPrefs(JSON.parse(localStorage.getItem(COLUMN_PREFS)))}catch{return columnPrefs()}
}
const cacheKey=(a,kind,cached,limit)=>JSON.stringify([a?.id,a?.settings?.site,a?.settings?.user,kind,cached,limit])
const previewText=html=>html.split(/<\/(?:p|h[1-6]|li|blockquote|pre|div)>|<br\s*\/?>/i).map(textOf).filter(Boolean).join('\n\n')
const SHOWN=600, SIZE=12
// Smallest usable column widths for the compact (narrow or short window) table.
const compactWidth={title:130,status:104,updated:126,id:86}
function stamp(value){
 const d=new Date(value)
 if(!value||!Number.isFinite(+d))return ''
 const pad=n=>String(n).padStart(2,'0')
 return d.getFullYear()+'/'+pad(d.getMonth()+1)+'/'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes())
}
function Body({t,item,Preview,accountId}){
 const web=useArticleImages(item.html,item.html,t,accountId?null:item.id,accountId)
 return <>{web.notice}<div className="ac-preview">{Preview?<Preview html={item.html} images={web.images}/>:previewText(item.html)}</div></>
}
function CachedBody({item,Preview,accountId,version}){
 const [images,setImages]=useState(null)
 useEffect(()=>{
  if(!Preview)return
  let live=true,size=0,index=0
  const urls=webImages(item.html).slice(0,LIMITS.lazy),found=new Map()
  async function worker(){
   while(live&&index<urls.length&&size<LIMITS.memory){
    const url=urls[index++]
    try{
     const {src}=await resolveImage(url,{accountId,mode:'offline'})
     if(live&&size+src.length<=LIMITS.memory){found.set(url,src);size+=src.length}
    }catch{/* An uncached image leaves its original source in the article. */}
   }
  }
  Promise.all(Array.from({length:Math.min(urls.length,LIMITS.workers)},worker)).then(()=>{
   if(live)setImages(found)
  })
  return ()=>{live=false}
 },[item.html,Preview,accountId,version])
 return <div className="ac-preview">{Preview?<Preview html={item.html} images={images}/>:previewText(item.html)}</div>
}
const ACCOUNT_KEY='articleCenterAccount'
const remembered=()=>{try{return localStorage.getItem(ACCOUNT_KEY)||''}catch{return ''}}
const remember=id=>{try{localStorage.setItem(ACCOUNT_KEY,id)}catch{}}
const validDraft=d=>d&&typeof d.id==='string'&&d.id&&typeof d.html==='string'&&typeof d.title==='string'

/**
 * Article Center: local drafts (paged full-text search), remote WordPress posts (explicit sync,
 * filters) and a comparison pane (diff, import a fresh copy, reconcile a pending publish).
 * open(fullDraft) is handled by the parent, which guards unsaved changes and closes this dialog.
 */
export function ArticleCenter({t,close,open,current,flush,Preview,downloadImages}){
 const en=t('','en')==='en'
 const untitled=t('未命名文章','Untitled')
 const alive=useRef(true)
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])

 // ---- Local drafts ----
 const [query,setQuery]=useState(''),[rows,setRows]=useState([]),[total,setTotal]=useState(0)
 const [searching,setSearching]=useState(false),[localError,setLocalError]=useState(null)
 const [localPage,localPageTo]=useState(0)
 const [previewing,showPreview]=useState(false),[optionsOpen,showOptions]=useState(false)
 const [columnView,setColumnView]=useState(savedColumns),[sort,setSort]=useState(defaultSort)
 const listRef=useRef(null)
 useEffect(()=>{
  let live=true
  setSearching(true);setRows([])
  const h=setTimeout(async()=>{
   try{
    const r=await invoke('draft_index',searchArgs(query,localPage*SIZE,SIZE))
    if(!live)return
    setRows(localRows(r.drafts));setTotal(r.total);setLocalError(null)
    if(localPage&&localPage*SIZE>=r.total)localPageTo(Math.max(0,Math.ceil(r.total/SIZE)-1))
   }catch(e){if(live){setLocalError(e);setTotal(0)}}
   finally{if(live)setSearching(false)}
  },query?250:0)
  return ()=>{live=false;clearTimeout(h)}
 },[query,localPage])

 // ---- Selected local draft (full content and publish link state) ----
 const [localId,setLocalId]=useState(current?.id||''),[draft,setDraft]=useState(null),[status,setStatus]=useState(null)
 const loadSeq=useRef(0)
 function inspect(id){
  const n=++loadSeq.current
  setDraft(null);setStatus(null)
  if(!id)return Promise.resolve()
  return Promise.all([
   invoke('load_draft',{id}).then(d=>{if(!validDraft(d))throw Error('missing');return d}),
   invoke('remote',{id}).catch(()=>null)
  ]).then(([d,s])=>{if(alive.current&&n===loadSeq.current){setDraft(d);setStatus(s)}},
   e=>{if(alive.current&&n===loadSeq.current)say('error',errorText(t,e))})
 }
 useEffect(()=>{inspect(localId)},[localId])

 // ---- Accounts and remote posts ----
 const [accounts,setAccounts]=useState(null),[accountId,setAccountId]=useState('')
 const [limit,setLimit]=useState(20)
 const [kind,setKind]=useState('posts'),[cached,setCached]=useState(false)
 const [quick,setQuick]=useState(null),[imagePrompt,showImagePrompt]=useState(false),[imageVersion,bumpImages]=useState(0)
 const request=useRef(0)
 const [full,setFull]=useState(false),[confirmFull,setConfirmFull]=useState(false)
 const [synced,setSynced]=useState(null),[syncing,setSyncing]=useState(false),[remoteError,setRemoteError]=useState(null)
 const [field,setField]=useState('keyword'),[siteQuery,setSiteQuery]=useState('')
 const [serverList,setServerList]=useState(null),[trashPrompt,setTrashPrompt]=useState(null),[batchPrompt,setBatchPrompt]=useState(false)
 const [filter,setFilter]=useState(emptyFilter),[postId,setPostId]=useState(0)
 useEffect(()=>{invoke('accounts').then(all=>{
  if(!alive.current)return
  const list=Array.isArray(all)?all.filter(a=>a&&typeof a.id==='string'&&a.id):[]
  setAccounts(list)
  const keep=remembered()
  pickAccount(keep==='local'?'':(list.find(a=>a.id===keep)||list[0])?.id||'',list)
 },e=>{if(alive.current){setAccounts([]);setRemoteError(e)}})},[])
 function pickAccount(id,list=accounts){
  const size=countFor(id)
  setAccountId(id);setKind('posts');setCached(false);setLimit(size)
  if(!id&&['id','slug'].includes(sort.key))setSort(defaultSort)
  switchList(list.find(a=>a.id===id),'posts',false,size)
  if(id)remember(id)
 }
 const account=accounts?.find(a=>a.id===accountId)
 const site=account?.settings?.site||''
 const isPost=kind==='posts'
 const itemLabel=isPost?t('文章','Posts'):t('頁面','Pages')
 function switchList(siteAccount,nextKind,offline,size){
  request.current++
  resetView();setPostId(0);setRemoteError(null);setSyncing(false)
  setFull(false);setConfirmFull(false);showOptions(false);setFilter(emptyFilter)
  setServerList(null);setField('keyword');setSiteQuery('')
  setSynced(cache.get(cacheKey(siteAccount,nextKind,offline,size))||null)
 }
 function changeCount(value){
  setLimit(value);switchList(account,kind,cached,value)
  if(cached)sync({offline:true,size:value})
  try{localStorage.setItem(countsKey,JSON.stringify({...savedCounts(),[accountId]:value}))}catch{}
 }
 function changeKind(nextKind){
  setKind(nextKind);switchList(account,nextKind,cached,limit)
  if(cached)sync({nextKind,offline:true})
 }
 function changeCache(offline){
  setCached(offline);switchList(account,kind,offline,limit)
  if(offline)sync({offline})
 }
 async function sync({confirmed=false,append=false,offline=cached,nextKind=kind,size=limit}={}){
  if(!accountId||syncing)return
  const complete=full&&!offline&&nextKind==='posts'&&!append
  if(complete&&!confirmed){setConfirmFull(true);return}
  const token=++request.current,key=cacheKey(account,nextKind,offline,complete?0:size)
  const offset=append?synced.offset:0
  const current=()=>alive.current&&token===request.current
  setConfirmFull(false);resetView();setServerList(null);setSyncing(true);setRemoteError(null)
  if(serverList){setFilter(emptyFilter);setPostId(0)}
  try{
   const r=complete
    ?await invoke('sync_posts',{accountId,details:true,full:true})
    :await invoke('center_list',{accountId,kind:nextKind,offset,limit:size,cached:offline})
   const raw=complete?(r?.posts??r):r?.posts
   if(!Array.isArray(raw))throw 'response'
   const entry={posts:mergePage(synced?.posts||[],remoteRows(raw),offset),more:!complete&&r.more===true&&raw.length>0,
    offset:offset+raw.length,warnings:r?.warnings,at:Date.now()}
   if(!current())return
   cache.set(key,entry);setSynced(entry)
   if(!append){setPostId(0);if(listRef.current)listRef.current.scrollTop=0}
  }catch(e){if(current())setRemoteError(e)}
  finally{if(current())setSyncing(false)}
 }
 async function searchSite({nextField=field,query=siteQuery,append=false}={}){
  if(cached||syncing)return
  const offset=append?serverList.offset:0
  let args
  try{args=serverSearchArgs(accountId,kind,nextField,query,offset,limit)}
  catch(e){setRemoteError(e);return}
  const token=++request.current
  const current=()=>alive.current&&token===request.current
  const previous=append?serverList.posts:[]
  resetView();setSyncing(true);setRemoteError(null)
  if(!append){
   setServerList({field:nextField,query:args.query,posts:[],more:false,offset:0})
   setFilter(emptyFilter);setPostId(0)
  }
  try{
   const r=await invoke('center_search',args)
   if(!Array.isArray(r?.posts))throw 'response'
   if(current())setServerList({field:nextField,query:args.query,posts:mergePage(previous,remoteRows(r.posts),offset),
    more:r.more===true&&r.posts.length>0,offset:offset+r.posts.length})
  }catch(e){if(current())setRemoteError(e)}
  finally{if(current())setSyncing(false)}
 }
 function leaveSearch(){
  resetView();setServerList(null);setRemoteError(null);setFilter(emptyFilter);setPostId(0)
 }
 const posts=(serverList||synced)?.posts||[]
 const inTrash=serverList?.field==='trash'
 const options=useMemo(()=>facets(posts),[posts])
 const shown=useMemo(()=>sortRows(filterRemote(posts,filter),sort,t,en),[posts,filter,sort,t,en])
 const local=!accountId
 const page=local?localPage:0,count=local?total:shown.length
 const visible=local?(sort===defaultSort?rows:sortRows(rows,sort,t,en)):shown
 const pages=Math.ceil(count/SIZE)
 const start=Math.max(0,Math.min(page-2,pages-5))
 const selected=visible.find(p=>p.id===(local?localId:postId))
 const post=local?null:selected
 const active=local?(draft?.id===selected?.id?draft:null):post

 useEffect(()=>{if(listRef.current)listRef.current.scrollTop=0},[local,accountId,page,filter,query,kind,cached,limit,full,sort])
 function changeColumn(key,patch){
  const next=columnPrefs({...columnView,[key]:{...columnView[key],...patch}})
  setColumnView(next)
  try{localStorage.setItem(COLUMN_PREFS,JSON.stringify(next))}catch{}
 }
 const [expandedFilters,setExpandedFilters]=useState(false)
 const shownColumns=Object.keys(columns).filter(key=>columnView[key].visible&&(!local||!['id','slug'].includes(key)))
 const tracks=shownColumns.map(key=>key==='title'?`minmax(${columnView[key].width}px,1fr)`:`${columnView[key].width}px`).join(' ')
 const minWidth=shownColumns.reduce((sum,key)=>sum+columnView[key].width,28+(shownColumns.length-1)*8)
 const compactTracks=shownColumns.map(key=>key==='updated'?`${compactWidth[key]}px`:`minmax(${compactWidth[key]||72}px,${key==='title'?4:1}fr)`).join(' ')
 const compactMin=shownColumns.reduce((sum,key)=>sum+(compactWidth[key]||72),12+(shownColumns.length-1)*4)
 function sortBy(key){
  resetView();setSort({key,dir:sort.key===key?-sort.dir:key==='updated'?-1:1})
 }
 function filterBy(key,value){
  resetView();setPostId(0);setFilter({...filter,[key]:value})
 }
 function pageTo(n){
  resetView()
  if(local)localPageTo(n)
  else {setPostId(0)}
 }
 function choose(id){
  resetView()
  if(local)setLocalId(id)
  else setPostId(id)
 }
 function pop(e,id){
  e.preventDefault();choose(id)
  opener.current=e.currentTarget
  const dlg=e.currentTarget.closest('.article-center'),rect=dlg.getBoundingClientRect()
  context({left:Math.max(0,Math.min(rect.width-225,e.clientX-rect.left)),top:Math.max(0,Math.min(rect.height-235,e.clientY-rect.top))})
 }


 // ---- Comparison and actions ----
 const detail=useRef(null)
 const [comparing,compareNow]=useState(false),[choice,decide]=useState(null),[menu,context]=useState(null)
 const menuRef=useRef(null),opener=useRef(null)
 useEffect(()=>{if(detail.current)detail.current.scrollTop=0},[postId,localId,choice,comparing])
 const comparingPost=choice?{...post,title:choice.siteTitle,html:choice.siteHtml}:post
 const result=useMemo(()=>comparing?compare(choice?.draft||draft,comparingPost):null,[comparing,draft,post,choice])
 function resetView(){showPreview(false);decide(null);compareNow(false);context(null);say(null);setSure(false);setQuick(null);showImagePrompt(false);setTrashPrompt(null);setBatchPrompt(false)}

 useEffect(()=>{
   if(!menu)return
   menuRef.current?.querySelector('button:not(:disabled)')?.focus({preventScroll:true})
   const dismiss=e=>{if(e.type==='keydown'){if(e.key!=='Escape')return;e.preventDefault();opener.current?.focus({preventScroll:true})}else if(e.target.closest('.ac-menu'))return;context(null)}
   document.addEventListener('pointerdown',dismiss);document.addEventListener('keydown',dismiss)
   return ()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',dismiss)}
 },[menu])
 function menuKey(e){
  // Tab leaves the menu from the row that opened it.
  if(e.key==='Tab'){opener.current?.focus({preventScroll:true});context(null);return}
  const items=[...e.currentTarget.querySelectorAll('button:not(:disabled)')],at=items.indexOf(e.target)
  const next={ArrowDown:at+1,ArrowUp:at-1,Home:0,End:items.length-1}[e.key]
  if(next===undefined)return
  e.preventDefault()
  items[(next+items.length)%items.length]?.focus({preventScroll:true})
 }
 function rowKey(e,index){
  if(e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return
  const next={ArrowDown:index+1,ArrowUp:index-1,Home:0,End:visible.length-1}[e.key]
  if(next===undefined)return
  e.preventDefault()
  const to=Math.max(0,Math.min(visible.length-1,next))
  if(to===index)return
  choose(visible[to].id)
  listRef.current?.querySelectorAll('.ac-list button.ac-line')[to]?.focus()
 }

 // ---- Column and sync popups: Escape or leaving them closes only the popup ----
 const columnsRef=useRef(null),syncRef=useRef(null)
 // Fixed positioning keeps the column list inside the dialog however far the pane has scrolled.
 function placeColumns(){
  const box=columnsRef.current
  if(!box?.open)return
  const panel=box.querySelector('fieldset'),frame=box.closest('dialog').getBoundingClientRect(),anchor=box.querySelector('summary').getBoundingClientRect()
  Object.assign(panel.style,{position:'fixed',insetInlineEnd:'auto',maxHeight:frame.height-16+'px'})
  panel.style.top=Math.max(frame.top+8,Math.min(anchor.bottom+2,frame.bottom-8-panel.offsetHeight))+'px'
  panel.style.left=Math.max(frame.left+8,Math.min(anchor.right-panel.offsetWidth,frame.right-8-panel.offsetWidth))+'px'
 }
 useEffect(()=>{
  const dismiss=e=>{
   const columns=columnsRef.current,sync=syncRef.current
   if(e.type==='keydown'){
    if(e.key!=='Escape'||e.defaultPrevented)return
    const opener=columns?.open?columns.querySelector('summary'):optionsOpen?sync?.querySelector('[aria-expanded]'):null
    if(!opener)return
    e.preventDefault()
    if(columns?.open)columns.open=false
    else showOptions(false)
    opener.focus()
    return
   }
   if(columns?.open&&!columns.contains(e.target))columns.open=false
   if(optionsOpen&&!sync?.contains(e.target))showOptions(false)
  }
  document.addEventListener('pointerdown',dismiss);document.addEventListener('keydown',dismiss)
  window.addEventListener('resize',placeColumns)
  return ()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',dismiss);window.removeEventListener('resize',placeColumns)}
 },[optionsOpen])
 const leaving=(e,close)=>{if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget))close()}
 const link=isPost?linkState(status,site,postId):"none"
 const [busy,setBusy]=useState(''),[msg,setMsg]=useState(null),[sure,setSure]=useState(false)
 function say(kind,text){setMsg(kind?{kind,text}:null)}
 useEffect(()=>setSure(false),[localId,postId,accountId])
 async function run(name,job){
  if(busy)return
  setBusy(name);say(null)
  try{await job()}catch(e){if(alive.current)say('error',errorText(t,e))}finally{if(alive.current)setBusy('')}
 }
 const openLocal=(id=localId)=>run('open',async()=>{
  context(null)
  const d=draft?.id===id?draft:await invoke('load_draft',{id})
  if(!validDraft(d))throw Error('missing')
  open(d)
 })
 const finish=d=>{
  if(!validDraft(d))throw Error('response')
  if(alive.current)open(d,account)
 }
 const editPost=(id,reload=null)=>run('import',async()=>{
  context(null)
  const saved=await flush?.()
  if(saved?.dirty||saved?.conflict||saved?.error)throw 'stale'
  const r=isPost?await invoke('open_site_post',{accountId,postId:id,preferred:current?.id||null,reload})
   :await invoke('site_import',{accountId,kind:'page',id})
  if(!alive.current)return
  if(r.choice){decide(r);compareNow(false);return}
  finish(r.draft)
 })
 const copyPost=()=>run('copy',async()=>{
  context(null)
  const d=await invoke('save',{draft:{id:'',title:active.title,html:active.html,revision:0,updated:0}})
  if(!validDraft(d))throw Error('response')
  if(alive.current)open(d)
 })
 const browse=()=>run('browse',async()=>{context(null);await invoke('browse_site_post',{accountId,postId})})
 function refreshAfterWrite(updated){
  const keep=serverList?null:cacheKey(account,kind,false,full?0:limit)
  if(keep&&synced){
   const removing=updated.status==='trash'
   const replaced=synced.posts.flatMap(p=>p.id!==updated.id?[p]:removing?[]:[updated])
   const entry={...synced,posts:replaced,offset:Math.max(0,synced.offset-(removing?1:0))}
   cache.set(keep,entry);setSynced(entry)
  }else setSynced(null)
  for(const [offline,size] of [[false,0],...counts.flatMap(size=>[[false,size],[true,size]])]){
   const key=cacheKey(account,kind,offline,size)
   if(key!==keep)cache.delete(key)
  }
  setQuick(null);setTrashPrompt(null);setPostId(0)
  if(serverList)return searchSite({nextField:serverList.field,query:serverList.query})
 }
 function startQuick(){
  context(null);say(null)
  setQuick({row:post,values:editValues(post),changes:null})
 }
 function reviewQuick(e){
  e.preventDefault();say(null)
  try{
   const changes=quickChanges(quick.row,quick.values)
   if(!Object.keys(changes).length)throw 'unchanged'
   setQuick({...quick,changes})
  }catch(err){say('error',errorText(t,err))}
 }
 function writeQuick(){
  if(!quick?.changes||cached)return
  const {row,changes}=quick
  setQuick({...quick,changes:null})
  run('update',async()=>{
   let updated
   try{
    const saved=await invoke('center_update',{accountId,kind,id:row.id,modified:row.modified,changes,confirm:true})
    updated=remoteRows([saved])[0]
    if(updated?.id!==row.id)throw 'unconfirmed'
   }catch(e){
    if(alive.current&&['conflict','missing','modified','slug_taken','unconfirmed','unverified'].includes(code(e))){
     setQuick(null)
     say('error',code(e)==='conflict'||code(e)==='missing'
      ?t('網站項目已變更或移除。請先重新同步，再開啟快速編輯。','The site item changed or was removed. Sync before reopening Quick edit.')
      :errorText(t,e))
     return
    }
    throw e
   }
   if(!alive.current)return
   await refreshAfterWrite(updated)
   if(alive.current)say('ok',t('已更新 WordPress。','Updated in WordPress.'))
  })
 }
 function startTrash(){
  context(null);say(null)
  setTrashPrompt({row:post,restore:post.status==='trash'})
 }
 function writeTrash(){
  const {row,restore}=trashPrompt
  run('trash',async()=>{
   setTrashPrompt(null)
   const saved=await invoke('center_trash',{accountId,kind,id:row.id,modified:row.modified,restore,confirm:true})
   const updated=remoteRows([saved])[0]
   if(updated?.id!==row.id||updated.status!==(restore?'draft':'trash'))throw 'unverified'
   if(!alive.current)return
   await refreshAfterWrite(updated)
   if(alive.current)say('ok',restore?t('已還原為 WordPress 草稿。','Restored as a WordPress draft.'):t('已移至 WordPress 回收桶。','Moved to WordPress Trash.'))
  })
 }
 function saveImages(){
  if(!downloadImages||!post||!imagePrompt)return
  showImagePrompt(false)
  run('images',async()=>{
   const result=await downloadImages(post.html,accountId,{thirdParty:true})
   if(!Number.isSafeInteger(result?.saved)||!Number.isSafeInteger(result?.failed))throw 'response'
   if(alive.current){
    bumpImages(n=>n+1)
    say(result.failed?'error':'ok',result.failed
    ?t(`已儲存 ${result.saved} 張，${result.failed} 張下載失敗。請確認連線後重試。`,`Saved ${result.saved}; ${result.failed} failed. Check your connection and retry.`)
    :t(`已儲存 ${result.saved} 張圖片供離線使用。`,`Saved ${result.saved} images for offline use.`))
   }
  })
 }
 function saveBatchImages(){
  const batch=shown
  setBatchPrompt(false)
  run('images',async()=>{
   let saved=0,failed=0,unavailable=0
   for(const row of batch){
    if(!alive.current)return
    try{
     const result=await downloadImages(row.html,accountId,{thirdParty:true})
     if(!Number.isSafeInteger(result?.saved)||!Number.isSafeInteger(result?.failed))throw 'response'
     saved+=result.saved;failed+=result.failed
    }catch(e){
     if(code(e)==='unsupported')throw e
     unavailable++
    }
   }
   if(!alive.current)return
   bumpImages(n=>n+1)
   say(failed||unavailable?'error':'ok',t(
    `已快取 ${saved} 張圖片，${failed} 張失敗，${unavailable} 篇無法處理。`,
    `Cached ${saved} images. ${failed} images failed and ${unavailable} items could not be processed.`))
  })
 }
 const locked=!!busy||(!local&&syncing)
 const trashed=post?.status==='trash',writeable=!local&&!cached&&!locked&&!!post?.modified
 const trashAction=!local&&<button disabled={!writeable} onClick={startTrash}>{trashed?t('還原為草稿','Restore as draft'):t('移至回收桶','Move to Trash')}</button>
 const commands=<>
  <button className="primary" disabled={!active||locked} onClick={()=>{context(null);showPreview(true)}}><Eye/>{t('預覽','Preview')}</button>
  <button disabled={!selected||locked||(!local&&(cached||trashed))} onClick={()=>local?openLocal():editPost(postId)}><SquarePen/>{t('開啟並編輯','Open and edit')}</button>
  <button disabled={!active||locked} onClick={copyPost}><Copy/>{t('複製為新文章','Copy as new post')}</button>
  {(local||isPost)&&<button disabled={!post||locked||cached||trashed} onClick={browse}><ExternalLink/>{t('在瀏覽器開啟','Open in browser')}</button>}
 </>
 const reconcile=()=>{
  if(!sure){setSure(true);return}
  run('reconcile',async()=>{
   const result=await invoke('reconcile_post',{accountId,postId,id:localId})
   if(result?.linked===false)throw 'mismatch'
   if(!alive.current)return
   setSure(false)
   setStatus(await invoke('remote',{id:localId}).catch(()=>null))
   say('ok',t('已將草稿連結到網站文章，可以再次發布更新。','Draft linked to the site post. You can publish updates again.'))
  })
 }

 const linkNote=!post&&link!=='pending'?'':{
  pending:t('此草稿有結果不明的發布，可在比對完全相同後連結。','This draft has a publish with unknown outcome. Link it once it matches exactly.'),
  linked:t('此草稿已連結到這篇網站文章。','This draft is linked to this site post.'),
  other:t('此草稿已連結到另一篇網站文章。','This draft is linked to a different site post.'),
  elsewhere:t('此草稿的發布紀錄屬於其他網站。','This draft’s publish record belongs to another site.'),
  none:''
 }[link]
 const ops=result?hunks(result.diff.ops):[]

 const message=msg&&<p className={msg.kind==='ok'?'ac-meta':'warn'} role={msg.kind==='ok'?'status':'alert'}>{msg.text}</p>
 const modal=previewing||choice||quick||trashPrompt
 const localLabel=t('本機草稿','Local drafts')
 const closeLabel=t('關閉','Close')
 const activate=row=>{
  if(local)openLocal(row.id)
  else if(cached||row.status==='trash'){choose(row.id);showPreview(true)}
  else editPost(row.id)
 }
 return <><Modal hasClose close={()=>menu?context(null):close()} locked={!!busy}>
 <div className="article-center">
 <h2><Files/>{t('文章中心','Article center')}<button className="ac-x" aria-label={closeLabel} disabled={!!busy} onClick={close}><X/></button></h2>
 {menu&&selected&&<div ref={menuRef} className="ac-menu ac-actions" style={menu} role="group" onKeyDown={menuKey}>{commands}
  {!local&&<button disabled={locked||cached||!post?.modified||post.status==='trash'} onClick={startQuick}><SquarePen/>{t('快速編輯','Quick edit')}</button>}
  {trashAction}
 </div>}
 <div className="ac-panes">
 <div className="ac-sources" role="navigation">
  <strong>{t('本機','Local')}</strong>
  <button aria-pressed={local} className="ac-local" disabled={!accounts||!!busy||syncing} onClick={()=>pickAccount('')}><HardDrive/>{localLabel}{!query&&<small>{total}</small>}</button>
  <strong>{t('網站','Sites')}</strong>
  {accounts?.map(a=><button key={a.id} data-account={a.id} title={a.name} aria-pressed={accountId===a.id} disabled={!!busy||syncing} onClick={()=>pickAccount(a.id)}><Globe/><span>{a.name}</span></button>)}
  {accounts&&!accounts.length&&<p>{remoteError?errorText(t,remoteError):t('請先新增網站帳號。','Add a site account first.')}</p>}
 </div>
 <div className="ac-main" data-expanded={expandedFilters} onScroll={placeColumns}>
  <div className="ac-top">
   <h3>{local?localLabel:account.name}</h3>
   {!local&&<button className="ac-filter-toggle" aria-expanded={expandedFilters} onClick={()=>setExpandedFilters(v=>!v)}>{expandedFilters?t('收合篩選','Hide filters'):t('搜尋與篩選','Search & filter')}</button>}
   {!local&&<>
   <select aria-label={t('網站內容類型','Site content type')} value={kind} disabled={locked} onChange={e=>changeKind(e.target.value)}>
    <option value="posts">{t('文章','Posts')}</option><option value="pages">{t('頁面','Pages')}</option>
   </select>
   <select aria-label={t('同步筆數','Post count')} value={limit} disabled={locked||full} onChange={e=>changeCount(Number(e.target.value))}>
    {counts.map(n=><option key={n} value={n}>{t(`最近更新 ${n} 筆`,`Last ${n} modified`)}</option>)}
   </select>
   <button className="ac-offline" aria-pressed={cached} disabled={locked} onClick={()=>changeCache(!cached)}><HardDrive/>{t('離線快取','Offline cache')}</button>
   <div ref={syncRef} className="ac-sync" onBlur={e=>leaving(e,()=>showOptions(false))}>
    <button disabled={locked} title={t('下載文章至離線快取','Download posts to the offline cache')} onClick={()=>{showOptions(false);sync()}}><RefreshCw className={syncing?'spin':''}/>{syncing?t('載入中…','Loading…'):cached?t('重新讀取快取','Reload cache'):full?t('完整同步','Full sync'):t('同步','Sync')}</button>
    {isPost&&!cached&&!serverList&&<button disabled={locked} aria-label={t('同步選項','Sync options')} aria-expanded={optionsOpen} onClick={()=>showOptions(!optionsOpen)}><ChevronDown/></button>}
    {optionsOpen&&<div><label><input type="checkbox" checked={full} onChange={e=>{setFull(e.target.checked);setSynced(cache.get(cacheKey(account,kind,false,e.target.checked?0:limit))||null);setConfirmFull(false);pageTo(0);showOptions(false);syncRef.current?.querySelector('[aria-expanded]')?.focus()}}/>{t('完整同步','Full sync')}</label></div>}
   </div></>}
  </div>
   {confirmFull&&<div role="group" aria-label={t('確認完整同步','Confirm full sync')}>
    <p>{t('完整同步會讀取全部文章，並從網站的本機快取移除已刪除或無法讀取的文章，並保留 WordPress 文章與本機草稿。','Full sync fetches all posts and removes deleted or inaccessible posts from the local site cache. It preserves WordPress posts and local drafts.')}</p>
    <button type="button" onClick={()=>sync({confirmed:true})}>{t('確認完整同步','Confirm full sync')}</button>
    <button type="button" onClick={()=>setConfirmFull(false)}>{t('取消','Cancel')}</button>
   </div>}
  {!local&&!cached&&<form className="ac-server-search" onSubmit={e=>{e.preventDefault();searchSite()}}>
   <label>{t('搜尋 WordPress','Search WordPress')} <select aria-label={t('網站搜尋欄位','WordPress search field')} disabled={locked} value={field} onChange={e=>{if(field==='trash'||e.target.value==='trash')setSiteQuery('');setField(e.target.value)}}>
    <option value="keyword">{t('關鍵字','Keyword')}</option>
    <option value="id">{t('文章 ID','Item ID')}</option>
    <option value="slug">{t('網址代稱','Slug')}</option>
    <option value="title">{t('標題','Title')}</option>
    <option value="trash">{t('回收桶','Trash')}</option>
   </select></label>
   <input type="search" disabled={locked} required={field!=='trash'} maxLength={200} inputMode={field==='id'?'numeric':undefined}
    aria-label={t('WordPress 搜尋字詞','WordPress search query')} placeholder={field==='trash'?t('篩選回收桶（選填）','Filter Trash (optional)'):undefined}
    value={siteQuery} onChange={e=>setSiteQuery(e.target.value)}/>
   <button disabled={locked} type="submit"><Search/>{field==='trash'?t('查看回收桶','View Trash'):t('搜尋網站','Search site')}</button>
   {serverList&&<button disabled={locked} type="button" onClick={leaveSearch}>{t('返回同步清單','Back to synced list')}</button>}
  </form>}
  <div className="ac-filters" data-site={!local}>
   <label className="ac-search"><Search/><input type="search" maxLength={200} aria-label={local?t('全文搜尋草稿','Search all drafts'):isPost?t('篩選網站文章','Filter site posts'):t('篩選網站頁面','Filter site pages')} placeholder={t('搜尋文章標題或內容','Search titles or content')} value={local?query:filter.query} onChange={e=>{if(local){setQuery(e.target.value);pageTo(0)}else filterBy('query',e.target.value)}}/></label>
   {!local&&<>
    <select aria-label={t('狀態','Status')} value={filter.status} onChange={e=>filterBy('status',e.target.value)}><option value="">{t('全部狀態','All statuses')}</option>{options.status.map(o=><option key={o.value} value={o.value}>{statusLabel(t,o.value)} ({o.count})</option>)}</select>
    <select aria-label={t('分類','Category')} value={filter.category} onChange={e=>filterBy('category',e.target.value)}><option value="">{t('全部分類','All categories')}</option>{options.categories.map(o=><option key={o.value} value={o.value}>{o.value} ({o.count})</option>)}</select>
    <select aria-label={t('標籤','Tag')} value={filter.tag} onChange={e=>filterBy('tag',e.target.value)}><option value="">{t('全部標籤','All tags')}</option>{options.tags.map(o=><option key={o.value} value={o.value}>{o.value} ({o.count})</option>)}</select>
   </>}
  </div>
  {!local&&<div className="ac-dates">
   <label>{t('發布日期起','Published from')} <input type="date" aria-label={t('發布日期起','Published from')} value={filter.from} onChange={e=>filterBy('from',e.target.value)}/></label>
   <label>{t('至','Through')} <input type="date" aria-label={t('發布日期迄','Published through')} value={filter.through} onChange={e=>filterBy('through',e.target.value)}/></label>
  </div>}
  <div className="ac-actions">{commands}
   {!local&&<button disabled={!writeable||trashed} onClick={startQuick}><SquarePen/>{t('快速編輯','Quick edit')}</button>}
   {trashAction}
   {!local&&!inTrash&&downloadImages&&<button disabled={locked||!shown.length} onClick={()=>{say(null);setBatchPrompt(true)}}>{t('批次下載圖片','Download image batch')}</button>}
  </div>
  {batchPrompt&&<div className="ac-actions" role="group" aria-label={t('確認批次下載','Confirm batch download')}>
   <p className="ac-meta">{t(`下載這 ${shown.length} 筆結果中的圖片供離線使用，可能會連線至外部圖片主機。`,`Cache images from these ${shown.length} results for offline use. This may contact external image hosts.`)}</p>
   <button disabled={locked||!shown.length} onClick={saveBatchImages}>{t('同意連線並下載','Allow connections and download')}</button>
   <button onClick={()=>setBatchPrompt(false)}>{t('取消','Cancel')}</button>
  </div>}
  {!local&&!serverList&&!!synced?.warnings?.length&&!remoteError&&<p className="ac-meta" role="status">{syncNotes(t,synced.warnings)}</p>}
  {(local?localError:remoteError)&&<p className="warn" role="alert">{!local&&code(remoteError)==='missing'?t('找不到網站內容 API，請確認 WordPress 網址和永久連結設定。','Site content API not found. Check the WordPress URL and permalinks.'):errorText(t,local?localError:remoteError)} {!local&&!cached&&!serverList&&t('可重試同步，或切換到離線快取。','Retry Sync or switch to Offline cache.')}</p>}
  <div className="ac-view">
   <p className="ac-meta">{local?t('本機草稿 · 依目前頁面排序','Local drafts · sorted within the current page')
    :serverList?(inTrash?t('WordPress 回收桶','WordPress Trash'):t('WordPress 搜尋結果','WordPress search results'))+(serverList.query?' · '+serverList.query:'')
    :cached?t('離線快取','Offline cache'):synced?t('上次同步 ','Last sync ')+stamp(synced.at).slice(-5):t('尚未同步','Not synced')}</p>
   <details ref={columnsRef} className="ac-columns" onToggle={placeColumns} onBlur={e=>leaving(e,()=>{columnsRef.current.open=false})}><summary>{t('欄位','Columns')}</summary>
    <fieldset disabled={locked}>
     {Object.entries(columns).filter(([key])=>!local||!['id','slug'].includes(key)).map(([key,col])=><div key={key}>
      <label><input type="checkbox" checked={columnView[key].visible} disabled={key==='title'} onChange={e=>changeColumn(key,{visible:e.target.checked})}/>{t(...col.label)}</label>
      <input type="range" min={80} max={600} value={columnView[key].width} aria-label={t(col.label[0]+'欄寬',col.label[1]+' width')} disabled={!columnView[key].visible} onChange={e=>changeColumn(key,{width:e.target.valueAsNumber})}/>
     </div>)}
     <button type="button" onClick={()=>{setColumnView(columnPrefs());setSort(defaultSort);try{localStorage.removeItem(COLUMN_PREFS)}catch{}}}>{t('恢復預設欄位','Reset columns')}</button>
    </fieldset>
   </details>
  </div>
  <div ref={listRef} className="ac-table" onScroll={()=>context(null)} style={{'--ac-compact':compactTracks,'--ac-compact-min':compactMin+'px','--ac-tracks':tracks,'--ac-min-width':minWidth+'px'}}>
   <div className="ac-line ac-head">{shownColumns.map(key=><button type="button" key={key} disabled={locked} title={t(...columns[key].label)} aria-label={t(
    `依${columns[key].label[0]}排序${sort.key===key?(sort.dir>0?'（目前升冪）':'（目前降冪）'):''}`,
    `Sort by ${columns[key].label[1]}${sort.key===key?(sort.dir>0?' (currently ascending)':' (currently descending)'):''}`)} onClick={()=>sortBy(key)}>
    <span>{t(...columns[key].label)}</span>{sort.key===key&&(sort.dir>0?<ArrowUp/>:<ArrowDown/>)}
   </button>)}</div>
   <ul className={local?'ac-list':'ac-list ac-continuous'} role="listbox" aria-label={local?localLabel:isPost?t('網站文章','Site posts'):t('網站頁面','Site pages')}>
   {visible.map((r,index)=><li key={r.id} role="presentation"><button className="ac-line" role="option" aria-selected={r===selected} disabled={locked}
    tabIndex={r===(selected||visible[0])?0:-1}
    onClick={()=>choose(r.id)} onDoubleClick={()=>activate(r)}
    onKeyDown={e=>{rowKey(e,index);if(e.key==='Enter'){e.preventDefault();activate(r)}
     if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){const box=e.currentTarget.getBoundingClientRect();pop({preventDefault:()=>e.preventDefault(),currentTarget:e.currentTarget,clientX:box.left,clientY:box.bottom},r.id)}}}
    onContextMenu={e=>pop(e,r.id)}>
    {shownColumns.map(key=>key==='title'?<span key={key} className="ac-title"><FileText/><b title={r.title}>{r.title||untitled}</b>
     {local&&r.id===current?.id&&<em>{t('編輯中','Open')}</em>}
     {!local&&isPost&&linkState(status,site,r.id)==='linked'&&<em>{t('已連結','Linked')}</em>}
    </span>:key==='status'?<span key={key} title={r.previousStatus?t('移入前狀態','Previous status')+' · '+statusLabel(t,r.previousStatus):undefined}><small className={'ac-status '+(local?'draft':r.status)}>{statusLabel(t,local?'draft':r.status)}</small></span>
    :key==='updated'?<time key={key} title={when(r.updated,en)}>{stamp(r.updated)}</time>
    :<span key={key} title={key==='categories'?r.categories?.join(', '):key==='excerpt'?textOf(r.excerpt):r[key]}>
     {(key==='categories'?r.categories?.join(', '):key==='excerpt'?textOf(r.excerpt):r[key])||'—'}
    </span>)}
   </button></li>)}
   </ul>
   {!visible.length&&<p className="ac-empty">{local?searching?t('載入中…','Loading…'):query?t('沒有符合的草稿','No matching drafts'):t('尚無草稿','No drafts yet')
    :syncing?t('載入中…','Loading…'):serverList?inTrash&&!posts.length?t('回收桶沒有項目','Trash is empty'):t('沒有符合條件的項目','No matching items')
    :!synced?t('按「同步」下載網站文章以供離線使用。','Press Sync to download site content for offline use.'):!posts.length?t('網站上沒有可讀取的文章','No readable posts on the site'):t('沒有符合篩選條件的文章','No posts match the filters')}</p>}
  </div>
  <div className="ac-pages">
   {!local?t('顯示 '+count+' 篇，已載入 '+posts.length+' 篇',count+' of '+posts.length+' loaded'):t('顯示第 '+(count?page*SIZE+1:0)+'–'+(page*SIZE+visible.length)+' 篇，共 '+count+' 篇',(count?page*SIZE+1:0)+'–'+(page*SIZE+visible.length)+' of '+count)}
   {!local&&(serverList?serverList.more:!full&&synced?.more)&&<button disabled={locked} onClick={()=>serverList?searchSite({append:true,nextField:serverList.field,query:serverList.query}):sync({append:true})}>{t('載入更多','Load more')}</button>}
   {!modal&&message}
   {!previewing&&busy==='images'&&<span role="status">{t('正在下載圖片…','Downloading images…')}</span>}
   {busy==='import'&&<span role="status">{t('正在讀取網站文章…','Reading site post…')}</span>}
   {local&&pages>1&&<>
   <button aria-label={t('上一頁','Previous page')} disabled={!page||locked} onClick={()=>pageTo(page-1)}><ChevronLeft/></button>
   {Array.from({length:Math.min(5,pages)},(_,i)=>start+i).map(n=><button key={n} className={page===n?'primary':''} aria-current={page===n?'page':undefined} disabled={locked} onClick={()=>pageTo(n)}>{n+1}</button>)}
   <button aria-label={t('下一頁','Next page')} disabled={page+1>=pages||locked} onClick={()=>pageTo(page+1)}><ChevronRight/></button>
   </>}
  </div>
 </div>
 </div>
 </div></Modal>
 {(previewing||choice)&&<Modal hasClose close={resetView} locked={!!busy}>
  <div ref={detail} className="ac-detail">
   <h2><Eye/>{comparing?t('版本比對','Compare versions'):choice?t('選擇版本','Choose version'):!local&&!isPost?t('頁面預覽','Page preview'):t('文章預覽','Post preview')}<button className="ac-x" aria-label={closeLabel} disabled={!!busy} onClick={resetView}><X/></button></h2>
   {post&&isPost&&(draft||choice)&&<div className="ac-actions"><button disabled={!!busy} onClick={()=>compareNow(!comparing)}><GitCompare/>{comparing?t('返回預覽','Back to preview'):t('比對版本','Compare versions')}</button></div>}
   {choice&&<div className="ac-link pending">
    <p>{choice.pending?t('發布結果待確認，請先開啟本機稿核對。','Publication pending. Review your local draft.'):choice.changed?t('網站版本已更新。載入網站版會將目前的本機稿保留在版本歷史。','Site version changed. Loading it keeps your local work in History.'):t('本機內容與網站不同。載入網站版會將本機稿保留在版本歷史。','Local content differs. Loading the site version keeps your work in History.')}</p>
    <div className="ac-actions">
     <button disabled={!!busy} onClick={()=>run('local',async()=>finish(await invoke('load_draft',{id:choice.draft.id})))}>{t('開啟本機稿','Open local version')}</button>
     {!choice.pending&&<button disabled={!!busy} onClick={()=>editPost(postId,{id:choice.draft.id,revision:choice.draft.revision,expect:choice.expect,base:choice.base})}>{t('載入網站版','Load site version')}</button>}
     <button disabled={!!busy} onClick={()=>resetView()}>{t('取消','Cancel')}</button>
    </div>
   </div>}
   {draft&&(!post||comparing)&&!choice&&<div className="ac-card"><FileText/><div><b>{draft.title||untitled}</b><small>{t('本機','Local')} · r{draft.revision} · {when(draft.updated,en)}</small></div></div>}
   {post&&<div className="ac-card"><Cloud/><div><b>{comparingPost.title||untitled}</b><small>#{post.id} · {statusLabel(t,post.status)} · {when(post.updated,en)}</small>
    {post.previousStatus&&<small>{t('移入前狀態','Previous status')} · {statusLabel(t,post.previousStatus)}</small>}
    {post.excerpt&&<small className="ac-excerpt">{textOf(post.excerpt)}</small>}
   </div></div>}
   {choice&&comparing&&<b>{t('本機','Local')} · {choice.draft.title} · r{choice.draft.revision}</b>}
   {previewing&&!comparing&&active&&(post&&cached
    ?<CachedBody key={post.id} item={post} Preview={Preview} accountId={accountId} version={imageVersion}/>
    :<Body t={t} accountId={accountId||null} Preview={Preview} item={choice?comparingPost:active}/>)}
   {previewing&&!comparing&&post&&downloadImages&&<div className="ac-actions">
    {!imagePrompt?<button disabled={!!busy} onClick={()=>showImagePrompt(true)}>{t('下載圖片供離線使用','Download images for offline use')}</button>:<>
     <p className="ac-meta">{t('下載會連線至圖片主機，可能包含外部網站。','Downloading contacts image hosts, which may include external sites.')}</p>
     <button disabled={!!busy} onClick={saveImages}>{t('同意連線並下載','Allow connections and download')}</button>
     <button onClick={()=>showImagePrompt(false)}>{t('取消','Cancel')}</button>
    </>}
   </div>}
   {draft&&(!post||comparing)&&!choice&&linkNote&&<p className={'ac-link '+link}>{linkNote}</p>}
   {comparing&&!choice&&draft&&draft.id===current?.id&&<p className="ac-meta">{t('比對的是最後儲存的版本。','Comparing the last saved version.')}</p>}
   {result&&<div className="ac-diff">
    <p className={result.exact?'success':'ac-meta'}>{result.exact?t('標題與內容完全相同。','Title and content are identical.'):
     <>{!result.title&&<span>{t('標題不同。','Titles differ.')} </span>}{!result.html&&<span>{t(`內容：+${result.diff.added} −${result.diff.removed} 段`,`Content: +${result.diff.added} −${result.diff.removed} blocks`)}{result.spacing&&t('（只有空白差異）',' (whitespace only)')}</span>}</>}</p>
    {!result.title&&<ol className="ac-ops"><li className="del">{(choice?.draft||draft).title}</li><li className="add">{comparingPost.title}</li></ol>}
    {!result.html&&<>{result.diff.coarse&&<p className="ac-meta">{t('內容過長，只顯示整段差異。','Content is too long; showing a coarse diff.')}</p>}
     <ol className="ac-ops" aria-label={t('內容差異（− 本機，+ 網站）','Content diff (− local, + site)')}>
      {ops.slice(0,SHOWN).map((o,i)=>o.op==='…'?<li key={i} className="skip">{t(`… 相同 ${o.count} 行 …`,`… ${o.count} unchanged lines …`)}</li>:<li key={i} className={o.op==='+'?'add':o.op==='-'?'del':''}>{o.text}</li>)}
      {ops.length>SHOWN&&<li className="skip">{t(`… 另有 ${ops.length-SHOWN} 行未顯示`,`… ${ops.length-SHOWN} more lines not shown`)}</li>}
     </ol></>}
   </div>}
   <div className="ac-actions">
    {draft&&(!post||comparing)&&!choice&&<button type="button" disabled={!!busy||draft.id===current?.id} onClick={()=>openLocal()}><FileText/>{draft.id===current?.id?t('已在編輯中','Already open'):t('開啟草稿','Open draft')}</button>}
    {comparing&&!cached&&!trashed&&isPost&&!choice&&canReconcile(status,site,draft,post)&&<button type="button" className={sure?'primary':''} disabled={!!busy} onClick={reconcile}><Link2/>{busy==='reconcile'?t('連結中…','Linking…'):sure?t('確定連結？','Really link?'):t('連結待確認發布','Link pending publish')}</button>}
   </div>
   {sure&&<p className="ac-meta">{t('只會在標題與內容完全相同時連結，不會寫入網站。','Links only when title and content match exactly. Nothing is written to the site.')}</p>}
   {busy==='images'&&<p className="ac-meta" role="status">{t('正在下載圖片…','Downloading images…')}</p>}
   {message}
  </div>
 </Modal>}
 {trashPrompt&&<Modal close={resetView} locked={!!busy}>
  <div className="ac-detail">
   <h2>{trashPrompt.restore?t('還原為草稿','Restore as draft'):t('移至回收桶','Move to Trash')}</h2>
   <p><b>{trashPrompt.row.title||untitled}</b> · #{trashPrompt.row.id}</p>
   <p>{trashPrompt.restore?t('此項目會還原成未發布的 WordPress 草稿。','WordPress will restore this item as an unpublished draft.')
    :t('此項目會移至 WordPress 回收桶。已發布的項目會下架。','WordPress will move this item to Trash and take it offline if published.')}</p>
   <div className="ac-actions">
    <button className="primary" type="button" onClick={writeTrash}>{trashPrompt.restore?t('確認還原為草稿','Confirm restore as draft'):t('確認移至回收桶','Confirm move to Trash')}</button>
    <button type="button" onClick={resetView}>{t('取消','Cancel')}</button>
   </div>
  </div>
 </Modal>}
 {quick&&<Modal hasClose close={resetView} locked={!!busy}>
  <div className="ac-detail ac-quick">
   <h2><SquarePen/>{t('快速編輯','Quick edit')}<button className="ac-x" aria-label={closeLabel} disabled={!!busy} onClick={resetView}><X/></button></h2>
   <div className="ac-card"><FileText/><div><b>{quick.row.title||untitled}</b><small>{itemLabel} · #{quick.row.id}</small></div></div>
   <form onSubmit={reviewQuick}>
    <fieldset disabled={!!busy||!!quick.changes}>
     <label>{t('標題','Title')}<input value={quick.values.title} onChange={e=>setQuick({...quick,values:{...quick.values,title:e.target.value}})}/></label>
     <label>{t('摘要','Excerpt')}<textarea rows="3" value={quick.values.excerpt} onChange={e=>setQuick({...quick,values:{...quick.values,excerpt:e.target.value}})}/></label>
     <label>{t('精選圖片媒體 ID','Featured image media ID')}<input type="number" min="0" step="1" value={quick.values.featuredMedia} onChange={e=>setQuick({...quick,values:{...quick.values,featuredMedia:e.target.value}})}/></label>
     <small>{t('輸入 0 移除精選圖片。','Enter 0 to remove the featured image.')}</small>
     <label>{t('網址代稱','Slug')}<input value={quick.values.slug} onChange={e=>setQuick({...quick,values:{...quick.values,slug:e.target.value}})}/></label>
     <label>{t('發布日期（UTC）','Publish date (UTC)')}<input type="datetime-local" step="1" value={quick.values.date} onChange={e=>setQuick({...quick,values:{...quick.values,date:e.target.value}})}/></label>
     {isPost&&['categories','tags'].map(key=><label key={key}>
      {key==='categories'?t('分類 ID','Category IDs'):t('標籤 ID','Tag IDs')}
      <input value={quick.values[key]} onChange={e=>setQuick({...quick,values:{...quick.values,[key]:e.target.value}})}/>
      {!!quick.row[key].length&&<small>{quick.row[key].join(', ')}</small>}
     </label>)}
     {isPost&&<p className="ac-meta">{t('以逗號分隔 ID。分類至少保留一項，標籤可清空。','Separate IDs with commas. Keep at least one category when changing categories. Tags can be cleared.')}</p>}
    </fieldset>
    <div className="ac-actions">
     {quick.changes?<>
      <p className="ac-meta">{t('確認後會立即更新此 WordPress 項目。','Confirm to update this WordPress item immediately.')}</p>
      <button type="button" className="primary" disabled={!!busy} onClick={writeQuick}>{t('確認更新 WordPress','Confirm WordPress update')}</button>
      <button type="button" onClick={()=>setQuick({...quick,changes:null})}>{t('返回編輯','Back to editing')}</button>
     </>:<button type="submit" disabled={!!busy}>{t('檢查變更','Review changes')}</button>}
    </div>
   </form>
   {message}
  </div>
 </Modal>}
 </>
}
