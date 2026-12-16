// Customizable toolbar model: which items show, group order and the floating text bar.
// Pure data helpers so the UI and tests share one source of truth. Persisted in localStorage.

export const LAYOUT_KEY='olw.toolbar.layout'

// Group ids map to bilingual labels in toolbar.js strings ('grp' + capitalized id).
export const GROUPS=[
 {id:'history',items:['undo','redo']},
 {id:'style',items:['block','font','size']},
 {id:'basic',items:['bold','italic','underline','color','highlight']},
 {id:'marks',items:['strike','code','subscript','superscript','clear'],low:true},
 {id:'align',items:['left','center','right','justify','lineHeight'],low:true},
 {id:'lists',items:['bulletList','orderedList','outdent','indent','blockquote','rule']},
 {id:'insert',items:['link','unlink','image','table']}
]
// Items that collapse behind "More" on narrow windows even inside visible groups.
export const LOW_ITEMS=new Set(['outdent','indent','rule','unlink'])
export const ALL_ITEMS=GROUPS.flatMap(g=>g.items)
// Items allowed on the floating text toolbar (inline formatting only).
export const FLOAT_ITEMS=['bold','italic','underline','strike','code','subscript','superscript','link','color','highlight','clear']
export const DEFAULT_FLOAT=['bold','italic','underline','link','color','highlight','clear']

export function defaultLayout(){
 return {order:GROUPS.map(g=>g.id),hidden:[],float:[...DEFAULT_FLOAT],floating:true}
}

const uniq=(list,allowed)=>[...new Set((Array.isArray(list)?list:[]).filter(x=>typeof x==='string'&&allowed.includes(x)))]

// Accept anything (old versions, hand edits, corrupt JSON values) and return a valid layout.
export function normalizeLayout(raw){
 const d=defaultLayout()
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return d
 const ids=GROUPS.map(g=>g.id)
 const order=uniq(raw.order,ids)
 for(const id of ids)if(!order.includes(id))order.push(id)
 return {
  order,
  hidden:uniq(raw.hidden,ALL_ITEMS),
  float:Array.isArray(raw.float)?uniq(raw.float,FLOAT_ITEMS):d.float,
  floating:typeof raw.floating==='boolean'?raw.floating:d.floating
 }
}

function store(storage){
 if(storage!==undefined)return storage
 try{return globalThis.localStorage||null}catch{return null}
}
export function loadLayout(storage){
 const s=store(storage)
 try{return normalizeLayout(JSON.parse(s?.getItem(LAYOUT_KEY)||'null'))}catch{return defaultLayout()}
}
export function saveLayout(layout,storage){
 const s=store(storage), value=normalizeLayout(layout)
 try{s?.setItem(LAYOUT_KEY,JSON.stringify(value))}catch{/* storage full or blocked: keep in memory */}
 return value
}

export function moveGroup(layout,id,delta){
 const l=normalizeLayout(layout), i=l.order.indexOf(id), j=i+delta
 if(i<0||j<0||j>=l.order.length)return l
 const order=[...l.order];[order[i],order[j]]=[order[j],order[i]]
 return {...l,order}
}
export function toggleItem(layout,id){
 const l=normalizeLayout(layout)
 if(!ALL_ITEMS.includes(id))return l
 return {...l,hidden:l.hidden.includes(id)?l.hidden.filter(x=>x!==id):[...l.hidden,id]}
}
export function toggleFloat(layout,id){
 const l=normalizeLayout(layout)
 if(!FLOAT_ITEMS.includes(id))return l
 // Keep the canonical FLOAT_ITEMS order so the bar stays predictable.
 const next=l.float.includes(id)?l.float.filter(x=>x!==id):FLOAT_ITEMS.filter(x=>x===id||l.float.includes(x))
 return {...l,float:next}
}
export function setFloating(layout,on){return {...normalizeLayout(layout),floating:!!on}}

// Groups in display order with hidden items removed; empty groups are dropped.
export function visibleGroups(layout){
 const l=normalizeLayout(layout)
 return l.order.map(id=>{
  const g=GROUPS.find(x=>x.id===id)
  return {id,low:!!g.low,items:g.items.filter(x=>!l.hidden.includes(x))}
 }).filter(g=>g.items.length)
}
