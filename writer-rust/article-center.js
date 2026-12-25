// Article Center logic (contract #03). Pure functions only: no DOM, no Tauri, no network.
// Backend commands used by ArticleCenter.jsx (camelCase args exactly as in the contract):
//  center_list({accountId,kind,offset,limit,cached}) -> {posts,more}
//  center_search({accountId,kind,field,query,offset,limit}) -> {posts,more}
//  center_update({accountId,kind,id,modified,changes,confirm:true}) -> updated row
//  center_trash({accountId,kind,id,modified,restore,confirm:true}) -> updated row

import {parseFragment} from 'parse5'

export const PAGE=30
export const MAX_QUERY=200
export const MAX_LIMIT=100
/** Above this many line pairs the diff falls back to a coarse "all removed / all added" view. */
export const DIFF_CELLS=4_000_000

export const messages={
 slug:['請輸入網址代稱，且不要包含空格、斜線、問號或井字號。','Enter a slug without spaces, slashes, question marks, or hash signs.'],
 date:['請確認 UTC 日期時間符合項目的發布狀態。','Check that the UTC date and time match the item’s publication status.'],
 forbidden:['WordPress 拒絕存取。請在網站帳號測試連線，並確認帳號有讀取或編輯權限。','WordPress denied access. Test the connection in Site accounts and verify read or edit permissions.'],
 blocked:['網站主機或防火牆擋下了連線（HTTP 403），與帳號密碼無關。請主機商或防火牆外掛放行 Writer 與 wp-json。','The host or a firewall blocked the connection (HTTP 403). This is not a password problem. Ask your host, or set your security plugin, to allow Writer and wp-json.'],
 rate_limited:['請求過於頻繁，請稍後再試。','Too many requests. Try again later.'],
 server:['WordPress 伺服器發生錯誤，請稍後再試。','The WordPress server returned an error. Try again later.'],
 redirect:['網站要求重新導向，請在網站帳號確認最終網址。','The site redirected the request. Verify the final URL in Site accounts.'],
 rejected:['WordPress 拒絕這項操作，請檢查欄位及網站設定。','WordPress rejected the operation. Check the fields and site settings.'],
 slug_taken:['WordPress 使用了不同的網址代稱。請先重新同步，再確認要使用的代稱。','WordPress used a different slug. Sync first, then check which slug to use.'],
 unconfirmed:['無法確認 WordPress 是否已更新。請先重新同步並檢查結果。','WordPress may have applied the update. Sync and check the result before trying again.'],
 unverified:['無法驗證 WordPress 上的變更。請先重新同步並檢查結果。','The WordPress change could not be verified. Sync and check the result before trying again.'],
 status:['此項目目前無法編輯。請重新同步並檢查狀態。','This item cannot be edited in its current state. Sync and check its status.'],
 trash_disabled:['此網站停用了 WordPress 回收桶。請在網站啟用回收桶後再試。','This site has disabled WordPress Trash. Enable Trash in WordPress before trying again.'],
 method:['網站拒絕此 REST 操作。請檢查安全性外掛及 REST API 設定。','The site blocked this REST operation. Check its security plugins and REST API settings.'],
 deleted:['WordPress 回報項目已刪除。請到網站核對結果。','WordPress reported the item deleted. Verify the outcome on the site.'],
 modified:['缺少網站版本。請重新同步後再編輯。','The item is missing its site revision. Sync before editing.'],
 options:['請檢查欄位值，或縮小讀取範圍後重試。','Check the field values or retry with a smaller range.'],
 terms:['請以逗號分隔正整數 ID。','Enter positive IDs separated by commas.'],
 empty_categories:['變更分類時，至少需要保留一個分類。','Keep at least one category when changing categories.'],
 unsupported:['目前版本不支援這項操作。請更新應用程式。','This operation is unavailable in this build. Update the application.'],
 unchanged:['沒有要儲存的變更。','There are no changes to save.'],
 search_id:['請輸入正整數 WordPress ID。','Enter a positive WordPress item ID.'],
 featured_media:['請輸入媒體庫 ID，或輸入 0 移除精選圖片。','Enter a media library ID or 0 to remove the featured image.'],
 disk:['無法讀寫本機文章庫。','Cannot read or save the local library.'],
 busy:['文章庫忙碌中，請稍後再試。','The library is busy. Try again.'],
 missing:['找不到這篇草稿，可能已被刪除。','Draft not found. It may have been deleted.'],
 query:['搜尋字詞無效。','Invalid search terms.'],
 account:['帳號不存在，或已記住的密碼不再適用，請到「網站帳號」重新輸入密碼。','Account not found or its remembered password no longer applies. Re-enter it in Site accounts.'],
 vault:['無法解密已記住的密碼，請到「網站帳號」重新輸入。','Cannot decrypt the remembered password. Re-enter it in Site accounts.'],
 settings:['此帳號缺少 WordPress 使用者名稱或應用程式密碼。','This account lacks a WordPress username or application password.'],
 url:['帳號的網站網址無效，請使用 HTTPS。','The account site URL is invalid. Use HTTPS.'],
 auth:['WordPress 拒絕登入或讀取。','WordPress refused authentication or read access.'],
 network:['連線失敗，請檢查網路與網站網址。','Connection failed. Check the network and site URL.'],
 http:['網站回傳 HTTP 錯誤，無法讀取資料。','The site returned an HTTP error.'],
 response:['網站未回傳可用的 REST 內容。','Unexpected REST response.'],
 site:['這篇草稿的待確認發布屬於其他網站。','The pending publish of this draft belongs to another site.'],
 mismatch:['標題或內容與網站文章不完全相同，未建立連結。請先比對差異。','Title or content differs from the site post. Not linked. Review the differences first.'],
 pending:['這篇草稿沒有待確認的發布，或已連結其他文章。','This draft has no pending publish or is already linked.'],
 linked:['這篇網站文章已連結到其他本機草稿。','This site post is already linked to another local draft.'],
 conflict:['網站或草稿版本已變更，請重新開啟。','The post or draft changed. Reopen it.'],
 stale:['草稿已變更，請重新整理後再試。','The draft changed. Refresh and try again.'],
 post:['網站上找不到這篇文章，請重新同步。','Post not found on the site. Sync again.'],
 unknown:['發生未預期的錯誤。','Unexpected error.']
}
export const code=e=>{const s=String(e?.message??e??'').trim();return /^command (center_search|center_trash) not found$/i.test(s)?'unsupported':/^[a-z_]{2,24}$/.test(s)?s:'unknown'}
export function errorText(t,e){
 const match=/^(posts|pages):([1-9][0-9]{0,2}):([3-5][0-9]{2})$/.exec(String(e?.message??e))
 if(!match){const key=code(e);return t(...(Object.hasOwn(messages,key)?messages[key]:messages.unknown))}
 const [,kind,page,status]=match,n=Number(status)
 const hint=n<400?t('網站要求轉址，請核對帳號中的最終網站網址。','Redirect blocked. Check the final site URL in Accounts.')
  :n===401||n===403?t('網站拒絕讀取，請在帳號管理測試連線。','Access denied. Test the connection in Accounts.')
  :n===404?t(kind==='pages'?'找不到頁面 API，請確認 WordPress 安裝網址及固定網址設定。':'找不到文章 API，請確認 WordPress 安裝網址及固定網址設定。',kind==='pages'?'Pages API not found. Check the WordPress installation URL and permalinks.':'Posts API not found. Check the WordPress installation URL and permalinks.')
  :n===429?t('請求次數過多，請稍後再試。','Too many requests. Try again later.')
  :n>=500?t('網站伺服器發生錯誤，請稍後再試。','Server error. Try again later.')
  :t('網站未接受文章查詢。','The site rejected the posts query.')
 return t(`文章清單第 ${page} 頁讀取失敗（HTTP ${status}）。`,`Could not load ${kind} page ${page} (HTTP ${status}). `)+hint
}

