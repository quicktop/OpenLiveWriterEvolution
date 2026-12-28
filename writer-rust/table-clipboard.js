import {Plugin,Selection,TextSelection} from '@tiptap/pm/state'
import {Fragment} from '@tiptap/pm/model'
import {closeHistory} from '@tiptap/pm/history'
import {CellSelection,TableMap,addColumn,addRow,deleteCellSelection,handlePaste as pasteCells,isInTable,selectedRect} from '@tiptap/pm/tables'

const MAX_CELLS=10000
const MAX_TEXT=2000000

// Excel quotes fields that contain separators, quotes or embedded line breaks.
export function parseTableText(text){
 if(typeof text!=='string'||!text||text.length>MAX_TEXT)return null
 const rows=[[]]
 let field='',quoted=false,atStart=true,width=1,endedRow=false
 const push=()=>{
  const row=rows[rows.length-1]
  row.push(field)
  width=Math.max(width,row.length)
  field=''
  atStart=true
  return width*rows.length<=MAX_CELLS
 }
 for(let i=0;i<text.length;i++){
  const ch=text[i]
  endedRow=false
  if(ch==='"'&&quoted&&text[i+1]==='"'){
   field+='"'
   i++
  }else if(ch==='"'&&quoted){
   quoted=false
  }else if(ch==='"'&&atStart){
   quoted=true
   atStart=false
  }else if(!quoted&&(ch==='\t'||ch==='\r'||ch==='\n')){
   if(!push())return null
   if(ch==='\t')continue
   if(ch==='\r'&&text[i+1]==='\n')i++
   rows.push([])
   endedRow=true
  }else{
   field+=ch
   atStart=false
  }
 }
 if(quoted)return null
 if(endedRow)rows.pop()
 else if(!push())return null
 return rows.map(row=>Array.from({length:width},(_,i)=>row[i]??''))
}

