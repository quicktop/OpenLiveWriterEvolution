const EXTENSIONS={png:'png',jpeg:'jpg',webp:'webp',gif:'gif',avif:'avif'}
const confirmed=new Set()

async function contentHash(src){
 const match=/^data:image\/(png|jpeg|webp|gif|avif);base64,([a-z0-9+/]+=*)$/i.exec(src)
 if(!match)return null
 const bytes=Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0))
 const hash=await crypto.subtle.digest('SHA-256',bytes)
 return {hex:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join(''),ext:EXTENSIONS[match[1].toLowerCase()]}
}

/**
 * Evidence that a clipboard file is new to Writer, for when IndexedDB cannot say whether it has an
 * earlier original. Returns a lazy check that resolves true only when the image inventory
 * explicitly reports no attachment with these bytes and the name is not one Writer exports.
 * Every other outcome counts as unknown. Call it before saving the file as an attachment.
 * 只有明確查無相同內容的附件才視為新圖；查詢失敗或無法判斷時一律視為來源不明。
 */
export function newToWriter(invoke,src,name=''){
 return async()=>{
  try{
   const content=await contentHash(src)
   if(!content)return false
   const {hex,ext}=content
   // The attachment is saved right after a successful paste, so pasting again needs this memory.
   if(confirmed.has(hex))return true
   if(String(name).toLowerCase().includes(hex.slice(0,12)))return false
   const path='attachments/'+hex+'.'+ext
   const found=await invoke('image_inventory',{id:'',references:[path],sources:[path]})
   if(!Array.isArray(found?.missing)||!found.missing.includes(path)||!found.files||Object.hasOwn(found.files,path))return false
   confirmed.add(hex)
   return true
  }catch{return false}
 }
}
