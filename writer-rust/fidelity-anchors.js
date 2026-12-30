import {ReplaceStep,ReplaceAroundStep} from '@tiptap/pm/transform'
import {isHistoryTransaction} from '@tiptap/pm/history'

// Deleting, typing or pasting over a selection that runs from one top-level block into another joins
// what is left of the last block to the first one. When the last block has an identity of its own (a
// custom wrapper, block metadata or an anchor), that text would silently drop out of it.
const identified=({attrs})=>/^(?:foreign|named):/.test(attrs.olwKey||'')||!!attrs.id

// A replacement whose ends lie in different top-level blocks. A join can also remove the boundary
// tokens between blocks with a structural ReplaceStep. Structural wraps are handled by foreignChanges.
const crosses=(step,doc)=>(step instanceof ReplaceStep||(step instanceof ReplaceAroundStep&&!step.structure))&&step.from<step.to&&
 doc.resolve(step.from).index(0)!==doc.resolve(step.to).index(0)

// The pieces of [from, to] that no step replaces, at their positions in the resulting document.
function survivors(tx,from,to){
 let ranges=[[from,to]]
 for(const step of tx.steps){
  const map=step.getMap()
  map.forEach((start,end)=>{
   ranges=ranges.flatMap(([a,b])=>end<=a||start>=b?[[a,b]]:[[a,start],[end,b]].filter(([x,y])=>x<y))
  })
  ranges=ranges.map(([a,b])=>[map.map(a,1),map.map(b,-1)]).filter(([a,b])=>a<b)
 }
 return ranges
}

// True when content of a block with its own identity would end up in a block without that identity.
// changes: the attributes foreignChanges() is going to set after this transaction.
export function losesIdentity(tx,changes=[]){
 if(isHistoryTransaction(tx)||!tx.steps.some((step,i)=>crosses(step,tx.docs[i])))return false
 const blocks=[],set=new Map(changes.map(c=>[c.pos+c.name,c.value]))
 const joinedEmpty=new Set()
 tx.steps.forEach((step,i)=>{
  if(!(step instanceof ReplaceStep)||!step.structure||!crosses(step,tx.docs[i]))return
  const right=tx.docs[i].resolve(step.to)
  if(right.depth===1&&right.parent.isTextblock&&!right.parent.content.size)joinedEmpty.add(right.parent)
 })
 tx.doc.forEach((node,pos)=>blocks.push({pos,end:pos+node.nodeSize,has:(name,value)=>(set.has(pos+name)?set.get(pos+name):node.attrs[name])===value}))
 let lost=false
 tx.before.forEach((node,pos)=>{
  if(lost||!identified(node))return
  const name=node.attrs.olwKey?'olwKey':'id'
  lost=survivors(tx,pos,pos+node.nodeSize).some(([from,to])=>blocks.some(block=>{
   const a=Math.max(from,block.pos),b=Math.min(to,block.end)
   return a<b&&!block.has(name,node.attrs[name])&&(joinedEmpty.has(node)||tx.doc.textBetween(a,b,'','\ufffc').length>0)
  }))
 })
 return lost
}
