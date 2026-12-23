// Site theme preview helpers (pure; no network, no DOM).
// 網站樣式預覽輔助函式：純函式，不連網、不依賴 DOM。
import {parse} from 'parse5'

export const DEVICES=[
 {id:'desktop',width:1280,zh:'桌機',en:'Desktop'},
 {id:'tablet',width:820,zh:'平板',en:'Tablet'},
 {id:'mobile',width:390,zh:'手機',en:'Mobile'},
]
// Bounds for one explicit fetch: stylesheet requests and total CSS kept.
// MAX_CSS is UTF-8 bytes, the same as CACHE_LIMIT in src/network/theme.rs.
export const MAX_SHEETS=12
export const MAX_CSS=4<<20

const attrs=node=>Object.fromEntries((node.attrs||[]).map(({name,value})=>[name,value]))
const screenMedia=m=>{const v=(m||'').trim().toLowerCase();return !v||v==='all'||v==='screen'?'':v}
const printOnly=m=>{const v=(m||'').trim().toLowerCase();return v==='print'||v==='speech'}

// Stylesheets of a homepage in document order: inline {css,media} or linked {href,media}.
// Skips print-only, alternate and disabled sheets.
export function sheets(html){
 const result=[]
 function visit(node){
   if(node.tagName==='template')return
   const a=attrs(node)
   if(node.tagName==='style'&&!printOnly(a.media))result.push({css:(node.childNodes||[]).map(n=>n.value||'').join(''),media:screenMedia(a.media)})
   if(node.tagName==='link'&&a.href&&!('disabled' in a)&&!printOnly(a.media)){
     const rel=(a.rel||'').toLowerCase().split(/\s+/)
     if(rel.includes('stylesheet')&&!rel.includes('alternate'))result.push({href:a.href,media:screenMedia(a.media)})
   }
   ;(node.childNodes||[]).forEach(visit)
   if(node.content)visit(node.content)
 }
 visit(parse(html))
 return result
}

// Absolute URL on the site's own HTTPS origin, or null. The backend checks again.
export function sameOrigin(href,base,site){
 try{
   const u=new URL(String(href).trim(),base),s=new URL(site)
   if(u.protocol!=='https:'||s.protocol!=='https:'||u.origin!==s.origin||u.username||u.password)return null
   u.hash=''
   return u.href
 }catch{return null}
}

const comments=css=>css.replace(/\/\*[\s\S]*?(\*\/|$)/g,'')
// @import rules of a stylesheet: [{href,media}] with href as written.
export function imports(css){
 const out=[],re=/@import\s+(?:url\(\s*(['"]?)([^'")]*)\1\s*\)|(['"])([^'"]*)\3)\s*([^;]*);?/gi
 for(const m of comments(css).matchAll(re))out.push({href:(m[2]??m[4]??'').trim(),media:screenMedia(m[5].replace(/\b(layer|supports)\s*\([^)]*\)|\blayer\b/gi,'').trim())})
 return out.filter(i=>i.href)
}

// Removes everything that could load or run something: @import, url(), image-set(),
// legacy expression()/behavior, and any "</" that could close the <style> element.
export function scrub(css){
 return comments(String(css||''))
  .replace(/@import[^;]*;?/gi,'')
  .replace(/@charset[^;]*;?/gi,'')
  .replace(/@namespace[^;]*;?/gi,'')
  .replace(/url\s*\(\s*(['"])[\s\S]*?\1\s*\)|url\s*\([^)]*\)/gi,'none')
  .replace(/(-webkit-)?image-set\s*\([^)]*\)/gi,'none')
  .replace(/expression\s*\(|-moz-binding|behavior\s*:/gi,'x-blocked:')
  .replace(/</g,'\\3c ')
}
// The longest prefix within `limit` UTF-8 bytes; encodeInto never splits a character.
function fit(css,limit){
 if(css.length*3<=limit)return css
 const {read}=new TextEncoder().encodeInto(css,new Uint8Array(limit))
 return css.slice(0,read)
}
const wrap=(css,media)=>media?`@media ${media.replace(/[{}<;]/g,'')}{${css}}`:css

// Collects the site's theme CSS through `get(href)` (null = homepage; otherwise an
// absolute same-origin URL). At most MAX_SHEETS stylesheet requests, one level of
// @import, MAX_CSS UTF-8 bytes (`truncated` when cut). Throws only when the homepage itself fails.
// `missed` counts every skipped sheet; `failed` only the requests that errored.
export async function collectTheme(site,get,{limit=MAX_SHEETS}={}){
 const page=await get(null)
 let requests=0,fetched=0,missed=0,failed=0
 async function load(href,media,base,depth){
   const url=sameOrigin(href,base,site)
   if(!url||requests>=limit){missed++;return ''}
   requests++
   let css
   try{css=String(await get(url))}catch{missed++;failed++;return ''}
   fetched++
   const parts=[]
   for(const i of imports(css)){if(depth<1)parts.push(await load(i.href,i.media,url,depth+1));else missed++}
   parts.push(scrub(css))
   return wrap(parts.join('\n'),media)
 }
 const out=[]
 for(const s of sheets(page))out.push(s.href!==undefined?await load(s.href,s.media,site,0):wrap(scrub(s.css),s.media))
 const all=out.filter(Boolean).join('\n'),css=fit(all,MAX_CSS)
 return {css,sheets:fetched,missed,failed,truncated:css.length<all.length}
}

const escape=s=>String(s??'').replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`)
// A complete, inert preview document: strict CSP (inline styles and data: images
// only), the site's CSS, and WordPress-like single-post markup around the body.
// `body` must already be sanitized by the caller. `extra` gets its own <style>, so
// an unclosed rule at the end of `css` cannot swallow it.
export function themeDocument({title='',body='',css='',extra='',lang='zh-Hant'}={}){
 return '<!doctype html><html lang="'+escape(lang)+'"><head><meta charset="utf-8">'
  +'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: blob:; style-src \'unsafe-inline\'; font-src data:; form-action \'none\'; base-uri \'none\'">'
  +'<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">'
  +'<style>img,video{max-width:100%;height:auto}</style>'
  +'<style>'+scrub(css)+'</style>'+(extra?'<style>'+scrub(extra)+'</style>':'')+'</head>'
  +'<body class="post-template-default single single-post wp-embed-responsive"><div class="wp-site-blocks site"><main id="main" class="site-main wp-block-group">'
  +'<article class="post type-post status-publish hentry"><header class="entry-header"><h1 class="entry-title wp-block-post-title">'+escape(title)+'</h1></header>'
  +'<div class="entry-content wp-block-post-content is-layout-constrained has-global-padding">'+body+'</div></article></main></div></body></html>'
}

// Legacy helper kept for existing callers: themes an already built preview document.
export function themed(document,css){
 return document.replace('</style>',()=>'</style><style>'+scrub(css)+'</style><body class="single single-post"><article class="post"><div class="entry-content">')+'</div></article></body>'
}

// Backend error code → bilingual message.
export function themeError(code,t){
 const m={
   redirect:['網站要求轉址，基於安全不跟隨。請確認帳號的網址。','The site redirected; redirects are not followed. Check the account URL.'],
   type:['網站回應的不是網頁或樣式表。','The site did not return a page or stylesheet.'],
   size:['回應過大，已停止。','The response was too large.'],
   status:['網站回應錯誤狀態。','The site returned an error status.'],
   url:['網址不是同站 HTTPS。','The URL is not same-origin HTTPS.'],
   account:['找不到帳號或網址。','Account or site URL not found.'],
 }[code]||['無法連線到網站。','Could not reach the site.']
 return t(m[0],m[1])
}
