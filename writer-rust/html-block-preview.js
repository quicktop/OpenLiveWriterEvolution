// Preview helpers for one protected (raw) HTML block: pure functions, no DOM, no network.
// 受保護 HTML 區塊的預覽輔助函式：純函式，不依賴 DOM、不連網。
//
// The block source is never modified here. Previews work on a sanitized copy built from a
// whitelist (parse5 tree -> our own serializer), shown in an iframe that the parent mounts
// with sandbox="" (no scripts, no same-origin) under a CSP that forbids every network load.
// Remote images, frames, media and embeds become inert placeholders; nothing is fetched.
import {parseFragment} from 'parse5'

export const MAX_BLOCK_CHARS=2_000_000
export const MAX_DEPTH=256

// Kept as elements (with filtered attributes).
const KEEP=new Set(('a abbr address article aside b bdi bdo big blockquote br caption center cite code col colgroup dd del details '+
 'dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q rp rt ruby '+
 's samp section small span strike strong style sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr').split(' '))
// Removed together with their content.
const DROP=new Set(('script noscript template title head meta link base input button select textarea option optgroup datalist '+
 'output progress meter param source track xmp plaintext noembed noframes frameset frame').split(' '))
// Removed with content but leave a visible placeholder (they would render something).
const PLACEHOLD=new Set(['iframe','object','embed','applet','video','audio','canvas','svg','math','picture','portal'])
const VOID=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'])
const ATTRS=new Set(('class id title lang dir style align valign width height border cellpadding cellspacing bgcolor color face size '+
 'colspan rowspan scope headers span alt start type reversed value datetime open nowrap abbr axis char charoff frame rules summary clear hspace vspace').split(' '))
const DATA_IMAGE=/^data:image\/(png|gif|jpe?g|webp|bmp|avif|x-icon);base64,[a-z0-9+/=\s]+$/i

const escText=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
const escAttr=s=>String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;')

