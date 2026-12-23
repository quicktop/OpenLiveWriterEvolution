import {parseFragment} from 'parse5'

// Logic for the split (source + live preview) editor. Framework free so it can be tested
// without a browser. The source text is the only thing ever written back to the draft; the
// preview works on a throw-away copy that is annotated, optionally hydrated (for example
// attachments/<sha256>.png -> data URL) and sanitized.

// Elements that get a source line anchor in the preview copy.
const ANCHORED=new Set('address article aside blockquote dd details div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr img li main nav ol p pre section table tr ul video audio iframe'.split(' '))
const OPAQUE=new Set(['template','script','style','textarea','title','xmp','noscript'])
export const LINE_ATTR='data-olw-line'

// Same policy as format.js preview(): no scripts, forms, embeds or link targets.
export const PREVIEW_POLICY={FORBID_TAGS:['style','form','iframe','object','svg','math','audio','video','source','link','base','meta'],FORBID_ATTR:['href','srcset','action']}

// Adds data-olw-line="<1-based line>" to block start tags. Works on the CodeMirror text
// (LF newlines) so line numbers match the editor. Only ever used on the preview copy.
export function annotateLines(text){
 text=text||''
 const marks=[]
 const walk=nodes=>{
  for(const n of nodes){
   if(!n.tagName)continue
   const loc=n.sourceCodeLocation?.startTag
   if(loc&&ANCHORED.has(n.tagName)&&/^<[a-z]/i.test(text.slice(loc.startOffset,loc.startOffset+2))){
    // insert right after the tag name; a duplicate attribute would be ignored by the parser,
    // so skip tags that (oddly) already carry one
    if(!n.attrs.some(a=>a.name===LINE_ATTR))marks.push({at:loc.startOffset+1+n.tagName.length,line:loc.startLine})
   }
   if(!OPAQUE.has(n.tagName))walk(n.childNodes||[])
  }
 }
 walk(parseFragment(text,{sourceCodeLocationInfo:true}).childNodes)
 marks.sort((a,b)=>b.at-a.at)
 let out=text
 for(const m of marks)out=out.slice(0,m.at)+` ${LINE_ATTR}="${m.line}"`+out.slice(m.at)
 return out
}

// Shell document for the preview frame. The frame is sandboxed without allow-scripts, the CSP
// blocks every network fetch, and only data:/blob: images (the hydrated attachments) load.
export function previewShell(t=(zh)=>zh){
 const lang=t('zh-Hant','en')
 return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="olw-split" content="1">`+
 `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'">`+
 `<style>html{color-scheme:light}body{font:17px/1.85 'Segoe UI','Microsoft JhengHei UI',sans-serif;color:#243341;overflow-wrap:anywhere;margin:0;padding:18px 24px 40vh}`+
 `a[data-olw-url]{color:#0969da;text-decoration:underline;cursor:pointer}img{max-width:100%;height:auto}pre{white-space:pre-wrap}table{border-collapse:collapse}td,th{border:1px solid #d4dde0;padding:4px 8px}`+
 `blockquote{border-left:3px solid #2a8c7c;padding-left:18px;margin-left:0;color:#42645f}`+
 `.olw-active{outline:2px solid #2f80ed55;outline-offset:3px;border-radius:2px}</style></head><body></body></html>`
}

// source -> sanitized preview body. Never mutates or returns the source.
// resolveHtml(html) receives the annotated preview copy and must return (a Promise of) HTML;
// it should keep unknown attributes (data-olw-line) so scrolling stays in sync.
export async function renderPreview(source,{resolveHtml,clean}){
 const annotated=annotateLines(normalizeNewlines(source))
 let html=annotated, error=null
 if(typeof resolveHtml==='function'){
  try{
   const r=await resolveHtml(annotated)
   if(typeof r==='string')html=r
   else error='resolve'
  }catch(e){error=e||'resolve'}
 }
 return {html:clean(html,PREVIEW_POLICY),error}
}
const normalizeNewlines=text=>(text||'').replace(/\r\n?/g,'\n')

// Latest-wins scheduler: debounces source changes and drops results of renders that were
// overtaken by a newer one (resolveHtml may be slow and resolve out of order).
export function createPreviewQueue({render,apply,delay=120,setTimer=setTimeout,clearTimer=clearTimeout}){
 let seq=0,timer=null,closed=false
 const run=async(value,id)=>{
  const result=await render(value)
  if(!closed&&id===seq)apply(result,value)
 }
 return {
  schedule(value,{immediate=false}={}){
   if(closed)return
   const id=++seq
   if(timer!=null)clearTimer(timer)
   timer=null
   if(immediate)return run(value,id)
   timer=setTimer(()=>{timer=null;run(value,id)},delay)
  },
  close(){closed=true;if(timer!=null)clearTimer(timer);timer=null}
 }
}

