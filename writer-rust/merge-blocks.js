// Paragraph-level merge helpers for Merge.jsx (pure, no DOM).
// 段落級合併：把 HTML 切成區塊（Gutenberg 區塊、區塊元素或空行分隔的段落），
// 以 LCS 對齊本機與網站版本，讓使用者逐段選擇「保留本機／採用網站／兩者都保留」。
//
// splitBlocks(html) -> string[]          blocks.join('') === html (lossless)
// diffBlocks(local, remote) -> hunk[]    {same:true,local} | {same:false,local,remote,kind}
//   kind: 'changed' | 'remote-only' | 'local-only'
// composeBlocks(hunks, choices) -> html  choices[i] for change hunk i: 'local'|'remote'|'both'
//   With every choice 'local' (the default) the result is exactly the local HTML.
// pendingChoices(hunks, choices) -> number of change hunks not kept as local.

const VOID=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'])
const RAW=new Set(['script','style','textarea','title','xmp'])
const BLOCK=new Set(['address','article','aside','blockquote','details','dialog','div','dl','fieldset','figcaption','figure',
 'footer','form','h1','h2','h3','h4','h5','h6','header','hgroup','hr','li','main','nav','ol','p','pre','section','table','ul',
 'video','audio','iframe','picture','object','script','style','template','math','svg','canvas','noscript'])
/** Above this many LCS cells the middle is shown as one changed hunk. */
const MAX_CELLS=4_000_000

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
 let depth=0,wp=0,i=0
 const top=()=>depth===0&&wp===0
 const cut=at=>{
  let j=at
  while(j<s.length&&/\s/.test(s[j]))j++
  cuts.push(j)
  return j
 }
 while(i<s.length){
  const c=s[i]
  if(c==='<'&&s.startsWith('<!--',i)){
   const close=s.indexOf('-->',i+4)
   const end=close<0?s.length:close+3
   const body=s.slice(i+4,close<0?s.length:close).trim()
   if(/^wp:[\w/-]+[\s\S]*\/$/.test(body)){if(top()){i=cut(end);continue}}
   else if(/^wp:[\w/-]+/.test(body))wp++
   else if(/^\/wp:[\w/-]+/.test(body)){wp=Math.max(0,wp-1);if(top()){i=cut(end);continue}}
   i=end;continue
  }
  if(c==='<'&&/[a-zA-Z/]/.test(s[i+1]||'')){
   const end=tagEnd(s,i)
   const m=/^<(\/?)([a-zA-Z][\w:-]*)/.exec(s.slice(i,Math.min(end,i+80)))
   if(!m){i++;continue}
   const name=m[2].toLowerCase(),closing=!!m[1]
   if(closing){
    depth=Math.max(0,depth-1)
    if(top()&&BLOCK.has(name)){i=cut(end);continue}
    i=end;continue
   }
   const selfClosed=s[end-2]==='/'
   if(RAW.has(name)&&!selfClosed){
    const lower=s.toLowerCase(),stop=lower.indexOf('</'+name,end)
    const after=stop<0?s.length:tagEnd(s,stop)
    if(top()&&BLOCK.has(name)){i=cut(after);continue}
    i=after;continue
   }
   if(VOID.has(name)||selfClosed){
    if(top()&&name==='hr'){i=cut(end);continue}
    i=end;continue
   }
   depth++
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
  if(!b.trim()&&out.length)out[out.length-1]+=b
  else if(out.length&&!out[out.length-1].trim())out[out.length-1]+=b
  else out.push(b)
 }
 return out
}

const key=b=>b.replace(/\s+/g,' ').trim()

/** Align local and remote blocks. */
export function diffBlocks(local,remote){
 const a=splitBlocks(local),b=splitBlocks(remote)
 const ka=a.map(key),kb=b.map(key)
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
 let cur=null
 for(const op of ops){
  if(op[0]==='='){
   const last=hunks[hunks.length-1]
   if(last?.same)last.local.push(a[op[1]])
   else hunks.push({same:true,local:[a[op[1]]]})
   cur=null
  }else{
   if(!cur){cur={same:false,local:[],remote:[]};hunks.push(cur)}
   if(op[0]==='-')cur.local.push(a[op[1]])
   else cur.remote.push(b[op[1]])
  }
 }
 for(const h of hunks)if(!h.same)h.kind=!h.local.length?'remote-only':!h.remote.length?'local-only':'changed'
 return hunks
}

/** Change hunks only, with their index into `hunks`. */
export function changes(hunks){
 return hunks.map((h,i)=>[h,i]).filter(([h])=>!h.same)
}

export function pendingChoices(hunks,choices){
 return changes(hunks).filter(([,i])=>(choices?.[i]||'local')!=='local').length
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
 let out='',prevRemote=false
 for(const [t,remote] of pieces){
  // Only joins that involve a site block may need a separator; all-local
  // output stays byte-identical to the local HTML.
  if(out&&(remote||prevRemote)&&!/\s$/.test(out))out+=/>$/.test(out)?'\n':'\n\n'
  out+=t
  prevRemote=remote
 }
 return out
}

/** Short one-line preview of a block's source for the choice list. */
export function preview(blocks,limit=400){
 const text=blocks.join('').trim()
 return text.length>limit?text.slice(0,limit)+'…':text
}