export function syncNotes(t,warnings=[]){
 const names={categories:t('分類','categories'),tags:t('標籤','tags'),media:t('縮圖','thumbnails')}
 const missing=warnings.filter(([key])=>Object.hasOwn(names,key)).map(([key,n])=>names[key]+(Number.isInteger(n)&&n>=300&&n<600?' (HTTP '+n+')':''))
 return [missing.length?t('未取得'+missing.join('、')+'。','Unavailable: '+missing.join(', ')+'.'):'',
  warnings.some(([key])=>key==='statuses')?t('網站僅接受指定狀態，已改查五種標準文章狀態。','Using five standard post statuses because the site rejected “any”.'):''].filter(Boolean).join(' ')
}

export const statusNames={
 publish:['已發布','Published'],future:['已排程','Scheduled'],draft:['草稿','Draft'],
 pending:['待審閱','Pending review'],private:['私人','Private'],trash:['回收桶','Trash']
}
export const statusLabel=(t,s)=>Object.hasOwn(statusNames,s)?t(...statusNames[s]):String(s||'?')

// ---- Local search paging -----------------------------------------------------------------
export function searchArgs(query,offset=0,limit=PAGE){
 const q=String(query??'').replace(/\s+/g,' ').trim().slice(0,MAX_QUERY)
 const o=Math.max(0,Math.floor(Number(offset)||0))
 const l=Math.min(MAX_LIMIT,Math.max(1,Math.floor(Number(limit)||PAGE)))
 return {query:q,offset:o,limit:l}
}
export function serverSearchArgs(accountId,kind,field,query,offset,limit){
 const q=String(query??'').trim().slice(0,MAX_QUERY)
 if(field==='id'&&(!/^\d+$/.test(q)||!Number.isSafeInteger(+q)||+q<1))throw 'search_id'
 if(field==='slug'&&(!q||/[\s/\\?#,]/.test(q)))throw 'slug'
 if(field!=='trash'&&!q)throw 'query'
 return {accountId,kind,field,query:q,offset,limit}
}

export const COLUMN_PREFS='writer.articleCenter.columns'
export const columns={
 title:{label:['文章標題','Post title'],width:300,visible:true},
 status:{label:['狀態','Status'],width:100,visible:true},
 categories:{label:['分類','Category'],width:140,visible:true},
 updated:{label:['最後更新','Last updated'],width:190,visible:true},
 id:{label:['WordPress ID','WordPress ID'],width:100},
 slug:{label:['網址代稱','Slug'],width:160},
 excerpt:{label:['摘要','Excerpt'],width:240},
}
export const defaultSort={key:'updated',dir:-1}
export function columnPrefs(value){
 return Object.fromEntries(Object.entries(columns).map(([key,col])=>{
  const choice=value?.[key]
  return [key,{
   visible:key==='title'||(typeof choice?.visible==='boolean'?choice.visible:!!col.visible),
   width:Number.isFinite(choice?.width)?Math.max(80,Math.min(600,Math.round(choice.width))):col.width
  }]
 }))
}
export function sortRows(rows,{key,dir},t,en){
 const collator=new Intl.Collator(en?'en':'zh-TW',{numeric:true,sensitivity:'base'})
 const value=row=>key==='status'?statusLabel(t,row.status||'draft')
  :key==='categories'?row.categories?.join(', ')||''
  :key==='excerpt'?textOf(row.excerpt)
  :row[key]??''
 return [...rows].sort((a,b)=>{
  const x=value(a),y=value(b)
  return dir*(typeof x==='number'&&typeof y==='number'?x-y:collator.compare(x,y))
 })
}
const text=v=>typeof v==='string'?v:v==null?'':String(v)
const ids=v=>Array.isArray(v)?[...new Set(v.filter(id=>Number.isSafeInteger(id)&&id>0))]:[]
const list=v=>Array.isArray(v)?v.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim()):[]

export function localRows(rows){
 if(!Array.isArray(rows))return []
 return rows.filter(r=>r&&typeof r.id==='string'&&r.id).map(r=>({
  id:r.id,title:text(r.title),updated:Number(r.updated)||0,revision:Number(r.revision)||0,excerpt:text(r.excerpt)
 }))
}
/** Append a page, replacing the list when it is the first page; never duplicates ids. */
export function mergePage(current,rows,offset){
 const base=offset>0?current:[]
 const seen=new Set(base.map(r=>r.id))
 return base.concat(rows.filter(r=>!seen.has(r.id)&&seen.add(r.id)))
}
export const hasMore=(rows,limit)=>Array.isArray(rows)&&rows.length>=limit

// ---- Remote posts ------------------------------------------------------------------------
export function remoteRows(posts){
 if(!Array.isArray(posts))return []
 const seen=new Set()
 return posts.filter(p=>p&&Number.isSafeInteger(p.id)&&p.id>0&&!seen.has(p.id)&&seen.add(p.id)).map(p=>({
  id:p.id,title:text(p.title),html:text(p.html),status:text(p.status),updated:text(p.updated),
  categories:list(p.categories),tags:list(p.tags),
  categoryIds:ids(p.categoryIds),tagIds:ids(p.tagIds),
  modified:text(p.modified),date:text(p.date),slug:text(p.slug),link:text(p.link),
  excerpt:typeof p.excerpt==='string'?p.excerpt:undefined,
  featuredMedia:Number.isSafeInteger(p.featuredMedia)&&p.featuredMedia>=0?p.featuredMedia:undefined,
  previousStatus:text(p.previousStatus)
 }))
}
/** WordPress returns date_gmt without a zone. Inputs also use UTC. */
export function editValues(row){
 return {title:row.title,excerpt:row.excerpt??'',featuredMedia:row.featuredMedia==null?'':String(row.featuredMedia),
  slug:row.slug,date:row.date.replace(/Z$/,'').slice(0,19),categories:row.categoryIds.join(', '),tags:row.tagIds.join(', ')}
}

export function quickChanges(row,values){
 const before=editValues(row),changes={}
 if(typeof values.title==='string'&&values.title!==before.title)changes.title=values.title
 if(typeof values.excerpt==='string'&&values.excerpt!==before.excerpt)changes.excerpt=values.excerpt
 if(typeof values.featuredMedia==='string'&&values.featuredMedia.trim()!==before.featuredMedia){
  const value=values.featuredMedia.trim()
  if(!/^\d+$/.test(value)||!Number.isSafeInteger(+value))throw 'featured_media'
  if(+value!==row.featuredMedia)changes.featured_media=+value
 }
 if(values.slug.trim()!==before.slug){
  const slug=values.slug.trim()
  if(!slug||/[\s/\\?#]/.test(slug))throw 'slug'
  changes.slug=slug
 }
 const date=values.date.length===16?values.date+':00':values.date
 if(date!==before.date){
  const utc=new Date(date+'Z')
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(date)||!Number.isFinite(+utc)||utc.toISOString().slice(0,19)!==date)throw 'date'
  changes.date_gmt=date
 }
 for(const key of ['categories','tags']){
  const value=values[key].trim()
  if(value===before[key])continue
  const tokens=value?value.split(',').map(v=>v.trim()):[]
  if(key==='categories'&&!tokens.length)throw 'empty_categories'
  if(tokens.some(v=>!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v))||Number(v)<1))throw 'terms'
  const next=ids(tokens.map(Number))
  const original=key==='categories'?row.categoryIds:row.tagIds
  if(next.length!==original.length||next.some(id=>!original.includes(id)))changes[key]=next
 }
 return changes
}
const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '}
/** Plain text of untrusted HTML for searching and excerpts; never rendered as markup. */
export function textOf(html){
 return text(html)
  .replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi,' ')
  .replace(/<!--[\s\S]*?-->/g,' ')
  .replace(/<[^>]*>/g,' ')
  .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(m,e)=>{
   if(e[0]==='#'){const n=e[1]==='x'||e[1]==='X'?parseInt(e.slice(2),16):parseInt(e.slice(1),10);return n>0&&n<=0x10ffff?String.fromCodePoint(n):' '}
   return entities[e.toLowerCase()]??m
  })
  .replace(/\s+/g,' ').trim()
}
export const excerpt=(html,n=140)=>{const s=textOf(html);return s.length>n?s.slice(0,n-1)+'…':s}

