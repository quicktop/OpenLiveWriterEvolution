import {parseFragment} from 'parse5'

// Search-result preview and SEO preflight. Pure functions only (no network);
// the link check itself runs in Rust (`seo_check_links`) after explicit consent.

/** Width units: CJK, full-width and astral characters count as 2 (≈ Google's pixel budget). */
export const LIMITS={title:60,titleMin:20,description:160,descriptionMin:70,text:600}
export const FIELDS=['title','description','focus','canonical','noindex']
export const PLUGINS=['yoast','rankmath']
const WIDE=/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/
const EMOJI=/\p{Emoji_Presentation}|\uFE0F/u
// Measure and cut whole characters so emoji sequences and accents stay together.
const segmenter=new Intl.Segmenter()
const chars=s=>Array.from(segmenter.segment(s),x=>x.segment)
const cells=c=>c.codePointAt(0)>0xffff||WIDE.test(c)||EMOJI.test(c)?2:1
export function width(s=''){
 return chars(s).reduce((n,c)=>n+cells(c),0)
}
/** Cut to `limit` width units (preferring a word boundary) and add an ellipsis. */
export function clip(s='',limit){
 s=s.trim()
 if(width(s)<=limit)return {text:s,cut:false}
 let out='',w=0
 for(const ch of chars(s)){
  const cw=cells(ch)
  if(w+cw>limit-1)break
  out+=ch;w+=cw
 }
 const space=out.lastIndexOf(' ')
 if(!/^\s/.test(s.slice(out.length))&&space>0&&width(out.slice(space))<=15)out=out.slice(0,space)
 return {text:out.replace(/[\s,.;:、，。；：-]+$/u,'')+'…',cut:true}
}

const SKIP_TEXT=new Set(['script','style','noscript','template','iframe','svg'])
function walk(node,visit){
 if(visit(node)===false)return
 node.childNodes?.forEach(c=>walk(c,visit))
}
const attr=(node,name)=>node.attrs?.find(a=>a.name===name)?.value
const BLOCK=/^(p|div|li|h[1-6]|br|tr|td|th|blockquote|figcaption|pre)$/
function textOf(node){
 if(SKIP_TEXT.has(node.tagName))return ''
 if(node.nodeName==='#text')return node.value
 const inner=(node.childNodes||[]).map(textOf).join('')
 return BLOCK.test(node.tagName||'')?` ${inner} `:inner
}
const squash=s=>s.replace(/\s+/g,' ').trim()
export function plainText(html=''){ return squash(textOf(parseFragment(html))) }

export function slugify(title=''){
 return title.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-+|-+$/g,'').slice(0,60).replace(/-+$/,'')
}
/** Expand the common Yoast (%%x%%) and Rank Math (%x%) title variables for preview. */
export function expand(template,{title='',site='',excerpt=''}){
 const values={title,sitename:site,sep:'-',excerpt}
 return squash(template.replace(/%%?(title|sitename|sep|excerpt)%%?/g,(_,k)=>values[k]))
}
function hostOf(site){ try{return new URL(site).host}catch{return ''} }