/** CSS made inert: no @import, url(), image-set(), expression(), behavior/-moz-binding, and no "<". */
export function scrubCss(css){
 return String(css??'')
  .replace(/\/\*[\s\S]*?(\*\/|$)/g,'')
  .replace(/\\/g,'')
  .replace(/@import[^;]*;?/gi,'')
  .replace(/@charset[^;]*;?/gi,'')
  .replace(/@font-face\s*\{[^}]*\}/gi,'')
  .replace(/(?:-webkit-)?image-set\s*\([^)]*\)/gi,'none')
  .replace(/url\s*\((?:[^()'"]|'[^']*'|"[^"]*")*\)/gi,'none')
  .replace(/expression\s*\(/gi,'(')
  .replace(/(behavior|-moz-binding)\s*:[^;}]*/gi,'')
  .replace(/position\s*:\s*fixed/gi,'position:absolute')
  .replace(/</g,'')
}

function placeholder(kind,label,attrs){
 const w=/^\d{1,4}(px|%)?$/.test(attrs.width||'')?attrs.width:'',h=/^\d{1,4}(px)?$/.test(attrs.height||'')?attrs.height:''
 const size=(w?`width:${/\D$/.test(w)?w:w+'px'};`:'')+(h?`height:${/\D$/.test(h)?h:h+'px'};`:'')
 return `<span class="olw-ph" data-kind="${kind}"${size?` style="${escAttr(size)}"`:''}>${escText(label||kind)}</span>`
}

/**
 * Whitelist sanitizer. Returns {html, visual, removed, tooDeep}: `visual` is true when the copy
 * has something worth looking at (visible text, a data: image, a rule or a table with cells);
 * `removed` lists the element kinds that were dropped or replaced.
 */
export function sanitizeBlock(source){
 const removed=new Set()
 let visual=false,tooDeep=false
 const tree=parseFragment(String(source??''))
 function attrs(node){return Object.fromEntries((node.attrs||[]).map(a=>[a.name.toLowerCase(),a.value]))}
 function emit(node,depth){
  if(node.nodeName==='#text'){if(/\S/.test(node.value))visual=true;return escText(node.value)}
  if(node.nodeName==='#comment'||node.nodeName==='#documentType')return ''
  const tag=node.tagName
  if(!tag)return kids(node,depth)
  if(depth>MAX_DEPTH){tooDeep=true;return ''}
  const a=attrs(node)
  if(DROP.has(tag)){removed.add(tag);return ''}
  if(PLACEHOLD.has(tag)){removed.add(tag);return placeholder(tag,a.title||a['aria-label']||'',a)}
  if(tag==='style'){
   const css=scrubCss((node.childNodes||[]).map(n=>n.value||'').join(''))
   return css.trim()?`<style>${css}</style>`:''
  }
  if(tag==='img'){
   const src=(a.src||'').trim()
   if(!DATA_IMAGE.test(src)){removed.add('remote-image');return placeholder('image',a.alt||'',a)}
   visual=true
  }
  if(!KEEP.has(tag)){if(tag==='form'||tag==='label'||tag==='fieldset'||tag==='legend')removed.add(tag);return kids(node,depth)}
  if(tag==='hr'||tag==='td'||tag==='th')visual=true
  let out='<'+tag
  for(const [name,value] of Object.entries(a)){
   if(name==='src'&&tag==='img'){out+=` src="${escAttr(value.replace(/\s+/g,''))}"`;continue}
   if(!ATTRS.has(name))continue
   // No URL-bearing attribute is whitelisted, so only style needs scrubbing.
   out+=` ${name}="${escAttr(name==='style'?scrubCss(value):value)}"`
  }
  out+='>'
  if(VOID.has(tag))return out
  return out+kids(node,depth)+`</${tag}>`
 }
 function kids(node,depth){
  let s=''
  for(const c of node.content?.childNodes||node.childNodes||[])s+=emit(c,depth+1)
  return s
 }
 const html=kids(tree,0)
 return {html,visual,removed:[...removed],tooDeep}
}

const CSP="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; media-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"

/** Full srcdoc document around already-sanitized HTML. */
export function blockDocument(safeHtml,{lang='zh-Hant'}={}){
 return `<!doctype html><html lang="${escAttr(lang)}"><head><meta charset="utf-8">`+
  `<meta http-equiv="Content-Security-Policy" content="${CSP}">`+
  '<meta name="referrer" content="no-referrer">'+
  '<style>html{color-scheme:light}body{margin:8px;font:15px/1.6 "Segoe UI","Microsoft JhengHei",sans-serif;color:#1e3433;background:#fff;overflow-wrap:anywhere}'+
  'img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}'+
  '.olw-ph{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;max-width:100%;min-width:48px;min-height:32px;padding:4px 8px;'+
  'border:1px dashed #9aaead;border-radius:4px;background:#eef2f1;color:#5b6d6b;font:12px/1.3 "Segoe UI",sans-serif;vertical-align:middle;overflow:hidden}'+
  '</style></head><body>'+String(safeHtml??'')+'</body></html>'
}

/**
 * srcdoc string for an inert preview of one raw block, or null when there is nothing useful to
 * show (empty, only scripts/comments/embeds/remote images, too large or too deeply nested).
 * The parent must mount it in <iframe sandbox="" srcdoc=...>; the CSP blocks all loads anyway.
 */
export function blockPreview(html,options){
 const src=String(html??'')
 if(!src.trim()||src.length>MAX_BLOCK_CHARS)return null
 let r
 try{r=sanitizeBlock(src)}catch{return null}
 if(!r.visual||r.tooDeep)return null
 return blockDocument(r.html,options)
}

// ---- Source checks for the editor's safety panel -------------------------------------------

// End tags that HTML allows to be omitted; missing ones are not reported.
const OPTIONAL_END=new Set(['p','li','dt','dd','tr','td','th','thead','tbody','tfoot','colgroup','caption','option','optgroup','rt','rp','html','head','body'])
const RAW=new Set(['script','style','textarea','title','xmp','noscript','template'])

/** Tag balance of the source as written: [{kind:'unclosed'|'stray', tag, line}]. */
export function tagBalance(source){
 const s=String(source??''),stack=[],out=[]
 const lineAt=i=>{let n=1;for(let k=0;k<i;k++)if(s.charCodeAt(k)===10)n++;return n}
 const re=/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>|<\?[^>]*>|<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g
 let m
 while((m=re.exec(s))){
  if(!m[2])continue
  const tag=m[2].toLowerCase(),close=m[1]==='/'
  if(!close){
   if(VOID.has(tag)||/\/\s*$/.test(m[3]))continue
   stack.push({tag,at:m.index})
   if(RAW.has(tag)){
    const end=new RegExp(`</${tag}\\s*>`,'ig');end.lastIndex=re.lastIndex
    const e=end.exec(s)
    if(!e){continue}
    stack.pop();re.lastIndex=end.lastIndex
   }
   continue
  }
  if(VOID.has(tag))continue
  let i=stack.length-1
  while(i>=0&&stack[i].tag!==tag)i--
  if(i<0){out.push({kind:'stray',tag,line:lineAt(m.index)});continue}
  for(let k=stack.length-1;k>i;k--)if(!OPTIONAL_END.has(stack[k].tag))out.push({kind:'unclosed',tag:stack[k].tag,line:lineAt(stack[k].at)})
  stack.length=i
 }
 for(const o of stack)if(!OPTIONAL_END.has(o.tag))out.push({kind:'unclosed',tag:o.tag,line:lineAt(o.at)})
 return out.sort((a,b)=>a.line-b.line)
}

/**
 * Findings for the editor: [{code, level:'error'|'warning'|'info', tag?, line?}].
 * Errors ask for a second confirmation before applying; the source itself is kept as written.
 */
export function blockWarnings(source){
 const s=String(source??''),out=[]
 if(!s.trim())return [{code:'empty',level:'error'}]
 if(s.length>MAX_BLOCK_CHARS)out.push({code:'large',level:'warning'})
 for(const b of tagBalance(s))out.push({code:b.kind,level:'error',tag:b.tag,line:b.line})
 if(/<script\b/i.test(s))out.push({code:'script',level:'warning'})
 if(/<[^>]+\son[a-z]+\s*=/i.test(s))out.push({code:'handler',level:'warning'})
 if(/\b(?:href|src|action|formaction)\s*=\s*["']?\s*(?:javascript|vbscript):/i.test(s))out.push({code:'js-url',level:'warning'})
 if(/<(iframe|object|embed|applet|frame)\b/i.test(s))out.push({code:'frame',level:'info'})
 if(/<form\b/i.test(s))out.push({code:'form',level:'info'})
 if(/\b(?:src|srcset|poster|background|data)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(s)||/url\s*\(\s*["']?\s*(?:https?:)?\/\//i.test(s)||/@import/i.test(s))out.push({code:'remote',level:'info'})
 return out
}

/** Bilingual text for a finding; t(zh,en). */
export function warningText(w,t){
 const tag=w.tag?`<${w.tag}>`:'',line=w.line?t(`（第 ${w.line} 行）`,` (line ${w.line})`):''
 switch(w.code){
  case 'empty':return t('區塊是空的；套用後此區塊會被清除。','The block is empty; applying removes it.')
  case 'large':return t('區塊過大，不提供即時預覽。','The block is too large for a live preview.')
  case 'unclosed':return t(`${tag} 沒有結束標籤${line}。`,`${tag} is not closed${line}.`)
  case 'stray':return t(`多出的結束標籤 </${w.tag}>${line}。`,`Stray end tag </${w.tag}>${line}.`)
  case 'script':return t('含有 <script>：預覽中不會執行，發佈後是否執行取決於網站。','Contains <script>: never run in the preview; the site decides on publish.')
  case 'handler':return t('含有 on* 事件屬性：預覽中已移除。','Contains on* event attributes: removed in the preview.')
  case 'js-url':return t('含有 javascript: 連結：預覽中已移除。','Contains javascript: URLs: removed in the preview.')
  case 'frame':return t('含有 iframe／嵌入物件：預覽中以佔位框顯示，不會載入。','Contains iframes/embeds: shown as placeholders, never loaded.')
  case 'form':return t('含有表單：預覽中不可操作。','Contains a form: inert in the preview.')
  case 'remote':return t('含有遠端資源：預覽不連網，遠端圖片以佔位框顯示。','References remote resources: the preview stays offline; remote images show as placeholders.')
  default:return w.code
 }
}