export function formatTableText(rows){
 return rows.map(row=>row.map(value=>{
  const text=String(value)
  return (!text&&row.length===1)||/["\t\r\n]/.test(text)?'"'+text.replaceAll('"','""')+'"':text
 }).join('\t')).join('\r\n')
}

export function tableRectangle(state){
 if(!isInTable(state))return null
 try{return selectedRect(state)}catch{return null}
}

function plainText(node){
 return node.textBetween(0,node.content.size,'\n',leaf=>leaf.type.name==='hardBreak'?'\n':'')
}

function tableValues(rect,whole=false){
 const {table,map}=rect
 const top=whole?0:rect.top,bottom=whole?map.height:rect.bottom
 const left=whole?0:rect.left,right=whole?map.width:rect.right
 const seen=new Set()
 const rows=[]
 for(let y=top;y<bottom;y++){
  const row=[]
  for(let x=left;x<right;x++){
   const offset=map.map[y*map.width+x]
   row.push(seen.has(offset)?'':plainText(table.nodeAt(offset)))
   seen.add(offset)
  }
  rows.push(row)
 }
 return rows
}

export const tableText=(rect,whole=false)=>formatTableText(tableValues(rect,whole))

function paragraph(schema,line,breaks=false){
 const children=[]
 const parts=breaks?line.split(/\r\n?|\n/):[line]
 parts.forEach((part,index)=>{
  if(index&&schema.nodes.hardBreak)children.push(schema.nodes.hardBreak.create())
  if(part)children.push(schema.text(part))
 })
 return schema.nodes.paragraph.create(null,children)
}

// Preserve raw atoms, nested tables and their wrappers, but replace old values even in lists.
function keepProtectedContent(node){
 if(node.type.spec.tableRole==='table'||node.type.name==='olwRaw')return node
 if(node.isTextblock||node.isLeaf)return null
 const children=[]
 node.forEach(child=>{
  const kept=keepProtectedContent(child)
  if(kept)children.push(kept)
 })
 // List items require a leading paragraph even when only a table remains.
 if(!children.length)return null
 return node.type.createAndFill(node.attrs,children,node.marks)??node
}

function pastedCellContent(schema,cell,value){
 const para=paragraph(schema,value,true)
 const nodes=[]
 let placed=false
 cell.forEach(child=>{
  const kept=keepProtectedContent(child)
  if(!kept){
   if(!placed){nodes.push(para);placed=true}
  }else nodes.push(kept)
 })
 if(!placed)nodes.unshift(para)
 return nodes.length===1?nodes[0]:Fragment.fromArray(nodes)
}

export function canConvertTextToTable(state){
 const {$from,$to,empty}=state.selection
 if(!(state.selection instanceof TextSelection)||empty||isInTable(state)
  ||$from.depth!==1||$to.depth!==1||!$from.parent.isTextblock||!$to.parent.isTextblock)return false
 let textOnly=true
 state.doc.nodesBetween($from.pos,$to.pos,node=>{
  if(!node.isTextblock&&!node.isText&&node.type.name!=='hardBreak')textOnly=false
  return textOnly
 })
 return textOnly
}

export function convertTextToTable(editor){
 if(!editor.isEditable||!canConvertTextToTable(editor.state))return false
 const {state,view}=editor
 const {from,to}=state.selection
 const rows=parseTableText(state.doc.textBetween(from,to,'\n',n=>n.type.name==='hardBreak'?'\n':''))
 if(!rows||!rows.some(row=>row.some(Boolean)))return false
 const {table,tableRow,tableCell}=state.schema.nodes
 const node=table.createChecked(null,rows.map(row=>tableRow.createChecked(null,
  row.map(value=>tableCell.createChecked(null,paragraph(state.schema,value,true))))))
 view.dispatch(closeHistory(state.tr.replaceSelectionWith(node,false).scrollIntoView()))
 return true
}

export function convertTableToText(editor){
 const {state,view}=editor
 const rect=tableRectangle(state)
 if(!editor.isEditable||!rect)return false
 const from=rect.tableStart-1
 const {schema}=state
 const rows=tableValues(rect,true)
 const text=formatTableText(rows).replace(/\r\n/g,'\n')
 const content=schema.nodes.codeBlock?schema.nodes.codeBlock.create(null,text?schema.text(text):null)
  :rows.map(row=>paragraph(schema,formatTableText([row]),true))
 const tr=state.tr.replaceWith(from,from+rect.table.nodeSize,content)
 if(!tr.docChanged)return false
 tr.setSelection(Selection.near(tr.doc.resolve(from+1)))
 view.dispatch(closeHistory(tr.scrollIntoView()))
 return true
}

function refreshRect(tr,rect){
 const table=tr.doc.nodeAt(rect.tableStart-1)
 return {...rect,table,map:TableMap.get(table)}
}

// Keep destination cell types, spans, style attributes and nested tables when replacing their values.
export function pasteTableText(state,rows,dispatch){
 let rect=tableRectangle(state)
 if(!rect||!rows?.[0]?.length)return false
 const {top,left}=rect
 const width=rows[0].length,height=rows.length
 const selectedWidth=rect.right-left,selectedHeight=rect.bottom-top
 const cols=state.selection instanceof CellSelection&&selectedWidth%width===0?selectedWidth:width
 const count=state.selection instanceof CellSelection&&selectedHeight%height===0?selectedHeight:height
 if(Math.max(rect.map.width,left+cols)*Math.max(rect.map.height,top+count)>MAX_CELLS)return false
 const tr=state.tr
 const extraCols=left+cols-rect.map.width
 if(extraCols>0){
  addColumn(tr,rect,rect.map.width)
  rect=refreshRect(tr,rect)
  if(extraCols>1){
   const insertions=[]
   rect.table.forEach((row,offset)=>{
    insertions.push({pos:rect.tableStart+offset+row.nodeSize-1,cell:row.lastChild})
   })
   for(const {pos,cell} of insertions.reverse()){
    tr.insert(pos,Fragment.fromArray(Array(extraCols-1).fill(cell)))
   }
   rect=refreshRect(tr,rect)
  }
 }
 const extraRows=top+count-rect.map.height
 if(extraRows>0){
  addRow(tr,rect,rect.map.height)
  rect=refreshRect(tr,rect)
  if(extraRows>1){
   tr.insert(rect.tableStart+rect.table.content.size,Fragment.fromArray(Array(extraRows-1).fill(rect.table.lastChild)))
   rect=refreshRect(tr,rect)
  }
 }
 const values=[]
 const {map,width:stride}=rect.map
 for(let y=0;y<count;y++)for(let x=0;x<cols;x++){
  // Match TableMap.cellsInRect: only write at the origin of a spanning cell.
  const index=(top+y)*stride+left+x,offset=map[index]
  if((left+x>0&&map[index-1]===offset)||(top+y>0&&map[index-stride]===offset))continue
  values.push([rect.tableStart+offset,rows[y%height][x%width]??''])
 }
 for(const [pos,value] of values.sort(([a],[b])=>b-a)){
  const cell=tr.doc.nodeAt(pos)
  tr.replaceWith(pos+1,pos+cell.nodeSize-1,pastedCellContent(state.schema,cell,value))
 }
 const updated=refreshRect(tr,rect)
 const start=updated.tableStart+updated.map.map[top*updated.map.width+left]
 const end=updated.tableStart+updated.map.map[(top+count-1)*updated.map.width+left+cols-1]
 tr.setSelection(CellSelection.create(tr.doc,start,end))
 dispatch(closeHistory(tr.setMeta('paste',true).setMeta('uiEvent','paste').scrollIntoView()))
 return true
}

function copyCells(view,event){
 if(!(view.state.selection instanceof CellSelection)||!event.clipboardData)return false
 const rect=tableRectangle(view.state)
 if(!rect)return false
 const slice=view.state.selection.content()
 const {dom}=view.serializeForClipboard(slice)
 event.clipboardData.clearData()
 event.clipboardData.setData('text/html',dom.innerHTML)
 event.clipboardData.setData('text/plain',tableText(rect))
 event.preventDefault()
 return true
}

// Rich table paste bypasses the TSV path and replaces entire cells.
// Let ProseMirror calculate the actual rectangle (including spans), but
// consume the event without dispatch if any protected atom would be lost.
function guardedTablePaste(view,event,slice){
 const rect=tableRectangle(view.state)
 if(!rect)return false
 const atoms=[]
 rect.table.descendants(node=>{if(node.type.name==='olwRaw')atoms.push(node)})
 if(!atoms.length)return false
 return pasteCells({state:view.state,dispatch(tr){
  const table=tr.doc.nodeAt(rect.tableStart-1)
  const remaining=[]
  table?.descendants(node=>{if(node.type.name==='olwRaw')remaining.push(node)})
  if(atoms.length===remaining.length&&atoms.every((node,i)=>node===remaining[i]))view.dispatch(tr)
 }},event,slice)
}

export function tableClipboard(){
 return new Plugin({props:{handlePaste:guardedTablePaste,handleDOMEvents:{
  copy:copyCells,
  cut(view,event){
   if(!view.editable||!copyCells(view,event))return false
   return deleteCellSelection(view.state,tr=>view.dispatch(closeHistory(tr.setMeta('uiEvent','cut').scrollIntoView())))
  },
  paste(view,event){
   if(!view.editable||view.composing||!event.clipboardData||!isInTable(view.state))return false
   const html=event.clipboardData.getData('text/html')
   // Keep the editor's native rich table paste path for Writer-to-Writer copies.
   if(html&&(!/<table[\s>]/i.test(html)||/data-pm-slice\s*=/i.test(html)))return false
   const text=event.clipboardData.getData('text/plain')
   if(!text)return false
   const hasSeparators=/[\t\r\n]/.test(text)
   let rows=!html&&!hasSeparators&&text.length<=MAX_TEXT?[[text]]:parseTableText(text)
   if(!rows||(!html&&!hasSeparators&&!(view.state.selection instanceof CellSelection)))return false
   // Some spreadsheets omit TSV quotes around line breaks inside one cell.
   // Only override a single-column interpretation when HTML confirms one cell.
   if(html&&rows.length>1&&rows[0].length===1){
    const template=view.dom.ownerDocument.createElement('template')
    template.innerHTML=html
    if(template.content.querySelectorAll('td,th').length===1)rows=[[text.replace(/(?:\r\n?|\n)$/,'')]]
   }
   if(!pasteTableText(view.state,rows,tr=>view.dispatch(tr)))return false
   event.preventDefault()
   return true
  }
 }}})
}
