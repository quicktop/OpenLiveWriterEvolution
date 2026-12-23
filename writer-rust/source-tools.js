// Source tools (#03): pure helpers for the HTML source dialog. No DOM, no network, no deps.
// checkHtml: syntax checks with line/column. formatHtml: whitespace-only re-indent that never
// touches <pre>/<textarea>/<script>/<style> or white-space:pre content and verifies that only
// whitespace changed. regexJob: find/replace payload executed in a worker (runBounded) so a
// catastrophic pattern is terminated after a time limit. Markdown conversion takes injected
// libraries (marked, turndown) so this module stays dependency-free.

export const VOID=new Set('area base br col embed hr img input link meta source track wbr'.split(' '))
const RAW=new Set(['script','style','textarea','title'])
const OPTIONAL_END=new Set('p li dt dd option optgroup tr td th thead tbody tfoot colgroup caption rb rt rp html head body'.split(' '))
export const BLOCK=new Set(('address article aside blockquote body caption colgroup dd details dialog div dl dt fieldset figcaption figure footer form '+
 'h1 h2 h3 h4 h5 h6 head header hgroup hr html li link main meta nav ol optgroup option p pre section summary table tbody td tfoot th thead title tr ul '+
 'video audio iframe noscript template base').split(' '))
const PRE=new Set(['pre','textarea','script','style','listing','xmp','plaintext'])

/** Offset -> {line,col}, both 1-based. */
export function position(src,offset){
 let line=1,last=-1
 for(let i=src.indexOf('\n');i!==-1&&i<offset;i=src.indexOf('\n',i+1)){line++;last=i}
 return {line,col:offset-last}
}
// Same result as position(), indexed once so large documents are not rescanned per issue.
function positioner(src){
 const breaks=[]
 for(let i=src.indexOf('\n');i!==-1;i=src.indexOf('\n',i+1))breaks.push(i)
 return offset=>{
  let lo=0,hi=breaks.length
  while(lo<hi){const mid=(lo+hi)>>1;if(breaks[mid]<offset)lo=mid+1;else hi=mid}
  return {line:lo+1,col:offset-(lo?breaks[lo-1]:-1)}
 }
}

