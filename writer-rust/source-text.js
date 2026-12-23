import {parseFragment} from 'parse5'

const escape=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\u00a0','&nbsp;')

// Markup the HTML parser drops without a trace, e.g. an end tag that was never opened.
export const TAG=/<\/>|<\/?[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi
const TOKEN=new RegExp(TAG.source+'|&(?:#x[\\da-f]+|#\\d+|[a-z][a-z\\d]*);?|\\r\\n?','gi')
const isSpace=c=>/[ \t\r\n\f]/.test(c)

// Source range of every character of the edited text, or null when they cannot be matched. The
// editor collapses whitespace (Word wraps its lines), so one space may stand for a longer run.
function sourceMap(raw,value,text){
 const chars=[]
 let decoded='',at=0
 const plain=end=>{for(;at<end;at++){decoded+=raw[at];chars.push([at,at+1])}}
 for(const m of raw.matchAll(TOKEN)){
  plain(m.index)
  at+=m[0].length
  if(m[0][0]==='<')continue
  const s=m[0][0]==='&'?parseFragment(m[0]).childNodes[0]?.value??'':'\n'
  decoded+=s
  for(let i=0;i<s.length;i++)chars.push([m.index,at])
 }
 plain(raw.length)
 if(decoded!==value)return null
 if(text===value)return chars
 const map=[]
 let j=0
 while(j<value.length&&isSpace(value[j])&&!isSpace(text[0]))j++
 for(let i=0;i<text.length;i++){
  if(isSpace(text[i])&&j<value.length&&isSpace(value[j])){
   const from=chars[j][0]
   while(j+1<value.length&&isSpace(value[j+1]))j++
   map.push([from,chars[j++][1]])
  }else if(text[i]===value[j])map.push(chars[j++])
  else return null
 }
 return map
}

// Text-only edits should not serialize the surrounding table, CSS, entity spellings
// or Gutenberg comments. Require matching marks, element structure and text order.
export function patchText(source,before,after){
 const changes=[]
 function compare(a,b){
  if(!a.sameMarkup(b)||a.childCount!==b.childCount)return false
  if(a.isText)changes.push([a.text,b.text])
  for(let i=0;i<a.childCount;i++)if(!compare(a.child(i),b.child(i)))return false
  return true
 }
 // The loader and the mounted editor construct separate schema instances.
 if(before.type!==after.type){
  if(before.type.name!==after.type.name)return null
  before=after.type.schema.nodeFromJSON(before.toJSON())
 }
 if(!compare(before,after))return null
 const spans=[]
 function visit(node){
  if(node.tagName==='caption'||node.tagName==='figcaption')return
  if(node.nodeName==='#text'&&/[^ \t\r\n\f]/.test(node.value))spans.push(node)
  for(const child of node.childNodes||[])visit(child)
 }
 visit(parseFragment(source,{sourceCodeLocationInfo:true}))
 const runs=changes.filter(([a])=>/[^ \t\r\n\f]/.test(a))
 if(spans.length!==runs.length||changes.some(([a,b])=>a!==b&&!/[^ \t\r\n\f]/.test(a)))return null
 let out='',at=0
 for(let i=0;i<runs.length;i++){
  const [a,b]=runs[i],{value,sourceCodeLocation:loc}=spans[i]
  const clean=s=>s.replace(/[ \t\r\n\f]+/g,' ').replace(/^ | $/g,'')
  if(!loc||clean(a)!==clean(value))return null
  if(a===b)continue
  const raw=source.slice(loc.startOffset,loc.endOffset)
  let start=0,end=0
  while(start<a.length&&a[start]===b[start])start++
  while(end<a.length-start&&end<b.length-start&&a[a.length-end-1]===b[b.length-end-1])end++
  // Keep the source outside the replacement: entity spellings, line wrapping and stray end tags.
  const map=sourceMap(raw,value,a)
  let text=null
  if(map){
   // never cut through an entity that stands for several characters
   while(start>0&&start<a.length&&map[start][0]===map[start-1][0])start--
   while(end>0&&end<a.length&&map[a.length-end][0]===map[a.length-end-1][0])end--
   const stop=a.length-end
   const from=start<stop?map[start][0]:start?map[start-1][1]:map[0][0]
   const to=start<stop?map[stop-1][1]:from
   text=raw.slice(0,from)+escape(b.slice(start,b.length-end))+(raw.slice(from,to).match(TAG)||[]).join('')+raw.slice(to)
   // A retained literal "<" or "&" can combine with the edit to form markup or an entity.
   if(/[<&]/.test(raw)){
    const nodes=parseFragment(text).childNodes
    const same=nodes.length===1&&nodes[0].nodeName==='#text'&&(value===a?nodes[0].value===b:clean(nodes[0].value)===clean(b))
    if(!same)text=null
   }
  }
  if(text===null){
   const edge=value!==a&&!/^[ \t\n\r\f]|[ \t\n\r\f]$/.test(a)
   text=(edge?raw.match(/^[ \t\r\n\f]*/)[0]:'')+escape(b)+(raw.match(TAG)||[]).join('')+(edge?raw.match(/[ \t\r\n\f]*$/)[0]:'')
  }
  out+=source.slice(at,loc.startOffset)+text
  at=loc.endOffset
 }
 return out+source.slice(at)
}
