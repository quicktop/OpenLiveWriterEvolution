// Paragraph-level merge helpers for Merge.jsx (pure, no DOM).
// 段落級合併：把 HTML 切成區塊（Gutenberg 區塊、區塊元素或空行分隔的段落），
// 以 LCS 對齊本機與網站版本，讓使用者逐段選擇「保留本機／採用網站／兩者都保留」。
//
// splitBlocks(html) -> string[]          blocks.join('') === html (lossless)
// diffBlocks(local, remote, images?) -> hunk[]
//   {same:true,local} | {same:false,local,remote,kind,moved?}
//   kind: 'changed' | 'remote-only' | 'local-only'
//   moved: every block of a one-sided hunk also differs in position on the other side.
//   images: {local attachment path: uploaded URL}; the two count as the same picture.
// composeBlocks(hunks, choices) -> html  choices[i] for change hunk i: 'local'|'remote'|'both'
//   With every choice 'local' (the default) the result is exactly the local HTML.
// pendingChoices(hunks, choices) -> number of choices that would change the local HTML.
// carryChoices(before, choices, after) -> choices for hunks that are unchanged after a re-diff.

const VOID=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'])
const RAW=new Set(['script','style','textarea','title','xmp'])
const BLOCK=new Set(['address','article','aside','blockquote','details','dialog','div','dl','fieldset','figcaption','figure',
 'footer','form','h1','h2','h3','h4','h5','h6','header','hgroup','hr','li','main','nav','ol','p','pre','section','table','ul',
 'video','audio','iframe','picture','object','script','style','template','math','svg','canvas','noscript'])
/** Start tags that implicitly close an open <p>. */
const ENDS_P=new Set(['address','article','aside','blockquote','details','div','dl','fieldset','figcaption','figure','footer','form',
 'h1','h2','h3','h4','h5','h6','header','hgroup','hr','main','nav','ol','p','pre','section','table','ul'])
/** Above this many LCS cells the middle is shown as one changed hunk. */
const MAX_CELLS=4_000_000
/** Above this many local × remote blocks one run of differences stays a single choice. */
const MAX_PAIRS=2_500

function tagEnd(s,i){
 // i points at '<'; returns index after the closing '>' (quotes respected) or s.length.
 let q=''
 for(let j=i+1;j<s.length;j++){
  const c=s[j]
  if(q){if(c===q)q=''}
  else if(c==='"'||c==="'")q=c
  else if(c==='>')return j+1
 }
 return s.length
}

