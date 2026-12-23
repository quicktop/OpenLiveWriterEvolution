import {parseFragment} from 'parse5'

const escape=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\u00a0','&nbsp;')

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
  // Keep original entities outside the replacement if their offsets are unambiguous.
  const left=a.slice(0,start),right=a.slice(a.length-end)
  let text=escape(b)
  if(raw===a)
   text=left+escape(b.slice(start,b.length-end))+right
  else if(value===a){
   const offsets=[0]
   let j=0
   for(const match of raw.matchAll(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]+);|\r\n?/gi)){
    while(j<match.index)offsets.push(++j)
    const len=parseFragment(match[0]).childNodes[0]?.value.length||1
    j+=match[0].length
    for(let k=1;k<len;k++)offsets.push(null)
    offsets.push(j)
   }
   while(j<raw.length)offsets.push(++j)
   if(offsets.length===a.length+1&&offsets[start]!=null&&offsets[a.length-end]!=null)
    text=raw.slice(0,offsets[start])+escape(b.slice(start,b.length-end))+raw.slice(offsets[a.length-end])
  }else if(!/^[ \t\n\r\f]|[ \t\n\r\f]$/.test(a)){
   text=raw.match(/^[ \t\r\n\f]*/)[0]+text+raw.match(/[ \t\r\n\f]*$/)[0]
  }
  // A retained literal "<" or "&" can combine with the edit to form markup or an entity.
  if(value===a&&/[<&]/.test(raw)){
   const nodes=parseFragment(text).childNodes
   if(nodes.length!==1||nodes[0].nodeName!=='#text'||nodes[0].value!==b)text=escape(b)
  }
  out+=source.slice(at,loc.startOffset)+text
  at=loc.endOffset
 }
 return out+source.slice(at)
}