const NAME=/^[a-zA-Z][^\s/>\0]*/
function parseAttrs(s){
 const attrs=[],re=/([^\s"'>\/=\0]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
 let m
 while((m=re.exec(s)))attrs.push({name:m[1].toLowerCase(),value:m[2]??m[3]??m[4]??'',quoted:m[2]!==undefined||m[3]!==undefined,bare:m[2]===undefined&&m[3]===undefined&&m[4]===undefined})
 return attrs
}
// Finds the '>' that ends a tag, honouring quoted attribute values. Returns -1 when unterminated.
function tagEnd(src,i){
 let q=''
 for(;i<src.length;i++){
  const c=src[i]
  if(q){if(c===q)q=''}
  else if(c==='"'||c==="'"){if(/[=\s]/.test(src[i-1]??'')||src[i-1]==='=')q=c}
  else if(c==='>')return i
  else if(c==='<'&&q==='')return -2-i // a new tag started before this one ended
 }
 return -1
}

/**
 * Tokenizes HTML into text/open/close/comment/doctype/raw tokens with offsets. Tokens are a
 * lossless partition of the input: tokens.map(t=>t.raw).join('')===src.
 */
export function tokenize(src){
 const out=[],n=src.length
 let i=0,text=0
 const flush=end=>{if(end>text)out.push({type:'text',raw:src.slice(text,end),start:text});text=end}
 while(i<n){
  const lt=src.indexOf('<',i)
  if(lt===-1)break
  i=lt
  if(src.startsWith('<!--',i)){
   flush(i)
   const e=src.indexOf('-->',i+4),end=e===-1?n:e+3
   out.push({type:'comment',raw:src.slice(i,end),start:i,unterminated:e===-1})
   i=text=end;continue
  }
  if(src[i+1]==='!'||src[i+1]==='?'){
   flush(i)
   const e=src.indexOf('>',i),end=e===-1?n:e+1
   out.push({type:/^<!doctype/i.test(src.slice(i,i+9))?'doctype':'comment',raw:src.slice(i,end),start:i,unterminated:e===-1})
   i=text=end;continue
  }
  const close=src[i+1]==='/'
  const nm=NAME.exec(src.slice(i+(close?2:1),i+(close?2:1)+64))
  if(!nm){i++;continue} // a literal '<' in text
  flush(i)
  const name=nm[0].toLowerCase(),body=i+(close?2:1)+nm[0].length
  let e=tagEnd(src,body)
  if(e<-1){ // '<' inside the tag: treat as unterminated up to that point
   const stop=-2-e
   out.push({type:close?'close':'open',name,raw:src.slice(i,stop),start:i,attrs:close?[]:parseAttrs(src.slice(body,stop)),unterminated:true})
   i=text=stop;continue
  }
  if(e===-1){out.push({type:close?'close':'open',name,raw:src.slice(i),start:i,attrs:close?[]:parseAttrs(src.slice(body)),unterminated:true});i=text=n;break}
  const inner=src.slice(body,e),selfClose=!close&&/\/\s*$/.test(inner)
  const tok={type:close?'close':'open',name,raw:src.slice(i,e+1),start:i,attrs:close?[]:parseAttrs(inner.replace(/\/\s*$/,'')),selfClose}
  out.push(tok)
  i=text=e+1
  if(tok.type==='open'&&RAW.has(name)&&!selfClose){
   const re=new RegExp('</'+name+'(?=[\\s/>])','ig');re.lastIndex=i
   const m=re.exec(src),end=m?m.index:n
   if(end>i)out.push({type:'raw',raw:src.slice(i,end),start:i,parent:name})
   if(!m)tok.unclosedRaw=true
   i=text=end
  }
 }
 flush(n)
 return out
}

const attr=(tok,name)=>tok.attrs?.find(a=>a.name===name)
const prelike=tok=>PRE.has(tok.name)||/white-space\s*:\s*(pre|break-spaces)/i.test(attr(tok,'style')?.value||'')

/**
 * Syntax checks. Returns [{severity:'error'|'warning',code,message:[zh,en],start,line,col}],
 * sorted by position. Optional end tags (p, li, td…) closed implicitly are not reported.
 */
export function checkHtml(src){
 const issues=[],stack=[],ids=new Map(),at=positioner(src)
 const add=(severity,code,start,zh,en)=>{const p=at(start);issues.push({severity,code,start,line:p.line,col:p.col,message:[zh,en]})}
 for(const tok of tokenize(src)){
  if(tok.unterminated){
   if(tok.type==='comment'||tok.type==='doctype')add('error','unterminated-comment',tok.start,'註解或宣告沒有結束','Comment or declaration is not terminated')
   else add('error','unterminated-tag',tok.start,`<${tok.name}> 標籤沒有以 > 結束`,`<${tok.name}> tag is missing its closing >`)
  }
  if(tok.type==='open'){
   const seen=new Set()
   for(const a of tok.attrs){
    if(seen.has(a.name))add('error','duplicate-attr',tok.start,`<${tok.name}> 的屬性 ${a.name} 重複`,`Duplicate attribute ${a.name} on <${tok.name}>`)
    seen.add(a.name)
    if(/^on/.test(a.name))add('warning','event-handler',tok.start,`<${tok.name}> 含有事件屬性 ${a.name}，發佈時可能被移除`,`<${tok.name}> has event handler ${a.name}; it may be stripped when publishing`)
    if(/^(href|src|action|formaction)$/.test(a.name)&&/^\s*javascript:/i.test(a.value))add('warning','javascript-url',tok.start,`<${tok.name}> 使用 javascript: 網址`,`<${tok.name}> uses a javascript: URL`)
   }
   const id=attr(tok,'id')
   if(id&&id.value){
    if(ids.has(id.value))add('error','duplicate-id',tok.start,`id="${id.value}" 重複（第 ${ids.get(id.value)} 行已使用）`,`Duplicate id="${id.value}" (first used on line ${ids.get(id.value)})`)
    else ids.set(id.value,at(tok.start).line)
   }
   if(tok.name==='img'){
    if(!attr(tok,'alt'))add('warning','img-alt',tok.start,'圖片缺少 alt 替代文字','Image is missing alt text')
    if(!attr(tok,'src')?.value)add('warning','img-src',tok.start,'圖片缺少 src','Image has no src')
   }
   if(tok.name==='script')add('warning','script',tok.start,'含有 <script>，編輯器與 WordPress 可能會移除','Contains <script>; the editor and WordPress may remove it')
   if(tok.name==='a'&&stack.some(s=>s.name==='a'))add('error','nested-link',tok.start,'連結 <a> 不可巢狀','Links <a> cannot be nested')
   if(tok.unclosedRaw)add('error','unclosed-raw',tok.start,`<${tok.name}> 沒有對應的 </${tok.name}>`,`<${tok.name}> has no matching </${tok.name}>`)
   const foreign=tok.name==='svg'||tok.name==='math'||stack.some(s=>s.name==='svg'||s.name==='math')
   if(tok.selfClose&&!VOID.has(tok.name)&&!foreign)add('warning','self-closing',tok.start,`<${tok.name}/> 不是空元素，/> 會被忽略`,`<${tok.name}/> is not a void element; the /> is ignored`)
   if(!VOID.has(tok.name)&&!RAW.has(tok.name)&&!(tok.selfClose&&foreign))stack.push(tok)
  }else if(tok.type==='close'){
   if(VOID.has(tok.name)){add('warning','void-close',tok.start,`</${tok.name}> 是多餘的結束標籤`,`</${tok.name}> is an unnecessary end tag`);continue}
   if(RAW.has(tok.name))continue
   const open=stack.findLastIndex(s=>s.name===tok.name)
   if(open===-1){add('error','stray-close',tok.start,`多餘的 </${tok.name}>，找不到對應的開始標籤`,`Stray </${tok.name}> with no matching start tag`);continue}
   for(const inner of stack.splice(open).slice(1))
    if(!OPTIONAL_END.has(inner.name))add('error','misnested',inner.start,`<${inner.name}> 在 </${tok.name}> 之前沒有關閉`,`<${inner.name}> is not closed before </${tok.name}>`)
  }
 }
 for(const open of stack)if(!OPTIONAL_END.has(open.name))add('error','unclosed',open.start,`<${open.name}> 沒有關閉`,`<${open.name}> is never closed`)
 return issues.sort((a,b)=>a.start-b.start)
}

export const INDENTS={'2':'  ','4':'    ',tab:'\t'}
// A line break may go before a block start tag or after a block end (end tag, void block, doctype).
const startsBlock=tok=>tok.type==='open'&&BLOCK.has(tok.name)
const endsBlock=tok=>tok.type==='close'&&BLOCK.has(tok.name)||tok.type==='open'&&BLOCK.has(tok.name)&&(VOID.has(tok.name)||tok.name==='meta')||tok.type==='doctype'
const breakable=(prev,next)=>startsBlock(next)||endsBlock(prev)
const sameIgnoringSpace=(a,b)=>a.replace(/\s+/g,'')===b.replace(/\s+/g,'')
function protectedText(src){
 // Content whose whitespace is significant: raw text elements and pre-like elements.
 const parts=[],stack=[]
 let depth=0
 for(const tok of tokenize(src)){
  if(tok.type==='raw'){parts.push(tok.raw);continue}
  if(depth)parts.push(tok.raw)
  if(tok.type==='open'&&!VOID.has(tok.name)&&!tok.selfClose&&!RAW.has(tok.name)){const p=prelike(tok);stack.push(p);if(p)depth++}
  else if(tok.type==='close'&&stack.length&&!VOID.has(tok.name)&&!RAW.has(tok.name)){if(stack.pop())depth--;if(!depth)parts.push('\u0000')}
 }
 return parts.join('')
}

/**
 * Re-indents HTML by changing only inter-tag whitespace adjacent to block-level tags, outside
 * whitespace-sensitive content. Returns {html,changed,ok}; ok=false means the safety check
 * failed and the original is returned unchanged.
 */
export function formatHtml(src,{indent='2',onBreak}={}){
 const unit=INDENTS[indent]??(typeof indent==='string'?indent:'  ')
 const toks=tokenize(src),out=[],stack=[]
 let pre=0,blocks=0,prev=null
 const top=()=>stack.at(-1)
 for(let i=0;i<toks.length;i++){
  const tok=toks[i]
  const ws=tok.type==='text'&&!/\S/.test(tok.raw)
  if(ws&&!pre&&prev&&prev.type!=='text'&&prev.type!=='raw'){
   const next=toks[i+1]
   if(next&&next.type!=='text'&&next.type!=='raw'&&breakable(prev,next))continue // dropped; break emitted below
  }
  if(tok.type!=='text'&&tok.type!=='raw'&&prev&&prev.type!=='text'&&prev.type!=='raw'&&!pre&&breakable(prev,tok)){
   let depth=blocks
   if(tok.type==='close'&&top()&&top().name===tok.name&&top().block)depth--
   const whitespace='\n'+unit.repeat(Math.min(40,Math.max(0,depth)))
   onBreak?.(prev.start+prev.raw.length,tok.start,whitespace)
   out.push(whitespace)
  }
  out.push(tok.raw)
  if(tok.type==='open'&&!VOID.has(tok.name)&&!tok.selfClose&&!RAW.has(tok.name)){
   const e={name:tok.name,block:BLOCK.has(tok.name),pre:prelike(tok)}
   stack.push(e);if(e.block)blocks++;if(e.pre)pre++
  }else if(tok.type==='close'&&!VOID.has(tok.name)&&!RAW.has(tok.name)){
   const at=stack.findLastIndex(s=>s.name===tok.name)
   if(at!==-1)for(const e of stack.splice(at)){if(e.block)blocks--;if(e.pre)pre--}
  }
  // Whitespace-only text that was dropped makes prev the tag before it, so check adjacency on
  // the emitted stream, not the token list.
  prev=tok
 }
 let html=out.join('')
 const ok=sameIgnoringSpace(src,html)&&protectedText(src)===protectedText(html)
 if(!ok)return {html:src,changed:false,ok:false}
 return {html,changed:html!==src,ok:true}
}

const escapeRe=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
// Characters that continue a word. Han and kana are written without spaces, so they never do.
const WORD='[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{Script=Hangul}\\p{N}\\p{M}_]'
/** Builds the RegExp for a find request; throws SyntaxError on an invalid pattern. */
export function buildRegex({find,regex=false,caseSensitive=false,wholeWord=false,multiline=true,dotAll=false}){
 if(!find)throw new SyntaxError('empty')
 const p=regex?find:escapeRe(find),flags='g'+(caseSensitive?'':'i')+(multiline?'m':'')+(dotAll?'s':'')
 // Unicode mode keeps emoji and other astral characters whole. Patterns that are only valid
 // without it (such as a needless \- escape) still run the old way.
 try{
  new RegExp(p,flags+'u') // the pattern must be valid by itself, before it is wrapped
  // A boundary only fails between two word characters, so <p> still matches before text.
  const inside=`(?<=${WORD})(?=${WORD})`
  return new RegExp(wholeWord?`(?!${inside})(?:${p})(?!${inside})`:p,flags+'u')
 }catch{return new RegExp(wholeWord?'\\b(?:'+p+')\\b':p,flags)}
}

/**
 * Pure find/replace job (runs inside the worker). mode 'find' returns
 * {count,matches:[{index,length,text,line}]} (matches capped at limit); mode 'replace' returns
 * {count,result}. Errors come back as {error}. Literal mode escapes $ in the replacement.
 */
export function regexJob(req){
 try{
  const re=buildRegex(req),src=String(req.source??''),limit=req.limit??200
  if(req.mode==='replace'){
   let count=0
   const rep=req.regex?String(req.replace??''):String(req.replace??'').replace(/\$/g,'$$$$')
   const result=src.replace(re,(...args)=>{count++;return expand(rep,args,typeof args.at(-1)==='object'?args.at(-1):undefined)})
   return {count,result}
  }
  const matches=[]
  let count=0,line=1,scanned=0,m
  while((m=re.exec(src))){
   // Step over a whole code point, or a unicode regex would match the same spot forever.
   if(m[0]==='')re.lastIndex+=re.unicode&&src.codePointAt(re.lastIndex)>0xffff?2:1
   count++
   if(matches.length<limit){
    for(let i=src.indexOf('\n',scanned);i!==-1&&i<m.index;i=src.indexOf('\n',i+1))line++
    scanned=m.index
    matches.push({index:m.index,length:m[0].length,text:m[0].slice(0,200).replace(/[\uD800-\uDBFF]$/,''),line})
   }
  }
  return {count,matches}
 }catch(e){return {error:e instanceof SyntaxError?'pattern':'failed',message:String(e?.message||e)}}
}
// Expands $&, $1..$99, $<name>, $$ for one match (String.replace semantics).
function expand(rep,args,groups){
 const m=args[0],nGroups=args.length-(groups?4:3)
 const caps=args.slice(1,1+nGroups),index=args[1+nGroups],input=args[2+nGroups]
 return rep.replace(/\$(\$|&|`|'|\d{1,2}|<([^>]*)>)/g,(all,k,name)=>{
  if(k==='$')return '$'
  if(k==='&')return m
  if(k==='`')return input.slice(0,index)
  if(k==="'")return input.slice(index+m.length)
  if(name!==undefined)return groups?(groups[name]??''):all
  let n=+k
  if(n>caps.length&&k.length===2&&+k[0]<=caps.length&&+k[0]>0)return (caps[+k[0]-1]??'')+k[1]
  return n>0&&n<=caps.length?(caps[n-1]??''):all
 })
}

/** Default worker: bundled by Vite as a same-origin module worker (CSP default-src 'self'). */
export function defaultWorker(){
 return new Worker(new URL('./source-tools.worker.js',import.meta.url),{type:'module'})
}
/**
 * Runs regexJob in a fresh worker that is terminated after `timeout` ms. Rejects with
 * Error('timeout') or Error('worker-unavailable'); never falls back to the UI thread.
 * Aborting `signal` terminates the worker and rejects with Error('aborted').
 */
export function runBounded(req,{timeout=1500,createWorker=defaultWorker,signal}={}){
 return new Promise((ok,fail)=>{
  if(signal?.aborted){fail(new Error('aborted'));return}
  let w
  try{w=createWorker()}catch{fail(new Error('worker-unavailable'));return}
  let done=false
  const finish=(f,v)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);try{w.terminate()}catch{};f(v)}
  const timer=setTimeout(()=>finish(fail,new Error('timeout')),timeout)
  const abort=()=>finish(fail,new Error('aborted'))
  signal?.addEventListener('abort',abort)
  w.onmessage=e=>finish(ok,e.data)
  w.onerror=e=>{e?.preventDefault?.();finish(fail,new Error('worker-error'))}
  try{w.postMessage(req)}catch{finish(fail,new Error('worker-unavailable'))}
 })
}

