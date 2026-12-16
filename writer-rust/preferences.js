export const defaults={format:'png',quality:90,wrap:true,size:17}
export const preferencesKey='writer.preferences'
export const clipboardDefaults=Object.freeze({
 format:defaults.format,quality:defaults.quality,width:null,stripExif:false,
 linkOriginal:false,exportDirectory:'',exportName:'clipboard'
})

const inRange=(v,a,b)=>Number.isInteger(v)&&v>=a&&v<=b
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{}
const rules={
 format:v=>['png','jpeg','webp','avif','auto'].includes(v),
 targetKB:v=>inRange(v,0,12000),
 quality:v=>inRange(v,1,100),
 width:v=>v===null||inRange(v,1,8192),
 stripExif:v=>typeof v==='boolean',
 linkOriginal:v=>typeof v==='boolean',
 exportDirectory:v=>typeof v==='string'&&v.length<=1024,
 exportName:v=>typeof v==='string'&&v.length>=1&&v.length<=80
}

function clipboardFields(value){
 return Object.fromEntries(Object.entries(rules).flatMap(([key,valid])=>
   valid(value[key])?[[key,value[key]]]:[]))
}

export function imagePreferences(storage=globalThis.localStorage){
 let saved
 try{saved=JSON.parse(storage.getItem(preferencesKey))}catch{}
 const p=object(saved)
 const sites=Object.fromEntries(Object.entries(object(p.sites)).flatMap(([id,value])=>{
   const fields=clipboardFields(object(value))
   return Object.keys(fields).length?[[id,fields]]:[]
 }))
 return {
   ...clipboardDefaults,...clipboardFields(p),sites,
   delay:inRange(p.delay,500,10000)?p.delay:1500,
   siteId:typeof p.siteId==='string'?p.siteId:'',
   wrap:p.wrap!==false,size:inRange(p.size,12,28)?p.size:defaults.size
 }
}

export function preferences(storage=globalThis.localStorage){
 const {format,quality,wrap,size}=imagePreferences(storage)
 return {format,quality,wrap,size}
}

// Resolve on each paste so changes in the Preferences window apply immediately.
export async function clipboardOptions(siteId,storage=globalThis.localStorage){
 const saved=imagePreferences(storage)
 siteId=saved.siteId||siteId
 const override=typeof siteId==='string'&&Object.hasOwn(saved.sites,siteId)?saved.sites[siteId]:{}
 return {...clipboardFields(saved),...override}
}

// Call only after save_attachment. Keep the canonical path even if export fails.
export async function exportClipboardCopy(invoke,src,options){
 if(!options.exportDirectory)return null
 return invoke('export_named_attachment',{
   src,directory:options.exportDirectory,name:options.exportName
 })
}

export function exportStem(pattern,src,title='',date=new Date()){
 const stamp=[date.getFullYear(),date.getMonth()+1,date.getDate()].map(x=>String(x).padStart(2,'0')).join('')
 const tokens={date:stamp,title:title.trim()||'writer',hash:src.split('/').pop().slice(0,12)}
 return Array.from(pattern.replace(/\{(title|date|hash)\}/g,(_,k)=>tokens[k]).replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').trim()).slice(0,36).join('').replace(/[. ]+$/,'')||'writer'
}
