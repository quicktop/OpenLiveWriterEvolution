import {imagePreferences,preferencesKey} from './preferences.js'

// Explicit allowlist. Keep credentials, recovery journals and per-post publishing data out of exports.
const keys=['olw.articleImages.cache','olw.articleBatch','writer.articleCenter.counts','olw.ribbon.layout','olw.editor.experience','writer.image-workflows',preferencesKey,'lang','olw.theme','olw.ribbon.qat','olw.ribbon.density','olw.ribbon.collapsed','olw.toolbar.layout','olw.picture.presets',
 'olw.picture.autopaste','olw.picture.logo','writer-rust.writing-shortcuts.v1','writer.articleTemplates','writer.related.snippets.v1']
export function collectSettings(storage=localStorage){
 const result={}
 for(const key of keys){
  const value=storage.getItem(key)
  if(value!==null)result[key]=key===preferencesKey?JSON.stringify(imagePreferences(storage)):value
 }
 return result
}
export function restoreSettings(data,storage=localStorage,missingOnly=false){
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('settings')
 const changes=[]
 for(const key of keys){
  if(!Object.hasOwn(data,key)||(missingOnly&&storage.getItem(key)!==null))continue
  let v=data[key]
  if(typeof v!=='string')throw Error('settings')
  if(key==='lang'){if(!['zh','en'].includes(v))throw Error('lang')}
  else if(key==='olw.theme'){if(!['system','dark','light'].includes(v))throw Error('theme')}
  else if(key==='olw.picture.logo'){if(!/^data:image\/(jpeg|png|webp);base64,/i.test(v))throw Error('logo')}
  else{
   const obj=JSON.parse(v)
   if(!obj||typeof obj!=='object')throw Error('settings')
   if(key===preferencesKey)v=JSON.stringify(imagePreferences({getItem:()=>v}))
  }
  changes.push([key,v,storage.getItem(key)])
 }
 if(!changes.length&&!missingOnly)throw Error('empty')
 try{for(const [key,value] of changes)storage.setItem(key,value)}
 catch(err){for(const [k,,prev] of changes.reverse())prev===null?storage.removeItem(k):storage.setItem(k,prev);throw err}
}
export async function syncSettings(invoke){
 const saved=await invoke('settings_file')
 restoreSettings(saved,localStorage,true)
 let previous=JSON.stringify(saved)
 async function flush(){
  const values=collectSettings(),current=JSON.stringify(values)
  if(current===previous)return
  previous=current
  try{await invoke('settings_file',{values})}catch{previous=''}
 }
 await flush()
 window.addEventListener('storage',event=>{if(keys.includes(event.key))flush()})
 let timer
 function schedule(){clearTimeout(timer);timer=setTimeout(flush,300)}
 window.addEventListener('change',schedule)
 window.addEventListener('click',schedule)
}