import {version as appVersion} from './package.json'
// Live Writer style tabbed Ribbon (alpha12 #01, integrated ribbon #1).
//
// Usage (parent, ui.jsx):
//   import {Ribbon,useTheme} from './Ribbon.jsx'
//   const theme=useTheme()            // {theme:'system'|'light'|'dark', resolved:'light'|'dark', setTheme(v), cycle()}
//   <Ribbon t={t} actions={{newPost,save,publish,...}} mode={mode} editor={tiptapEditor}
//           canPublish={!!account} busy={busy} dirty={dirty}/>
//
// - actions: dictionary of callbacks (see ACTION_KEYS). A missing key disables its button. Workflow
//   actions are called with no argument. Optional contextual keys (CONTEXT_ACTION_KEYS):
//     actions.editImage(attrs)   opens the picture editor for the selected picture ({...attrs,pos}).
//     actions.properties(info)   shows the properties panel (the parent mounts TableTools in the right
//                                panel), info is {kind:'table'} or {kind:'image',...attrs,pos}.
// - mode: the editor mode index used by ui.jsx (0 edit, 1 HTML, 2 preview, 3 split). Formatting is
//   disabled in 1 and 2; undefined means "visual".
// - editor: Tiptap editor (or null). With `integrated` (default true) the ribbon carries the full
//   formatting set (font, paragraph, links, tables), so EditorToolbar switches itself to a slim bar
//   while a ribbon is mounted (see RIBBON_PRESENCE_*). Pass integrated={false} for the old split.
// - Contextual tabs (CONTEXT_TABS) appear while a picture or table is selected and are selected
//   automatically when they appear (autoContext={false} keeps the current tab).
// - busy disables guarded actions (save, publish, new post, transfer, backup, import); dirty===false
//   disables Save, dirty===true shows an unsaved marker.
// - Quick access toolbar: customizable through its menu or a right click on any command, persisted
//   in localStorage[QAT_KEY]. Density ('compact' | 'standard') persists in localStorage[DENSITY_KEY].
// - Overflow: groups first drop their labels (icon only), then move into the "More" menu. Widths are
//   cached per tab, density and device pixel ratio, and re-measured on resize and DPI changes.
// useTheme() stores the preference in localStorage[THEME_KEY] and sets
// document.documentElement.dataset.theme to the resolved 'light'|'dark' (plus style.colorScheme).
// Ctrl+F1 collapses/expands the ribbon (persisted in localStorage[COLLAPSE_KEY]).
import React,{useState,useEffect,useLayoutEffect,useRef,useCallback,useMemo} from 'react'
import {useEditorState} from '@tiptap/react'
import {
 FilePlus,Save,Send,FolderOpen,FileInput,FileOutput,History,Archive,RemoveFormatting,ImagePlus,WrapText,Camera,
 LayoutTemplate,Images,Globe,ShieldCheck,Library,Users,ArrowLeftRight,Palette,Wrench,GitMerge,ListChecks,
 CodeXml,Settings,Keyboard,Sun,Moon,Monitor,PanelLeft,PanelRight,Focus,ChevronUp,ChevronDown,Ellipsis,PanelTop,
 Paintbrush,SearchCheck,SaveAll,Undo2,Redo2,Bold,Italic,Underline,Strikethrough,Code,Subscript,Superscript,Baseline,Highlighter,
 AlignLeft,AlignCenter,AlignRight,AlignJustify,List,ListOrdered,IndentIncrease,IndentDecrease,Quote,Minus,Link,Unlink,
 Table,BetweenHorizontalStart,BetweenVerticalStart,TableCellsMerge,TableCellsSplit,Rows3,Columns3,Grid2x2X,Trash2,
 Pencil,SlidersHorizontal,ScanText,Rows4,Rows2,PaintBucket,Grid3x3,Square,SquareDashed,StretchHorizontal,MoveHorizontal,
 ArrowLeftToLine,ArrowRightToLine,Rows,Minimize2,Maximize2,X,RotateCcw,Plus,Pilcrow,Type,ALargeSmall,UnfoldVertical
} from 'lucide-react'
import {LINK_EVENT,fonts,sizes,lineHeights,colors,highlights,imageWidths,strings,keys,remember,restore,setBlock,
 snapshot,updateImage,selectedImage} from './toolbar.js'
import {tableInfo,setStripes,setHeaderBackground,setBorders,setTableWidth,distributeColumns,moveColumn} from './article-tools.js'
import {canConvertTextToTable,convertTextToTable,convertTableToText} from './table-clipboard.js'
import {RIBBON_LAYOUT_KEY,commandLayout,applyRibbonLayout} from './ribbon-layout.js'
import './Ribbon.css'

export const THEME_KEY='olw.theme'
export const COLLAPSE_KEY='olw.ribbon.collapsed'
export const TAB_KEY='olw.ribbon.tab'
export const DENSITY_KEY='olw.ribbon.density'
export const QAT_KEY='olw.ribbon.qat'
export const THEMES=['system','light','dark']
export const DENSITIES=['compact','standard']
export const ACTION_KEYS=['blockTemplates','newPost','save','publish','center','legacy','settings','accounts','history','tools','templates','backup',
 'transfer','capture','batch','image','focus','left','right','sourceTools','previewTheme','preflight','site','library','shortcuts',
 'imageManager','organizer','exportPost','related','merge','stages']
// Optional callbacks used by the contextual tabs; they receive one argument (see header).
export const CONTEXT_ACTION_KEYS=['editImage','properties']
// Actions that must not start while another operation is running.
export const GUARDED=new Set(['newPost','save','publish','transfer','backup','legacy','merge'])
// Integrated ribbon presence: documentElement.dataset[RIBBON_PRESENCE_ATTR]==='integrated' while mounted;
// RIBBON_PRESENCE_EVENT fires on window whenever it changes. EditorToolbar.jsx mirrors these values.
export const RIBBON_PRESENCE_ATTR='olwRibbon'
export const RIBBON_PRESENCE_EVENT='olw:ribbon-presence'
export const DEFAULT_QAT=['save','undo','redo','publish']
export const QAT_LIMIT=16

const win=()=>typeof window==='undefined'?null:window
const store=()=>{try{return win()?.localStorage}catch{return null}}
const readKey=(k,d)=>{try{const v=store()?.getItem(k);return v==null?d:v}catch{return d}}
const writeKey=(k,v)=>{try{store()?.setItem(k,v)}catch{}}
const darkQuery=()=>{try{return win()?.matchMedia?.('(prefers-color-scheme: dark)')||null}catch{return null}}
const safe=f=>{try{return f()}catch{return false}}
const loadLayout=()=>{
 const value=safe(()=>JSON.parse(readKey(RIBBON_LAYOUT_KEY,'{}')))
 return value&&typeof value==='object'&&!Array.isArray(value)?value:{}
}
const keep=e=>e.preventDefault() // keep editor focus and selection on mouse clicks

export const normalizeTheme=v=>THEMES.includes(v)?v:'system'
export const resolveTheme=(pref,systemDark)=>{const p=normalizeTheme(pref);return p==='system'?(systemDark?'dark':'light'):p}
export const nextTheme=v=>THEMES[(THEMES.indexOf(normalizeTheme(v))+1)%THEMES.length]
export const normalizeDensity=v=>DENSITIES.includes(v)?v:'compact'