/** Lossless split into top-level blocks; trailing whitespace stays with its block. */
export function splitBlocks(html){
 const s=String(html??'')
 const cuts=[]
 const open=[] // open elements ('div') and Gutenberg blocks ('wp:group'), outermost first
 let i=0
 const top=()=>!open.length
 const cut=at=>{
  let j=at
  // Non-breaking and full-width spaces belong to the following text.
  while(j<s.length&&/[ \t\r\n\f]/.test(s[j]))j++
  cuts.push(j)
  return j
 }
 // Stray closing tags are ignored, and HTML never closes across a Gutenberg
 // delimiter; otherwise a malformed container would be cut in half.
 const closeTag=name=>{
  for(let k=open.length-1;k>=0&&!open[k].startsWith('wp:');k--)
   if(open[k]===name){open.length=k;return true}
  return false
 }
 while(i<s.length){
  const c=s[i]
  if(c==='<'&&s.startsWith('<!--',i)){
   const close=s.indexOf('-->',i+4)
   const end=close<0?s.length:close+3
   const body=s.slice(i+4,close<0?s.length:close).trim()
   const m=/^(\/?)(wp:[\w/-]*\w)/.exec(body)
   if(m&&m[1]){
    const k=open.lastIndexOf(m[2])
    if(k>=0){open.length=k;if(top()){i=cut(end);continue}}
   }else if(m&&body.endsWith('/')){if(top()){i=cut(end);continue}}
   else if(m)open.push(m[2])
   i=end;continue
  }
  if(c==='<'&&/[a-zA-Z/]/.test(s[i+1]||'')){
   const end=tagEnd(s,i)
   const m=/^<(\/?)([a-zA-Z][\w:-]*)/.exec(s.slice(i,Math.min(end,i+80)))
   if(!m){i++;continue}
   const name=m[2].toLowerCase(),closing=!!m[1]
   if(closing){
    if(closeTag(name)&&top()&&BLOCK.has(name)){i=cut(end);continue}
    i=end;continue
   }
   // An open <p> ends where the next block element starts.
   if(BLOCK.has(name)&&open[open.length-1]==='p'&&ENDS_P.has(name)){open.pop();if(top())cut(i)}
   const selfClosed=s[end-2]==='/'
   if(RAW.has(name)&&!selfClosed){
    const stop=new RegExp('</'+name,'gi')
    stop.lastIndex=end
    const found=stop.exec(s)
    const after=found?tagEnd(s,found.index):s.length
    if(top()&&BLOCK.has(name)){i=cut(after);continue}
    i=after;continue
   }
   if(VOID.has(name)||selfClosed){
    if(top()&&name==='hr'){i=cut(end);continue}
    i=end;continue
   }
   open.push(name)
   i=end;continue
  }
  if(top()&&c==='\n'){
   // Blank line in top-level text (classic editor paragraphs).
   const m=/^\n[ \t\r]*\n/.exec(s.slice(i,i+64))
   if(m){i=cut(i);continue}
  }
  i++
 }
 const blocks=[]
 let from=0
 for(const at of cuts){if(at>from){blocks.push(s.slice(from,at));from=at}}
 if(from<s.length)blocks.push(s.slice(from))
 // Whitespace-only pieces join the previous block (or the next one at the start).
 const out=[]
 for(const b of blocks){
  if(out.length&&(!/[^ \t\r\n\f]/.test(b)||!/[^ \t\r\n\f]/.test(out[out.length-1])))out[out.length-1]+=b
  else out.push(b)
 }
 return out
}

const PRESERVE=/<(?:pre|textarea|script|style|xmp)[\s>]|<!--\s*wp:(?:code|preformatted|verse|html|shortcode)[\s/]|white-space\s*:/i
/**
 * Comparison key. Only whitespace that cannot change the article is ignored:
 * code keeps its whitespace, full-width and non-breaking spaces are text, and a
 * line break inside classic text stays distinct because WordPress shows it.
 */
