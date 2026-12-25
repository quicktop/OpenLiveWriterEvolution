// α37 #3: batch resize / reformat every picture of one article. Pure helpers (no DOM).
// Only the src attribute of each <img> occurrence changes (patchPicture); width, height,
// class, links, figures and Gutenberg comments stay as they are. Responsive pictures
// (srcset, data-srcset, <picture>) are never touched. Web pictures are only used when
// already loaded locally and only when the user includes them: nothing is downloaded here.
// 文章圖片批次縮放／轉檔：只改 src，保留版面；不處理響應式圖片；不會連線下載。
import {blockPictures,patchPicture} from './existing-images.js'
import {isAttachment} from './parts.js'

export const BATCH_KEY='olw.articleBatch'
export const BATCH_LIMIT=200
export const BATCH_FORMATS=Object.freeze(['keep','jpeg','webp','png','avif'])
const int=(v,min,max,d)=>{const n=Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.round(n))):d}

export function normalizeBatch(v){
 v=v&&typeof v==='object'?v:{}
 return {
  width:int(v.width,64,8192,1200),
  format:BATCH_FORMATS.includes(v.format)?v.format:'keep',
  quality:int(v.quality,1,100,82),
  onlySmaller:v.onlySmaller!==false,
  includeWeb:v.includeWeb===true,
 }
}
export function loadBatch(storage){try{return normalizeBatch(JSON.parse(storage?.getItem(BATCH_KEY)||'{}'))}catch{return normalizeBatch()}}
export function saveBatch(storage,v){const n=normalizeBatch(v);try{storage?.setItem(BATCH_KEY,JSON.stringify(n))}catch{};return n}

const DATA=/^data:image\/(png|jpeg|gif|webp|avif);base64,/i
export const mimeOf=src=>/^data:image\/([a-z0-9.+-]+)[;,]/i.exec(src||'')?.[1]?.toLowerCase()||''
const extOf=src=>/\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(src||'')?.[1]?.toLowerCase()||''
/** Decoded size of a base64 data URL in bytes. */
export function dataBytes(src){
 const i=String(src||'').indexOf(',')
 if(i<0)return 0
 const b=src.length-i-1,pad=src.endsWith('==')?2:src.endsWith('=')?1:0
 return Math.max(0,Math.floor(b*3/4)-pad)
}

/**
 * Every picture occurrence, in document order, with `reason` set when it is left alone:
 * 'responsive', 'gif' (animation would be lost), 'avif' (source not decodable), 'web' (web
 * pictures not included),
 * 'consent' (web picture not loaded locally), 'limit'.
 */
export function batchCandidates(html,images,opts){
 const o=normalizeBatch(opts)
 return blockPictures(String(html||'')).map((p,index)=>{
  const web=/^https:\/\//i.test(p.src)
  const shown=web?images?.get?.(p.src):p.src
  let reason=''
  if(index>=BATCH_LIMIT)reason='limit'
  else if(p.responsive)reason='responsive'
  else if(web&&!o.includeWeb)reason='web'
  else if(web&&!(typeof shown==='string'&&DATA.test(shown)))reason='consent'
  else if(mimeOf(shown)==='gif'||(!mimeOf(shown)&&extOf(p.src)==='gif'))reason='gif'
  else if(mimeOf(shown)==='avif'||(!mimeOf(shown)&&extOf(p.src)==='avif'))reason='avif'
  return {index,src:p.src,alt:p.alt,web,reason}
 })
}

/** The process_picture output format for a source. 'keep' keeps PNG/JPEG/WebP/AVIF. */
export function targetFormat(format,src){
 if(format!=='keep')return format
 const m=mimeOf(src)
 return m==='jpeg'||m==='png'||m==='webp'||m==='avif'?m:'png'
}

async function sourceData(src,images,invoke){
 if(isAttachment(src))return invoke('read_attachment',{src})
 if(DATA.test(src))return src
 const shown=images?.get?.(src)
 if(/^https:\/\//i.test(src)&&typeof shown==='string'&&DATA.test(shown))return shown
 throw Error('consent')
}

/**
 * Process each candidate once per distinct source with process_picture, then store the
 * result with save_attachment. Resolves to one result per occurrence:
 * {index,src,status:'ok'|'unchanged'|'skipped'|'fail',next?,reason?,error?,before?,after?}.
 */
export async function runBatch(html,images,opts,{invoke,onProgress,signal}={}){
 const o=normalizeBatch(opts),list=batchCandidates(html,images,o),memo=new Map(),out=[]
 const work=list.filter(c=>!c.reason).length
 let n=0
 for(const c of list){
  if(c.reason){out.push({...c,status:'skipped'});continue}
  if(signal?.aborted){out.push({...c,status:'skipped',reason:'cancel'});continue}
  try{
   if(!memo.has(c.src))memo.set(c.src,(async()=>{
    const source=await sourceData(c.src,images,invoke)
    if(signal?.aborted)return {cancelled:true}
    if(typeof source!=='string'||!DATA.test(source))throw Error('image')
    const format=targetFormat(o.format,source)
    const request={src:source,width:o.width,format,quality:o.quality}
    const result=await invoke('process_picture',{request})
    if(signal?.aborted)return {cancelled:true}
    if(typeof result!=='string'||!DATA.test(result))throw Error('image')
    const before=dataBytes(source),after=dataBytes(result)
    if(o.onlySmaller&&after>=before)return {next:null,before,after}
    if(signal?.aborted)return {cancelled:true}
    const next=await invoke('save_attachment',{src:result})
    if(!isAttachment(next))throw Error('disk')
    return {next,before,after}
   })())
   const r=await memo.get(c.src)
   if(r?.cancelled||signal?.aborted){out.push({...c,status:'skipped',reason:'cancel'});continue}
   out.push({...c,...r,status:r.next?'ok':'unchanged'})
  }catch(e){out.push({...c,status:'fail',error:String(e?.message??e)})}
  onProgress?.(++n,work)
 }
 return out
}

/** Apply 'ok' results to the exact HTML they were computed from. Throws Error('image') on drift. */
export function applyBatch(html,results){
 let out=String(html)
 for(const r of [...results].sort((a,b)=>a.index-b.index))if(r.status==='ok')out=patchPicture(out,r.index,r.src,{src:r.next})
 return out
}

export function batchSummary(results){
 const s={ok:0,unchanged:0,skipped:0,fail:0,before:0,after:0}
 const seen=new Set()
 for(const r of results||[]){
  s[r.status]=(s[r.status]||0)+1
  if(r.status==='ok'&&!seen.has(r.src)){seen.add(r.src);s.before+=r.before||0;s.after+=r.after||0}
 }
 return s
}