// Intrinsic picture sizes of the preview copy, so a repaint can reserve the space again while
// the new <img> elements are still loading. Keyed by the article URL when the displayed src was
// swapped (data-olw-src). The 1x1 placeholder of a released picture is not a real size.
const imageKey=img=>img.getAttribute('data-olw-src')||img.getAttribute('src')
export function rememberImageSize(img,sizes){
 if(!sizes||img?.tagName!=='IMG')return
 const key=imageKey(img),w=img.naturalWidth,h=img.naturalHeight
 if(key&&w>1&&h>1)sizes.set(key,[w,h])
}
// Author-given dimensions win. These attributes only exist in the preview document.
function reserveImageSizes(doc,sizes){
 for(const img of doc.body.querySelectorAll('img')){
  const size=sizes.get(imageKey(img))
  if(!size||img.hasAttribute('width')||img.hasAttribute('height'))continue
  img.setAttribute('width',size[0]);img.setAttribute('height',size[1])
 }
}

// Writes the sanitized body into the preview frame document without reloading it, so the
// scroll position survives typing. Returns false while the shell has not loaded yet.
export function writePreview(doc,html,activeLine,sizes){
 if(!doc?.body||!doc.querySelector('meta[name="olw-split"]'))return false
 const scroller=doc.scrollingElement||doc.documentElement
 const top=scroller.scrollTop
 if(sizes)for(const img of doc.body.querySelectorAll('img'))rememberImageSize(img,sizes)
 doc.body.innerHTML=html
 if(sizes)reserveImageSizes(doc,sizes)
 scroller.scrollTop=top
 if(activeLine!=null)highlightLine(doc,activeLine)
 return true
}

// Anchors in the preview: [{line, top}] sorted by line with non-decreasing top.
export function previewAnchors(doc){
 if(!doc?.body)return []
 const scroller=doc.scrollingElement||doc.documentElement
 const base=scroller.scrollTop
 const list=[]
 for(const el of doc.body.querySelectorAll('['+LINE_ATTR+']')){
  const line=Number(el.getAttribute(LINE_ATTR))
  if(!Number.isFinite(line))continue
  list.push({line,top:el.getBoundingClientRect().top+base,el})
 }
 list.sort((a,b)=>a.line-b.line||a.top-b.top)
 const out=[]
 for(const a of list){
  const prev=out.at(-1)
  if(prev&&(a.line===prev.line||a.top<prev.top))continue // nested or out-of-flow (floats)
  out.push(a)
 }
 return out
}

// Monotonic piecewise linear interpolation over points [[x,y],...] sorted by x.
export function interpolate(points,x){
 if(!points.length)return 0
 if(x<=points[0][0])return points[0][1]
 for(let i=1;i<points.length;i++){
  const [x1,y1]=points[i]
  if(x<=x1){
   const [x0,y0]=points[i-1]
   return x1===x0?y1:y0+(y1-y0)*(x-x0)/(x1-x0)
  }
 }
 return points.at(-1)[1]
}

// Point pairs that map an editor line (fractional) to a preview scroll offset and back.
// lines: number of lines in the source, max: maximum preview scrollTop.
export function scrollPoints(anchors,lines,max){
 const pts=[[1,0]]
 for(const a of anchors){
  const last=pts.at(-1)
  if(a.line>last[0]&&a.top>=last[1])pts.push([a.line,Math.min(a.top,Math.max(max,last[1]))])
 }
 const end=Math.max(lines+1,pts.at(-1)[0]+1)
 pts.push([end,Math.max(max,pts.at(-1)[1])])
 return pts
}
export const lineToPreview=(points,line)=>interpolate(points,line)
// inverse: where several lines share one offset (clamped tail), the first line wins
export function previewToLine(points,top){
 const inverse=[]
 for(const [line,y] of points)if(!inverse.length||y>inverse.at(-1)[0])inverse.push([y,line])
 return interpolate(inverse,top)
}

// Marks the preview element that contains the editor caret's line.
export function highlightLine(doc,line){
 if(!doc?.body)return null
 for(const el of doc.body.querySelectorAll('.olw-active'))el.classList.remove('olw-active')
 let best=null,bestLine=-1
 for(const el of doc.body.querySelectorAll('['+LINE_ATTR+']')){
  const l=Number(el.getAttribute(LINE_ATTR))
  if(l<=line&&l>=bestLine){best=el;bestLine=l}
 }
 // document order puts inner elements last, so the innermost element on that line wins
 best?.classList.add('olw-active')
 return best
}

// Line of the anchored element at or around a preview element (for click-to-source).
export function lineOf(el){
 const hit=el?.closest?.('['+LINE_ATTR+']')
 const n=hit?Number(hit.getAttribute(LINE_ATTR)):NaN
 return Number.isFinite(n)?n:null
}

// Split ratio persisted between sessions, clamped to a usable range.
export function clampRatio(v){
 const n=Number(v)
 return Number.isFinite(n)?Math.min(.8,Math.max(.2,n)):.5
}

export const splitStrings={
 source:['HTML 原始碼','HTML source'],
 preview:['即時預覽','Live preview'],
 sync:['同步捲動','Sync scrolling'],
 resize:['拖曳以調整左右寬度','Drag to resize the panes'],
 resolveFailed:['部分圖片無法載入預覽，已顯示原始路徑。','Some images could not be loaded for preview; showing their original paths.'],
 updating:['預覽更新中…','Updating preview…'],
 note:['預覽僅供檢視：圖片會暫時載入以便顯示，原始碼不會被改寫。','Preview only: images are loaded temporarily for display; your source is never rewritten.']
}
export const say=(t,id)=>t(...splitStrings[id])
