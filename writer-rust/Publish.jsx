import {NewCategories} from './NewCategories.jsx'
import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {listen} from '@tauri-apps/api/event'
import {Modal} from './Picture'
import {isAttachment,splitImages} from './parts'
import {FeaturedCrop} from './FeaturedCrop'
import {SeoPanel} from './SeoPanel'
import {Merge} from './Merge'
import {accountBinding,postAccount,rememberPostAccount,buildOptions,fromPost,categoryTree,progressText,publishPreferencesKey,readPublishPreferences,
 writePublishPreferences,clearPublishPreferences,mergeRemoteForm,imageQueueStatus,publishAfterPreflight} from './publish-options'
import {publicationLink,changedFields,validEstimate,publishErrorCode,httpHelp} from './publish-review.js'
import './publish.css'

const messages={
 uncertain:['上傳結果未確認，請到媒體庫的預先上傳功能核對。','Verify this upload in Library → Stage images before publishing.'],
 url:['請使用 HTTPS 網址，勿包含帳密、查詢字串或片段。','Use HTTPS without credentials, query or fragment.'],
 settings:['請填入 WordPress 使用者名稱與應用程式密碼。','Enter the WordPress username and application password.'],
 site:['此草稿已綁定其他網站。','This draft belongs to another site.'],
 auth:['WordPress 拒絕登入或寫入。請檢查應用程式密碼及帳號的發布權限。','WordPress denied access. Check the application password and the account’s publishing permissions.'],
 blocked:['網站主機或防火牆擋下了連線（HTTP 403），與帳號密碼無關。請主機商或防火牆外掛放行 Writer 與 wp-json。','The host or a firewall blocked the connection (HTTP 403). This is not a password problem. Ask your host, or set your security plugin, to allow Writer and wp-json.'],
 forbidden:['請確認 WordPress 帳號有編輯、發布及上傳媒體的權限。','Check that your WordPress account can edit, publish and upload media.'],
 rate_limited:['WordPress 限制請求頻率。請稍候，並先確認網站上的發布結果。','WordPress limited requests. Wait and verify the outcome on the site before retrying.'],
 server:['WordPress 伺服器發生錯誤。請在網站確認發布結果後再重試。','WordPress returned a server error. Verify the outcome on the site before retrying.'],
 redirect:['請在網站帳號確認最終的 HTTPS 網址。','Check the final HTTPS URL in Site accounts.'],
 pending:['發布結果尚未確認。請到 WordPress 查找項目 ID，再核對發布結果。','The publish outcome is unknown. Find the item ID in WordPress to verify it.'],
 mismatch:['網站回傳的欄位與送出的資料不符。發布狀態仍待確認。','The remote fields differ from the submitted values. The publish outcome is still unconfirmed.'],
 post:['找不到可核對的發布紀錄或項目。','No eligible publish record or item was found.'],
 kind:['此內容類型無法透過 WordPress REST API 發布。','This content type cannot be published through the WordPress REST API.'],
 stale:['草稿已變更，請重新開啟。','Draft changed. Reopen it.'],
 conflict:['網站內容已變更，已停止覆寫。','Remote post changed. Update stopped.'],
 downgrade:['不能將已發布的文章改回草稿或改為排程。','A published post cannot go back to draft or be rescheduled.'],
 network:['連線失敗，請檢查網站網址。','Connection failed. Check your site URL.'],
 ftp:['圖片上傳失敗，請檢查 FTP 帳密、目錄、權限及加密模式。','Check FTP credentials, directory, permissions and TLS mode.'],
 sftp:['SFTP 連線失敗，請檢查主機、連接埠與帳密。','SFTP connection failed. Check host, port and credentials.'],
 hostkey:['請先讀取並核對 SFTP 主機指紋，再釘選。','Read and compare the SFTP host key, then pin it.'],
 fingerprint:['SFTP 主機指紋與釘選值不符，已停止連線。','The SFTP host key differs from the pinned fingerprint. Connection stopped.'],
 tls:['伺服器拒絕加密連線，已停止（不會改用明文）。','The server refused TLS. Stopped without falling back to plain text.'],
 upload:['檔案上傳失敗或無法確認，請先檢查伺服器上的檔案；不會自動重試。','Upload failed or could not be confirmed. Check the server first; nothing is retried automatically.'],
 verify:['已上傳，但圖片公開網址讀不到相同檔案，請檢查公開網址。','Uploaded, but the public URL does not serve the same file. Check the public image base.'],
 media:['媒體上傳失敗，請先檢查媒體庫。','Media upload failed. Check the media library.'],
 featured_media:['此圖片缺少 WordPress 媒體 ID，請改從媒體庫選擇。','This image has no WordPress media ID. Select it from the media library.'],
 image:['圖片無效、找不到本機附件，或超過 12 MB。','Invalid image, missing local attachment, or larger than 12 MB.'],
 terms:['無法建立新的分類或標籤（可能權限不足），請改選網站上既有的項目。','Cannot create new categories or tags (insufficient rights?). Choose existing ones.'],
 password:['密碼保護需要文章密碼（最多 255 字）。','Password protection needs a post password (up to 255 characters).'],
 preserve_date:['無法取得 WordPress 原發布時間，已停止送出。請先到網站確認日期，或取消保留並指定時間。','Could not read the original WordPress publication time. Nothing was sent. Check the date on the site or turn off Keep date and set a time.'],
 status_changed:['發布狀態與確認時不同，沒有寫入任何內容。請重新檢查發布內容。','The resulting status differs from the one you confirmed. Nothing was written. Review again.'],
 date:['排程時間無效。','Invalid schedule date.'],
 options:['進階欄位有無效值：代稱不可含 / ? #，分類與標籤不可空白。','Invalid advanced field: no / ? # in the slug, no blank categories or tags.'],
 seo:['SEO 欄位無效。','Invalid SEO fields.'],
 seo_schema:['網站未開放寫入所選的 SEO 欄位，已停止發布。','The site does not allow writing the chosen SEO fields. Publishing stopped.'],
 busy:['另一個視窗正在發布。','Publishing in another window.'],
 disk:['無法讀寫本機發布紀錄。','Cannot read or save local publishing state.'],
 preflight:['無法完成發布前檢查。','Could not complete preflight.'],
 estimate:['無法取得圖片上傳估算，請重新檢查草稿及圖片後再試。','Could not estimate image uploads. Check the draft and its images, then review again.'],
 estimate_unavailable:['此版本無法估算上傳量，請更新應用程式。','Upload estimates are unavailable in this build. Update the application.'],
 http:['請確認網站支援 wp-json 與目前帳號的權限。','Check wp-json support and account permissions.'],
 response:['網站未回傳可用的 REST 內容。','Unexpected REST response.'],
 account:['帳號不存在，或網址／使用者／傳輸方式與已記住的密碼不符，請重新輸入密碼。','Account not found, or the site, user or route differs from the remembered password. Enter the password again.'],
 vault:['無法解密已記住的密碼，請重新輸入。','Cannot decrypt the remembered password. Enter it again.']
}
const statusText={publish:['已公開','published'],draft:['草稿','draft'],future:['已排程','scheduled'],private:['私密','private'],pending:['待審','pending review']}
const defaults={site:'',user:'',password:'',route:'wp',host:'',port:21,folder:'',public:'',login:'',secret:'',fingerprint:'',verify:false}
function settings(){
 try{return {...defaults,...JSON.parse(localStorage.writerSite||'{}'),password:'',secret:''}}catch{return defaults}
}
// Same checks as the backend; runs before any network call.
function checked(c){
 const {password,secret,...profile}=c
 const file=profile.route!=='wp'
 for(const raw of [profile.site,file&&profile.public].filter(Boolean)){
  let url
  try{url=new URL(raw)}catch{throw Error('url')}
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('url')
 }
 const code=profile.route==='sftp'?'sftp':'ftp'
 if(profile.host.includes('@')||profile.host.includes('/'))throw Error(code)
 if(file&&(!Number.isInteger(+profile.port)||+profile.port<1||+profile.port>65535))throw Error(code)
 const fingerprint=profile.route==='sftp'?String(profile.fingerprint||'').trim():''
 if(profile.route==='sftp'&&!fingerprint)throw Error('hostkey')
 return {profile,settings:{...c,port:file?Number(c.port):21,fingerprint:fingerprint||null,verify:file&&!!c.verify}}
}
const errorCode=publishErrorCode
const errorMessage=(t,code)=>httpHelp(t,code)||t(...(Object.hasOwn(messages,code)?messages[code]:messages.http))

