import {Plugin} from '@tiptap/pm/state'
import {closeHistory} from '@tiptap/pm/history'
import {addRow,addColumn} from '@tiptap/pm/tables'
import {tableRectangle} from './table-clipboard.js'

const labels={
 row:['新增底列','Add row at bottom'],
 column:['新增末欄','Add column at end'],
 'row-inside':['在選取範圍下方插入列','Insert row below selection'],
 'column-inside':['在選取範圍後方插入欄','Insert column after selection']
}

export function insertTableEdge(view,edge,{tableStart,index}={}){
 const rect=tableRectangle(view.state)
 if(!rect||!view.editable||view.composing||(tableStart!=null&&rect.tableStart!==tableStart))return false
 if(edge!=='row'&&edge!=='column')return false
 const length=edge==='row'?rect.map.height:rect.map.width
 const boundary=index??(edge==='row'?rect.bottom:rect.right)
 if(!Number.isInteger(boundary)||boundary<1||boundary>length)return false
 const tr=view.state.tr
 if(edge==='row')addRow(tr,rect,boundary)
 else addColumn(tr,rect,boundary)
 view.dispatch(closeHistory(tr))
 view.focus()
 return true
}

export function tableEdgeHandles(){
 return new Plugin({view(view){
  const doc=view.dom.ownerDocument
  const win=doc.defaultView
  let observed=null
  const observer=typeof win.ResizeObserver==='function'?new win.ResizeObserver(place):null
  const handles=Object.keys(labels).map(id=>{
   const button=doc.createElement('button')
   const guide=doc.createElement('span')
   const edge=id.startsWith('row')?'row':'column'
   button.type='button'
   button.className='olw-table-edge'
   button.dataset.edge=id
   button.textContent='+'
   button.hidden=true
   guide.className='olw-table-edge-guide'
   guide.setAttribute('aria-hidden','true')
   const handle={id,edge,button,guide,target:null}
   button.addEventListener('mousedown',e=>e.preventDefault())
   button.addEventListener('click',()=>{if(handle.target)insertTableEdge(view,edge,handle.target)})
   doc.body.append(button,guide)
   return handle
  })
  const [row,column,innerRow,innerColumn]=handles
  function position(handle,x,y,clip,tableStart,index,line){
   const {button,guide}=handle
   const visible=Number.isFinite(x)&&Number.isFinite(y)&&
    x>=clip.left+10&&x<=clip.right-10&&y>=clip.top+10&&y<=clip.bottom-10
   button.hidden=!visible
   handle.target=visible?{tableStart,index}:null
   if(!visible)return
   button.style.left=x+'px'
   button.style.top=y+'px'
   Object.assign(guide.style,Object.fromEntries(Object.entries(line).map(([key,value])=>[key,value+'px'])))
  }
  function columnBoundary(rect,rtl){
   for(let row=rect.top;row<rect.bottom;row++){
    const offset=rect.map.map[row*rect.map.width+rect.right-1]
    if(rect.map.findCell(offset).right!==rect.right)continue
    const box=view.nodeDOM(rect.tableStart+offset)?.getBoundingClientRect?.()
    if(box?.width)return rtl?box.left:box.right
   }
   return NaN
  }
  function place(){
   const rect=view.editable&&!view.composing?tableRectangle(view.state):null
   const node=rect&&view.nodeDOM(rect.tableStart-1)
   const table=node?.matches?.('table')?node:node?.querySelector?.('table')
   if(table!==observed){
    observer?.disconnect()
    if(table)observer?.observe(table)
    observed=table
   }
   const box=table?.getBoundingClientRect()
   if(!box?.width||!box.height||!table.isConnected||!view.dom.getClientRects().length){
    for(const handle of handles){handle.button.hidden=true;handle.target=null}
    return
   }
   const clip={left:0,top:0,right:win.innerWidth,bottom:win.innerHeight}
   for(let el=table.parentElement;el&&el!==doc.body;el=el.parentElement){
    const style=win.getComputedStyle(el)
    if(/auto|scroll|hidden|clip/.test(style.overflowX||style.overflow)){
     const bounds=el.getBoundingClientRect()
     clip.left=Math.max(clip.left,bounds.left)
     clip.right=Math.min(clip.right,bounds.right)
    }
    if(/auto|scroll|hidden|clip/.test(style.overflowY||style.overflow)){
     const bounds=el.getBoundingClientRect()
     clip.top=Math.max(clip.top,bounds.top)
     clip.bottom=Math.min(clip.bottom,bounds.bottom)
    }
   }
   let lang='zh'
   try{lang=win.localStorage.getItem('lang')||lang}catch{}
   for(const {id,button} of handles){
    const label=labels[id][lang.startsWith('zh')?0:1]
    button.title=label
    button.setAttribute('aria-label',label)
   }
   const rtl=win.getComputedStyle(table).direction==='rtl'
   const left=Math.max(box.left,clip.left),right=Math.min(box.right,clip.right)
   const top=Math.max(box.top,clip.top),bottom=Math.min(box.bottom,clip.bottom)
   const rowLine=y=>({left,top:y,width:Math.max(0,right-left),height:2})
   const columnLine=x=>({left:x,top,width:2,height:Math.max(0,bottom-top)})
   const end=rtl?box.left:box.right
   const rowY=box.bottom<=clip.bottom?(box.bottom+22<=clip.bottom?box.bottom+11:box.bottom-12):NaN
   const columnX=rtl?(end>=clip.left?(end-22>=clip.left?end-11:end+12):NaN)
    :(end<=clip.right?(end+22<=clip.right?end+11:end-12):NaN)
   position(row,(left+right)/2,rowY,clip,rect.tableStart,rect.map.height,rowLine(box.bottom))
   position(column,columnX,(top+bottom)/2,clip,rect.tableStart,rect.map.width,columnLine(end))
   const start=rtl?box.right:box.left
   const innerX=rtl?(start<=clip.right?(start+22<=clip.right?start+11:start-12):NaN)
    :(start>=clip.left?(start-22>=clip.left?start-11:start+12):NaN)
   const rowBoundary=rect.bottom<rect.map.height?table.rows[rect.bottom-1]?.getBoundingClientRect().bottom:NaN
   const colBoundary=rect.right<rect.map.width?columnBoundary(rect,rtl):NaN
   const innerY=box.top>=clip.top?(box.top-22>=clip.top?box.top-11:box.top+12):NaN
   position(innerRow,innerX,rowBoundary,clip,rect.tableStart,rect.bottom,rowLine(rowBoundary))
   position(innerColumn,colBoundary,innerY,clip,rect.tableStart,rect.right,columnLine(colBoundary))
  }
  win.addEventListener('scroll',place,true)
  win.addEventListener('resize',place)
  place()
  return {update:place,destroy(){
   observer?.disconnect()
   win.removeEventListener('scroll',place,true)
   win.removeEventListener('resize',place)
   handles.forEach(({button,guide})=>{button.remove();guide.remove()})
  }}
 }})
}