// Shared theme hook: preference persists, follows the OS while 'system', syncs across windows.
export function useTheme(){
 const [theme,set]=useState(()=>normalizeTheme(readKey(THEME_KEY,'system')))
 const [systemDark,setSystemDark]=useState(()=>!!darkQuery()?.matches)
 useEffect(()=>{
  const q=darkQuery(),onMedia=e=>setSystemDark(!!e.matches)
  const onStorage=e=>{if(e.key===THEME_KEY)set(normalizeTheme(e.newValue))}
  q?.addEventListener?.('change',onMedia);win()?.addEventListener?.('storage',onStorage)
  return ()=>{q?.removeEventListener?.('change',onMedia);win()?.removeEventListener?.('storage',onStorage)}
 },[])
 const resolved=resolveTheme(theme,systemDark)
 useEffect(()=>{
  const el=globalThis.document?.documentElement;if(!el)return
  el.dataset.theme=resolved;el.dataset.themePreference=theme;el.style.colorScheme=resolved
 },[resolved,theme])
 const setTheme=useCallback(v=>{const n=normalizeTheme(v);writeKey(THEME_KEY,n);set(n)},[])
 const cycle=useCallback(()=>set(cur=>{const n=nextTheme(cur);writeKey(THEME_KEY,n);return n}),[])
 return {theme,resolved,setTheme,cycle}
}

// ---- command model -------------------------------------------------------
const chainOf=(editor,fn,dry)=>{try{const c=dry?editor.can().chain():editor.chain().focus();return !!fn(c).run()}catch{return false}}
// Editor command: `fn(chain)` is dry-run for the enabled state; `can(editor)` adds a precondition.
const ed=(id,icon,zh,en,fn,active,extra={})=>({id,icon,label:[zh,en],kind:'editor',fn,active,...extra})
// Editor command that runs `exec(editor)` directly (table styling helpers), enabled by `can(editor)`.
const exec=(id,icon,zh,en,run,extra={})=>({id,icon,label:[zh,en],kind:'editor',exec:run,...extra})
const act=(id,icon,zh,en,extra={})=>({id,icon,label:[zh,en],kind:'action',action:id,...extra})
const view=(id,icon,zh,en)=>({id,icon,label:[zh,en],kind:'action',action:id,toggle:true})
const themeItem=(value,icon,zh,en)=>({id:'theme-'+value,icon,label:[zh,en],kind:'theme',value})
const L=id=>strings[id].slice(0,2)
const hint=id=>keys(id)||undefined
// Formatting command labelled from toolbar.js strings (same wording and shortcuts as EditorToolbar).
const fmt=(id,icon,fn,active,extra={})=>ed(id,icon,...L(id),fn,active,{hint:hint(id),...extra})
const mark=(id,icon,command)=>fmt(id,icon,c=>c[command](),e=>e.isActive(id),{iconOnly:true})
const align=(id,icon)=>fmt(id,icon,c=>c.setTextAlign(id),e=>e.isActive({textAlign:id}),{iconOnly:true})
const inTable=e=>!!safe(()=>tableInfo(e))
const BLOCKS=['paragraph','h1','h2','h3','h4','h5','h6','codeBlock']

const F={
 undo:fmt('undo',Undo2,c=>c.undo()),redo:fmt('redo',Redo2,c=>c.redo()),
 bold:mark('bold',Bold,'toggleBold'),italic:mark('italic',Italic,'toggleItalic'),underline:mark('underline',Underline,'toggleUnderline'),
 strike:mark('strike',Strikethrough,'toggleStrike'),code:mark('code',Code,'toggleCode'),
 subscript:mark('subscript',Subscript,'toggleSubscript'),superscript:mark('superscript',Superscript,'toggleSuperscript'),
 clear:fmt('clear',RemoveFormatting,c=>c.unsetAllMarks(),null,{iconOnly:true}),
 bulletList:mark('bulletList',List,'toggleBulletList'),orderedList:mark('orderedList',ListOrdered,'toggleOrderedList'),
 blockquote:mark('blockquote',Quote,'toggleBlockquote'),
 outdent:fmt('outdent',IndentDecrease,c=>c.liftListItem('listItem'),null,{iconOnly:true,can:e=>e.isActive('listItem')}),
 indent:fmt('indent',IndentIncrease,c=>c.sinkListItem('listItem'),null,{iconOnly:true,can:e=>e.isActive('listItem')}),
 left:align('left',AlignLeft),center:align('center',AlignCenter),right:align('right',AlignRight),justify:align('justify',AlignJustify),
 rule:fmt('rule',Minus,c=>c.setHorizontalRule()),
 link:exec('link',Link,...L('link'),e=>{e.emit(LINK_EVENT,{});return true},{hint:hint('link'),can:e=>e.isEditable,active:e=>e.isActive('link')}),
 unlink:fmt('unlink',Unlink,c=>c.extendMarkRange('link').unsetLink(),null,{can:e=>e.isActive('link')}),
 rowBefore:fmt('rowBefore',BetweenHorizontalStart,c=>c.addRowBefore()),rowAfter:fmt('rowAfter',Rows3,c=>c.addRowAfter()),
 colBefore:fmt('colBefore',BetweenVerticalStart,c=>c.addColumnBefore()),colAfter:fmt('colAfter',Columns3,c=>c.addColumnAfter()),
 deleteRow:fmt('deleteRow',Trash2,c=>c.deleteRow()),deleteCol:fmt('deleteCol',Trash2,c=>c.deleteColumn()),
 deleteTable:fmt('deleteTable',Grid2x2X,c=>c.deleteTable()),
 merge:fmt('merge',TableCellsMerge,c=>c.mergeCells()),split:fmt('split',TableCellsSplit,c=>c.splitCell()),
 headerRow:fmt('headerRow',PanelTop,c=>c.toggleHeaderRow()),
 removeImage:fmt('removeImage',Trash2,c=>c.deleteSelection(),null,{can:e=>!!selectedImage(e)})
}
const HEADER_COLUMN=ed('headerColumn',PanelTop,'切換標題欄','Toggle header column',c=>c.toggleHeaderColumn())
const HEADER_CELL=ed('headerCell',PanelTop,'切換標題儲存格','Toggle header cell',c=>c.toggleHeaderCell())
const fontApply=(set,unset)=>(e,v,saved)=>{const c=restore(e,saved);return (v?c[set](v):c[unset]()).run()}
const SEL={
 block:{id:'block',kind:'select',icon:Pilcrow,label:L('block'),options:t=>BLOCKS.map(v=>[v,t(...L(v))]),value:s=>s.block,apply:(e,v,saved)=>setBlock(e,v,saved)},
 font:{id:'font',kind:'select',icon:Type,label:L('font'),options:t=>fonts.map(([v,z,en])=>[v,t(z,en)]),value:s=>s.font,apply:fontApply('setFontFamily','unsetFontFamily')},
 size:{id:'size',kind:'select',icon:ALargeSmall,label:L('size'),options:t=>sizes.map(v=>[v,v?v.replace('px',''):t('字級','Size')]),value:s=>s.size,apply:fontApply('setFontSize','unsetFontSize')},
 lineHeight:{id:'lineHeight',kind:'select',icon:UnfoldVertical,label:L('lineHeight'),options:t=>lineHeights.map(v=>[v,v||t('行高','Line height')]),value:s=>s.lineHeight,apply:fontApply('setLineHeight','unsetLineHeight')},
 imageWidth:{id:'imageWidth',kind:'select',icon:MoveHorizontal,label:L('imageWidth'),options:t=>imageWidths.map(([v,z,en])=>[v,en?t(z,en):z]),value:s=>s.imageWidth,
  need:s=>s.image>=0,apply:(e,v,saved)=>{restore(e,saved).run();return updateImage(e,{width:v||null,height:null})}}
}
const SW={
 color:{id:'color',kind:'swatch',icon:Baseline,label:L('color'),palette:colors,current:s=>s.color,start:'#000000',
  set:(c,v)=>c.setColor(v),unset:c=>c.unsetColor()},
 highlight:{id:'highlight',kind:'swatch',icon:Highlighter,label:L('highlight'),palette:highlights,current:s=>s.marks.split(' ').includes('highlight')?'#fff59d':'',start:'#fff59d',
  set:(c,v)=>c.setHighlight({color:v}),unset:c=>c.unsetHighlight()}
}
const TEXT_TO_TABLE=exec('textToTable',Table,'文字轉表格','Text to table',convertTextToTable,
 {can:e=>e.isEditable&&canConvertTextToTable(e.state)})
