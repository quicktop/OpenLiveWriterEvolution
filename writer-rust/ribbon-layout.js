export const RIBBON_LAYOUT_KEY='olw.ribbon.layout'

export function commandLayout(group,stored){
 const ids=group.items.map(item=>item.id)
 const ordered=Array.isArray(stored?.order)?stored.order.filter(id=>ids.includes(id)):[]
 const order=[...new Set([...ordered,...ids])]
 const hidden=Array.isArray(stored?.hidden)?[...new Set(stored.hidden.filter(id=>ids.includes(id)))]:[]
 return {order,hidden}
}

export function applyRibbonLayout(groups,preferences={}){
 return groups.flatMap(group=>{
  if(!Object.hasOwn(preferences,group.id))return [group]
  const {order,hidden}=commandLayout(group,preferences[group.id])
  const commands=new Map(group.items.map(item=>[item.id,item]))
  const items=order.filter(id=>!hidden.includes(id)).map(id=>commands.get(id))
  if(!items.length)return []
  let offset=0
  const rows=group.rows?.map(row=>{
   const start=offset
   offset+=row.length
   return items.slice(start,offset)
  }).filter(row=>row.length)
  return [{...group,items,rows}]
 })
}
