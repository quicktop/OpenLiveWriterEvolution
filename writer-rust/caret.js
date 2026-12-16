import {parseFragment} from 'parse5'

// Caret mapping between the HTML source and the visual (ProseMirror) document.
//
// The source's editable text is turned into one stream of decoded characters, each remembering
// the source range it came from, so `&amp;`, `&#x4E2D;` or `&nbsp;` count as one character and a
// caret never lands inside an entity. Runs of HTML whitespace collapse to one unit on both sides,
// the way the visual editor collapses them, and text split across inline markup the editor does
// not keep (<span>…) still matches. A caret in markup maps to the nearest editable text, never to
// a document edit.

const SKIP=new Set(['script','style','template','noscript','textarea','title'])
const WS=/[ \t\n\r\f]/
const ENTITY=/^&(?:#[xX][0-9a-fA-F]{1,8};?|#[0-9]{1,9};?|[A-Za-z][A-Za-z0-9]{0,31};?)/
const decoded=new Map()

// Decodes one character reference with the HTML parser itself, so named, numeric and legacy
// (no semicolon) references decode exactly as the document does.
function decodeEntity(ref){
 let v=decoded.get(ref)
 if(v===undefined){
  v=parseFragment(ref).childNodes.map(n=>n.value??'').join('')
  if(decoded.size>512)decoded.clear()
  decoded.set(ref,v)
 }
 return v
}

// Aligns a text node's raw source with its decoded value: [{ch,from,to}] per UTF-16 unit.
export function decodeText(raw,value,base=0){
 const out=[]
 let i=0,j=0
 while(j<value.length){
  if(i<raw.length&&raw[i]==='&'){
   const m=ENTITY.exec(raw.slice(i,i+42))
   let used=0
   // Legacy references (&copy2024) consume only part of the match: take the shortest prefix
   // whose decoding followed by the rest as literal text agrees with the parser's value.
   if(m)for(let len=2;len<=m[0].length&&!used;len++){
    const ref=m[0].slice(0,len),dec=decodeEntity(ref)
    if(dec&&dec!==ref&&value.startsWith(dec+m[0].slice(len),j)){
     for(let k=0;k<dec.length;k++)out.push({ch:dec[k],from:base+i,to:base+i+len})
     i+=len;j+=dec.length;used=len
    }
   }
   if(used)continue
  }
  if(i>=raw.length){out.push({ch:value[j],from:base+raw.length,to:base+raw.length});j++;continue}
  if(raw[i]==='\r'&&raw[i+1]==='\n'&&value[j]==='\n'){out.push({ch:'\n',from:base+i,to:base+i+2});i+=2;j++;continue}
  out.push({ch:value[j],from:base+i,to:base+i+1})
  i++;j++
 }
 return out
}

// Source text stream in source order, whitespace runs collapsed to one ' ' unit.
export function sourceStream(html){
 const nodes=[]
 const collect=node=>{
  if(SKIP.has(node.tagName))return
  const loc=node.sourceCodeLocation
  if(node.nodeName==='#text'&&loc)nodes.push({start:loc.startOffset,end:loc.endOffset,value:node.value})
  node.childNodes?.forEach(collect)
 }
 collect(parseFragment(html,{sourceCodeLocationInfo:true}))
 nodes.sort((a,b)=>a.start-b.start)
 const units=[]
 for(const n of nodes){
  for(const u of decodeText(html.slice(n.start,n.end),n.value,n.start)){
   if(WS.test(u.ch)){
    const last=units.at(-1)
    if(last&&last.ch===' '&&last.ws){last.to=u.to;continue}
    units.push({ch:' ',from:u.from,to:u.to,ws:true})
   }else units.push(u)
  }
 }
 return units
}

// Collapses whitespace runs of a visual text run: {text,index} where index[k] is the run offset
// of collapsed unit k (index has one extra entry for the end).
function collapse(run){
 let text='',index=[]
 for(let k=0;k<run.length;k++){
  if(WS.test(run[k])){if(text.endsWith(' ')&&index.length&&WS.test(run[k-1]??''))continue;text+=' '}
  else text+=run[k]
  index.push(k)
 }
 index.push(run.length)
 return {text,index}
}

/**
 * Maps a caret offset. toSource=true: visual doc position -> source offset; false: source
 * offset -> visual doc position. `doc` only needs descendants((node,pos)=>…) with text nodes.
 * Returns null when there is no editable text.
 */
export function createCaretMapper(html,doc){
 const units=sourceStream(html)
 const stream=units.map(u=>u.ch).join('')
 const segments=[]
 let cursor=0
 doc.descendants((node,pos)=>{
  if(!node.isText||!node.text)return
  const c=collapse(node.text)
  let at=stream.indexOf(c.text,cursor)
  // The visual editor trims leading/trailing whitespace of blocks; retry without it.
  let lead=0,body=c.text
  if(at<0&&/^ | $/.test(c.text)){
   lead=c.text.startsWith(' ')?1:0
   body=c.text.trim()
   at=body?stream.indexOf(body,cursor):-1
  }
  if(at<0)return
  cursor=at+body.length
  segments.push({pos,length:node.text.length,start:at,count:body.length,lead,index:c.index})
 })
 if(!segments.length)return ()=>null
 const unitStart=k=>units[k].from
 const unitEnd=k=>units[k].to
 return (offset,toSource)=>{
 if(toSource){
  let best=Infinity,target=null
  for(const s of segments){
   const local=Math.min(s.length,Math.max(0,offset-s.pos))
   const diff=Math.abs(offset-s.pos-local)
   if(diff>=best)continue
   best=diff
   // run offset -> collapsed unit
   let k=0
   while(k<s.index.length-1&&s.index[k+1]<=local)k++
   if(local>=s.length)k=s.index.length-1
   k=Math.min(Math.max(0,k-s.lead),s.count)
   target=k>=s.count?unitEnd(s.start+s.count-1):unitStart(s.start+k)
   if(!diff)break
  }
  return target
 }
 let best=Infinity,target=null
 for(const s of segments){
  const from=unitStart(s.start),to=unitEnd(s.start+s.count-1)
  const diff=offset<from?from-offset:offset>to?offset-to:0
  if(diff>=best)continue
  best=diff
  if(offset<=from){target=s.pos+s.index[Math.min(s.lead,s.index.length-1)];continue}
  if(offset>=to){target=s.pos+s.index[Math.min(s.count+s.lead,s.index.length-1)];continue}
  // inside: first unit whose source range ends after the offset; an offset inside an entity
  // snaps to the entity's start.
  let k=0
  while(k<s.count&&unitEnd(s.start+k)<=offset)k++
  target=s.pos+s.index[Math.min(k+s.lead,s.index.length-1)]
 }
 return target
 }
}

export function mapCaret(html,doc,offset,toSource){
 return createCaretMapper(html,doc)(offset,toSource)
}