export function Publish(props){
 return <PublishDialog key={props.draft.id} {...props}/>
}

function PublishDialog({advanced,draft,t,close,block,copy,preflight,open}){
 const [c,setRaw]=useState(settings),[accounts,list]=useState([]),[account,choose]=useState(()=>localStorage.writerAccount||''),[probe,tested]=useState(null),[testing,test]=useState(false),[remote,status]=useState(null),[busy,wait]=useState(false),[msg,error]=useState(''),[result,done]=useState(null),[ok,consent]=useState(false)
 const key=publishPreferencesKey(draft.id,c.site)
 const [prefs,setPrefs]=useState(()=>({key,...readPublishPreferences(localStorage,key)}))
 const {form,touched,seo,live}=prefs
 const [meta,setMeta]=useState(null),[loading,load]=useState(false)
 const [picker,setPicker]=useState(null),[progress,setProgress]=useState(null),[hostKey,setHostKey]=useState('')
 const [queue,setQueue]=useState(null),[checkingPreflight,setCheckingPreflight]=useState(false)
 const [reset,setReset]=useState(0)
 const [kind,setKind]=useState('post'),[candidate,setCandidate]=useState('')
 const [featuredImage,setFeaturedImage]=useState(''),[mergeConnection,setMergeConnection]=useState(null)
 const [cropSource,setCropSource]=useState(''),[cropCopy,setCropCopy]=useState(''),[cropBusy,setCropBusy]=useState(false)
 const [matchMessage,setMatchMessage]=useState(''),[linkNote,setLinkNote]=useState('')
 const [review,setReview]=useState(null),[estimating,setEstimating]=useState(false)
 const [keepDate,setKeepDate]=useState(false)
 const articleImages=useMemo(()=>{try{return splitImages(draft.html).filter((_,i)=>i%2===1)}catch{return []}},[draft.html])
 const requestScope=useRef(null),sending=useRef(false)
 const probeScope=useRef(null),mediaRequest=useRef(0)
 useLayoutEffect(()=>{
  probeScope.current={}
  test(false);tested(null)
  return ()=>{probeScope.current=null}
 },[account,c])
 useLayoutEffect(()=>{setHostKey('')},[account,c.site,c.route,c.host,c.port])
 const scope=useMemo(()=>({}),[key,account,c.user,c.route,reset])

 if(prefs.key!==key){
  setPrefs({key,...readPublishPreferences(localStorage,key)})
  setMeta(null);setPicker(null);load(false);consent(false)
 }
 useLayoutEffect(()=>{
  setCropSource('');setCropCopy('');setCropBusy(false);setFeaturedImage('')
  requestScope.current=scope
  return ()=>{requestScope.current=null}
 },[scope])
 useEffect(()=>{
  if(!prefs.edited)return
  try{writePublishPreferences(localStorage,prefs.key,prefs)}catch{error(old=>old||'disk')}
 },[prefs])
 function edit(change){
  setPrefs(p=>({...p,...change(p),edited:true}))
  consent(false)
 }
 function clear(){
  try{clearPublishPreferences(localStorage,key)}
  catch{fail('disk');return}
  setPrefs({key,form:fromPost(meta?.post,meta||{}),touched:new Set(),seo:{},live:false})
  setReset(n=>n+1);setPicker(null);consent(false)
 }
 function set(v){
  if(v.user!==c.user||v.route!==c.route){load(false);setPicker(null);setCropSource('');setCropCopy('');setCropBusy(false);setFeaturedImage('')}
  setRaw(v);tested(null)
 }
 const [opened,setOpened]=useState(null)
 const initialized=useRef(false)
 const [linkCache,setLinkCache]=useState(null)
 useEffect(()=>{
  let active=true
  setLinkCache(null)
  if(!remote?.post||remote.pending||!account||account!==opened?.id||publishPreferencesKey(draft.id,remote.site)!==key)return
  if(!remote.kind||remote.kind==='post'){
   invoke('cached_terms',{accountId:account,post:remote.post}).then(data=>{
    if(active&&data?.post?.id===remote.post)setLinkCache(data.post)
   }).catch(()=>{})
  }
  return ()=>{active=false}
 },[account,opened,remote,key])
 const details=useRef(null)
 useEffect(()=>{
  if(advanced&&details.current){details.current.open=true;details.current.scrollIntoView({block:'nearest'})}
 },[advanced,remote])
 useEffect(()=>{
  let cancelled=false
  Promise.all([invoke('accounts').catch(()=>[]),invoke('remote',{id:draft.id})]).then(([a,s])=>{
   if(cancelled)return
   list(a);status(s)
   if(s.pending||s.post)setKind(s.kind||'post')
   if(s.pending)error('pending')
   const match=postAccount(draft.id,a,s)
   if(match){
    choose(match.id);set({...defaults,...match.settings,password:'',secret:''});setOpened(match)
   }else{
    choose('')
    if(s.site)setRaw(old=>{
     const linked=publishPreferencesKey(draft.id,s.site)
     return {...(linked&&linked===publishPreferencesKey(draft.id,old.site)?old:defaults),site:s.site}
    })
   }
  }).catch(e=>{if(!cancelled)error(String(e))})
  return ()=>{cancelled=true}
 },[])
 useEffect(()=>{
   if(!initialized.current&&opened&&opened.stored?.password&&account===opened.id&&remote?.post&&!remote.pending&&publishPreferencesKey(draft.id,remote.site)===key&&sessionStorage.getItem('writer.open.'+draft.id)===accountBinding(opened)){
    initialized.current=true
    loadMeta()
   }
 },[opened,remote,account,c.site])
 function pick(id){
  const a=accounts.find(x=>x.id===id)
  choose(id);consent(false);error(msg==='pending'?msg:'');setMeta(null);setPicker(null);load(false)
  if(a){
   try{rememberPostAccount(draft.id,a)}catch{fail('disk')}
   set({...defaults,...a.settings,password:'',secret:''})
  }
  else tested(null)
 }
 const saved=!!account,file=c.route!=='wp',pending=!remote||remote.pending||msg==='pending'
 const preserveDate=!!remote?.post&&keepDate
 const plan=useMemo(()=>({}),[draft.id,draft.revision,draft.title,draft.html,c,account,form,touched,meta,seo,live,kind,featuredImage,cropCopy,preserveDate])
 const reviewed=review?.plan===plan?review:null
 useEffect(()=>{setReview(old=>old?.plan===plan?old:null);consent(false)},[plan])
 function fail(e){const code=errorCode(e);error(old=>old==='pending'?old:code)}
 async function check(){
  if(busy||testing)return
  const scope=probeScope.current
  test(true);tested(null);if(msg!=='pending')error('')
  try{
   const result=await invoke('test_connection',{settings:checked(c).settings,accountId:account||null})
   if(scope===probeScope.current)tested(result)
  }
  catch(e){if(scope===probeScope.current)fail(e)}finally{if(scope===probeScope.current)test(false)}
 }
 function field(k,z,e,type='text',placeholder=''){
  const secret=['password','secret'].includes(k)
  return <label>{t(z,e)}<input required={!['folder','fingerprint'].includes(k)&&!(saved&&secret)} placeholder={saved&&secret?t('留空則使用帳號已記住的密碼','Blank uses the remembered password'):placeholder} value={c[k]??''} autoComplete="off" type={type} onChange={e=>{set({...c,...(['site','user'].includes(k)?{password:''}:{}),...(['host','login','port'].includes(k)?{secret:''}:{}),...(['host','port'].includes(k)?{fingerprint:''}:{}),[k]:e.target.value});consent(false);if(['host','port'].includes(k))setHostKey('')}}/></label>
 }
 function route(next){
  const port=next==='sftp'&&(+c.port===21||!c.port)?22:next!=='sftp'&&+c.port===22?21:c.port
  set({...c,secret:'',route:next,port});consent(false);setHostKey('')
 }
 async function readHostKey(){
  if(testing)return
  const scope=probeScope.current
  test(true);setHostKey('');if(msg!=='pending')error('')
  // Key exchange only: no user name or password is sent.
  try{
   const key=await invoke('sftp_host_key',{settings:{route:'sftp',host:c.host.trim(),port:Number(c.port)}})
   if(scope===probeScope.current)setHostKey(key)
  }
  catch(e){if(scope===probeScope.current)fail(e)}finally{if(scope===probeScope.current)test(false)}
 }
 // ---- Advanced fields: only touched fields are sent. ----
 function touch(k,patch){edit(p=>({form:{...p.form,...patch},touched:new Set(p.touched).add(k)}))}
 async function loadMeta(){
  if(loading||busy)return
  const scope=requestScope.current
  load(true);if(msg!=='pending')error('')
  try{
   const m=await invoke('publish_options',{settings:checked(c).settings,accountId:account||null,id:draft.id})
   if(scope!==requestScope.current)return
   setMeta(m)
   setPrefs(p=>({...p,form:mergeRemoteForm(fromPost(m.post,m),p.form,p.touched)}))
   consent(false)
  }catch(e){if(scope===requestScope.current)fail(e)}finally{if(scope===requestScope.current)load(false)}
 }
 async function browse(page=1,search=picker?.search||''){
  if(picker?.busy)return
  const scope=requestScope.current,request=++mediaRequest.current
  const current=()=>scope===requestScope.current&&request===mediaRequest.current
  setPicker(p=>({items:[],pages:1,...p,page,search,busy:true}))
  try{
   const r=await invoke('media_library',{settings:checked(c).settings,accountId:account||null,page,search})
   if(current())setPicker(p=>p&&{search,...r,busy:false})
  }catch(e){if(current()){fail(e);setPicker(p=>p&&{...p,busy:false})}}
 }
 function connection(){
  return {settings:checked(c).settings,accountId:account||null}
 }
 async function previewFeatured(){
  const scope=requestScope.current
  setCropBusy(true)
  try{
   const src=articleImages[Number(featuredImage)]
   const image=cropCopy||(featuredImage!==''
    ?(isAttachment(src)?await invoke('read_attachment',{src}):src)
    :(await invoke('media_library',{...connection(),previewId:form.featured.id})).image)
   if(scope===requestScope.current&&/^data:image\/(png|jpeg|gif|webp|avif);base64,[a-z0-9+/]+=*$/i.test(image))setCropSource(image)
   else if(scope===requestScope.current)fail('image')
  }catch(e){if(scope===requestScope.current)fail(e)}
  finally{if(scope===requestScope.current)setCropBusy(false)}
 }
 function compareRemote(){
  try{setMergeConnection(connection())}catch(e){fail(e)}
 }
 async function matchPending(){
  if(sending.current||!Number.isSafeInteger(postId)||postId<=0)return
  sending.current=true
  wait(true);block(true);setMatchMessage('')
  try{
   const r=await invoke('match_pending',{...connection(),id:draft.id,postId})
   if(!r.linked){setMatchMessage('mismatch');return}
   status(s=>({...s,post:r.post,pending:false,link:r.link}))
   done({...r,matched:true})
   error('')
  }catch(e){setMatchMessage(errorCode(e))}
  finally{sending.current=false;wait(false);block(false)}
 }
 async function copyLink(link){
  try{await navigator.clipboard.writeText(link);setLinkNote(t('已複製網址','URL copied'))}
  catch{setLinkNote(t('無法複製網址，請選取網址後手動複製。','Could not copy the URL. Select it and copy it manually.'))}
 }
 const postId=remote?.post||Number(candidate)
 // The server decides from the current WordPress status and date.
 const mode=reviewed?.estimate.status
 const verb={draft:t('上傳草稿','Upload draft'),publish:t('公開發布','Publish publicly'),future:t('排程發布','Schedule'),private:t('私密發布','Publish privately')}[mode]
 async function reviewPublish(e){
  e.preventDefault()
  if(sending.current||pending||loading||cropBusy||cropSource)return
  sending.current=true;block(true);wait(true);setEstimating(true);error('');setReview(null);consent(false)
  try{
   const parts=splitImages(draft.html)
   const {profile,settings}=checked(c),edited=new Set(touched)
   if(!file&&(featuredImage!==''||cropCopy))edited.delete('featured')
   if(preserveDate)edited.delete('date')
   const options=buildOptions(form,edited,meta||{})
   const featuredSource=!file&&cropCopy?await invoke('save_attachment',{src:cropCopy}):null
   const job={id:draft.id,revision:draft.revision,live,settings,accountId:account||null,parts,options,seo,kind,preserveDate,
    featuredSource,featuredImage:!file&&!cropCopy&&featuredImage!==''?Number(featuredImage):null}
   const estimate=await invoke('publish_estimate',{job})
   if(!validEstimate(estimate)||!Object.hasOwn(statusText,estimate.status))throw Error('estimate')
   setReview({plan,job:{...job,expectedStatus:estimate.status},profile,estimate})
  }catch(e){error(errorCode(e))}
  finally{sending.current=false;setEstimating(false);block(false);wait(false)}
 }
 async function send(e){
  e.preventDefault()
  if(!reviewed||!ok||sending.current||pending||cropBusy||cropSource)return
  const {job,profile}=reviewed
  let stop=null,attempted=false
  sending.current=true
  block(true);wait(true);error('');setProgress(null);setQueue(null)
  try{
   const runPreflight=preflight&&(async (options,seo)=>{
    setCheckingPreflight(true)
    try{return await preflight(options,seo)}catch{throw Error('preflight')}
    finally{setCheckingPreflight(false)}
   })
   const submitted=await publishAfterPreflight(runPreflight,job.options,job.seo,async ()=>{
    const files=job.parts.filter((_,i)=>i%2===1).map(src=>isAttachment(src)?src.slice(12):'')
    if(job.featuredSource)files.push(job.featuredSource.slice(12))
    setQueue(files)
    try{
     localStorage.writerSite=JSON.stringify(profile)
     localStorage.writerAccount=account
    }catch{}
    try{stop=await listen('publish-progress',ev=>{if(ev.payload?.id===draft.id)setProgress(ev.payload)})}catch{}
    // One request only: an unknown outcome becomes `pending` and is never resent automatically.
    attempted=true
    done(await invoke('publish',{job}))
    setReview(null)
   })
   if(!submitted)consent(false)
  }catch(e){
   const code=errorCode(e)
   error(code);consent(false);setReview(null)
   if(attempted||code==='pending')try{status(await invoke('remote',{id:draft.id}))}catch{}
  }
  finally{stop?.();sending.current=false;block(false);wait(false)}
 }
 const cats=categoryTree(meta?.categories)
 const current=meta?.post?.id===remote?.post?meta?.post:account===opened?.id&&remote?.post===linkCache?.id?linkCache:null
 const post=result||{...remote,link:current?.link||remote?.link,slug:current?.slug}
 const {link,estimated}=publicationLink(post,result?.slug??(touched.has("slug")?form.slug:current?.slug||form.slug),result?.permalinkTemplate??current?.permalinkTemplate)
 if(mergeConnection)return <Merge t={t} draft={draft} close={()=>setMergeConnection(null)} open={open} connection={mergeConnection} block={block}/>
 return <Modal close={close} locked={busy}><div className="publish-dialog"><h2>WordPress · {remote?.post?'#'+remote.post:t('新增內容','New content')}</h2>
 <p>{draft.title}</p>
 {result?<div className="success"><p>{result.matched?t('已核對遠端項目','Remote item verified'):t('網站已回覆','Server confirmed')} #{result.post} · {t(...(statusText[result.status]||[result.status,result.status]))}{!result.matched&&<> · {result.images} {t('張圖片','images')}</>}</p></div>:
 <form onSubmit={reviewed?send:reviewPublish}><fieldset disabled={busy}>
 {accounts.length>0&&<label className="account">{t('網站帳號','Site account')}<select value={account} onChange={e=>pick(e.target.value)}><option value="">{t('手動輸入（不使用已存帳號）','Manual entry (no saved account)')}</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.settings.site}</option>)}</select></label>}
 <div className="fields">{field('site','WordPress 安裝網址','WordPress installation URL','url','https://example.org/')}
 {field('user','使用者名稱','Username')}{field('password','應用程式密碼','Application password','password')}
 <label>{t('圖片上傳至','Send images to')}<select value={c.route} onChange={e=>route(e.target.value)}><option value="wp">{t('WordPress 媒體庫','WordPress media')}</option><option value="sftp">SFTP</option><option value="ftps">FTPS (explicit TLS)</option><option value="ftp">FTP</option></select></label>
 {file&&<>{field('host',c.route==='sftp'?'SFTP 主機':'FTP 主機',c.route==='sftp'?'SFTP host':'FTP host','text',c.route==='sftp'?'sftp.example.org':'ftp.example.org')}{field('port','連接埠','Port','number')}{field('login','登入帳號','Login')}{field('secret','登入密碼','Password','password')}{field('folder','現有目錄','Existing directory','text','/images')}{field('public','圖片公開網址','Public image base','url','https://cdn.example.org/images/')}</>}
 {c.route==='sftp'&&field('fingerprint','主機指紋（SHA256）','Host key (SHA256)','text','SHA256:…')}
 </div>
 {c.route==='sftp'&&<div className="hostkey"><button type="button" disabled={testing||!c.host.trim()} onClick={readHostKey}>{t('讀取主機指紋','Read host key')}</button>
  {hostKey&&<><code>{hostKey}</code><span>{t('請與主機商公布的指紋逐字核對後再釘選。','Compare it with the fingerprint your host publishes before pinning.')}</span><button type="button" onClick={()=>{set({...c,fingerprint:hostKey});consent(false)}}>{t('已核對，釘選','Matches, pin it')}</button></>}</div>}
 {file&&<label className="check"><input type="checkbox" checked={!!c.verify} onChange={e=>{set({...c,verify:e.target.checked});consent(false)}}/>{t('上傳後從公開網址讀回比對','Read back from the public URL after upload')}</label>}
 {c.route==='ftp'&&<p className="warn">{t('一般 FTP 以明文傳送帳密及圖片，建議使用 SFTP 或 FTPS。','Plain FTP sends unencrypted credentials and images. Prefer SFTP or FTPS.')}</p>}
 <p>{saved?t('密碼只在網址、使用者與傳輸方式完全相同時才由已存帳號帶入。','Remembered passwords are used only for the identical site, user and route.'):t('只記住連線設定，不儲存密碼。','Connection settings are remembered without passwords.')}</p>
 <div className="probe"><button type="button" disabled={busy||testing} onClick={check}>{testing?t('測試中…','Testing…'):t('測試連線（唯讀）','Test connection (read-only)')}</button>
 {probe&&<span className="success">{t('連線成功','Connected')}{probe.user?' · '+probe.user:''}{probe.ftp?' · '+c.route.toUpperCase()+' ✓':''}</span>}</div>

 </fieldset>
 {!pending&&<fieldset disabled={busy}>
 <label>{t('內容類型','Content type')}{remote?.post?<span>{kind}</span>:
  <input list="publish-kinds" required value={kind} onChange={e=>{setKind(e.target.value.trim());consent(false)}}/>}
  <datalist id="publish-kinds"><option value="post">{t('文章','Post')}</option><option value="page">{t('頁面','Page')}</option></datalist>
 </label>
 {!remote?.post&&<p className="hint">{t('自訂內容請輸入 WordPress 內容類型的代稱。','For custom content, enter its WordPress post type slug.')}</p>}
 <details ref={details} className="advanced"><summary>{t('進階設定','Advanced')}{touched.size>0&&<span className="badge">{touched.size}</span>}</summary>
  <div className="probe"><button type="button" disabled={loading} onClick={loadMeta}>{loading?t('讀取中…','Loading…'):meta?t('重新讀取網站資料','Reload site data'):t('讀取分類、標籤與作者（唯讀）','Load categories, tags and authors (read-only)')}</button>
  <button type="button" disabled={loading||!key} onClick={clear}>{t('清除本機發布設定','Clear local publish settings')}</button>
  {meta?.post&&<span>{t('已帶入遠端文章目前的設定','Filled from the remote post')}</span>}</div>
  <p className="hint">{t('只會送出你變更過的欄位；未變更的欄位保留網站上的值。','Only fields you change are sent; others keep their values on the site.')}</p>
  <div className="fields">
   <label>{t('代稱（網址）','Slug')}<input value={form.slug} onChange={e=>touch('slug',{slug:e.target.value})} placeholder="my-post"/></label>
   <label>{t('作者','Author')}<select value={form.author} disabled={!meta} onChange={e=>touch('author',{author:e.target.value})}><option value="">{t('不變更','Unchanged')}</option>{meta?.authors.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
   <label>{t('可見度','Visibility')}<select value={form.visibility} onChange={e=>touch('visibility',{visibility:e.target.value})}><option value="public">{t('公開','Public')}</option><option value="private">{t('私密','Private')}</option><option value="password">{t('密碼保護','Password protected')}</option></select></label>
   {form.visibility==='password'&&<label>{t('文章密碼','Post password')}<input type="password" value={form.password} maxLength={255} autoComplete="off" onChange={e=>touch('visibility',{password:e.target.value})}/></label>}
   <label>{t('排程時間（本機時間）','Schedule (local time)')}<span className="row"><input type="datetime-local" disabled={preserveDate} value={form.date} onChange={e=>touch('date',{date:e.target.value})}/>{form.date&&<button type="button" disabled={preserveDate} onClick={()=>touch('date',{date:''})}>{t('清除','Clear')}</button>}</span></label>
  </div>
  <label className="wide">{t('摘要','Excerpt')}<textarea rows={3} value={form.excerpt} onChange={e=>touch('excerpt',{excerpt:e.target.value})}/></label>
  <div className="terms"><div className="row"><span>{t('分類','Categories')}</span>
   {(meta||touched.has('categories'))&&<button type="button" onClick={()=>touch('categories',{categories:[],newCategories:'',categoryParent:'0',categoryParentName:''})}>{t('清空分類','Clear categories')}</button>}</div>
   {meta?<div className="cats">{cats.map(x=><label key={x.id} style={{paddingInlineStart:6+Math.min(x.depth,6)*14}}><input type="checkbox" checked={form.categories.includes(x.id)} onChange={e=>touch('categories',{categories:e.target.checked?[...form.categories,x.id]:form.categories.filter(id=>id!==x.id)})}/><span>{x.name}</span></label>)}</div>:<p className="hint">{t('先讀取網站資料才能勾選既有分類。','Load site data to choose existing categories.')}</p>}
   <NewCategories t={t} form={form} tree={cats} change={patch=>touch('categories',patch)}/>
  </div>
  <label className="wide">{t('標籤（以逗號分隔，可輸入新標籤）','Tags (comma separated, new ones allowed)')}<input list="publish-tags" value={form.tags} onChange={e=>touch('tags',{tags:e.target.value})}/></label>
  {(meta||touched.has('tags'))&&<button type="button" onClick={()=>touch('tags',{tags:'',tagIds:[]})}>{t('清空標籤','Clear tags')}</button>}
  {meta&&<datalist id="publish-tags">{meta.tags.map(x=><option key={x.id} value={x.name}/>)}</datalist>}
  {form.tagIds.length>0&&<p className="hint">{t('另保留未列出的標籤','Also keeps unlisted tags')} #{form.tagIds.join(', #')}</p>}
  <div className="featured"><span>{t('精選圖片','Featured image')}</span>
   {cropCopy&&<span className="chosen"><img src={cropCopy} alt=""/>{t('裁切副本','Cropped copy')}</span>}
   {!cropCopy&&(form.featured?<span className="chosen">{form.featured.thumb&&<img src={form.featured.thumb} alt=""/>}{form.featured.title||'#'+form.featured.id}</span>:<span className="hint">{touched.has('featured')?t('將移除','Will be removed'):t('不變更','Unchanged')}</span>)}
   <button type="button" disabled={cropBusy} onClick={()=>{if(picker){mediaRequest.current++;setPicker(null)}else browse(1,'')}}>{picker?t('關閉媒體庫','Close library'):t('從媒體庫選擇','Choose from library')}</button>
   {form.featured&&<button type="button" disabled={cropBusy} onClick={()=>{setFeaturedImage('');setCropCopy('');setCropSource('');touch('featured',{featured:null})}}>{t('移除','Remove')}</button>}
   {!file&&articleImages.length>0&&<label>{t('使用本文圖片','Use article image')}<select disabled={cropBusy} value={featuredImage} onChange={e=>{setFeaturedImage(e.target.value);setCropCopy('');setCropSource('');consent(false)}}>
    <option value="">{t('使用上方設定','Use the setting above')}</option>
    {articleImages.map((_,i)=><option key={i} value={i}>{t(`本文圖片 ${i+1}`,`Article image ${i+1}`)}</option>)}
   </select></label>}
  </div>
  {!file&&(featuredImage!==''||form.featured?.id||cropCopy)&&<button type="button" disabled={cropBusy||!!cropSource} onClick={previewFeatured}>{cropBusy?t('讀取中…','Loading…'):t('預覽與裁切','Preview and crop')}</button>}
  {cropCopy&&<button type="button" disabled={cropBusy} onClick={()=>{setCropCopy('');setCropSource('');consent(false)}}>{t('捨棄裁切副本','Discard cropped copy')}</button>}
  {cropSource&&<FeaturedCrop t={t} src={cropSource} close={()=>setCropSource('')} apply={src=>{setCropCopy(src);setCropSource('');consent(false)}}/>}
  {picker&&<div className="picker">
   <div className="row"><input value={picker.search} placeholder={t('搜尋媒體','Search media')} onChange={e=>{mediaRequest.current++;setPicker({...picker,search:e.target.value,busy:false})}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();browse(1)}}}/><button type="button" disabled={picker.busy} onClick={()=>browse(1)}>{t('搜尋','Search')}</button></div>
   {picker.busy?<p className="hint">{t('讀取中…','Loading…')}</p>:picker.items.length===0?<p className="hint">{t('沒有圖片','No images')}</p>:
   <div className="grid">{picker.items.map(m=><button type="button" key={m.id} className={form.featured?.id===m.id?'on':''} title={m.alt||m.title} disabled={cropBusy} onClick={()=>{setFeaturedImage('');setCropCopy('');setCropSource('');touch('featured',{featured:{id:m.id,thumb:m.thumb,title:m.title||'#'+m.id}})}}>{m.thumb?<img src={m.thumb} alt={m.alt||''}/>:<span>{m.title||'#'+m.id}</span>}</button>)}</div>}
   <div className="row"><button type="button" disabled={picker.busy||picker.page<=1} onClick={()=>browse(picker.page-1)}>‹</button><span>{picker.page} / {picker.pages}</span><button type="button" disabled={picker.busy||picker.page>=picker.pages} onClick={()=>browse(picker.page+1)}>›</button></div>
  </div>}
 </details>
 <details className="advanced"><summary>SEO</summary>
  <SeoPanel key={JSON.stringify([key,account,c.user,c.route,reset])} t={t} draft={draft} slug={touched.has('slug')?form.slug:current?.slug||form.slug} settings={c} accountId={account||null} value={Object.keys(seo).length?seo:meta?.post?.seo||{}} onChange={value=>{
   if(scope===requestScope.current)edit(()=>({seo:value}))
  }}/>
 </details>

 <select value={live?'publish':'draft'} onChange={e=>{const live=e.target.value==='publish';edit(()=>({live}))}}><option value="draft">{t('儲存至網站草稿','Save as remote draft')}</option><option value="publish">{t('發布（依可見度與排程）','Publish (per visibility and schedule)')}</option></select>
 {!!remote?.post&&<label className="check"><input type="checkbox" checked={preserveDate} onChange={e=>setKeepDate(e.target.checked)}/>{t('保留 WordPress 上的發布日期','Keep the WordPress publication date')}</label>}
 {reviewed&&<section className="publish-review" aria-label={t('發布前確認','Publish review')}>
  <h3>{t('將送出的欄位','Fields to send')}</h3>
  <dl>{changedFields(t,reviewed.job,draft.title,t(...statusText[mode]),meta).map(([label,value])=><React.Fragment key={label}>
   <dt>{label}</dt><dd>{value}</dd>
  </React.Fragment>)}</dl>
  <p role="status">{t(
   `新上傳 ${reviewed.estimate.newCount} 張 · 重複使用 ${reviewed.estimate.reusedCount} 張 · 預計上傳 ${reviewed.estimate.bytes.toLocaleString('zh-TW')} 位元組`,
   `${reviewed.estimate.newCount} new · ${reviewed.estimate.reusedCount} reused · ${reviewed.estimate.bytes.toLocaleString('en-US')} estimated upload bytes`)}</p>
  <label className="confirm"><input type="checkbox" checked={ok} onChange={e=>consent(e.target.checked)}/>{{draft:t('確認上傳圖片並寫入遠端草稿','Upload images and save remote draft'),publish:t('確認上傳圖片並公開發布文章','Upload images and publish publicly'),future:t('確認上傳圖片並排程發布','Upload images and schedule the post'),private:t('確認上傳圖片並私密發布','Upload images and publish privately')}[mode]}</label>
 </section>}
 {progress&&<p className="progress" role="status"><progress aria-label={t('圖片處理進度','Image progress')} max={Math.max(progress.total,1)} value={progress.stage==='post'?Math.max(progress.total,1):progress.done}/>{progressText(progress,t)}</p>}
 {!!queue?.length&&<ol className="publish-queue" aria-label={t('圖片佇列','Image queue')}>{queue.map((file,i)=>{
  const state=imageQueueStatus(i,progress)
  const label={queued:t('等待中','Queued'),active:busy?t('處理中','Processing'):t('未確認完成','Completion unconfirmed'),done:t('已處理','Processed')}[state]
  return <li key={i} data-state={state}><span>{file||t(`內嵌圖片 ${i+1}`,`Embedded image ${i+1}`)}</span><span>{label}</span></li>
 })}</ol>}
 <button className="primary" disabled={(!!reviewed&&!ok)||busy||loading||cropBusy||!!cropSource}>{estimating?t('正在估算上傳量…','Estimating uploads…'):checkingPreflight?t('發布前檢查中…','Checking preflight…'):busy?t('傳送中…','Sending…'):reviewed?verb:t('檢查發布內容','Review publish')}</button></fieldset>}</form>}
 {result?.requestedDate&&<p role="status" className={result.date===result.requestedDate?'success':'warn'}>
  {result.date===result.requestedDate?t('已保留 WordPress 發布時間','WordPress publication time preserved'):t('網站已接收文章，但未確認保留原發布時間。請到 WordPress 檢查，無須重送。','Post received, but the original publication time was not confirmed. Check WordPress before resubmitting.')}
  {' · '}{result.requestedDate} UTC
  {result.date&&result.date!==result.requestedDate&&<> → {result.date} UTC</>}
 </p>}
 {link&&<div className="link">{estimated&&<span>{t('預計網址（發布後生效）','Expected URL after publishing')}</span>}<code>{link}</code> <button onClick={()=>invoke('open_publication',{id:draft.id,link}).catch(()=>setLinkNote(t('無法開啟此網址','Cannot open this URL')))}>{t('開啟文章','Open post')}</button> <button onClick={()=>copyLink(link)}>{t('複製網址','Copy URL')}</button>
  {linkNote&&<span role="status">{linkNote}</span>}</div>}
 {(remote?.pending||msg==='pending')&&!result&&<div>
  {msg!=='pending'&&<p className="warn" role="status">{errorMessage(t,'pending')}</p>}
  <label>{t('WordPress 項目 ID','WordPress item ID')}<input type="number" min="1" step="1" value={remote?.post||candidate} disabled={busy||!!remote?.post} onChange={e=>{setCandidate(e.target.value);setMatchMessage('')}}/></label>
  <button disabled={busy||!Number.isSafeInteger(postId)||postId<1} onClick={matchPending}>{t('核對發布結果（唯讀）','Verify publish outcome (read-only)')}</button>
  {matchMessage&&<p className="warn" role="alert">{errorMessage(t,matchMessage)}</p>}
 </div>}
 {!result&&(msg==='conflict'||remote?.post&&!remote?.pending)&&open&&<button disabled={busy} onClick={compareRemote}>{t('比對並合併','Compare and merge')}</button>}
 {msg&&<p className="warn" role="alert">{errorMessage(t,msg)}</p>}
 {['conflict','pending','site'].includes(msg)&&<button onClick={copy}>{t('另存本機副本（不發布）','Save a new local copy only')}</button>}
 <button className={result?'primary':undefined} disabled={busy} onClick={close}>{result?t('繼續編輯','Continue editing'):t('關閉','Close')}</button></div></Modal>
}