function blockKey(b,urls){
 let s=b.replace(/\r\n?/g,'\n')
 if(urls.size)s=s.replace(/attachments\/[a-f0-9]{64}\.(?:png|jpg|webp|gif|avif)/g,src=>urls.get(src)??src)
 s=s.replace(/^[ \t\n\f]+|[ \t\n\f]+$/g,'')
 if(PRESERVE.test(s))return s
 const classic=!s.startsWith('<!-- wp:')
 let out='',from=0
 const text=(t,at)=>t.replace(/[ \t\n\f]+/g,(w,k)=>{
  const edge=k===0&&at>0||k+w.length===t.length&&at+k+w.length<s.length
  return classic&&!edge&&w.includes('\n')?'\n':' '
 })
 for(const m of s.matchAll(/<!--[\s\S]*?-->|<[a-zA-Z/](?:"[^"]*"|'[^']*'|[^"'>])*>/g)){
  // Attribute values and Gutenberg comment payloads can contain literal spaces.
  const tag=m[0]
  out+=text(s.slice(from,m.index),from)+(tag.startsWith('<!--')?tag:
   tag.replace(/"[^"]*"|'[^']*'|[ \t\n\f]+/g,v=>v[0]==='"'||v[0]==="'"?v:' '))
  from=m.index+m[0].length
 }
 return out+text(s.slice(from),from)
}

/** Uploaded URLs as they appear in published HTML. */
function urlMap(images){
 return new Map(Object.entries(images||{}).map(([src,url])=>[src,String(url).replace(/&/g,'&amp;').replace(/'/g,'&#39;').replace(/"/g,'&quot;')]))
}

/** Character pairs of the readable text (or of the markup when there is none). */
function pairs(k){
 const plain=k.replace(/<!--[\s\S]*?-->|<[^>]*>/g,' ').replace(/\s+/g,' ').trim()
 const s=(plain||k).slice(0,2000),out=new Map()
 for(let i=0;i<s.length-1;i++){const p=s.slice(i,i+2);out.set(p,(out.get(p)||0)+1)}
 return {out,n:Math.max(0,s.length-1),markup:!plain}
}
function similarity(a,b){
 if(a.markup!==b.markup||!a.n||!b.n||Math.min(a.n,b.n)/Math.max(a.n,b.n)<1/3)return 0
 let common=0
 for(const [p,n] of a.out)common+=Math.min(n,b.out.get(p)||0)
 return 2*common/(a.n+b.n)
}

/**
 * Split one run of differences so that a rewritten paragraph is a choice of its
 * own instead of sharing one with a neighbouring insertion or deletion.
 * Returns [localIndexes, remoteIndexes][] in document order.
 */
function pairUp(li,ri,ka,kb){
 const n=li.length,m=ri.length
 if(!n||!m||n*m===1||n*m>MAX_PAIRS)return [[li,ri]]
 const a=li.map(i=>pairs(ka[i])),b=ri.map(j=>pairs(kb[j]))
 const w=m+1,S=new Float64Array(n*m),L=new Float64Array((n+1)*w)
 for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--){
  const v=similarity(a[i],b[j]);S[i*m+j]=v>=.5?v:0
  L[i*w+j]=Math.max(L[(i+1)*w+j],L[i*w+j+1],S[i*m+j]?L[(i+1)*w+j+1]+S[i*m+j]:0)
 }
 const out=[]
 let rest=[[],[]],i=0,j=0
 const flush=()=>{if(rest[0].length||rest[1].length)out.push(rest);rest=[[],[]]}
 while(i<n&&j<m){
  if(S[i*m+j]&&L[i*w+j]===L[(i+1)*w+j+1]+S[i*m+j]){flush();out.push([[li[i++]],[ri[j++]]])}
  else if(L[(i+1)*w+j]>=L[i*w+j+1])rest[0].push(li[i++])
  else rest[1].push(ri[j++])
 }
 rest[0].push(...li.slice(i));rest[1].push(...ri.slice(j));flush()
 return out
}

/** Align local and remote blocks. */
export function diffBlocks(local,remote,images){
 const a=splitBlocks(local),b=splitBlocks(remote),urls=urlMap(images)
 const ka=a.map(k=>blockKey(k,urls)),kb=b.map(k=>blockKey(k,urls))
 let start=0
 while(start<a.length&&start<b.length&&ka[start]===kb[start])start++
 let ea=a.length,eb=b.length
 while(ea>start&&eb>start&&ka[ea-1]===kb[eb-1]){ea--;eb--}
 const ops=[] // ['=',i,j] | ['-',i] | ['+',j]
 for(let i=0;i<start;i++)ops.push(['=',i,i])
 const n=ea-start,m=eb-start
 if(n&&m&&n*m<=MAX_CELLS){
  const w=m+1,L=new Uint32Array((n+1)*w)
  for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)
   L[i*w+j]=ka[start+i]===kb[start+j]?L[(i+1)*w+j+1]+1:Math.max(L[(i+1)*w+j],L[i*w+j+1])
  let i=0,j=0
  while(i<n&&j<m){
   if(ka[start+i]===kb[start+j]){ops.push(['=',start+i,start+j]);i++;j++}
   else if(L[(i+1)*w+j]>=L[i*w+j+1])ops.push(['-',start+i++])
   else ops.push(['+',start+j++])
  }
  while(i<n)ops.push(['-',start+i++])
  while(j<m)ops.push(['+',start+j++])
 }else{
  for(let i=start;i<ea;i++)ops.push(['-',i])
  for(let j=start;j<eb;j++)ops.push(['+',j])
 }
 for(let k=0;k<a.length-ea;k++)ops.push(['=',ea+k,eb+k])
 const hunks=[]
 let li=[],ri=[]
 const flush=()=>{
  if(li.length||ri.length)for(const [x,y] of pairUp(li,ri,ka,kb))
   hunks.push({same:false,local:x.map(i=>a[i]),remote:y.map(j=>b[j]),kind:!x.length?'remote-only':!y.length?'local-only':'changed',
    keys:[x.map(i=>ka[i]),y.map(j=>kb[j])]})
  li=[];ri=[]
 }
 for(const op of ops){
  if(op[0]==='-')li.push(op[1])
  else if(op[0]==='+')ri.push(op[1])
  else{
   flush()
   const last=hunks[hunks.length-1]
   if(last?.same)last.local.push(a[op[1]])
   else hunks.push({same:true,local:[a[op[1]]]})
  }
 }
 flush()
 // A paragraph moved elsewhere shows up twice; the two choices belong together.
 const sides=[new Set(),new Set()]
 for(const h of hunks)if(!h.same)h.keys.forEach((list,n)=>list.forEach(k=>sides[n].add(k)))
 for(const h of hunks)if(!h.same&&h.kind!=='changed'){
  const n=h.kind==='local-only'?0:1
  if(h.keys[n].every(k=>sides[1-n].has(k)))h.moved=true
 }
 return hunks
}

/** Change hunks only, with their index into `hunks`. */
export function changes(hunks){
 return hunks.map((h,i)=>[h,i]).filter(([h])=>!h.same)
}

export function pendingChoices(hunks,choices){
 // Keeping both sides of a local-only hunk is the same as keeping it.
 return changes(hunks).filter(([h,i])=>{const c=choices?.[i]||'local';return c==='remote'||c==='both'&&h.kind!=='local-only'}).length
}

/** Differences whose site content is not in the merged draft. */
export function missingRemote(hunks){
 return changes(hunks).filter(([h])=>h.kind!=='local-only').length
}

/** Keep choices for hunks that are identical, and unambiguous, in both comparisons. */
export function carryChoices(before,choices,after){
 const index=hunks=>{
  const map=new Map()
  for(const [h,i] of changes(hunks)){const k=JSON.stringify([h.local,h.remote]);map.set(k,map.has(k)?-1:i)}
  return map
 }
 const old=index(before),out={}
 for(const [k,i] of index(after)){
  const from=old.get(k)
  if(i>=0&&from>=0&&choices[from])out[i]=choices[from]
 }
 return out
}

/** Keep classic paragraphs separate when switching sources. */
function gap(out,next){
 // Reuse the splitter's HTML and Gutenberg boundaries, including implicit </p>.
 if(splitBlocks(out+next).length>1)return ''
 // Classic text needs a blank line, or WordPress joins the two paragraphs.
 if(/\n[ \t\r]*\n\s*$/.test(out))return ''
 return /\n[ \t\r]*$/.test(out)?'\n':'\n\n'
}

/** Merged HTML for the chosen side of every change hunk (default 'local'). */
export function composeBlocks(hunks,choices={}){
 const pieces=[]
 hunks.forEach((h,i)=>{
  if(h.same){for(const t of h.local)pieces.push([t,false]);return}
  const c=choices[i]||'local'
  if(c==='local'||c==='both')for(const t of h.local)pieces.push([t,false])
  if(c==='remote'||c==='both')for(const t of h.remote)pieces.push([t,true])
 })
 let out='',prev='',prevRemote=false
 for(const [t,remote] of pieces){
  // Blocks from one source already have their original separators.
  if(prev&&remote!==prevRemote)out+=gap(prev,t)
  out+=t
  prev=t
  prevRemote=remote
 }
 return out
}

/** Short one-line preview of a block's source for the choice list. */
export function preview(blocks,limit=400){
 const text=blocks.join('').trim()
 return text.length>limit?text.slice(0,limit)+'…':text
}
