// Editor toolbar logic: Tiptap extensions plus pure helpers shared by EditorToolbar.jsx and tests.
// StarterKit (with Link and Underline) and Image are configured by the parent; never add them here.
import {Extension} from '@tiptap/core'
import {closeHistory} from '@tiptap/pm/history'
import {TextStyle,Color,FontFamily,FontSize,LineHeight} from '@tiptap/extension-text-style'
import TextAlign from '@tiptap/extension-text-align'
import Highlight from '@tiptap/extension-highlight'
import Subscript from '@tiptap/extension-subscript'
import Superscript from '@tiptap/extension-superscript'
import {Table,TableRow,TableHeader,TableCell} from '@tiptap/extension-table'

export const LINK_EVENT='olw:link'
// Word / Excel paste cleanup and customization model live in dedicated files; re-exported here
// so the parent can import everything toolbar-related from one module.
export {cleanOfficePaste,isOfficeHtml} from './office-paste.js'
export {loadLayout,saveLayout,defaultLayout,normalizeLayout,visibleGroups,GROUPS,FLOAT_ITEMS,LAYOUT_KEY} from './toolbar-layout.js'
export {HANDLES,resize,resizeAttrs,stripSize} from './toolbar-resize.js'

// Shortcuts that open toolbar UI or have no Tiptap default.
export const ToolbarKeys=Extension.create({
 name:'olwToolbarKeys',
 addKeyboardShortcuts(){
  return {
   'Mod-k':()=>{this.editor.emit(LINK_EVENT,{});return true},
   'Mod-\\':()=>this.editor.chain().focus().unsetAllMarks().run(),
   'Mod-Alt-t':()=>this.editor.isActive('table')?false:this.editor.chain().focus().insertTable({rows:3,cols:3,withHeaderRow:true}).run()
  }
 }
})

export const visualExtensions=[
 TextStyle,Color,FontFamily,FontSize,LineHeight,
 Highlight.configure({multicolor:true}),
 TextAlign.configure({types:['heading','paragraph']}),
 Subscript,Superscript,
 Table.configure({resizable:false}),TableRow,TableHeader,TableCell,
 ToolbarKeys
]

export const fonts=[
 ['','預設字型','Default font'],
 ['"Microsoft JhengHei", sans-serif','微軟正黑體','Microsoft JhengHei'],
 ['PMingLiU, serif','新細明體','PMingLiU'],
 ['DFKai-SB, KaiTi, serif','標楷體','DFKai-SB'],
 ['Arial, sans-serif','Arial','Arial'],
 ['Georgia, serif','Georgia','Georgia'],
 ['"Times New Roman", serif','Times New Roman','Times New Roman'],
 ['Verdana, sans-serif','Verdana','Verdana'],
 ['"Courier New", monospace','Courier New','Courier New']
]
export const sizes=['','12px','14px','16px','18px','20px','24px','28px','32px','36px']
export const lineHeights=['','1','1.15','1.5','1.75','2']
export const colors=['#000000','#434343','#666666','#c0392b','#d35400','#f39c12','#27ae60','#16a085','#2980b9','#8e44ad']
export const highlights=['#fff59d','#ffe0b2','#c8e6c9','#b3e5fc','#e1bee7','#ffcdd2']
export const imageWidths=[['25%','25%'],['50%','50%'],['75%','75%'],['100%','100%'],['','原始','Original']]