function count(posts,key){
 const m=new Map()
 for(const p of posts)for(const v of key==='status'?[p.status]:p[key])if(v)m.set(v,(m.get(v)||0)+1)
 return [...m].sort((a,b)=>a[0].localeCompare(b[0])).map(([value,n])=>({value,count:n}))
}
export const facets=posts=>({status:count(posts,'status'),categories:count(posts,'categories'),tags:count(posts,'tags')})

/** Filter by free text (all words, title + plain text) and exact status / category / tag. */
export function filterRemote(posts,{query='',status='',category='',tag='',from='',through=''}={}){
 const words=text(query).toLowerCase().split(/\s+/).filter(Boolean)
 return posts.filter(p=>{
  if(status&&p.status!==status)return false
  if(category&&!p.categories.includes(category))return false
  if(tag&&!p.tags.includes(tag))return false
  const day=p.date?.slice(0,10)
  if((from||through)&&(!day||(from&&day<from)||(through&&day>through)))return false
  if(!words.length)return true
  const hay=(p.title+' '+textOf(p.html)).toLowerCase()
  return words.every(w=>hay.includes(w))
 })
}

const localeOf=en=>en?'en-US':'zh-TW'
/** Epoch milliseconds or WordPress GMT / ISO strings; zoneless values are UTC. */
export function instant(v){
 if(v===''||v==null)return null
 const d=typeof v==='number'?new Date(v):new Date(/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(v)?v+'Z':v)
 return Number.isNaN(d.getTime())?null:d
}
/** Accepts epoch milliseconds or an ISO/WordPress date string; returns '' when unknown. */
export function when(v,en){
 if(v===''||v==null)return ''
 const d=instant(v)
 if(!d)return text(v)
 return d.toLocaleString(localeOf(en),{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})
}
/** Compact list stamp that follows the UI locale and the same instant as `when`. */
export function stamp(v,en){
 if(!v)return ''
 const d=instant(v)
 if(!d)return ''
 return d.toLocaleString(localeOf(en),{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:!!en})
}
/** Clock time for “last sync”, locale-aware. */
export function clock(v,en){
 if(!v)return ''
 const d=instant(v)
 if(!d)return ''
 return d.toLocaleTimeString(localeOf(en),{hour:'2-digit',minute:'2-digit',hour12:!!en})
}
export function countText(n,en){
 return new Intl.NumberFormat(localeOf(en)).format(Number(n)||0)
}

