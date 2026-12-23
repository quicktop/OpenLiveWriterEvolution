// Advanced publish form helpers (no React, testable with node --test).
// 進階發布表單的純函式：只送出使用者動過的欄位，規則與 src/network/advanced.rs 相同。

/** Split "a, b，c、d" into unique trimmed names (case-insensitive). */
export function termNames(text){
 const seen=new Set(),out=[]
 for(const raw of String(text||'').split(/[,，、\n]/)){
  const n=raw.trim()
  if(n&&!seen.has(n.toLowerCase())){seen.add(n.toLowerCase());out.push(n)}
 }
 return out
}
/** Names to term refs: an existing term (by name, case-insensitive) becomes its id. */
export function termRefs(names,known=[]){
 const byName=new Map(known.map(k=>[String(k.name).toLowerCase(),k.id]))
 const out=[]
 for(const n of names){
  const ref=byName.get(n.toLowerCase())??n
  if(!out.includes(ref))out.push(ref)
 }
 return out
}
const pad=n=>String(n).padStart(2,'0')
/** `datetime-local` value (local time) to UTC `YYYY-MM-DDTHH:MM:SS`; '' stays ''. */
export function toGmt(local){
 if(!local)return ''
 const d=new Date(local)
 if(Number.isNaN(d.getTime()))throw Error('date')
 return d.toISOString().slice(0,19)
}
/** UTC `YYYY-MM-DDTHH:MM:SS` to a `datetime-local` value. */
export function fromGmt(gmt){
 if(!gmt)return ''
 const d=new Date(gmt+'Z')
 if(Number.isNaN(d.getTime()))return ''
 return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export const blankForm={categories:[],newCategories:'',categoryParent:'0',categoryParentName:'',tags:'',tagIds:[],author:'',slug:'',excerpt:'',visibility:'public',password:'',date:'',featured:null}

const fields={
 categories:['categories','newCategories','categoryParent','categoryParentName'],tags:['tags','tagIds'],author:['author'],
 slug:['slug'],excerpt:['excerpt'],visibility:['visibility'],date:['date'],featured:['featured']
}
const isId=id=>Number.isSafeInteger(id)&&id>0

export function publishPreferencesKey(id,site){
 if(!id||!site)return null
 try{
  const url=new URL(site)
  if(url.protocol!=='https:'||url.username||url.password||/[?#]/.test(url.href))return null
  const installation=url.href.endsWith('/')?url.href:url.href+'/'
  return 'writerPublish:v1:'+JSON.stringify([id,installation])
 }catch{return null}
}

function cleanPreferences({form={},touched=[],seo={},live=false}={}){
 const edits={}
 const keys=[]
 for(const key of Array.from(touched)){
  if(!Object.hasOwn(fields,key)||keys.includes(key))continue
  keys.push(key)
  for(const field of fields[key]){
   const value=form[field]
   if(Array.isArray(blankForm[field]))edits[field]=Array.isArray(value)?value.filter(isId):[]
   else if(field==='featured')edits.featured=isId(value?.id)?{id:value.id}:null
   else if(typeof value==='string')edits[field]=value
  }
 }
 const cleanSeo={}
 for(const key of ['title','description','focus','canonical']){
  if(typeof seo[key]==='string')cleanSeo[key]=seo[key]
 }
 if(typeof seo.noindex==='boolean'||seo.noindex===null)cleanSeo.noindex=seo.noindex
 if(['none','yoast','rankmath'].includes(seo.plugin))cleanSeo.plugin=seo.plugin
 return {form:edits,touched:keys,seo:cleanSeo,live:live===true}
}

export function readPublishPreferences(storage,key){
 let saved
 try{if(key)saved=cleanPreferences(JSON.parse(storage.getItem(key)))}catch{}
 const {form,touched,seo,live}=saved||cleanPreferences()
 return {form:{...blankForm,...form},touched:new Set(touched),seo,live}
}

export function writePublishPreferences(storage,key,prefs){
 if(key)storage.setItem(key,JSON.stringify(cleanPreferences(prefs)))
}

export function clearPublishPreferences(storage,key){
 if(key)storage.removeItem(key)
}

export function mergeRemoteForm(base,form,touched){
 const merged={...base}
 for(const key of touched){
  for(const field of fields[key])merged[field]=form[field]
 }
 if(touched.has('visibility'))merged.password=form.password
 return merged
}

/** The server reports the zero-based current image index and then total on completion. */
export function imageQueueStatus(index,progress){
 if(progress?.stage==='post'||progress?.stage==='image'&&index<progress.done)return 'done'
 return progress?.stage==='image'&&index===progress.done?'active':'queued'
}

export async function publishAfterPreflight(preflight,options,seo,submit){
 if(preflight&&await preflight(options,seo)!==true)return false
 await submit()
 return true
}

/** Form values from `publish_options().post` and its term lists. */
export function fromPost(post,meta={}){
 if(!post)return {...blankForm}
 const tagNames=[],tagIds=[]
 for(const id of post.tags||[]){
  const tag=(meta.tags||[]).find(t=>t.id===id)
  if(tag)tagNames.push(tag.name);else tagIds.push(id)
 }
 return {
  ...blankForm,
  categories:[...(post.categories||[])],
  tags:tagNames.join(', '),
  tagIds,
  author:post.author?String(post.author):'',
  slug:post.slug||'',
  excerpt:post.excerpt||'',
  visibility:post.status==='private'?'private':post.password?'password':'public',
  password:post.password||'',
  date:post.status==='future'?fromGmt(post.date):'',
  featured:post.featured?{id:post.featured}:null,
 }
}
const control=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
/** `job.options` from the touched fields only; `null` keeps the old contract. */
export function buildOptions(form,touched,meta={}){
 const o={}
 const has=k=>touched.has(k)
 if(has('categories')){
  const parent=Number(form.categoryParent??0)
  const additions=termNames(form.newCategories).map(name=>({name,parent}))
  o.categories=[...form.categories,...additions]
 }
 if(has('tags'))o.tags=[...form.tagIds,...termRefs(termNames(form.tags),meta.tags)].filter((v,i,a)=>a.indexOf(v)===i)
 if(has('author')&&form.author)o.author=Number(form.author)
 if(has('slug'))o.slug=form.slug.trim()
 if(has('excerpt'))o.excerpt=form.excerpt
 if(has('visibility')){o.visibility=form.visibility;if(form.visibility==='password')o.password=form.password}
 if(has('date'))o.date=toGmt(form.date)
 if(has('featured'))o.featured=form.featured?.id??0
 check(o)
 return Object.keys(o).length?o:null
}
/** Same checks as `Options::check` in advanced.rs; throws Error(code). */
export function check(o){
 for(const list of [o.categories,o.tags].filter(Boolean)){
  if(list.length>100)throw Error('options')
  for(const t of list){
   if(typeof t==='number'){if(!isId(t))throw Error('options');continue}
   const name=typeof t==='string'?t:t?.name
   if(typeof t!=='string'&&(list!==o.categories||!(t?.parent===0||isId(t?.parent))))throw Error('options')
   if(typeof name!=='string'||!name.trim()||name.length>200||control.test(name))throw Error('options')
  }
 }
 if(o.author!==undefined&&!(Number.isInteger(o.author)&&o.author>0))throw Error('options')
 if(o.slug!==undefined&&(o.slug.length>200||/[/?#]/.test(o.slug)||control.test(o.slug)))throw Error('options')
 if(o.excerpt!==undefined&&(o.excerpt.length>65536||control.test(o.excerpt)))throw Error('options')
 if(o.visibility!==undefined){
  if(!['public','private','password'].includes(o.visibility))throw Error('options')
  if(o.visibility==='password'&&(!o.password||o.password.length>255||control.test(o.password)))throw Error('password')
 }
 if(o.date&&!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(o.date))throw Error('date')
 return o
}
/** Planned action from local settings only (mirrors `Options::status`). Publish.jsx shows the server's answer. */
export function action(live,form,touched,now=new Date()){
 if(!live)return 'draft'
 if(touched.has('visibility')&&form.visibility==='private')return 'private'
 if(touched.has('date')&&form.date&&new Date(form.date)>now)return 'future'
 return 'publish'
}
/** Categories as a flat list ordered parent-first with depth for indentation. */
export function categoryTree(list=[]){
 const kids=new Map()
 for(const c of list){const p=list.some(x=>x.id===c.parent)?c.parent:0;kids.set(p,[...(kids.get(p)||[]),c])}
 const out=[],seen=new Set()
 const walk=(p,depth)=>{for(const c of kids.get(p)||[]){if(seen.has(c.id))continue;seen.add(c.id);out.push({...c,depth});walk(c.id,depth+1)}}
 walk(0,0)
 // Parent cycles: list the rest at the top level so nothing disappears.
 for(const c of list)if(!seen.has(c.id)){seen.add(c.id);out.push({...c,depth:0});walk(c.id,1)}
 return out
}
/** Progress event to a short bilingual label. */
export function progressText(p,t){
 if(!p)return ''
 switch(p.stage){
  case 'check':return t('檢查網站…','Checking site…')
  case 'terms':return t('處理分類與標籤…','Resolving categories and tags…')
  case 'image':return t(`上傳圖片 ${p.done}/${p.total}`,`Uploading images ${p.done}/${p.total}`)
  case 'post':return t('寫入文章…','Writing post…')
  default:return ''
 }
}

// Account IDs alone are insufficient when an account has since been repointed.
export function accountBinding(a){
 return JSON.stringify([a.id,a.settings.site,a.settings.user])
}
export function rememberPostAccount(id,a){
 if(id&&a)localStorage.setItem('writer.postAccount.'+id,accountBinding(a))
}
export function postAccount(id,accounts,remote){
 const eligible=accounts.filter(a=>!remote?.site||publishPreferencesKey(id,a.settings.site)===publishPreferencesKey(id,remote.site))
 const saved=localStorage.getItem('writer.postAccount.'+id)
 const opened=sessionStorage.getItem('writer.open.'+id)
 return eligible.find(a=>accountBinding(a)===saved)||
  eligible.find(a=>accountBinding(a)===opened)||
  eligible.find(a=>a.id===localStorage.writerAccount)||
  (eligible.length===1?eligible[0]:null)
}
export function tagChoices(input,tags){
 const parts=input.split(/[,，、\n]/)
 const query=parts.pop().trim().toLowerCase()
 const used=new Set(termNames(parts.join(',')).map(s=>s.toLowerCase()))
 return tags.filter(x=>!used.has(x.name.toLowerCase())&&x.name.toLowerCase().includes(query)).slice(0,10)
}
export function addTag(input,name){
 const prefix=input.slice(0,Math.max(...[',','，','、','\n'].map(c=>input.lastIndexOf(c)))+1)
 return termNames(prefix+name).join(', ')+', '
}
