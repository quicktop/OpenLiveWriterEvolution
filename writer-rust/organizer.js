import {compare,hunks} from './article-center.js'
import {action,publishPreferencesKey,readPublishPreferences} from './publish-options.js'

export const blankFilter={query:'',site:'',source:'',tag:'',starred:false,archived:false}

export function organizerRows(snapshot){
 return [
  ...snapshot.local.map(row=>({...row,key:'local:'+row.id,source:'local',tags:[]})),
  ...snapshot.remote.map(row=>({...row,key:row.id,source:'remote'})),
 ].sort((a,b)=>timestamp(b.updated)-timestamp(a.updated)||a.key.localeCompare(b.key))
}

export function timestamp(value){
 if(typeof value==='number')return value
 const text=String(value??'')
 return Date.parse(/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(text)?text+'Z':text)||0
}

export function filterRows(rows,entries,filter){
 return rows.filter(row=>{
  const labels=entries[row.key]||{}
  const tags=[...row.tags,...(labels.tags||[])]
  return Boolean(labels.archived)===filter.archived
   && (!filter.starred||labels.starred)
   && (!filter.source||filter.source===row.source)
   && (!filter.site||filter.site===row.site)
   && (!filter.tag||tags.some(tag=>tag.toLowerCase()===filter.tag.toLowerCase()))
 })
}

export function calendarEvents(rows,storage,site,now=new Date()){
 const local=new Map(rows.filter(row=>row.source==='local').map(row=>[row.id,row]))
 const events=[]
 for(const row of rows){
  if(row.source!=='remote'||(site&&row.site!==site)||!['future','publish','private'].includes(row.status))continue
  const date=timestamp(row.dateGmt)
  if(date||row.status==='future')events.push({row,key:row.key,site:row.site,date,status:row.status})
 }
 const prefix='writerPublish:v1:'
 try{
  for(let i=0;i<storage.length;i++){
   const key=storage.key(i)
   if(!key?.startsWith(prefix))continue
   let pair
   try{pair=JSON.parse(key.slice(prefix.length))}catch{continue}
   if(!Array.isArray(pair)||pair.length!==2||typeof pair[1]!=='string')continue
   const [id,target]=pair,row=local.get(id)
   if(!row||(site&&site!==target)||publishPreferencesKey(id,target)!==key)continue
   const prefs=readPublishPreferences(storage,key)
   const date=new Date(prefs.form.date).getTime()
   if(!prefs.touched.has('date')||!Number.isFinite(date))continue
   events.push({row,key,site:target,date,status:action(prefs.live,prefs.form,prefs.touched,now)})
  }
 }catch{
  // Storage can be unavailable. Cached WordPress events remain visible.
 }
 return events.sort((a,b)=>(a.date||Infinity)-(b.date||Infinity)||a.key.localeCompare(b.key))
}

export function monthDate(date,offset){
 return new Date(date.getFullYear(),date.getMonth()+offset,1)
}

export function monthDays(month){
 const first=monthDate(month,0)
 const last=monthDate(month,1)
 return Array.from({length:new Date(last.getFullYear(),last.getMonth(),0).getDate()},
  (_,i)=>new Date(first.getFullYear(),first.getMonth(),i+1))
}

export function revisionsDiff(before,after){
 const result=compare(before,after)
 if(!result)return null
 return {...result,lines:hunks(result.diff.ops)}
}