const TABLE_TO_TEXT=exec('tableToText',Pilcrow,'表格轉純文字','Table to plain text',convertTableToText,{can:inTable})
const GRID={id:'insertTable',kind:'grid',icon:Table,label:L('table'),hint:hint('table'),large:true,need:s=>!s.table}
const ALT={id:'alt',kind:'prompt',icon:ScanText,label:L('alt'),large:true,need:s=>s.image>=0,value:s=>s.imageAlt,
 apply:(e,v,saved)=>{restore(e,saved).run();return updateImage(e,{alt:v||null})}}
const imageInfo=e=>{const i=selectedImage(e);return i?{...i.attrs,pos:i.pos}:undefined}
const EDIT_IMAGE=act('editImage',Pencil,...L('editImage'),{large:true,need:s=>s.image>=0,payload:imageInfo})
const IMAGE_PROPS=act('properties',SlidersHorizontal,'圖片內容','Picture properties',{id:'imageProperties',need:s=>s.image>=0,payload:e=>({kind:'image',...imageInfo(e)})})
const TABLE_PROPS=act('properties',SlidersHorizontal,'表格內容','Table properties',{id:'tableProperties',large:true,need:s=>s.table,payload:()=>({kind:'table'})})
const T={
 stripes:exec('stripes',Rows4,'斑馬紋','Banded rows',e=>setStripes(e,'#f6f8fa'),{can:inTable}),
 stripesOff:exec('stripesOff',Rows2,'移除斑馬紋','Remove banding',e=>setStripes(e,null),{can:inTable}),
 headerFill:exec('headerFill',PaintBucket,'標題列底色','Header fill',e=>setHeaderBackground(e,'#f2f4f4'),{can:inTable}),
 bordersAll:exec('bordersAll',Grid3x3,'全部框線','All borders',e=>setBorders(e,{preset:'all'}),{can:inTable}),
 bordersOuter:exec('bordersOuter',Square,'外框','Outside borders',e=>setBorders(e,{preset:'outer'}),{can:inTable}),
 bordersHorizontal:exec('bordersHorizontal',StretchHorizontal,'水平框線','Horizontal lines',e=>setBorders(e,{preset:'horizontal'}),{can:inTable}),
 bordersNone:exec('bordersNone',SquareDashed,'無框線','No borders',e=>setBorders(e,{preset:'none'}),{can:inTable}),
 fullWidth:exec('fullWidth',MoveHorizontal,'全寬表格','Full width',e=>setTableWidth(e,tableInfo(e)?.width==='100%'?'':'100%'),
  {can:inTable,active:e=>safe(()=>tableInfo(e)?.width==='100%')}),
 distribute:exec('distribute',Rows,'平均分配欄寬','Distribute columns',e=>distributeColumns(e),{can:inTable}),
 moveColLeft:exec('moveColLeft',ArrowLeftToLine,'欄左移','Move column left',e=>moveColumn(e,-1),{can:e=>(safe(()=>tableInfo(e)?.col)||0)>0}),
 moveColRight:exec('moveColRight',ArrowRightToLine,'欄右移','Move column right',e=>moveColumn(e,1),{can:e=>{const i=safe(()=>tableInfo(e));return !!i&&i.col<i.cols-1}})
}
// Groups laid out as explicit rows of small controls (Office "Font" / "Paragraph" style).
const rows=(id,label,list,extra={})=>({id,label,rows:list,items:list.flat(),...extra})

export const TABS=[
 {id:'file',label:['檔案','File'],groups:[
  {id:'post',label:['文章','Post'],items:[act('newPost',FilePlus,'新文章','New post',{large:true}),act('save',Save,'儲存','Save',{large:true,hint:'Ctrl+S'}),act('publish',Send,'發佈','Publish',{large:true}),act('saveAll',SaveAll,'全部儲存','Save all')]},
  {id:'open',label:['開啟','Open'],items:[act('center',FolderOpen,'文章中心','Article center'),act('library',Library,'媒體庫','Library'),act('legacy',FileInput,'匯入 .wpost','Import .wpost'),act('exportPost',FileOutput,'匯出文章','Export post')]},
  {id:'keep',label:['保存','Keep'],items:[act('history',History,'版本記錄','History'),act('backup',Archive,'備份','Backup')]}]},
 {id:'home',label:['常用','Home'],groups:[
  {id:'undo',label:['復原','Undo'],integrated:true,items:[F.undo,F.redo,act('formatPainter',Paintbrush,'格式刷','Format painter',{hint:'Alt+Shift+C'}),act('findReplace',SearchCheck,'尋找與取代','Find and replace',{hint:'Ctrl+H'})]},
  rows('font',['字型','Font'],[[SEL.font,SEL.size],[F.bold,F.italic,F.underline,F.strike,F.subscript,F.superscript,F.code],[SW.color,SW.highlight,F.clear]],{integrated:true}),
  rows('paragraph',['段落','Paragraph'],[[SEL.block,SEL.lineHeight],[F.bulletList,F.orderedList,F.outdent,F.indent,F.blockquote],[F.left,F.center,F.right,F.justify]],{integrated:true}),
  {id:'writing',label:['寫作','Writing'],items:[
   act('organizer',FolderOpen,'文章整理','Organizer',{large:true}),act('stages',ListChecks,'預先上傳圖片','Stage images'),
   act('related',ArrowLeftRight,'相關文章','Related posts')]},
  {id:'editing',label:['編修','Editing'],items:[
   ed('clearStructure',RemoveFormatting,'清除格式與段落樣式','Clear formatting and block styles',c=>c.unsetAllMarks().clearNodes())]}]},
 {id:'insert',label:['插入','Insert'],groups:[
  {id:'tables',label:['表格','Tables'],integrated:true,items:[GRID,TEXT_TO_TABLE]},
  {id:'media',label:['媒體','Media'],items:[act('image',ImagePlus,'圖片','Picture',{large:true}),act('capture',Camera,'螢幕擷取','Screen capture')]},
  {id:'links',label:['連結','Links'],integrated:true,items:[F.link,F.unlink]},
  {id:'content',label:['內容','Content'],items:[act('blockTemplates',LayoutTemplate,'區塊範本','Block templates'),act('templates',LayoutTemplate,'範本','Templates'),
   ed('break',WrapText,'換行','Line break',c=>c.setHardBreak()),F.rule]}]},
 {id:'picture',label:['圖片','Picture'],groups:[
  {id:'add',label:['加入','Add'],items:[act('image',ImagePlus,'插入圖片','Insert picture',{large:true})]},
  {id:'process',label:['處理','Process'],items:[act('imageManager',Images,'圖片管理','Image manager',{large:true}),
   act('batch',Images,'批次處理','Batch process'),act('library',Library,'媒體庫','Library')]}]},
 {id:'table',label:['表格','Table'],groups:[
  {id:'tableInsert',label:['插入','Insert'],items:[GRID,TEXT_TO_TABLE]},
  {id:'tableHeaders',label:['標題','Headers'],items:[HEADER_COLUMN,HEADER_CELL]}]},
 {id:'wp',label:['WordPress','WordPress'],groups:[
  {id:'publishing',label:['發佈','Publishing'],items:[act('publish',Send,'發佈','Publish',{large:true}),act('preflight',ShieldCheck,'發佈前檢查','Preflight'),act('previewTheme',Palette,'主題預覽','Theme preview')]},
  {id:'siteGroup',label:['網站','Site'],items:[act('site',Globe,'網站管理','Site manager',{large:true}),act('library',Library,'媒體庫','Library'),act('accounts',Users,'帳號','Accounts')]},
  {id:'files',label:['檔案傳輸','Files'],items:[act('transfer',ArrowLeftRight,'傳輸管理','Transfers')]}]},
 {id:'tools',label:['工具','Tools'],groups:[
  {id:'writing',label:['寫作','Writing'],items:[act('tools',Wrench,'文章工具','Article tools',{large:true}),
   act('merge',GitMerge,'比對網站版本','Compare with site'),act('sourceTools',CodeXml,'原始碼工具','Source tools')]}]},
 {id:'settings',label:['設定','Settings'],groups:[
  {id:'app',label:['應用程式','Application'],items:[act('settings',Settings,'偏好設定','Preferences',{large:true}),act('accounts',Users,'帳號','Accounts'),act('shortcuts',Keyboard,'快速鍵','Shortcuts')]},
  {id:'viewGroup',label:['檢視','View'],items:[view('left',PanelLeft,'左側欄','Left panel'),view('right',PanelRight,'右側欄','Right panel'),view('focus',Focus,'專注模式','Focus mode')]},
  {id:'theme',label:['佈景主題','Theme'],items:[themeItem('system',Monitor,'跟隨系統','System'),themeItem('light',Sun,'淺色','Light'),themeItem('dark',Moon,'深色','Dark')]}]}
]