// [zh, en, shortcut]
export const strings={
 toolbar:['編輯工具列','Editor toolbar'],
 undo:['復原','Undo','Mod+Z'],redo:['重做','Redo','Mod+Y'],
 block:['段落樣式','Paragraph style'],
 paragraph:['內文','Paragraph','Mod+Alt+0'],
 h1:['標題 1','Heading 1','Mod+Alt+1'],h2:['標題 2','Heading 2','Mod+Alt+2'],h3:['標題 3','Heading 3','Mod+Alt+3'],
 h4:['標題 4','Heading 4','Mod+Alt+4'],h5:['標題 5','Heading 5','Mod+Alt+5'],h6:['標題 6','Heading 6','Mod+Alt+6'],
 codeBlock:['程式碼區塊','Code block','Mod+Alt+C'],
 font:['字型','Font'],size:['字級','Font size'],lineHeight:['行高','Line height'],
 bold:['粗體','Bold','Mod+B'],italic:['斜體','Italic','Mod+I'],underline:['底線','Underline','Mod+U'],
 strike:['刪除線','Strikethrough','Mod+Shift+S'],code:['行內程式碼','Inline code','Mod+E'],
 subscript:['下標','Subscript','Mod+,'],superscript:['上標','Superscript','Mod+.'],
 color:['文字色彩','Text color'],highlight:['醒目提示','Highlight','Mod+Shift+H'],
 custom:['自訂色彩','Custom color'],noColor:['移除色彩','Remove color'],
 clear:['清除格式','Clear formatting','Mod+\\'],
 left:['靠左對齊','Align left','Mod+Shift+L'],center:['置中','Center','Mod+Shift+E'],
 right:['靠右對齊','Align right','Mod+Shift+R'],justify:['左右對齊','Justify','Mod+Shift+J'],
 bulletList:['項目符號','Bullet list','Mod+Shift+8'],orderedList:['編號清單','Numbered list','Mod+Shift+7'],
 indent:['增加縮排','Increase indent','Tab'],outdent:['減少縮排','Decrease indent','Shift+Tab'],
 blockquote:['引用','Quote','Mod+Shift+B'],rule:['水平線','Horizontal line'],
 link:['連結','Link','Mod+K'],unlink:['移除連結','Remove link'],
 linkUrl:['網址','URL'],linkText:['顯示文字','Text'],newTab:['在新分頁開啟','Open in new tab'],
 badUrl:['網址格式不正確或不安全','Invalid or unsafe URL'],
 apply:['套用','Apply'],cancel:['取消','Cancel'],
 image:['插入圖片','Insert image'],editImage:['編輯圖片','Edit picture'],alt:['替代文字','Alt text'],
 imageWidth:['圖片寬度','Picture width'],removeImage:['刪除圖片','Delete picture'],
 table:['插入表格','Insert table','Mod+Alt+T'],tableSize:['表格大小','Table size'],
 rowBefore:['上方插入列','Insert row above'],rowAfter:['下方插入列','Insert row below'],
 colBefore:['左方插入欄','Insert column left'],colAfter:['右方插入欄','Insert column right'],
 deleteRow:['刪除列','Delete row'],deleteCol:['刪除欄','Delete column'],
 merge:['合併儲存格','Merge cells'],split:['分割儲存格','Split cell'],
 headerRow:['標題列','Header row'],deleteTable:['刪除表格','Delete table'],
 more:['更多工具','More tools'],less:['較少工具','Fewer tools'],
 customize:['自訂工具列','Customize toolbar'],shownItems:['顯示的按鈕','Visible buttons'],
 moveUp:['上移','Move up'],moveDown:['下移','Move down'],resetLayout:['恢復預設','Reset to default'],
 floatingBars:['顯示浮動工具列','Show floating toolbars'],floatItems:['浮動文字工具列按鈕','Floating text toolbar buttons'],
 floatText:['文字格式','Text formatting'],floatImage:['圖片工具','Picture tools'],
 grpHistory:['復原與重做','History'],grpStyle:['段落與字型','Style and font'],grpBasic:['基本格式','Basic formatting'],
 grpMarks:['其他格式','More formatting'],grpAlign:['對齊與行高','Alignment and spacing'],grpLists:['清單與段落','Lists and blocks'],grpInsert:['插入','Insert'],
 resize:['調整圖片大小','Resize picture'],
 resize_nw:['左上角','top-left corner'],resize_n:['上緣','top edge'],resize_ne:['右上角','top-right corner'],resize_e:['右緣','right edge'],
 resize_se:['右下角','bottom-right corner'],resize_s:['下緣','bottom edge'],resize_sw:['左下角','bottom-left corner'],resize_w:['左緣','left edge'],
 resizeHint:['拖曳角落等比例縮放，按住 Shift 可自由縮放；方向鍵每次 10 px，Shift 為 1 px。','Drag a corner to keep proportions, hold Shift to stretch freely; arrow keys move 10 px, Shift 1 px.']
}

const mac=typeof navigator!=='undefined'&&/Mac|iPhone|iPad/.test(navigator.platform||'')
export function keys(id,isMac=mac){
 const k=strings[id]?.[2]
 return k?k.replace(/Mod/g,isMac?'⌘':'Ctrl').replace(/Alt/g,isMac?'⌥':'Alt'):''
}
// Tooltip / aria label in the current language, with shortcut appended.
export function label(t,id){
 const [zh,en]=strings[id]||[id,id], k=keys(id)
 return t(zh,en)+(k?` (${k})`:'')
}