// ---- Diff --------------------------------------------------------------------------------
const diffBlocks=new Set(['p','h1','h2','h3','h4','h5','h6','li','pre','figure','table','hr'])
/** Keep inline markup and line breaks within each paragraph or standalone block. */
export function htmlLines(html){
 const source=text(html).replace(/\r\n?/g,'\n')
 const doc=parseFragment(source,{sourceCodeLocationInfo:true})
 const chunks=[]
 const addLines=part=>{for(const line of part.split('\n'))chunks.push(line)}
 let cursor=0
 function visit(node){
  const loc=node.sourceCodeLocation
  if(loc&&diffBlocks.has(node.tagName)&&loc.startOffset>=cursor){
   addLines(source.slice(cursor,loc.startOffset))
   chunks.push(source.slice(loc.startOffset,loc.endOffset))
   cursor=loc.endOffset
   return
  }
  node.childNodes?.forEach(visit)
 }
 visit(doc)
 addLines(source.slice(cursor))
 return chunks.map(s=>s.trim()).filter(Boolean)
}
/** Line diff via LCS after trimming the common prefix/suffix. ops: {op:'='|'-'|'+',text}. */
export function diffLines(a,b,cells=DIFF_CELLS){
 let s=0,ea=a.length,eb=b.length
 while(s<ea&&s<eb&&a[s]===b[s])s++
 while(ea>s&&eb>s&&a[ea-1]===b[eb-1]){ea--;eb--}
 const head=a.slice(0,s).map(t=>({op:'=',text:t})),tail=a.slice(ea).map(t=>({op:'=',text:t}))
 const x=a.slice(s,ea),y=b.slice(s,eb),n=x.length,m=y.length
 let mid=[],coarse=false
 if(!n||!m||n*m>cells){
  coarse=!!(n&&m)
  mid=x.map(t=>({op:'-',text:t})).concat(y.map(t=>({op:'+',text:t})))
 }else{
  const w=m+1,L=new (Math.min(n,m)>65535?Uint32Array:Uint16Array)((n+1)*w)
  for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)L[i*w+j]=x[i]===y[j]?L[(i+1)*w+j+1]+1:Math.max(L[(i+1)*w+j],L[i*w+j+1])
  let i=0,j=0
  while(i<n&&j<m){
   if(x[i]===y[j]){mid.push({op:'=',text:x[i]});i++;j++}
   else if(L[(i+1)*w+j]>=L[i*w+j+1])mid.push({op:'-',text:x[i++]})
   else mid.push({op:'+',text:y[j++]})
  }
  while(i<n)mid.push({op:'-',text:x[i++]})
  while(j<m)mid.push({op:'+',text:y[j++]})
 }
 const ops=head.concat(mid,tail)
 return {ops,added:ops.filter(o=>o.op==='+').length,removed:ops.filter(o=>o.op==='-').length,coarse}
}
/** Collapse unchanged runs longer than 2*context+1 into {op:'…',count}. */
export function hunks(ops,context=2){
 const out=[]
 for(let i=0;i<ops.length;){
  if(ops[i].op!=='='){out.push(ops[i++]);continue}
  let j=i;while(j<ops.length&&ops[j].op==='=')j++
  const run=ops.slice(i,j),lead=i===0?0:context,trail=j===ops.length?0:context
  if(run.length>lead+trail+1)out.push(...run.slice(0,lead),{op:'…',count:run.length-lead-trail},...run.slice(run.length-trail))
  else out.push(...run)
  i=j
 }
 return out
}
/** Exact comparison mirrors the backend reconcile rule; `spacing` flags whitespace-only HTML changes. */
export function compare(local,remote){
 if(!local||!remote)return null
 const title=local.title===remote.title,html=local.html===remote.html
 const flat=s=>text(s).replace(/\s+/g,' ').replace(/>\s+</g,'><').trim()
 const diff=html?{ops:htmlLines(local.html).map(t=>({op:'=',text:t})),added:0,removed:0,coarse:false}:diffLines(htmlLines(local.html),htmlLines(remote.html))
 return {title,html,exact:title&&html,spacing:!html&&flat(local.html)===flat(remote.html),diff}
}

// ---- Link state between a local draft and a remote post ---------------------------------
export function sameSite(a,b){
 const norm=v=>{try{const u=new URL(text(v));return (u.origin+u.pathname).replace(/\/+$/,'').toLowerCase()}catch{return ''}}
 const x=norm(a),y=norm(b)
 return !!x&&x===y
}
/**
 * status: remote({id}) result {site,post,pending}; site: selected account site; postId: selected post.
 * Returns 'pending' | 'linked' | 'other' | 'elsewhere' | 'none'.
 */
export function linkState(status,site,postId){
 if(!status||(status.kind&&status.kind!=='post'))return 'none'
 if(status.site&&site&&!sameSite(status.site,site))return 'elsewhere'
 if(status.pending)return 'pending'
 if(status.post>0)return status.post===postId?'linked':'other'
 return 'none'
}
export const canReconcile=(status,site,local,remote)=>!!(local&&remote&&linkState(status,site,remote.id)==='pending')
