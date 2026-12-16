import {DOMSerializer} from '@tiptap/pm/model'
import {isInTable, selectedRect} from '@tiptap/pm/tables'
import {closeHistory} from '@tiptap/pm/history'
import {setStyle, styleValue} from './article-tools.js'

const layouts = {
 scroll: {display:'block', width:'100%', 'max-width':'100%', 'table-layout':'auto', overflow:'auto'},
 fit: {display:'table', width:'100%', 'max-width':'100%', 'table-layout':'fixed', overflow:'visible'},
}
const stickyBackground = 'var(--olw-table-sticky-background, #fff)'
const stickyHeight = 'min(70vh, 32rem)'
const stickyOverflow = 'var(--olw-table-sticky-overflow, visible)'

function activeTable(state) {
 if (!state || !isInTable(state)) return null
 try { return selectedRect(state) } catch { return null }
}

function cellEntries({map,table,tableStart}) {
 return [...new Set(map.map)].flatMap(offset => {
  const node = table.nodeAt(offset)
  if (!node) return []
  const box = map.findCell(offset)
  return [{
   node, pos:tableStart+offset,
   firstColumn:box.left===0 && box.right===1,
   header:box.top===0,
  }]
 })
}

function hasSticky(style, axis) {
 return styleValue(style,'position')==='sticky' && ['0','0px'].includes(styleValue(style,axis))
}

export function responsiveTableState(editor) {
 const table = activeTable(editor?.state)
 if (!table || !editor.isEditable) return null
 const cells = cellEntries(table)
 const column = cells.filter(cell=>cell.firstColumn)
 const header = cells.filter(cell=>cell.header)
 const style = table.table.attrs.style
 return {
  table:table.table,
  layout:Object.keys(layouts).find(key=>Object.entries(layouts[key]).every(([prop,value])=>styleValue(style,prop)===value)) || '',
  canStickColumn:column.length>0,
  stickyColumn:column.length>0 && column.every(({node})=>hasSticky(node.attrs.style,'inset-inline-start')),
  stickyHeader:header.length>0 && header.every(({node})=>hasSticky(node.attrs.style,'top')),
 }
}

function updateStyle(tr, pos, node, changes, attrs={}) {
 const style = setStyle(node.attrs.style,changes)
 if (style!==node.attrs.style || Object.keys(attrs).some(key=>attrs[key]!==node.attrs[key])) {
  tr.setNodeMarkup(pos,null,{...node.attrs,...attrs,style})
 }
}

export function setResponsiveLayout(editor, layout) {
 if (!Object.hasOwn(layouts,layout) || !editor?.isEditable) return false
 return editor.commands.command(({tr,dispatch})=>{
  const table = activeTable(tr)
  if (!table) return false
  if (!dispatch) return true
  const style = table.table.attrs.style
  const cells = cellEntries(table)
  const changes = {...layouts[layout]}
  if (layout==='fit') changes['overflow-wrap'] = 'anywhere'
  else if (styleValue(style,'overflow-wrap')==='anywhere') changes['overflow-wrap'] = null
  if (layout==='scroll' && cells.some(({node,header})=>header && hasSticky(node.attrs.style,'top'))) {
   if (!styleValue(style,'max-height')) changes['max-height'] = stickyHeight
  } else if (styleValue(style,'max-height')===stickyHeight) changes['max-height'] = null
  updateStyle(tr,table.tableStart-1,table.table,changes)
  if (layout==='fit') {
   for (const {node,pos} of cells) {
    // Tiptap writes pixel colwidths to colgroup, which can override the table's fixed layout.
    if (node.attrs.colwidth) tr.setNodeMarkup(pos,null,{...node.attrs,colwidth:null})
   }
  }
  if (tr.docChanged) closeHistory(tr)
  return true
 })
}

export function setResponsiveSticky(editor, target, enabled) {
 if (!['header','firstColumn'].includes(target) || !editor?.isEditable) return false
 return editor.commands.command(({tr,dispatch})=>{
  const table = activeTable(tr)
  if (!table) return false
  const cells = cellEntries(table).filter(cell=>cell[target])
  if (!cells.length) return false
  if (!dispatch) return true
  if (target==='header') {
   const style = table.table.attrs.style
   const height = styleValue(style,'max-height')
   if (enabled && !height && styleValue(style,'overflow')==='auto') {
    updateStyle(tr,table.tableStart-1,table.table,{'max-height':stickyHeight})
   } else if (!enabled && height===stickyHeight) {
    updateStyle(tr,table.tableStart-1,table.table,{'max-height':null})
   }
   const overflow = styleValue(style,'overflow')
   if (enabled && !overflow) {
    updateStyle(tr,table.tableStart-1,table.table,{overflow:stickyOverflow})
   } else if (!enabled && overflow===stickyOverflow) {
    updateStyle(tr,table.tableStart-1,table.table,{overflow:null})
   }
  }
  const axis = target==='header' ? 'top' : 'inset-inline-start'
  const other = target==='header' ? 'inset-inline-start' : 'top'
  for (const {node,pos} of cells) {
   const style = node.attrs.style
   if (!enabled && !hasSticky(style,axis)) continue
   const keepOther = hasSticky(style,other)
   const changes = {[axis]:enabled?'0':null}
   if (enabled || keepOther) {
    changes.position = 'sticky'
    const sticksToTop = target==='header' ? enabled : keepOther
    const sticksToStart = target==='firstColumn' ? enabled : keepOther
    changes['z-index'] = sticksToTop && sticksToStart ? '3' : sticksToTop ? '2' : '1'
    if (!styleValue(style,'background') && !styleValue(style,'background-color')) changes['background-color'] = stickyBackground
   } else {
    changes.position = null
    if (['1','2','3'].includes(styleValue(style,'z-index'))) changes['z-index'] = null
    if (styleValue(style,'background-color')===stickyBackground) changes['background-color'] = null
   }
   updateStyle(tr,pos,node,changes)
  }
  if (tr.docChanged) closeHistory(tr)
  return true
 })
}

export function tablePreviewDocument(table, document, sanitize) {
 const element = DOMSerializer.fromSchema(table.type.schema).serializeNode(table,{document})
 const body = sanitize(element.outerHTML,{
  USE_PROFILES:{html:true},
  FORBID_TAGS:['style','form','iframe','object','embed','audio','video','source','link','base','meta','script'],
  FORBID_ATTR:['href','src','srcset','action','formaction','ping','background','autofocus'],
 })
 return '<!doctype html><html><head><meta charset="utf-8">'
  + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'
  + '<style>body{margin:12px;font:16px system-ui}table{border-collapse:separate;border-spacing:0}th,td{border:1px solid #bbb;padding:6px}img{max-width:100%}</style>'
  + '</head><body>' + body + '</body></html>'
}