// Accept http(s), mailto, tel, in-page anchors and site-relative paths. Bare domains get https://.
export function safeUrl(input){
 const s=String(input??'').trim().replace(/[\u0000-\u001f\u007f]/g,'')
 if(!s)return ''
 if(/^(#|\/(?!\/)|\.{1,2}\/)/.test(s))return s
 if(/^(https?:\/\/|mailto:|tel:)/i.test(s)){
  if(/^https?:\/\/[^/?#\s]+/i.test(s)||/^(mailto|tel):\S+/i.test(s))return s
  return null
 }
 if(/^[a-z][a-z0-9+.-]*:/i.test(s)&&!/^[^:/]+\.[a-z]{2,}:\d/i.test(s))return null
 if(/^\/\/[^/\s]+\.[^/\s]+/.test(s))return 'https:'+s
 if(/^\/\//.test(s))return null
 if(/^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(s))return 'mailto:'+s
 if(/^[^\s/.]+(\.[^\s/.]+)+(:\d+)?([/?#]\S*)?$/.test(s))return 'https://'+s
 return null
}

// Selection bookmarks keep the user's range while a popover or <select> holds focus.
export function remember(editor){
 const {from,to}=editor.state.selection
 return {from,to,node:editor.state.selection.node?true:false,size:editor.state.doc.content.size}
}
export function restore(editor,saved){
 const chain=editor.chain().focus()
 if(!saved)return chain
 const max=editor.state.doc.content.size
 if(saved.from>max||saved.to>max)return chain
 return saved.node?chain.setNodeSelection(saved.from):chain.setTextSelection({from:saved.from,to:saved.to})
}

export function applyLink(editor,{href,text='',newTab=false},saved){
 const url=safeUrl(href)
 if(url===null)return false
 const chain=restore(editor,saved)
 if(!url)return chain.extendMarkRange('link').unsetLink().run()
 const attrs={href:url,target:newTab?'_blank':null,rel:newTab?'noopener noreferrer':null}
 const {empty}=editor.state.selection
 const sel=saved?{from:saved.from,to:saved.to}:editor.state.selection
 const collapsed=saved?saved.from===saved.to:empty
 if(collapsed&&!editor.isActive('link')){
  const content=text.trim()||url
  return chain.insertContent({type:'text',text:content,marks:[{type:'link',attrs}]}).run()
 }
 if(collapsed)return chain.extendMarkRange('link').setLink(attrs).run()
 if(text.trim()&&text!==editor.state.doc.textBetween(sel.from,sel.to,' ')){
  return chain.insertContentAt({from:sel.from,to:sel.to},{type:'text',text:text.trim(),marks:[{type:'link',attrs}]}).run()
 }
 return chain.setLink(attrs).run()
}

// Currently selected image node with its position, or null.
export function selectedImage(editor){
 const s=editor?.state.selection
 return s?.node?.type.name==='image'?{pos:s.from,attrs:s.node.attrs}:null
}
export function updateImage(editor,attrs){
 const img=selectedImage(editor)
 return img?updateImageAt(editor,img.pos,attrs):false
}
// Update the image at a known position (e.g. after a resize drag) and keep it selected.
// `separate` makes the change its own undo step instead of merging with recent edits.
export function updateImageAt(editor,pos,attrs,{separate=false}={}){
 const node=editor?.state.doc.nodeAt(pos)
 if(node?.type.name!=='image')return false
 const known=Object.fromEntries(Object.entries(attrs).filter(([k])=>k in node.attrs))
 const tr=editor.state.tr.setNodeMarkup(pos,undefined,{...node.attrs,...known})
 editor.view.dispatch(separate?closeHistory(tr):tr)
 editor.commands.setNodeSelection(pos)
 return true
}

export function blockType(editor){
 if(editor.isActive('codeBlock'))return 'codeBlock'
 for(let l=1;l<=6;l++)if(editor.isActive('heading',{level:l}))return 'h'+l
 return 'paragraph'
}
export function setBlock(editor,value,saved){
 const c=restore(editor,saved)
 if(value==='paragraph')return c.setParagraph().run()
 if(value==='codeBlock')return c.toggleCodeBlock().run()
 return c.setHeading({level:Number(value.slice(1))}).run()
}

// Snapshot for useEditorState; must stay cheap and comparable.
export function snapshot(editor){
 if(!editor)return null
 const style=editor.getAttributes('textStyle'), align=['left','center','right','justify'].find(a=>editor.isActive({textAlign:a}))||''
 const marks=['bold','italic','underline','strike','code','subscript','superscript','highlight','link','bulletList','orderedList','blockquote'].filter(m=>editor.isActive(m))
 const img=selectedImage(editor), sel=editor.state.selection
 return {
  editable:editor.isEditable,
  marks:marks.join(' '),align,block:blockType(editor),
  font:style.fontFamily||'',size:style.fontSize||'',lineHeight:style.lineHeight||'',color:style.color||'',
  href:editor.getAttributes('link').href||'',
  table:editor.isActive('table'),
  merge:editor.isActive('table')&&editor.can().mergeCells(),split:editor.isActive('table')&&editor.can().splitCell(),
  image:img?img.pos:-1,imageAlt:img?.attrs.alt||'',imageWidth:img?String(img.attrs.width??''):'',
  undo:editor.can().undo(),redo:editor.can().redo(),
  list:editor.isActive('listItem'),
  // Non-empty text range: drives the floating text toolbar.
  range:!sel.empty&&!sel.node&&!editor.isActive('codeBlock'),from:sel.from,to:sel.to
 }
}
export const sameSnapshot=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