// Contextual tabs: shown only while their selection context is active (see contextTabsFor).
export const CONTEXT_TABS=[
 {id:'pictureFormat',context:'picture',set:['圖片工具','Picture Tools'],label:['圖片格式','Picture Format'],groups:[
  {id:'pfEdit',label:['編輯','Edit'],items:[EDIT_IMAGE,IMAGE_PROPS]},
  {id:'pfSize',label:['大小','Size'],items:[SEL.imageWidth]},
  {id:'pfAccess',label:['協助工具','Accessibility'],items:[ALT]},
  {id:'pfManage',label:['管理','Manage'],items:[F.removeImage,act('imageManager',Images,'圖片管理','Image manager'),act('batch',Images,'批次處理','Batch process')]}]},
 {id:'tableDesign',context:'table',set:['表格工具','Table Tools'],label:['表格設計','Table Design'],groups:[
  {id:'tdOptions',label:['樣式選項','Style options'],items:[F.headerRow,HEADER_COLUMN,HEADER_CELL]},
  {id:'tdStyles',label:['表格樣式','Table styles'],items:[T.stripes,T.stripesOff,T.headerFill]},
  {id:'tdBorders',label:['框線','Borders'],items:[T.bordersAll,T.bordersOuter,T.bordersHorizontal,T.bordersNone]},
  {id:'tdProps',label:['內容','Properties'],items:[TABLE_PROPS]}]},
 {id:'tableLayout',context:'table',set:['表格工具','Table Tools'],label:['表格版面配置','Table Layout'],groups:[
  {id:'convert',label:['轉換','Convert'],items:[TABLE_TO_TEXT]},
  {id:'tlInsert',label:['列與欄','Rows & columns'],items:[F.rowBefore,F.rowAfter,F.colBefore,F.colAfter]},
  {id:'tlDelete',label:['刪除','Delete'],items:[F.deleteRow,F.deleteCol,F.deleteTable]},
  {id:'tlMerge',label:['合併','Merge'],items:[F.merge,F.split]},
  {id:'tlSize',label:['儲存格大小','Cell size'],items:[T.distribute,T.fullWidth,T.moveColLeft,T.moveColRight]},
  {id:'tlProps',label:['內容','Properties'],items:[TABLE_PROPS]}]}
]
export const CONTEXT_TAB_IDS=new Set(CONTEXT_TABS.map(x=>x.id))

/** Contextual tabs for an editor snapshot (toolbar.js snapshot()); none without a snapshot. */
export function contextTabsFor(snap){
 if(!snap)return []
 const on={picture:snap.image>=0,table:!!snap.table}
 return CONTEXT_TABS.filter(x=>on[x.context])
}

// Every command by id (first occurrence); the quick access toolbar can hold any button command.
export const COMMANDS=new Map()
for(const tab of [...TABS,...CONTEXT_TABS])for(const g of tab.groups)for(const i of g.items)if(!COMMANDS.has(i.id))COMMANDS.set(i.id,i)
export const QAT_CANDIDATES=[...COMMANDS.values()].filter(i=>i.kind==='action'||i.kind==='editor').map(i=>i.id)
const QAT_SET=new Set(QAT_CANDIDATES)

export function normalizeQat(raw){
 if(!Array.isArray(raw))return [...DEFAULT_QAT]
 return [...new Set(raw.filter(id=>typeof id==='string'&&QAT_SET.has(id)))].slice(0,QAT_LIMIT)
}
export function loadQat(){
 const raw=readKey(QAT_KEY,null)
 if(raw==null)return [...DEFAULT_QAT]
 try{return normalizeQat(JSON.parse(raw))}catch{return [...DEFAULT_QAT]}
}
export const saveQat=list=>{const n=normalizeQat(list);writeKey(QAT_KEY,JSON.stringify(n));return n}
export function toggleQat(list,id){
 if(!QAT_SET.has(id))return list
 if(list.includes(id))return list.filter(x=>x!==id)
 return list.length>=QAT_LIMIT?list:[...list,id]
}
export function moveQat(list,id,delta){
 const i=list.indexOf(id),j=i+delta
 if(i<0||j<0||j>=list.length)return list
 const n=[...list];[n[i],n[j]]=[n[j],n[i]];return n
}

// Number of leading groups that fit in `available` px; the rest go to the overflow menu.
// Non-positive `available` means "not measured" (e.g. tests) so everything is shown.
export function fitGroups(widths,available,more=44){
 if(!(available>0))return widths.length
 const total=widths.reduce((a,b)=>a+b,0)
 if(total<=available)return widths.length
 let used=more,n=0
 for(const w of widths){if(used+w>available)break;used+=w;n++}
 return n
}

// Two-stage scaling: full groups when they fit, otherwise icon-only ("tight") groups, then overflow.
// `full`/`tight` hold measured widths (0 = not measured yet); unknown widths ask for a measuring pass.
export function planRibbon(full,tight,available,more=44){
 const n=full.length,known=a=>a.length===n&&a.every(w=>w>0),sum=a=>a.reduce((x,y)=>x+y,0)
 if(!(available>0)||!n||!known(full)||sum(full)<=available)return {tight:false,count:n}
 if(!known(tight))return {tight:true,count:n}
 return {tight:true,count:fitGroups(tight,available,more)}
}

export const formattingEnabled=(editor,mode)=>!!editor&&!editor.isDestroyed&&editor.isEditable!==false&&mode!==1&&mode!==2

// Pure item state, shared by the component and tests. `snap` is toolbar.js snapshot() or null.
export function itemState(item,{editor,mode,actions={},canPublish,busy,dirty,theme,snap}={}){
 if(item.kind==='editor'){
  const ok=formattingEnabled(editor,mode)
  let can=ok
  if(can&&item.can)can=!!safe(()=>item.can(editor))
  if(can&&item.fn)can=chainOf(editor,item.fn,true)
  return {disabled:!can,on:ok&&item.active?!!safe(()=>item.active(editor)):false}
 }
 if(item.kind==='theme')return {disabled:false,on:theme===item.value}
 if(item.kind!=='action')return {disabled:!snap||!formattingEnabled(editor,mode)||!!item.need&&!item.need(snap),on:false}
 const fn=actions[item.action]
 let disabled=typeof fn!=='function'
 if(busy&&GUARDED.has(item.action))disabled=true
 if(item.action==='publish'&&!canPublish)disabled=true
 if(item.action==='save'&&dirty===false)disabled=true
 if(item.need&&!(snap&&item.need(snap)))disabled=true
 return {disabled,on:false}
}

function editorSnapshot(editor,mode,items){
 if(!formattingEnabled(editor,mode))return null
 const out={}
 for(const i of items)if(i.kind==='editor')out[i.id]=itemState(i,{editor,mode})
 return {snap:safe(()=>snapshot(editor))||null,items:out}
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)