/** Google-style snippet: {title,url,breadcrumb,description,titleCut,descriptionCut,generated}. */
export function snippet({title='',seo={},html='',site='',slug=''}){
 const host=hostOf(site),text=plainText(html)
 const excerpt=clip(text,LIMITS.description).text
 const custom=seo.title?.trim()
 // Only the SEO title is a template; the post title is shown as written.
 const fullTitle=(custom&&expand(custom,{title,site:host,excerpt}))||squash(title)
 const generated=!seo.description?.trim()
 const fullDesc=generated?text:expand(seo.description,{title,site:host,excerpt})
 let url=seo.canonical?.trim()||''
 if(!url&&host){
  const path=new URL(site).pathname.replace(/\/+$/,'')
  let segment=slugify(title)
  try{
   const raw=decodeURIComponent(slug.trim())
   if(raw&&!/^\.{1,2}$|[\/\\?#\x00-\x1f]/.test(raw))segment=encodeURIComponent(raw)
  }catch{} // Incomplete percent escape while typing: keep the title estimate.
  url=`https://${host}${path}/${segment?segment+'/':''}`
 }
 let breadcrumb=host
 try{
  const u=new URL(url)
  breadcrumb=[u.host,...decodeURIComponent(u.pathname).split('/').filter(Boolean)].join(' › ')
 }catch{}
 const t=clip(fullTitle,LIMITS.title),d=clip(fullDesc,LIMITS.description)
 return {title:t.text,url,breadcrumb,description:d.text,titleCut:t.cut,descriptionCut:d.cut,generated,fullTitle,fullDescription:squash(fullDesc)}
}

// ---- Links --------------------------------------------------------------------------------
// Local attachments (attachments/<sha256>.<ext>), relative links, anchors and non-web schemes
// are never sent anywhere. Private/internal hosts are skipped here and again in Rust.
const ATTACHMENT=/(^|[/\\])attachments[/\\][0-9a-f]{64}\.[a-z0-9]{1,5}([?#].*)?$/i
const INTERNAL=/(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|home\.arpa|test|invalid|example|onion)$/
function privateV4(h){
 const m=/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h)
 if(!m)return null
 const [a,b,c]=m.slice(1).map(Number)
 return a===0||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<32)||(a===192&&b===168)||(a===100&&b>=64&&b<128)||(a===192&&b===0&&c<=2)||(a===198&&(b===18||b===19||b===51))||(a===203&&b===0&&c===113)
}
export function privateHost(hostname=''){
 const h=hostname.toLowerCase().replace(/\.$/,'')
 if(h.startsWith('['))return /^\[(::1?|f[cd]|fe[89ab]|::ffff:|2001:db8|64:ff9b)/.test(h)
 const v4=privateV4(h)
 if(v4!==null)return v4
 return !h.includes('.')||INTERNAL.test(h)
}
/** 'check' | 'local' | 'relative' | 'anchor' | 'empty' | 'skip' | 'private' */
export function classifyLink(raw){
 const v=(raw||'').trim()
 if(!v)return 'empty'
 if(v.startsWith('#'))return 'anchor'
 if(ATTACHMENT.test(v)&&(!/^[a-z][a-z0-9+.-]*:/i.test(v)||/^(asset|tauri|file):/i.test(v)||/^https?:\/\/[^/]*\.localhost(:\d+)?\//i.test(v)))return 'local'
 if(v.startsWith('//'))return classifyLink('https:'+v)
 if(!/^[a-z][a-z0-9+.-]*:/i.test(v))return 'relative'
 let u
 try{u=new URL(v)}catch{return 'skip'}
 if(!/^https?:$/.test(u.protocol)||u.username||u.password)return 'skip'
 if(privateHost(u.hostname))return 'private'
 if(u.port&&!['80','443'].includes(u.port))return 'skip'
 return 'check'
}
function normalize(v){
 const u=new URL(v.trim().startsWith('//')?'https:'+v.trim():v.trim())
 u.hash=''
 return u.href
}
/** Unique checkable URLs (fragment removed) plus counts of what is not checked. */
export function collectLinks(html='',max=100){
 const counts={local:0,relative:0,anchor:0,empty:0,skip:0,private:0},check=[]
 walk(parseFragment(html),n=>{
  const raw=n.tagName==='a'?attr(n,'href'):n.tagName==='img'?attr(n,'src'):undefined
  if(raw===undefined||(n.tagName==='img'&&/^\s*data:/i.test(raw)))return
  const kind=classifyLink(raw)
  if(kind!=='check'){counts[kind]++;return}
  const url=normalize(raw)
  if(!check.includes(url))check.push(url)
 })
 return {check:check.slice(0,max),over:Math.max(0,check.length-max),...counts}
}

// ---- Preflight ----------------------------------------------------------------------------
const FILENAME=/^[\w ().-]+\.(png|jpe?g|gif|webp|avif|bmp|heic)$|^(img|dsc|image|screenshot|螢幕擷取畫面)[-_ ]?\d+/i
const short=src=>/^data:/i.test(src)?'data:…':src.length>60?'…'+src.slice(-57):src
function includesPhrase(text,phrase){
 const norm=s=>squash(s.normalize('NFKC').toLowerCase())
 return !!phrase&&norm(text).includes(norm(phrase))
}
/** Returns [{level:'error'|'warn'|'info', code, count?, items?}] sorted by severity. */
export function preflight({html='',title='',seo={},site=''}){
 const out=[],doc=parseFragment(html)
 const missing=[],empty=[],named=[]
 let h1=0,emptyLinks=0,intro=''
 walk(doc,n=>{
  if(n.tagName==='img'){
   const alt=attr(n,'alt'),src=attr(n,'src')||''
   if(alt===undefined)missing.push(short(src))
   else if(!alt.trim())empty.push(short(src))
   else if(FILENAME.test(alt.trim()))named.push(alt.trim())
  }
  if(n.tagName==='h1')h1++
  if(n.tagName==='a'){
   const href=attr(n,'href')
   // <a id> / <a name> without href is a fragment target, not a link.
   if(href===undefined?!(attr(n,'id')||attr(n,'name')):!href.trim())emptyLinks++
  }
  if(!intro&&n.tagName==='p'){intro=squash(textOf(n))}
 })
 const text=squash(textOf(doc))
 if(!intro)intro=clip(text,300).text
 if(missing.length)out.push({level:'error',code:'alt-missing',count:missing.length,items:missing})
 if(empty.length)out.push({level:'info',code:'alt-empty',count:empty.length,items:empty})
 if(named.length)out.push({level:'warn',code:'alt-filename',count:named.length,items:named})
 if(emptyLinks)out.push({level:'warn',code:'link-empty',count:emptyLinks})
 if(h1)out.push({level:'warn',code:'h1-body',count:h1})
 const s=snippet({title,seo,html,site})
 const tw=width(s.fullTitle)
 if(!s.fullTitle)out.push({level:'error',code:'title-missing'})
 else if(tw>LIMITS.title)out.push({level:'warn',code:'title-long',count:tw})
 else if(tw<LIMITS.titleMin)out.push({level:'info',code:'title-short',count:tw})
 const dw=width(s.fullDescription)
 if(s.generated)out.push({level:'info',code:'description-generated'})
 else if(dw>LIMITS.description)out.push({level:'warn',code:'description-long',count:dw})
 else if(dw<LIMITS.descriptionMin)out.push({level:'info',code:'description-short',count:dw})
 if(width(text)<LIMITS.text)out.push({level:'info',code:'text-short',count:width(text)})
 const focus=seo.focus?.trim()
 if(focus){
  if(!includesPhrase(s.fullTitle,focus))out.push({level:'warn',code:'focus-title'})
  if(!s.generated&&!includesPhrase(s.fullDescription,focus))out.push({level:'warn',code:'focus-description'})
  if(!includesPhrase(intro,focus))out.push({level:'warn',code:'focus-intro'})
 }
 const rank={error:0,warn:1,info:2}
 return out.sort((a,b)=>rank[a.level]-rank[b.level])
}
const issueText={
 'alt-missing':['{n} 張圖片缺少 ALT 替代文字','{n} image(s) missing ALT text'],
 'alt-empty':['{n} 張圖片 ALT 為空（僅適用裝飾性圖片）','{n} image(s) with empty ALT (decorative only)'],
 'alt-filename':['{n} 張圖片的 ALT 看起來像檔名','{n} ALT text(s) look like file names'],
 'link-empty':['{n} 個連結沒有網址','{n} link(s) without a URL'],
 'h1-body':['內文有 {n} 個 H1；佈景主題通常已用文章標題作為 H1','{n} H1 in the body; themes usually render the post title as H1'],
 'title-missing':['缺少標題','Title is missing'],
 'title-long':['SEO 標題過長（{n}/60），搜尋結果會被截斷','SEO title too long ({n}/60); results will truncate it'],
 'title-short':['SEO 標題偏短（{n}）','SEO title is short ({n})'],
 'description-generated':['未填中繼描述，搜尋引擎可能自行擷取內文','No meta description; search engines may pick text themselves'],
 'description-long':['中繼描述過長（{n}/160）','Meta description too long ({n}/160)'],
 'description-short':['中繼描述偏短（{n}）','Meta description is short ({n})'],
 'text-short':['內文偏短','Body text is short'],
 'focus-title':['SEO 標題未包含焦點關鍵字','Focus keyphrase not in SEO title'],
 'focus-description':['中繼描述未包含焦點關鍵字','Focus keyphrase not in meta description'],
 'focus-intro':['第一段未包含焦點關鍵字','Focus keyphrase not in the first paragraph'],
}
export function describeIssue(issue,t){
 const [z,e]=issueText[issue.code]||[issue.code,issue.code]
 return t(z,e).replace('{n}',issue.count??'')
}

// ---- Plugin fields --------------------------------------------------------------------------
/** Blank fields the site's REST schema does not allow writing (fields from `seo_schema`). */
export function restrict(value={},fields){
 const allowed=fields?.[value.plugin]
 if(!allowed)return value
 const out={...value}
 for(const f of FIELDS)if(!allowed[f]&&out[f]!==undefined&&out[f]!==''&&out[f]!==null)out[f]=f==='noindex'?null:''
 return out
}
/** True when nothing would be written (Rust `seo::apply` is then a no-op). */
export function isEmpty(value={}){
 return !PLUGINS.includes(value.plugin)||!FIELDS.some(f=>f==='noindex'?typeof value.noindex==='boolean':!!value[f]?.trim?.())
}
export const seoMessages={
 seo:['SEO 欄位格式無效（標題、描述不可含換行，正規網址須為 http/https）。','Invalid SEO fields (no line breaks; canonical must be http/https).'],
 seo_schema:['網站的 REST 結構未開放部分 SEO 欄位寫入，已停止發布。請讀取可寫欄位後再試。','The site does not expose some SEO fields as writable REST meta. Publishing stopped; read writable fields and retry.'],
 consent:['需先同意才能檢查連結。','Consent is required before checking links.'],
 links:['連結過多，最多一次檢查 100 個。','Too many links; at most 100 per check.'],
}
const reasons={
 private:['私有或內部網址，未連線','Private or internal address, not contacted'],
 port:['非標準連接埠，未連線','Non-standard port, not contacted'],
 scheme:['非網頁網址','Not a web URL'],
 credentials:['網址含帳密，未連線','URL contains credentials, not contacted'],
 dns:['找不到網域','Domain not found'],
 timeout:['逾時','Timed out'],
 network:['連線失敗','Connection failed'],
 redirects:['重新導向次數過多','Too many redirects'],
 location:['重新導向缺少目的地','Redirect without a target'],
 url:['網址無效','Invalid URL'],
 length:['網址過長','URL too long'],
}
export function linkText(r,t){
 const why=r.reason?t(...(reasons[r.reason]||[r.reason,r.reason])):''
 switch(r.status){
  case 'ok':return t('正常','OK')+` (${r.code})`
  case 'redirect':return t('已轉址至','Redirects to')+' '+r.final
  case 'broken':return t('失效','Broken')+(r.code?` (${r.code})`:'')+(why?' · '+why:'')
  case 'warn':return t('無法確認（可能需要登入或被阻擋）','Unconfirmed (login required or blocked)')+` (${r.code})`
  case 'skipped':return t('略過','Skipped')+(why?' · '+why:'')
  default:return t('錯誤','Error')+(why?' · '+why:'')
 }
}