// ---- Markdown (libraries injected: parent installs `marked` and `turndown`) -------------------
export const KEEP_HTML=['table','iframe','figure','video','audio','sup','sub','u','mark','details','summary']
/** HTML -> Markdown via a TurndownService constructor. Tables/media are kept as raw HTML. */
export function htmlToMarkdown(html,Turndown){
 const td=new Turndown({headingStyle:'atx',codeBlockStyle:'fenced',bulletListMarker:'-',emDelimiter:'*',hr:'---'})
 td.keep(KEEP_HTML)
 return td.turndown(String(html??''))
}
/** Markdown -> HTML via marked (module object or parse function); GFM, synchronous. */
export function markdownToHtml(md,marked){
 const parse=typeof marked==='function'?marked:(marked?.parse?.bind(marked)??marked?.marked?.parse?.bind(marked.marked))
 if(!parse)throw new Error('marked-missing')
 const out=parse(String(md??''),{gfm:true,breaks:false,async:false})
 if(typeof out!=='string')throw new Error('marked-async')
 return out.trim()
}

/** Elements/attributes that are fewer after a conversion: [{name,before,after}] (attrs as @name). */
export function conversionLoss(before,after){
 const count=src=>{
  const m=new Map(),inc=k=>m.set(k,(m.get(k)||0)+1)
  for(const tok of tokenize(src))if(tok.type==='open'){inc(tok.name);for(const a of tok.attrs)if(/^(class|style|id|target|rel|width|height|title|data-.*)$/.test(a.name))inc('@'+a.name)}
  return m
 }
 const a=count(before),b=count(after),out=[]
 for(const [name,n] of a){const k=b.get(name)||0;if(k<n)out.push({name,before:n,after:k})}
 return out.sort((x,y)=>(y.before-y.after)-(x.before-x.after)||x.name.localeCompare(y.name))
}

/** Preview document for a sandboxed iframe: no scripts (sandbox="") and no remote fetches (CSP). */
export function previewDocument(html){
 return '<!doctype html><html><head><meta charset="utf-8">'+
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`+
  '<style>body{font:15px/1.6 "Segoe UI",sans-serif;margin:12px;color:#1e3433;overflow-wrap:anywhere}img{max-width:100%}pre{background:#f3f5f5;padding:8px;overflow:auto}table{border-collapse:collapse}td,th{border:1px solid #ccd;padding:3px 6px}</style>'+
  '</head><body>'+String(html??'')+'</body></html>'
}
