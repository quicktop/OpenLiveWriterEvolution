import {parseFragment} from 'parse5'
// Preserve all original markup except the exact source ranges of embedded images.
export function splitImages(html){
 const doc=parseFragment(html,{sourceCodeLocationInfo:true})
 const spans=[]
 function visit(node){
  if(node.tagName==='img'||node.tagName==='a'){
   const field=node.tagName==='img'?'src':'href'
   const src=node.attrs.find(a=>a.name===field)?.value||''
   if((field==='src'||isAttachment(src))&&/^(data:|blob:|file:|attachments\/)/i.test(src.trim())){
    const loc=node.sourceCodeLocation?.attrs?.[field]
    if(!loc||(!isAttachment(src)&&!/^data:image\/(png|jpeg|gif|webp|avif);base64,[a-z0-9+/]+=*$/i.test(src)))throw Error('image')
    const start=html.indexOf(src,loc.startOffset)
    if(start<0||start+src.length>loc.endOffset)throw Error('image')
    spans.push([start,start+src.length])
   }
  }
  node.childNodes?.forEach(visit)
  if(node.content)visit(node.content)
 }
 visit(doc)
 let cursor=0
 const result=[]
 for(const [start,end] of spans.sort((a,b)=>a[0]-b[0])){
  if(start<cursor)throw Error('image')
  result.push(html.slice(cursor,start),html.slice(start,end))
  cursor=end
 }
 result.push(html.slice(cursor))
 return result
}

export const isAttachment=src=>/^attachments\/[a-f0-9]{64}\.(png|jpg|webp|gif|avif)$/.test(src)
export async function resolveImages(html,read){
 if(!html.includes('attachments/'))return html
 const parts=splitImages(html),cache=new Map()
 const queue=[...new Set(parts.filter((src,i)=>i%2&&isAttachment(src)))]
 let next=0
 async function worker(){
   while(next<queue.length){
     const src=queue[next++]
     try{cache.set(src,await read(src))}catch{cache.set(src,src)}
   }
 }
 await Promise.all(Array.from({length:Math.min(4,queue.length)},worker))
 for(let i=1;i<parts.length;i+=2)parts[i]=cache.get(parts[i])??parts[i]
 return parts.join('')
}
