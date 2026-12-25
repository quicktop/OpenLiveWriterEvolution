// Site Manager logic (contract #09). Pure functions only: no DOM, no Tauri, no network.
// Backend commands (src/network/site.rs; camelCase args):
//  site_types({accountId}) -> {site,types:[{slug,base,name,hierarchical,taxonomies,revisions,linkable}],taxonomies:[{slug,base,name,hierarchical,types}]}
//  site_items({accountId,kind,status?,search?,page?}) -> {items:[{id,title,status,modified,date,slug,parent,link}],page,pages}
//  site_item({accountId,kind,id}) -> {id,title,html,status,modified,date,slug,link,terms,acf}
//  site_revisions({accountId,kind,id}) -> {revisions:[{id,author,date,title,html}]} newest first
//  site_import({accountId,kind,id,revision?}) -> {draft,linked}; current REST items can be linked
//  site_status({accountId,kind,id,status,date?,expect,confirm:true}) -> {id,status,modified,date}
//  site_acf({accountId,kind,id,fields,expect,confirm:true}) -> {id,acf,modified}
//  site_terms({accountId,taxonomy,search?,page?}) -> {terms:[{id,name,slug,description,parent,count}],hierarchical,page,pages}
//  site_term_save({accountId,taxonomy,term:{id?,name?,slug?,description?,parent?},confirm:true})
//  site_term_delete({accountId,taxonomy,id,expect,confirm:true}) -> {id,deleted}
// Every write is sent once; `unconfirmed` means the result is unknown and must be checked, never retried blindly.

export const STATUS_FILTERS=['any','publish','future','draft','pending','private']
export const SETTABLE=['draft','pending','private','publish','future']
export const MAX_SEARCH=200

export const messages={
 account:['帳號不存在，或已記住的密碼不再適用，請到「網站帳號」重新輸入。','Account not found or its remembered password no longer applies. Re-enter it in Site accounts.'],
 vault:['無法解密已記住的密碼，請到「網站帳號」重新輸入。','Cannot decrypt the remembered password. Re-enter it in Site accounts.'],
 settings:['此帳號缺少 WordPress 使用者名稱或應用程式密碼。','This account lacks a WordPress username or application password.'],
 url:['帳號的網站網址無效，請使用 HTTPS。','The account site URL is invalid. Use HTTPS.'],
 auth:['WordPress 拒絕登入，或此帳號沒有這項權限。','WordPress refused authentication or this permission.'],
 blocked:['網站主機或防火牆擋下了連線（HTTP 403），與帳號密碼無關。請主機商或防火牆外掛放行 Writer 與 wp-json。','The host or a firewall blocked the connection (HTTP 403). This is not a password problem. Ask your host, or set your security plugin, to allow Writer and wp-json.'],
 network:['連線失敗，請檢查網路與網站網址。','Connection failed. Check the network and site URL.'],
 http:['網站回傳錯誤，請確認 wp-json 與帳號權限。','The site returned an error. Check wp-json and account permissions.'],
 response:['網站未回傳可用的 REST 內容。','Unexpected REST response.'],
 kind:['網站不支援這個內容類型的 REST 管理。','This content type is not manageable over REST.'],
 taxonomy:['網站不支援這個分類法的 REST 管理。','This taxonomy is not manageable over REST.'],
 options:['篩選條件無效。','Invalid filter.'],
 post:['找不到這個項目。','Item not found.'],
 date:['排程時間無效，必須是未來的時間。','Invalid schedule time. It must be in the future.'],
 fields:['ACF 欄位無效，只能修改網站已提供的欄位。','Invalid ACF fields. Only fields the site exposes can be changed.'],
 acf:['此項目沒有透過 REST 提供 ACF 欄位。','This item exposes no ACF fields over REST.'],
 term:['分類項目資料無效。','Invalid term.'],
 confirm:['寫入前需要確認。','Writes need confirmation.'],
 conflict:['網站上的內容在你查看後已變更，未寫入。請重新載入。','The item changed on the site since you viewed it. Nothing was written. Reload.'],
 rejected:['網站拒絕了這項變更。','The site rejected this change.'],
 missing:['網站上已找不到這個項目。','The item no longer exists on the site.'],
 unconfirmed:['未收到網站確認，變更可能已套用也可能沒有。請重新載入檢查，不要直接重試。','No confirmation from the site: the change may or may not have applied. Reload and check before trying again.'],
 disk:['無法寫入本機文章庫。','Cannot write to the local library.'],
 busy:['忙碌中，請稍後再試。','Busy. Try again.'],
 unknown:['發生未預期的錯誤。','Unexpected error.']
}
export const code=e=>{const s=String(e?.message??e??'').trim();return /^[a-z_]{2,24}$/.test(s)?s:'unknown'}
export const errorText=(t,e)=>t(...(messages[code(e)]||messages.unknown))