const focusables=root=>root?[...root.querySelectorAll('button:not([disabled]),select:not([disabled])')].filter(b=>!b.closest('.olw-rb-pop')):[]
function rove(e,root,{vertical=false}={}){
 const list=focusables(root),i=list.indexOf(document.activeElement)
 const prev=vertical?'ArrowUp':'ArrowLeft',next=vertical?'ArrowDown':'ArrowRight'
 let n=-1
 if(e.key===next)n=(i+1)%list.length
 else if(e.key===prev)n=(i-1+list.length)%list.length
 else if(e.key==='Home')n=0
 else if(e.key==='End')n=list.length-1
 if(n<0||!list.length)return false
 e.preventDefault();list[n].focus();return true
}
const dprNow=()=>Math.round((win()?.devicePixelRatio||1)*100)/100
let presence=0
const announce=()=>{try{const w=win();w?.dispatchEvent(new w.Event(RIBBON_PRESENCE_EVENT))}catch{}}

export function Ribbon({t=(z)=>z,actions={},mode,editor=null,canPublish=false,busy=false,dirty,theme:themeProp,setTheme:setThemeProp,
 integrated=true,autoContext=true}){
 const own=useTheme()
 const theme=themeProp??own.theme,setTheme=setThemeProp??own.setTheme
 const [baseId,setBaseId]=useState(()=>{const v=readKey(TAB_KEY,'home');return TABS.some(x=>x.id===v)?v:'home'})
 const [ctxId,setCtxId]=useState(null)
 const [collapsed,setCollapsed]=useState(()=>window.innerHeight<=600||readKey(COLLAPSE_KEY,'0')==='1')
 useEffect(()=>{
  let small=window.innerHeight<=600
  const resize=()=>{
   if(small===(window.innerHeight<=600))return
   small=!small
   setPeek(false)
   setCollapsed(small||readKey(COLLAPSE_KEY,'0')==='1')
  }
  window.addEventListener('resize',resize)
  return ()=>window.removeEventListener('resize',resize)
 },[])
 const [density,setDensityState]=useState(()=>normalizeDensity(readKey(DENSITY_KEY,'compact')))
 const [qat,setQatState]=useState(loadQat)
 const [layout,setLayoutState]=useState(loadLayout)
 const [layoutOpen,setLayoutOpen]=useState(false)
 const [peek,setPeek]=useState(false)
 const [count,setCount]=useState(Infinity)
 const [tight,setTight]=useState(false)
 const [dpr,setDpr]=useState(dprNow)
 const [moreOpen,setMoreOpen]=useState(false)
 const [pop,setPop]=useState(null)   // {id,left,top} for swatch, grid and prompt popovers
 const [menu,setMenu]=useState(null) // {id,left,top} command context menu
 const [qatOpen,setQatOpen]=useState(false)
 const [hover,setHover]=useState([3,3])
 const tabsRef=useRef(null),panelRef=useRef(null),rootRef=useRef(null),groupRefs=useRef({}),widths=useRef({}),saved=useRef(null),tightRef=useRef(false)
 tightRef.current=tight
 const qatItems=qat.map(id=>COMMANDS.get(id)).filter(Boolean)

 // The selector covers the visible tab plus the quick access toolbar; the tab depends on the context it reports.
 const [probe,setProbe]=useState(null)
 const ctxTabs=contextTabsFor(probe)
 const allTabs=ctxTabs.length?[...TABS,...ctxTabs]:TABS
 const tab=(ctxId&&ctxTabs.find(x=>x.id===ctxId))||TABS.find(x=>x.id===baseId)||TABS[1]
 const baseGroups=useMemo(()=>tab.groups.filter(g=>integrated||!g.integrated),[tab,integrated])
 const tabLayout=layout[tab.id]
 const groups=useMemo(()=>applyRibbonLayout(baseGroups,tabLayout||{}),[baseGroups,tabLayout])
 const setLayout=next=>{
  widths.current={}
  setCount(Infinity)
  setTight(false)
  setLayoutState(next)
  writeKey(RIBBON_LAYOUT_KEY,JSON.stringify(next))
 }
 const changeLayout=(group,update)=>{
  const next=update(commandLayout(group,tabLayout?.[group.id]))
  setLayout({...layout,[tab.id]:{...tabLayout,[group.id]:next}})
 }
 const watched=useMemo(()=>[...groups.flatMap(g=>g.items),...qatItems],[groups,qat.join()]) // eslint-disable-line react-hooks/exhaustive-deps
 const edState=useEditorState({editor,selector:({editor:e})=>editorSnapshot(e,mode,watched),equalityFn:same})
 const snap=edState?.snap||null
 const ctxKey=contextTabsFor(snap).map(x=>x.id).join(',')
 const prevCtx=useRef('')
 useEffect(()=>{
  setProbe(snap?{image:snap.image,table:snap.table}:null)
  const before=new Set(prevCtx.current?prevCtx.current.split(','):[]);prevCtx.current=ctxKey
  const fresh=ctxKey?ctxKey.split(',').find(id=>!before.has(id)):null
  if(fresh&&autoContext){setCtxId(fresh);setCount(Infinity);setTight(false);setPop(null)}
 },[ctxKey]) // eslint-disable-line react-hooks/exhaustive-deps

 useLayoutEffect(()=>{
  const nav=tabsRef.current
  const reveal=()=>nav?.querySelector('[aria-selected=true]')?.scrollIntoView?.({block:'nearest',inline:'nearest'})
  reveal()
  if(!nav||typeof ResizeObserver==='undefined')return
  const observer=new ResizeObserver(reveal)
  observer.observe(nav)
  return ()=>observer.disconnect()
 },[tab.id,allTabs.length])
 const toggleCollapse=useCallback(()=>setCollapsed(c=>{writeKey(COLLAPSE_KEY,c?'0':'1');return !c}),[])
 const setDensity=d=>{const n=normalizeDensity(d);writeKey(DENSITY_KEY,n);setDensityState(n);setCount(Infinity);setTight(false)}
 const setQat=list=>setQatState(saveQat(list))
 useEffect(()=>{
  const onKey=e=>{if(e.key==='F1'&&(e.ctrlKey||e.metaKey)&&!e.altKey){e.preventDefault();setPeek(false);toggleCollapse()}}
  win()?.addEventListener?.('keydown',onKey);return ()=>win()?.removeEventListener?.('keydown',onKey)
 },[toggleCollapse])
 // Announce the integrated ribbon so EditorToolbar can drop its duplicate controls.
 useEffect(()=>{
  const el=globalThis.document?.documentElement
  if(!integrated||!el)return
  presence++;el.dataset[RIBBON_PRESENCE_ATTR]='integrated';announce()
  return ()=>{presence=Math.max(0,presence-1);if(!presence)delete el.dataset[RIBBON_PRESENCE_ATTR];announce()}
 },[integrated])
 // Close transient UI on outside clicks: peek and More outside the ribbon, popovers and menus anywhere else.
 const transient=peek||moreOpen||!!pop||!!menu||qatOpen
 useEffect(()=>{
  if(!transient)return
  const down=e=>{
   if(!rootRef.current?.contains(e.target)){setPeek(false);setMoreOpen(false)}
   if(!e.target?.closest?.('[data-rb-keep]')){setPop(null);setMenu(null);setQatOpen(false);setLayoutOpen(false)}
  }
  document.addEventListener('mousedown',down);return ()=>document.removeEventListener('mousedown',down)
 },[transient])
 // DPI changes (moving between monitors, display scaling, browser zoom) invalidate measured widths.
 useEffect(()=>{
  let q=null,current=dprNow()
  const on=()=>{
   const d=dprNow();if(d===current)return
   current=d;setDpr(d);setCount(Infinity);setTight(false);watch()
  }
  const watch=()=>{q?.removeEventListener?.('change',on);q=safe(()=>win()?.matchMedia?.(`(resolution: ${current}dppx)`))||null;q?.addEventListener?.('change',on)}
  watch();return ()=>q?.removeEventListener?.('change',on)
 },[])

 const selectTab=id=>{
  if(CONTEXT_TAB_IDS.has(id))setCtxId(id)
  else{setCtxId(null);setBaseId(id);writeKey(TAB_KEY,id)}
  setCount(Infinity);setTight(false);setMoreOpen(false);setPop(null);if(collapsed)setPeek(true)
 }
 const open=!collapsed||peek

 // Overflow: measure groups while all are rendered (full, then icon-only), keep widths for later resizes.
 const measure=useCallback(()=>{
  const panel=panelRef.current;if(!panel)return
  const key=[tab.id,density,integrated?1:0,dpr].join('|')
  const cache=widths.current[key]||(widths.current[key]={full:{},tight:{}})
  const bucket=cache[tightRef.current?'tight':'full']
  for(const g of groups){const el=groupRefs.current[g.id];if(el&&el.offsetWidth&&!el.closest('.olw-rb-overflow'))bucket[g.id]=el.offsetWidth+6}
  const plan=planRibbon(groups.map(g=>cache.full[g.id]||0),groups.map(g=>cache.tight[g.id]||0),panel.clientWidth-8)
  setTight(plan.tight);setCount(plan.count)
 },[tab.id,groups,density,integrated,dpr])
 useLayoutEffect(()=>{if(open)measure()},[open,measure,tight])
 useEffect(()=>{
  const panel=panelRef.current;if(!panel||typeof ResizeObserver==='undefined')return
  const ro=new ResizeObserver(()=>measure());ro.observe(panel);return ()=>ro.disconnect()
 },[open,measure])

 const after=()=>{setMoreOpen(false);setPop(null);setMenu(null);if(collapsed)setPeek(false)}
 const usable=()=>formattingEnabled(editor,mode)&&!editor.view?.composing
 const run=item=>{
  if((item.id==='undo'||item.id==='redo')&&actions.editingStatus)actions[item.id]?.()
  else if(item.kind==='editor'){if(usable())item.exec?safe(()=>item.exec(editor)):chainOf(editor,item.fn,false)}
  else if(item.kind==='theme')setTheme(item.value)
  else{const fn=actions[item.action];if(typeof fn==='function')item.payload?fn(safe(()=>item.payload(editor))||undefined):fn()}
  after()
 }
 const stateOf=item=>{
  if(actions.editingStatus&&(item.id==='undo'||item.id==='redo'))return {disabled:mode===2||!actions.editingStatus[item.id==='undo'?'canUndo':'canRedo'],on:false}
  if(actions.editingStatus&&item.id==='formatPainter')return {disabled:!actions.formatPainter,on:actions.editingStatus.painter!=='off'}
  if(item.kind==='editor')return edState?.items?.[item.id]||(edState?itemState(item,{editor,mode}):{disabled:true,on:false})
  return itemState(item,{editor,mode,actions,canPublish,busy,dirty,theme,snap})
 }
 const openPop=(id,el)=>{
  if(editor&&!editor.isDestroyed)saved.current=remember(editor)
  const r=el.getBoundingClientRect(),w=win()?.innerWidth||0
  setHover([3,3])
  setPop(p=>p?.id===id?null:{id,left:Math.max(4,w?Math.min(r.left,w-280):r.left),top:r.bottom+4})
 }
 const closePop=refocus=>{setPop(null);if(refocus&&usable())restore(editor,saved.current).run()}

 const onTabKey=e=>{
  const i=allTabs.findIndex(x=>x.id===tab.id);let n=-1
  if(e.key==='ArrowRight')n=(i+1)%allTabs.length
  else if(e.key==='ArrowLeft')n=(i-1+allTabs.length)%allTabs.length
  else if(e.key==='Home')n=0
  else if(e.key==='End')n=allTabs.length-1
  else if(e.key==='ArrowDown'||e.key==='Enter'||e.key===' '){
   e.preventDefault();if(collapsed)setPeek(true)
   requestAnimationFrame?.(()=>focusables(panelRef.current)[0]?.focus());return
  }
  if(n<0)return
  e.preventDefault();selectTab(allTabs[n].id);tabsRef.current?.querySelectorAll('[role=tab]')[n]?.focus()
 }
 const onPanelKey=e=>{
  if(e.key==='Escape'){
   e.preventDefault()
   if(pop){closePop(true);return}
   setMoreOpen(false);setPeek(false);tabsRef.current?.querySelector('[aria-selected=true]')?.focus();return
  }
  if(e.target.closest?.('.olw-rb-pop')||/^(SELECT|INPUT)$/.test(e.target.tagName))return
  rove(e,panelRef.current)
 }
 const onMenu=(e,item)=>{
  if(!QAT_SET.has(item.id))return
  e.preventDefault()
  const r=e.currentTarget.getBoundingClientRect()
  setMenu({id:item.id,left:e.clientX||r.left,top:e.clientY||r.bottom,from:e.currentTarget})
 }

 const text=item=>t(...item.label)
 const title=item=>item.hint?`${text(item)} (${item.hint})`:text(item)
 const button=(item,key,cls,extra={})=>{
  const s=stateOf(item),Icon=item.icon,label=text(item)
  const pressed=item.kind==='editor'&&item.active||item.kind==='theme'
  return <button key={key} type="button" name={'ribbon-'+item.id} data-ribbon={item.id}
   className={cls+(item.large?' olw-rb-large':'')+(item.iconOnly?' olw-rb-icon':'')+(s.on?' olw-rb-on':'')}
   disabled={s.disabled} aria-pressed={pressed?s.on:undefined} title={title(item)} aria-label={item.iconOnly?title(item):undefined}
   onMouseDown={item.kind==='editor'||item.id==='formatPainter'?keep:undefined} onDoubleClick={item.id==='formatPainter'?()=>actions.formatPainter?.(true):undefined} onContextMenu={e=>onMenu(e,item)}
   onClick={e=>{if(item.id!=='formatPainter'||e.detail<2)run(item)}} {...extra}>
   <Icon aria-hidden="true"/><span>{label}</span>
   {item.action==='save'&&dirty?<i className="olw-rb-dot" aria-label={t('未儲存','Unsaved')}/>:null}
  </button>
 }
 const renderSelect=(item,key)=>{
  const s=stateOf(item),v=snap?String(item.value(snap)??''):'',opts=item.options(t)
  if(!opts.some(o=>o[0]===v))opts.push([v,v||'—',true])
  return <select key={key} name={'ribbon-'+item.id} data-ribbon={item.id} className={'olw-rb-select olw-rb-w-'+item.id}
   title={text(item)} aria-label={text(item)} disabled={s.disabled} value={v}
   onFocus={()=>{if(editor&&!editor.isDestroyed)saved.current=remember(editor)}}
   onChange={e=>{if(usable())safe(()=>item.apply(editor,e.target.value,saved.current));saved.current=null;after()}}>
   {opts.map(([value,label,off])=><option key={value+'|'+label} value={value} disabled={!!off}>{label}</option>)}
  </select>
 }
 const popover=(item,children)=>pop?.id===item.id?<div className="olw-rb-pop" role="dialog" aria-label={text(item)} data-rb-keep=""
  style={{left:pop.left,top:pop.top}} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closePop(true)}}}>{children}</div>:null
 const trigger=(item,key,body)=>{
  const s=stateOf(item),Icon=item.icon
  return <span key={key} className="olw-rb-anchor" data-rb-keep="">
   <button type="button" name={'ribbon-'+item.id} data-ribbon={item.id} title={title(item)} aria-label={item.large?undefined:title(item)}
    aria-haspopup="dialog" aria-expanded={pop?.id===item.id} disabled={s.disabled}
    className={'olw-rb-item'+(item.large?' olw-rb-large':' olw-rb-icon')+(pop?.id===item.id?' olw-rb-on':'')}
    onMouseDown={keep} onClick={e=>openPop(item.id,e.currentTarget)}>
    <Icon aria-hidden="true"/><span>{text(item)}</span>
    {item.kind==='swatch'?<i className="olw-rb-swbar" style={{background:(snap&&item.current(snap))||'transparent'}}/>:null}
   </button>
   {popover(item,body)}
  </span>
 }
 const renderSwatch=(item,key)=>trigger(item,key,<>
  <div className="olw-rb-swatches">{item.palette.map(c=><button type="button" key={c} style={{background:c}} title={c} aria-label={c} onMouseDown={keep}
   onClick={()=>{if(usable())item.set(restore(editor,saved.current),c).run();closePop()}}/>)}</div>
  <div className="olw-rb-poprow"><label>{t(...L('custom'))}<input type="color" defaultValue={(snap&&item.current(snap))||item.start}
   onChange={e=>{if(usable()){item.set(restore(editor,saved.current),e.target.value).run();saved.current=remember(editor)}}}/></label>
   <button type="button" onMouseDown={keep} onClick={()=>{if(usable())item.unset(restore(editor,saved.current)).run();closePop()}}><X aria-hidden="true"/>{t(...L('noColor'))}</button></div>
 </>)
 const renderGrid=(item,key)=>trigger(item,key,<>
  <div className="olw-rb-grid" onMouseLeave={()=>setHover([3,3])}>{Array.from({length:36},(_,i)=>{const r=Math.floor(i/6)+1,c=i%6+1
   return <button type="button" key={i} aria-label={`${r} × ${c}`} className={r<=hover[0]&&c<=hover[1]?'on':''} data-cell={`${r}x${c}`}
    onMouseEnter={()=>setHover([r,c])} onFocus={()=>setHover([r,c])} onMouseDown={keep}
    onClick={()=>{if(usable())restore(editor,saved.current).insertTable({rows:r,cols:c,withHeaderRow:true}).run();closePop();after()}}/>})}</div>
  <p className="olw-rb-gridsize">{t('表格','Table')} {hover[0]} × {hover[1]}</p>
 </>)
 const renderPrompt=(item,key)=>trigger(item,key,<form className="olw-rb-form" onSubmit={e=>{
   e.preventDefault();const v=e.currentTarget.elements.namedItem('value')?.value;if(usable())safe(()=>item.apply(editor,String(v??'').trim(),saved.current));closePop();after()}}>
  <label>{text(item)}<input name="value" autoFocus defaultValue={snap?item.value(snap):''}/></label>
  <div className="olw-rb-poprow"><button type="button" onClick={()=>closePop(true)}>{t(...L('cancel'))}</button>
   <button type="submit" className="olw-rb-primary">{t(...L('apply'))}</button></div>
 </form>)
 const renderItem=(item,g)=>{
  const key=g.id+':'+item.id
  if(item.kind==='select')return renderSelect(item,key)
  if(item.kind==='swatch')return renderSwatch(item,key)
  if(item.kind==='grid')return renderGrid(item,key)
  if(item.kind==='prompt')return renderPrompt(item,key)
  return button(item,key,'olw-rb-item')
 }
 const rowsOf=g=>density==='compact'&&g.rows.length>2?[g.rows[0],g.rows.slice(1).flat()]:g.rows
 const renderGroup=g=><div key={g.id} role="group" aria-label={t(...g.label)} data-group={g.id}
  className={'olw-rb-group'+(g.rows?' olw-rb-rowgroup':'')} ref={el=>{groupRefs.current[g.id]=el}}>
  {g.rows?<div className="olw-rb-rows">{rowsOf(g).map((r,i)=><div key={i} className="olw-rb-row">{r.map(item=>renderItem(item,g))}</div>)}</div>
   :<div className="olw-rb-items">{g.items.map(i=>renderItem(i,g))}</div>}
  <div className="olw-rb-glabel" aria-hidden="true">{t(...g.label)}</div>
 </div>

 const shown=Math.min(count,groups.length),hidden=groups.slice(shown)
 const ThemeIcon=theme==='dark'?Moon:theme==='light'?Sun:Monitor
 const quick=[['left',PanelLeft,'左側欄','Left panel'],['right',PanelRight,'右側欄','Right panel'],['focus',Focus,'專注模式','Focus mode']]
 const menuItem=menu&&COMMANDS.get(menu.id)
 const inQat=menu&&qat.includes(menu.id)
 const addable=QAT_CANDIDATES.filter(id=>!qat.includes(id))

 return <div ref={rootRef} data-density={density} data-dpr={dpr}
  className={'olw-ribbon olw-rb-'+density+(collapsed?' olw-rb-collapsed':'')+(peek?' olw-rb-peek':'')+(tight?' olw-rb-tight':'')+(integrated?' olw-rb-integrated':'')}
  data-busy={busy?'1':undefined}>
  <div className="olw-rb-bar">
   <div className="olw-rb-qat" role="toolbar" aria-label={t('快速存取工具列','Quick access toolbar')}>
    {qatItems.map(item=>button(item,'qat:'+item.id,'olw-rb-qatbtn',{name:'ribbon-qat-'+item.id,'aria-label':title(item),'data-ribbon':undefined,'data-qat':item.id}))}
    <span className="olw-rb-anchor" data-rb-keep="" onKeyDown={e=>{if(e.key==='Escape'&&qatOpen){e.preventDefault();e.stopPropagation();setQatOpen(false);e.currentTarget.querySelector('button')?.focus()}}}>
     <button type="button" name="ribbon-qat-customize" aria-haspopup="dialog" aria-expanded={qatOpen}
      title={t('自訂快速存取工具列','Customize quick access toolbar')} aria-label={t('自訂快速存取工具列','Customize quick access toolbar')}
      onClick={()=>{setMenu(null);setLayoutOpen(false);setQatOpen(o=>!o)}}><ChevronDown aria-hidden="true"/></button>
     {qatOpen?<div className="olw-rb-qatpanel" role="dialog" aria-label={t('自訂快速存取工具列','Customize quick access toolbar')}>
      <h4>{t('快速存取工具列','Quick access toolbar')}</h4>
      <ol>{qatItems.map((item,i)=><li key={item.id} data-qat-entry={item.id}><span>{text(item)}</span>
       <button type="button" aria-label={t('上移','Move up')+' · '+text(item)} disabled={i===0} onClick={()=>setQat(moveQat(qat,item.id,-1))}><ChevronUp aria-hidden="true"/></button>
       <button type="button" aria-label={t('下移','Move down')+' · '+text(item)} disabled={i===qatItems.length-1} onClick={()=>setQat(moveQat(qat,item.id,1))}><ChevronDown aria-hidden="true"/></button>
       <button type="button" aria-label={t('移除','Remove')+' · '+text(item)} onClick={()=>setQat(toggleQat(qat,item.id))}><X aria-hidden="true"/></button></li>)}
      </ol>
      {!qatItems.length?<p className="olw-rb-hint">{t('尚未加入任何命令。','No commands yet.')}</p>:null}
      <form className="olw-rb-qatadd" onSubmit={e=>{e.preventDefault();const id=e.currentTarget.elements.namedItem('command')?.value;if(id)setQat(toggleQat(qat,String(id)))}}>
       <select name="command" aria-label={t('要加入的命令','Command to add')} disabled={!addable.length||qat.length>=QAT_LIMIT}>
        {addable.map(id=><option key={id} value={id}>{text(COMMANDS.get(id))}</option>)}</select>
       <button type="submit" name="ribbon-qat-add" disabled={!addable.length||qat.length>=QAT_LIMIT}><Plus aria-hidden="true"/>{t('加入','Add')}</button>
      </form>
      <p className="olw-rb-hint">{t('也可以在任何按鈕上按右鍵加入或移除。','Right-click any command to add or remove it.')}</p>
      <div className="olw-rb-poprow"><button type="button" name="ribbon-qat-reset" onClick={()=>setQat(DEFAULT_QAT)}><RotateCcw aria-hidden="true"/>{t('恢復預設','Reset to default')}</button></div>
     </div>:null}
    </span>
   </div>
   <div ref={tabsRef} role="tablist" aria-label={t('功能區','Ribbon')} className="olw-rb-tabs">
    {allTabs.map(x=>{const sel=x.id===tab.id,ctx=CONTEXT_TAB_IDS.has(x.id)
     return <button key={x.id} type="button" role="tab" id={'olw-rb-tab-'+x.id} aria-selected={sel} aria-controls="olw-rb-panel"
      aria-expanded={collapsed?(sel&&peek):undefined} tabIndex={sel?0:-1} data-context={ctx?x.context:undefined}
      title={ctx?t(...x.set)+' · '+t(...x.label):undefined}
      className={'olw-rb-tab'+(x.id==='file'?' olw-rb-file':'')+(ctx?' olw-rb-ctxtab olw-rb-ctx-'+x.context:'')}
      onClick={()=>sel&&collapsed?setPeek(p=>!p):selectTab(x.id)} onDoubleClick={()=>{setPeek(false);toggleCollapse()}} onKeyDown={onTabKey}>{t(...x.label)}</button>})}
   </div>
   <div className="olw-rb-quick">
    {dirty?<span className="olw-rb-status">{t('未儲存','Unsaved')}</span>:null}
    {busy?<span className="olw-rb-status" role="status">{t('處理中…','Working…')}</span>:null}
    <span className="olw-version" title={t('程式版本','App version')}>{appVersion.replace('-alpha.',' α').replace('-beta.',' β')}</span>
    {quick.map(([k,Icon,z,e])=><button key={k} type="button" name={'ribbon-quick-'+k} title={t(z,e)} aria-label={t(z,e)}
     disabled={typeof actions[k]!=='function'} onClick={()=>actions[k]?.()}><Icon aria-hidden="true"/></button>)}
    <span className="olw-rb-anchor" data-rb-keep="" onKeyDown={e=>{if(e.key==='Escape'&&layoutOpen){e.preventDefault();e.stopPropagation();setLayoutOpen(false);e.currentTarget.querySelector('button')?.focus()}}}>
     <button type="button" name="ribbon-customize" aria-haspopup="dialog" aria-expanded={layoutOpen}
      title={t('自訂功能區','Customize ribbon')} aria-label={t('自訂功能區','Customize ribbon')}
      onClick={()=>{setQatOpen(false);setLayoutOpen(open=>!open)}}><Settings aria-hidden="true"/></button>
     {layoutOpen&&<div className="olw-rb-qatpanel olw-rb-layout" role="dialog" aria-label={t('自訂功能區','Customize ribbon')}>
      <h4>{t(...tab.label)}</h4>
      {baseGroups.map(group=>{
       const {order,hidden}=commandLayout(group,tabLayout?.[group.id])
       return <details key={group.id}><summary>{t(...group.label)}</summary><ol>
        {order.map((id,i)=>{
         const name=text(group.items.find(item=>item.id===id))
         const move=delta=>changeLayout(group,current=>({...current,order:moveQat(current.order,id,delta)}))
         return <li key={id}><label><input type="checkbox" checked={!hidden.includes(id)}
          onChange={e=>{const checked=e.target.checked;changeLayout(group,current=>({...current,
           hidden:checked?current.hidden.filter(value=>value!==id):[...current.hidden,id]}))}}/>{name}</label>
          <button type="button" disabled={i===0} aria-label={t('上移','Move up')+' '+name} onClick={()=>move(-1)}><ChevronUp aria-hidden="true"/></button>
          <button type="button" disabled={i===order.length-1} aria-label={t('下移','Move down')+' '+name} onClick={()=>move(1)}><ChevronDown aria-hidden="true"/></button></li>
        })}
       </ol></details>
      })}
      <div className="olw-rb-poprow"><button type="button" disabled={!tabLayout} onClick={()=>{
       const next={...layout};delete next[tab.id];setLayout(next)
      }}>{t('重設此索引標籤','Reset this tab')}</button></div>
     </div>}
    </span>
    <button type="button" name="ribbon-density" aria-pressed={density==='compact'}
     title={density==='compact'?t('標準功能區','Standard ribbon'):t('精簡功能區','Compact ribbon')} aria-label={t('精簡功能區','Compact ribbon')}
     onClick={()=>setDensity(density==='compact'?'standard':'compact')}>{density==='compact'?<Maximize2 aria-hidden="true"/>:<Minimize2 aria-hidden="true"/>}</button>
    <button type="button" name="ribbon-theme" title={t('佈景主題：','Theme: ')+t(...{system:['跟隨系統','System'],light:['淺色','Light'],dark:['深色','Dark']}[theme])}
     aria-label={t('切換佈景主題','Switch theme')} onClick={()=>setTheme(nextTheme(theme))}><ThemeIcon aria-hidden="true"/></button>
    <button type="button" name="ribbon-collapse" aria-expanded={!collapsed} title={(collapsed?t('展開功能區','Expand ribbon'):t('摺疊功能區','Collapse ribbon'))+' (Ctrl+F1)'}
     aria-label={collapsed?t('展開功能區','Expand ribbon'):t('摺疊功能區','Collapse ribbon')} onClick={()=>{setPeek(false);toggleCollapse()}}>
     {collapsed?<ChevronDown aria-hidden="true"/>:<ChevronUp aria-hidden="true"/>}</button>
   </div>
  </div>
  {open?<div ref={panelRef} id="olw-rb-panel" role="tabpanel" aria-labelledby={'olw-rb-tab-'+tab.id} data-tab={tab.id}
   className={'olw-rb-panel'+(CONTEXT_TAB_IDS.has(tab.id)?' olw-rb-ctxpanel olw-rb-ctx-'+tab.context:'')} onKeyDown={onPanelKey}>
   <div className="olw-rb-groups">{groups.slice(0,shown).map(renderGroup)}</div>
   {hidden.length?<div className="olw-rb-more" data-rb-keep="">
    <button type="button" name="ribbon-more" aria-haspopup="true" aria-expanded={moreOpen} title={t('更多','More')} aria-label={t('更多','More')}
     onClick={()=>setMoreOpen(o=>!o)}><Ellipsis aria-hidden="true"/></button>
    {moreOpen?<div className="olw-rb-overflow" role="group" aria-label={t('更多指令','More commands')}>{hidden.map(renderGroup)}</div>:null}
   </div>:null}
  </div>:null}
  {menuItem?<div className="olw-rb-menu" role="menu" aria-label={text(menuItem)} data-rb-keep="" ref={node=>{if(node){const rect=node.getBoundingClientRect();node.style.left=Math.max(4,Math.min(menu.left,window.innerWidth-rect.width-6))+'px';node.style.top=Math.max(4,Math.min(menu.top,window.innerHeight-rect.height-6))+'px'}}} style={{left:menu.left,top:menu.top,maxHeight:'calc(100vh - 10px)',overflowY:'auto'}}
   onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setMenu(null);menu.from?.focus()}}}>
   <button type="button" role="menuitem" name="ribbon-qat-toggle" autoFocus disabled={!inQat&&qat.length>=QAT_LIMIT}
    onClick={()=>{setQat(toggleQat(qat,menu.id));setMenu(null)}}>
    {inQat?t('從快速存取工具列移除','Remove from quick access toolbar'):t('加入快速存取工具列','Add to quick access toolbar')}</button>
   <button type="button" role="menuitem" name="ribbon-qat-open" onClick={()=>{setMenu(null);setQatOpen(true)}}>{t('自訂快速存取工具列…','Customize quick access toolbar…')}</button>
  </div>:null}
 </div>
}

export default Ribbon
