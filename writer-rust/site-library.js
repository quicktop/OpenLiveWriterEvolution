import {parseFragment} from 'parse5'
import {isAttachment} from './parts.js'
import {filterRemote,remoteRows} from './article-center.js'

export const emptyFilter={site:'',query:'',status:'',category:'',tag:''}
export const rowKey=(site,id)=>JSON.stringify([site,id])

export function siteRows(accountId,posts){
 const originals=new Map()
 for(const post of Array.isArray(posts)?posts:[])if(post&&!originals.has(post.id))originals.set(post.id,post)
 return remoteRows(posts).map(post=>{
  const raw=originals.get(post.id)
  return {...post,accountId,key:rowKey(accountId,post.id),modified:raw.modified,
   date:raw.date??raw.date_gmt??raw.dateGmt,thumbnail:raw.thumbnail}
 })
}

export function visibleRows(rows,filter){
 return filterRemote(rows.filter(row=>!filter.site||row.accountId===filter.site),filter)
}

export function thumbnailSource(row,remoteAllowed){
 const doc=parseFragment(row.html||'')
 function find(node){
  if(node.tagName==='img'){
   const src=node.attrs.find(attr=>attr.name==='src')?.value
   if(src&&isAttachment(src))return src
  }
  for(const child of node.childNodes||[]){
   const found=find(child)
   if(found)return found
  }
 }
 const local=find(doc)
 if(local)return './'+local
 if(!remoteAllowed)return
 try{
  const url=new URL(row.thumbnail)
  if(url.protocol==='https:'&&!url.username&&!url.password)return url.href
 }catch{}
}

export function readLibraryView(storage){
 try{
  const saved=JSON.parse(storage.getItem('writer:site-library:v1'))
  const filter=validFilter(saved.filter)
  const folders=Array.isArray(saved.folders)?saved.folders
   .filter(folder=>typeof folder?.name==='string'&&folder.name.trim())
   .map(folder=>({name:folder.name.slice(0,80),filter:validFilter(folder.filter)})):[]
  return {filter,folders}
 }catch{return {filter:{...emptyFilter},folders:[]}}
}

function validFilter(filter){
 return Object.fromEntries(Object.keys(emptyFilter).map(key=>[
  key,typeof filter?.[key]==='string'?filter[key].slice(0,200):'',
 ]))
}

export function saveLibraryView(storage,view){
 storage.setItem('writer:site-library:v1',JSON.stringify(view))
}

export const MAX_BATCH=200
const rawDate=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/
const hasVersion=row=>rawDate.test(row.modified)&&Number.isFinite(Date.parse(row.modified+'Z'))
export const canSchedule=row=>row?.status==='future'&&hasVersion(row)
const validId=id=>Number.isSafeInteger(id)&&id>0

function ids(value){
 if(!value.trim())return
 if(value.trim()==='-')return []
 const values=value.trim().split(/[\s,]+/)
 if(!values.every(value=>/^\d+$/.test(value)&&validId(Number(value))))throw Error('fields')
 return [...new Set(values.map(Number))]
}

export function bulkPlan(rows,form,now=Date.now()){
 const accountId=rows[0]?.accountId
 if(!accountId||rows.length>MAX_BATCH||rows.some(row=>row.accountId!==accountId))throw Error('scope')
 if(rows.some(row=>!validId(row.id)||!hasVersion(row))||new Set(rows.map(row=>row.id)).size!==rows.length)throw Error('version')
 const changes={}
 for(const key of ['categories','tags']){
  const values=ids(form[key]||'')
  if(values&&(values.length>100||(key==='categories'&&!values.length)))throw Error('fields')
  if(values)changes[key]=values
 }
 if(form.author?.trim()){
  const value=ids(form.author)
  if(value?.length!==1)throw Error('fields')
  changes.author=value[0]
 }
 if(form.date){
  const date=new Date(form.date)
  if(!rows.every(canSchedule)||!Number.isFinite(date.getTime())||date.getTime()<=now)throw Error('date')
  changes.date_gmt=date.toISOString().slice(0,19)
 }
 if(!Object.keys(changes).length)throw Error('fields')
 return {accountId,items:rows.map(({id,modified})=>({id,modified})),changes}
}

export async function applyBulk(invoke,plan,confirmed){
 if(confirmed!==true)throw Error('confirm')
 if(plan.changes.date_gmt&&Date.parse(plan.changes.date_gmt+'Z')<=Date.now())throw Error('date')
 const response=await invoke('bulk_update',{...plan,confirm:true})
 return plan.items.map(({id})=>{
  const results=Array.isArray(response)?response.filter(result=>result?.id===id):[]
  if(results.length!==1)return {id,ok:false,error:'unconfirmed'}
  const result=results[0]
  return result.ok===true?{id,ok:true}:{id,ok:false,error:result.error||'unconfirmed'}
 })
}

export function copyAsLocal(invoke,row,sanitize){
 return invoke('save',{draft:{id:'',revision:0,updated:0,title:row.title,html:sanitize(row.html)}})
}

export async function readSiteCache(invoke,accounts){
 const results=await Promise.allSettled(accounts.map(({id})=>invoke('cached_posts',{accountId:id})))
 return accounts.map(({id},index)=>{
  const result=results[index]
  return result.status==='fulfilled'&&Array.isArray(result.value)
   ?[id,{rows:siteRows(id,result.value)}]:[id,{rows:[],error:true}]
 })
}

export function nextScheduleSlots(now=new Date()){
 return Array.from({length:7},(_,offset)=>{
  const date=new Date(now.getFullYear(),now.getMonth(),now.getDate()+offset+1,9)
  const pad=value=>String(value).padStart(2,'0')
  return {date,value:`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T09:00`}
 })
}
