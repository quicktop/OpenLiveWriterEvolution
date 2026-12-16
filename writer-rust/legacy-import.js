// Classic Open Live Writer .wpost import (contract #12): pure helpers, no DOM, no Tauri.
// 舊版 .wpost 匯入的純邏輯：不碰 DOM 與 Tauri，方便以 node --test 測試。

export const EXTENSION='.wpost'
/** Mirrors legacy::MAX_FILE on the Rust side. */
export const MAX_BYTES=128*1024*1024

/** null when the picked file may be sent to Rust, otherwise a reason code. */
export function acceptFile(f){
 if(!f||typeof f.name!=='string')return 'type'
 if(!f.name.toLowerCase().endsWith(EXTENSION))return 'type'
 if(!(f.size>0))return 'empty'
 if(f.size>MAX_BYTES)return 'too-large'
 return null
}

/** A stable identity for a picked file so picking it twice does not duplicate a row. */
export const fileKey=f=>[f.name,f.size,f.lastModified||0].join('\u0000')

/** Base64 of bytes, chunked so large files do not blow the argument limit of fromCharCode. */
export function toBase64(buffer){
 const bytes=buffer instanceof Uint8Array?buffer:new Uint8Array(buffer)
 let s=''
 for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000))
 return btoa(s)
}

/** Reads a picked File (or Blob) into Base64 without touching the original. */
export async function readFile(f){
 return toBase64(await f.arrayBuffer())
}

export const isMissingCommand=e=>/command\s+\S+\s+not found|unknown command|not allowed by|plugin\s+\S+\s+not found/i.test(String(e?.message??e))

/** User-facing error text. Raw backend strings are never shown: they may contain local paths. */
export function errorText(t,e){
 if(isMissingCommand(e))return t('此版本尚未提供舊版匯入功能。','Legacy import is not available in this build.')
 switch(typeof e==='string'?e:e?.message){
  case 'type':return t('請選擇 .wpost 檔案。','Choose a .wpost file.')
  case 'empty':return t('檔案是空的。','The file is empty.')
  case 'too-large':return t('檔案或內嵌圖片超過大小上限。','The file or its embedded pictures exceed the size limit.')
  case 'format':return t('無法辨識為 Open Live Writer 文章（.wpost）。','Not a recognisable Open Live Writer post (.wpost).')
  case 'disk':return t('無法寫入本機草稿庫。','Could not write to the local draft library.')
  case 'read':return t('無法讀取所選檔案。','Could not read the selected file.')
  default:return t('匯入失敗。','Import failed.')
 }
}

const list=v=>Array.isArray(v)?v.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim()):[]
const count=v=>Number.isFinite(v)&&v>0?Math.floor(v):0

/** Normalises legacy_inspect output; anything unexpected becomes a safe empty value. */
export function normalizeSummary(s){
 const m=s&&typeof s==='object'&&s.meta&&typeof s.meta==='object'?s.meta:{}
 return {
  title:typeof m.title==='string'?m.title.trim():'',
  format:[0,1,2].includes(m.format)?m.format:0,
  isPage:m.isPage===true,
  categories:list(m.categories),
  tags:list(m.tags),
  excerpt:typeof m.excerpt==='string'?m.excerpt.trim():'',
  slug:typeof m.slug==='string'?m.slug.trim():'',
  author:typeof m.author==='string'?m.author.trim():'',
  published:Number.isFinite(m.published)?m.published:null,
  files:count(s?.files),
  bytes:count(s?.bytes),
  missing:count(s?.missing),
  warnings:list(s?.warnings)
 }
}

/** Title shown before import: the stored title, else the file name without extension. */
export function displayTitle(summary,name,untitled){
 if(summary?.title)return summary.title
 const base=String(name||'').replace(/^.*[\\/]/,'').replace(/\.wpost$/i,'').trim()
 return base||untitled
}

export function sizeText(n){
 if(!(n>0))return '0 B'
 const u=['B','KB','MB','GB'];let i=0
 while(n>=1024&&i<u.length-1){n/=1024;i++}
 return (i?n.toFixed(n<10?1:0):String(n))+' '+u[i]
}

export function dateText(ms,en){
 if(!Number.isFinite(ms))return ''
 const d=new Date(ms)
 return isNaN(d)?'':d.toLocaleString(en?'en':'zh-TW',{dateStyle:'medium',timeStyle:'short'})
}

/** Facts about the source shown in the preview row. */
export function facts(t,s,en){
 const out=[]
 out.push(s.isPage?t('頁面','Page'):t('文章','Post'))
 if(s.published!=null)out.push(dateText(s.published,en))
 out.push(t(`${s.files} 個內嵌檔案`,`${s.files} embedded file${s.files===1?'':'s'}`)+(s.bytes?` (${sizeText(s.bytes)})`:''))
 if(s.missing)out.push(t(`${s.missing} 個參照遺失`,`${s.missing} missing reference${s.missing===1?'':'s'}`))
 if(s.categories.length)out.push(t('分類：','Categories: ')+s.categories.join(', '))
 if(s.tags.length)out.push(t('標籤：','Tags: ')+s.tags.join(', '))
 if(s.format===0)out.push(t('未知的檔案版本，已盡量讀取','Unknown file version, read best-effort'))
 return out.filter(Boolean)
}

export const validDraft=d=>!!d&&typeof d.id==='string'&&!!d.id&&typeof d.title==='string'&&typeof d.html==='string'

/** Message after a successful import. */
export function importNote(t,r){
 const stored=count(r?.stored),failed=count(r?.failed),missing=count(r?.missing)
 const parts=[t('已建立新的本機草稿。','Created a new local draft.')]
 if(stored)parts.push(t(`已複製 ${stored} 個檔案。`,`Copied ${stored} file${stored===1?'':'s'}.`))
 if(failed)parts.push(t(`${failed} 個檔案無法複製，保留原參照。`,`${failed} file${failed===1?'':'s'} could not be copied and keep the original reference.`))
 if(missing)parts.push(t(`${missing} 個參照在原檔中已遺失。`,`${missing} reference${missing===1?' was':'s were'} already missing in the source.`))
 return parts.join(' ')
}

/** Adds picked files as rows, skipping duplicates; invalid files become error rows. */
export function addFiles(rows,files){
 const known=new Set(rows.map(r=>r.key)),out=[...rows]
 for(const f of files||[]){
  const key=fileKey(f)
  if(known.has(key))continue
  known.add(key)
  const reason=acceptFile(f)
  out.push({key,name:f.name,size:f.size,file:reason?null:f,status:reason?'error':'reading',error:reason,summary:null,draft:null,note:''})
 }
 return out
}

export const update=(rows,key,patch)=>rows.map(r=>r.key===key?{...r,...patch}:r)
export const importable=rows=>rows.filter(r=>r.status==='ready')
export const busy=rows=>rows.some(r=>r.status==='reading'||r.status==='importing')