export const statusNames={
 any:['全部','All'],publish:['已發布','Published'],future:['已排程','Scheduled'],draft:['草稿','Draft'],
 pending:['待審閱','Pending review'],private:['私人','Private']
}
export const statusLabel=(t,s)=>statusNames[s]?t(...statusNames[s]):String(s||'?')

const text=v=>typeof v==='string'?v:v==null?'':String(v)
const posInt=v=>{const n=Math.floor(Number(v));return Number.isFinite(n)&&n>0?n:0}

/** Arguments for site_items with a normalised status, search and page. */
export function itemArgs(accountId,kind,{status='any',search='',page=1}={}){
 return {
  accountId:text(accountId),kind:text(kind),
  status:STATUS_FILTERS.includes(status)?status:'any',
  search:text(search).replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,MAX_SEARCH),
  page:Math.min(1000,Math.max(1,posInt(page)||1))
 }
}
/** Current items can be linked when their type exposes a supported route. */
export const linksOnImport=(kind,revision,linkable=true)=>!!kind&&!revision&&linkable

// ---- Dates (WordPress *_gmt values are UTC without a zone) ---------------------------------
const pad=n=>String(n).padStart(2,'0')
/** `<input type=datetime-local>` value (local time) -> UTC `YYYY-MM-DDTHH:MM:SS`, or '' if invalid. */
export function toUtc(local){
 const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text(local))
 if(!m)return ''
 const d=new Date(+m[1],m[2]-1,+m[3],+m[4],+m[5],+(m[6]||0))
 if(Number.isNaN(d.getTime())||d.getFullYear()!==+m[1]||d.getMonth()!==m[2]-1||d.getDate()!==+m[3])return ''
 return `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
}
/** UTC `YYYY-MM-DDTHH:MM:SS` -> local display string. */
export function when(gmt,en){
 const s=text(gmt)
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s))return ''
 const d=new Date(s.endsWith('Z')?s:s+'Z')
 return Number.isNaN(d.getTime())?'':d.toLocaleString(en?'en-US':'zh-TW',{dateStyle:'medium',timeStyle:'short'})
}
export function countText(n,en){
 return new Intl.NumberFormat(en?'en-US':'zh-TW').format(Number(n)||0)
}
export const isFuture=(utc,now=Date.now())=>!!utc&&new Date(utc+'Z').getTime()>now

/** Validates a status change; returns an error code or '' when it may be sent. */
export function statusProblem(status,date,now=Date.now()){
 if(!SETTABLE.includes(status))return 'options'
 if(status==='future'&&!isFuture(date,now))return 'date'
 return ''
}

// ---- ACF ------------------------------------------------------------------------------------
/** Editable text of an ACF value: strings as is, anything else as JSON. */
export const acfText=v=>typeof v==='string'?v:JSON.stringify(v??null)
/**
 * Fields whose edited text differs from the original. Non-string originals must stay valid JSON.
 * Returns {fields, error} where error is the first invalid key or ''.
 */
export function acfChanges(original,edits){
 const fields={}
 if(!original||typeof original!=='object')return {fields,error:''}
 for(const [k,t] of Object.entries(edits||{})){
  if(!Object.hasOwn(original,k))continue
  const before=original[k]
  if(acfText(before)===t)continue
  if(typeof before==='string'){fields[k]=t;continue}
  try{fields[k]=JSON.parse(t)}catch{return {fields:{},error:k}}
 }
 return {fields,error:''}
}

// ---- Terms ----------------------------------------------------------------------------------
/** Normalised term payload. An empty slug is never sent (WordPress would regenerate it); on update an empty description or parent 0 are explicit clears. */
export function termPayload(form,hierarchical){
 const id=posInt(form?.id)
 const out={}
 if(id)out.id=id
 const name=text(form?.name).trim()
 if(name)out.name=name
 const slug=text(form?.slug).trim()
 if(slug)out.slug=slug
 const description=text(form?.description)
 if(description||id)out.description=description
 if(hierarchical){const p=posInt(form?.parent);if(p||id)out.parent=p}
 return out
}
export function termProblem(p){
 if(!p.id&&!p.name)return 'term'
 if(p.name!==undefined&&(p.name.length>200||/[\u0000-\u001f]/.test(p.name)))return 'term'
 if(p.slug&&/[\/?#\u0000-\u001f]/.test(p.slug))return 'term'
 if(p.id&&p.parent===p.id)return 'term'
 return ''
}
/** Depth-first order with depth for hierarchical lists; orphans and cycles stay at top level. */
export function termTree(terms){
 const list=Array.isArray(terms)?terms.filter(t=>t&&posInt(t.id)):[]
 const ids=new Set(list.map(t=>t.id)),kids=new Map(),out=[],seen=new Set()
 for(const t of list){const p=ids.has(t.parent)&&t.parent!==t.id?t.parent:0;if(!kids.has(p))kids.set(p,[]);kids.get(p).push(t)}
 const walk=(p,depth)=>{for(const t of kids.get(p)||[]){if(seen.has(t.id))continue;seen.add(t.id);out.push({...t,depth});walk(t.id,depth+1)}}
 walk(0,0)
 for(const t of list)if(!seen.has(t.id)){seen.add(t.id);out.push({...t,depth:0});walk(t.id,1)}
 return out
}
/** Descendant ids of `id` (to keep a term from becoming its own ancestor). */
export function descendants(terms,id){
 const out=new Set([id]);let grew=true
 while(grew){grew=false;for(const t of terms||[])if(out.has(t.parent)&&!out.has(t.id)){out.add(t.id);grew=true}}
 out.delete(id);return out
}

// ---- Confirmation texts -----------------------------------------------------------------------
export function confirmText(t,action,detail={}){
 const name=text(detail.name)||t('（無標題）','(untitled)')
 switch(action){
  case 'status':return t(`確定要把「${name}」改為「${statusLabel(t,detail.status)}」？這會立即寫入網站。`,`Change “${name}” to “${statusLabel(t,detail.status)}”? This writes to the site immediately.`)
  case 'acf':return t(`確定要更新「${name}」的 ${detail.count} 個 ACF 欄位（${detail.keys}）？`,`Update ${detail.count} ACF field(s) (${detail.keys}) of “${name}”?`)
  case 'term-new':return t(`確定要在網站上新增分類項目「${name}」？`,`Create the term “${name}” on the site?`)
  case 'term-edit':return t(`確定要更新網站上的分類項目「${name}」？`,`Update the term “${name}” on the site?`)
  case 'term-delete':return t(`確定要永久刪除分類項目「${name}」？WordPress 的分類項目沒有回收桶，無法復原。`,`Permanently delete the term “${name}”? Terms have no trash; this cannot be undone.`)
  default:return t('確定要寫入網站？','Write to the site?')
 }
}
