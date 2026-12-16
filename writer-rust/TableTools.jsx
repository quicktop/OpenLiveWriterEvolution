import React,{useEffect,useState} from 'react'
import {useEditorState} from '@tiptap/react'
import {tableInfo,setCellBackground,setCellColor,setHeaderBackground,setStripes,setBorders,setVerticalAlign,setCellAlign,setPadding,setCellPadding,
 setTableWidth,setTableWidthPx,setColumnWidth,setRowHeight,distributeColumns,moveColumn,applyTablePreset,
 loadTableStyles,saveTableStyle,deleteTableStyle,applyCustomTableStyle,
 TABLE_PRESETS,TABLE_PROPERTIES_EVENT,ROW_MIN,ROW_MAX,TABLE_MIN,TABLE_MAX} from './article-tools.js'
import {insertTableEdge} from './table-edges.js'
import {tableAdvancedInfo,setCellPosition,setTableDirection,setCellBorders,distributeRows,setTableAlign,setTableWidthPercent,
 setTableId,setTableClass,setTableCss,sanitizeTableCss,editTableHtml,CELL_H,CELL_V,BORDER_STYLES,PERCENT_MIN,PERCENT_MAX} from './table-advanced.js'
import './TableTools.css'

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const keep=e=>e.preventDefault() // buttons must not take focus (and the selection) from the editor
const hex=v=>/^#[0-9a-f]{6}$/i.test(v||'')?v:''
export const TABLE_SECTIONS=['style','cells','borders','table','column','advanced']

// Number box that commits on Enter or blur; empty means automatic.
function NumberField({name,value,min,max,step=1,label,placeholder,onCommit}){
 const [draft,setDraft]=useState(null)
 const commit=()=>{if(draft!==null){onCommit(draft);setDraft(null)}}
 return <input type="number" name={name} aria-label={label} min={min} max={max} step={step} placeholder={placeholder}
  value={draft!==null?draft:value?String(value):''} onChange={e=>setDraft(e.target.value)} onBlur={commit}
  onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commit()}else if(e.key==='Escape'){setDraft(null)}}}/>
}
// Text box that commits on Enter or blur; shows a message when the command refuses the value.
function TextField({name,value,label,placeholder,onCommit,invalid}){
 const [draft,setDraft]=useState(null)
 const [bad,setBad]=useState(false)
 const commit=()=>{if(draft===null)return;const ok=onCommit(draft.trim())!==false||draft.trim()===String(value||'');setBad(!ok);if(ok)setDraft(null)}
 return <span className="tt-text">
  <input type="text" name={name} aria-label={label} placeholder={placeholder} spellCheck={false} aria-invalid={bad||undefined}
   value={draft!==null?draft:value||''} onChange={e=>{setDraft(e.target.value);setBad(false)}} onBlur={commit}
   onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commit()}else if(e.key==='Escape'){setDraft(null);setBad(false)}}}/>
  {bad&&<span role="status" className="tt-hint tt-error">{invalid}</span>}
 </span>
}
const Field=({label,title,children,unit})=><label className="tt-field" title={title||label}>
 <span className="tt-label">{label}</span><span className="tt-control">{children}{unit&&<span className="tt-unit">{unit}</span>}</span>
</label>

function SavedStyles({t,editor}){
 const [styles,setStyles]=useState(()=>loadTableStyles())
 const [selected,select]=useState('')
 const [name,setName]=useState('')
 const [message,setMessage]=useState('')
 const save=()=>{
  const next=saveTableStyle(editor,name)
  if(!next){setMessage(t('無法儲存樣式','Could not save style'));return}
  setStyles(next)
  select(name.trim())
  setName('')
  setMessage(t('已儲存樣式','Style saved'))
 }
 const remove=()=>{
  const next=deleteTableStyle(selected)
  if(!next){setMessage(t('無法刪除樣式','Could not delete style'));return}
  setStyles(next)
  select('')
  setMessage('')
 }
 return <details className="tt-saved">
  <summary>{t('自訂表格樣式','Custom table styles')}</summary>
  {styles.length>0&&<div className="tt-saved-controls">
   <select name="saved-table-style" aria-label={t('已儲存的樣式','Saved styles')} value={selected} onChange={e=>select(e.target.value)}>
    <option value="">{t('選擇樣式','Choose a style')}</option>
    {styles.map(style=><option key={style.name} value={style.name}>{style.name}</option>)}
   </select>
   <div className="tt-row">
    <button type="button" disabled={!selected} onMouseDown={keep} onClick={()=>applyCustomTableStyle(editor,selected)}>{t('套用','Apply')}</button>
    <button type="button" disabled={!selected} onMouseDown={keep} onClick={remove}>{t('刪除','Delete')}</button>
   </div>
  </div>}
  <form className="tt-saved-controls" onSubmit={e=>{e.preventDefault();save()}}>
   <input name="table-style-name" aria-label={t('樣式名稱','Style name')} placeholder={t('樣式名稱','Style name')}
    maxLength={60} value={name} onChange={e=>{setName(e.target.value);setMessage('')}}/>
   <button type="submit" disabled={!name.trim()}>{styles.some(style=>style.name===name.trim())
    ?t('更新同名樣式','Update named style'):t('儲存目前樣式','Save current style')}</button>
  </form>
  {message&&<span role="status" className="tt-hint">{message}</span>}
 </details>
}

// Nine-point cell alignment: one button per horizontal × vertical combination.
const H_LABEL={left:['靠左','left'],center:['置中','center'],right:['靠右','right']}
const V_LABEL={top:['靠上','Top'],middle:['置中','Middle'],bottom:['靠下','Bottom']}
function NinePoint({t,editor,adv}){
 return <div className="tt-nine" role="group" aria-label={t('儲存格對齊（九宮格）','Cell alignment (nine-point)')}>
  {CELL_V.map(v=>CELL_H.map(h=>{
   const label=t(`垂直${V_LABEL[v][0]}・水平${H_LABEL[h][0]}`,`${V_LABEL[v][1]} ${H_LABEL[h][1]}`)
   const on=(adv.h||'left')===h&&(adv.v||'middle')===v&&!!(adv.h||adv.v)
   return <button key={v+h} type="button" name={`pos-${v}-${h}`} title={label} aria-label={label} aria-pressed={on}
    onMouseDown={keep} onClick={()=>setCellPosition(editor,{h,v})}><span className={`tt-dot tt-dot-${v}-${h}`} aria-hidden="true"/></button>
  }))}
 </div>
}

const SIDE_LABELS=[
 ['all','全部','All'],['outside','外框','Outside'],['inside','內框','Inside'],['none','清除','None'],
 ['top','上框','Top'],['bottom','下框','Bottom'],['left','左框','Left'],['right','右框','Right'],
 ['horizontal','內部橫線','Inner horizontal'],['vertical','內部直線','Inner vertical']
]
function SideBorders({t,editor,border,setBorder,adv}){
 const current=Object.entries(adv.borders).filter(([,v])=>v)
 return <div className="tt-group" role="group" aria-label={t('個別框線','Individual borders')}>
  <span className="tt-subhead">{t('個別框線（選取的儲存格）','Individual borders (selected cells)')}</span>
  <Field label={t('線條樣式','Line style')}>
   <select name="border-style" value={border.style} onChange={e=>setBorder({...border,style:e.target.value})}>
    {BORDER_STYLES.map(s=><option key={s} value={s}>{t({solid:'實線',dashed:'虛線',dotted:'點線',double:'雙線',groove:'凹槽',ridge:'凸脊',inset:'內嵌',outset:'外凸'}[s],s[0].toUpperCase()+s.slice(1))}</option>)}
   </select>
  </Field>
  <div className="tt-sides">
   {SIDE_LABELS.map(([id,zh,en])=><button key={id} type="button" name={'side-'+id} title={t(zh,en)}
     onMouseDown={keep} onClick={()=>setCellBorders(editor,{side:id,...border})}>{t(zh,en)}</button>)}
  </div>
  <span className="tt-hint">{current.length
   ?t('目前儲存格：','Current cell: ')+current.map(([s,v])=>`${t({top:'上',right:'右',bottom:'下',left:'左'}[s],s)} ${v}`).join('；')
   :t('目前儲存格沒有框線。','The current cell has no borders.')}</span>
 </div>
}

function AdvancedSection({t,editor,adv,hidden}){
 const [css,setCss]=useState(null)
 const [scope,setScope]=useState('table')
 const [message,setMessage]=useState('')
 const shown=css!==null?css:scope==='table'?(adv.css||'').replace(/; /g,';\n'):''
 const apply=()=>{
  const {rejected}=sanitizeTableCss(shown,{scope})
  if(rejected.length){setMessage(t('已拒絕不安全或不支援的屬性：','Unsafe or unsupported properties refused: ')+rejected.join(', '));return}
  if(setTableCss(editor,shown,scope)){setCss(null);setMessage(t('已套用 CSS','CSS applied'))}
  else setMessage(t('沒有變更','Nothing changed'))
 }
 return <div className="tt-options" role="group" hidden={hidden} aria-label={t('進階','Advanced')}>
  {adv.supported?<>
   <Field label="ID" title={t('表格 id 屬性','Table id attribute')}>
    <TextField name="table-id" label={t('表格 ID','Table ID')} value={adv.id} placeholder={t('無','None')}
     invalid={t('ID 無效或已被使用','Invalid or already used ID')} onCommit={v=>setTableId(editor,v)}/>
   </Field>
   <Field label="Class" title={t('表格 class 屬性（以空白分隔）','Table class names, space separated')}>
    <TextField name="table-class" label={t('表格 class','Table class')} value={adv.className} placeholder={t('無','None')}
     invalid={t('class 名稱無效','Invalid class name')} onCommit={v=>setTableClass(editor,v)}/>
   </Field>
  </>:<span className="tt-hint">{t('此編輯器未載入表格進階屬性，無法設定 ID 與 class。','Advanced table attributes are not loaded, so ID and class are unavailable.')}</span>}
  <Field label={t('CSS 套用到','CSS for')}>
   <select name="css-scope" value={scope} onChange={e=>{setScope(e.target.value);setCss(null);setMessage('')}}>
    <option value="table">{t('整個表格（取代）','Whole table (replace)')}</option>
    <option value="cells">{t('選取的儲存格（合併）','Selected cells (merge)')}</option>
   </select>
  </Field>
  <textarea name="table-css" aria-label={t('行內 CSS','Inline CSS')} rows={4} spellCheck={false}
   placeholder={scope==='table'?'border-collapse: collapse':'background-color: #f6f8fa'}
   value={shown} onChange={e=>{setCss(e.target.value);setMessage('')}}/>
  <div className="tt-row">
   <button type="button" name="apply-css" onMouseDown={keep} onClick={apply}>{t('套用 CSS','Apply CSS')}</button>
   <button type="button" name="reset-css" disabled={css===null} onMouseDown={keep} onClick={()=>{setCss(null);setMessage('')}}>{t('還原','Revert')}</button>
  </div>
  {message&&<span role="status" className="tt-hint">{message}</span>}
  <span className="tt-hint">{t('只接受版面與文字屬性；url()、expression() 與 !important 會被拒絕。','Only layout and text properties are accepted; url(), expression() and !important are refused.')}</span>
  <button type="button" name="edit-table-html" className="tt-wide" onMouseDown={keep} onClick={()=>editTableHtml(editor)}>{t('編輯表格 HTML…','Edit table HTML…')}</button>
 </div>
}

// Table properties. Built for the narrow right-hand Properties panel (the parent mounts it there);
// it renders only while the cursor is in a table. The editor context menu's "Cell properties…" and
// "Table properties…" emit TABLE_PROPERTIES_EVENT, which switches the visible section here.
// Column widths, row heights and the table width can also be dragged in the editor.
export function TableTools({t,editor,section:initial='cells'}){
 const info=useEditorState({editor,selector:({editor:e})=>e&&e.isEditable?tableInfo(e):null,equalityFn:same})
 const adv=useEditorState({editor,selector:({editor:e})=>e&&e.isEditable?tableAdvancedInfo(e):null,equalityFn:same})
 const [border,setBorder]=useState({width:1,color:'#cccccc',style:'solid'})
 const [section,select]=useState(TABLE_SECTIONS.includes(initial)?initial:'cells')
 useEffect(()=>{
  if(!editor)return
  const show=payload=>{if(TABLE_SECTIONS.includes(payload?.section))select(payload.section)}
  editor.on(TABLE_PROPERTIES_EVENT,show)
  return ()=>editor.off(TABLE_PROPERTIES_EVENT,show)
 },[editor])
 if(!editor||!info||!adv)return null
 const preset=p=>p&&setBorders(editor,{preset:p,width:border.width,color:border.color})
 const auto=t('自動','Auto')
 return <div className="tt-bar" role="toolbar" aria-orientation="vertical" aria-label={t('表格格式','Table formatting')}>
  <div className="tt-head">
   <strong>{t('表格','Table')}</strong>
   <span className="tt-position">{t(`${info.rows} 列 × ${info.cols} 欄`,`${info.rows} × ${info.cols}`)}</span>
   <span className="tt-position">{t(`第 ${info.row+1} 列，第 ${info.col+1} 欄`,`Row ${info.row+1}, column ${info.col+1}`)}</span>
  </div>
  <div className="tt-switch" role="group" aria-label={t('屬性類別','Properties')}>
   {[
    ['style',t('樣式','Style')],
    ['cells',t('儲存格','Cells')],
    ['borders',t('框線','Borders')],
    ['table',t('表格','Table')],
    ['column',t('欄寬','Columns')],
    ['advanced',t('進階','Advanced')]
   ].map(([id,label])=><button key={id} type="button" name={'tt-'+id} aria-pressed={section===id} title={label}
     onMouseDown={keep} onClick={()=>select(id)}>{label}</button>)}
  </div>

  <div className="tt-options tt-presets" role="group" hidden={section!=='style'} aria-label={t('表格樣式','Table style')}>
   {TABLE_PRESETS.map(p=><button key={p.id} type="button" name={'preset-'+p.id} className="tt-preset" title={t(p.zh,p.en)}
     onMouseDown={keep} onClick={()=>applyTablePreset(editor,p.id)}>
    <span className={'tt-swatch tt-swatch-'+p.id} aria-hidden="true"
     style={{'--tt-head':p.header||'transparent','--tt-stripe':p.stripes||'transparent','--tt-edge':p.border?.color||'#b7c4c4',
      '--tt-edge-w':(p.border?.width||1)+'px'}}/>
    <span className="tt-preset-name">{t(p.zh,p.en)}</span>
   </button>)}
   <span className="tt-hint">{t('樣式會取代框線、背景與內距，文字格式不變。','A style replaces borders, fills and padding; text formatting is kept.')}</span>
   <SavedStyles t={t} editor={editor}/>
  </div>

  <div className="tt-options" role="group" hidden={section!=='cells'} aria-label={t('儲存格','Cells')}>
   <div className="tt-insert">
    <button type="button" onMouseDown={keep} onClick={()=>insertTableEdge(editor.view,'row')}>{t('在下方插入列','Insert row below')}</button>
    <button type="button" onMouseDown={keep} onClick={()=>insertTableEdge(editor.view,'column')}>{t('在後方插入欄','Insert column after')}</button>
   </div>
   <NinePoint t={t} editor={editor} adv={adv}/>
   <Field label={t('背景','Fill')} title={t('儲存格背景','Cell background')}>
    <input type="color" name="cell-background" value={hex(info.background)||'#ffffff'} onChange={e=>setCellBackground(editor,e.target.value)}/>
    <button type="button" name="clear-background" onMouseDown={keep} onClick={()=>setCellBackground(editor,null)}>{t('清除背景','No fill')}</button>
   </Field>
   <Field label={t('文字色彩','Text')} title={t('儲存格文字色彩','Cell text color')}>
    <input type="color" name="cell-color" value={hex(info.color)||'#000000'} onChange={e=>setCellColor(editor,e.target.value)}/>
    <button type="button" name="clear-color" onMouseDown={keep} onClick={()=>setCellColor(editor,null)}>{t('預設','Default')}</button>
   </Field>
   <Field label={t('水平對齊','Horizontal')}>
    <select name="halign" value={info.align} onChange={e=>setCellAlign(editor,e.target.value)}>
     <option value="">{t('預設','Default')}</option><option value="left">{t('靠左','Left')}</option><option value="center">{t('置中','Center')}</option>
     <option value="right">{t('靠右','Right')}</option><option value="justify">{t('左右對齊','Justify')}</option></select>
   </Field>
   <Field label={t('垂直對齊','Vertical')}>
    <select name="valign" value={info.valign} onChange={e=>setVerticalAlign(editor,e.target.value)}>
     <option value="">{t('預設','Default')}</option><option value="top">{t('靠上','Top')}</option><option value="middle">{t('置中','Middle')}</option><option value="bottom">{t('靠下','Bottom')}</option></select>
   </Field>
   {adv.supported&&<Field label={t('文字方向','Direction')} title={t('選取儲存格的文字方向','Text direction of the selected cells')}>
    <select name="cell-dir" value={adv.cellDir} onChange={e=>setTableDirection(editor,e.target.value,'cells')}>
     <option value="">{t('繼承','Inherit')}</option><option value="ltr">{t('由左至右','Left to right')}</option>
     <option value="rtl">{t('由右至左','Right to left')}</option><option value="auto">{t('自動','Auto')}</option></select>
   </Field>}
   <Field label={t('內距','Padding')} title={t('選取儲存格的內距','Padding of the selected cells')}>
    <select name="cell-padding" value={info.padding.replace('px','')} onChange={e=>setCellPadding(editor,e.target.value)}>
     <option value="">{t('預設','Default')}</option>{[0,4,8,12,16,24].map(p=><option key={p} value={p}>{p}px</option>)}</select>
   </Field>
   <Field label={t('列高','Row height')} unit="px">
    <NumberField name="row-height" label={t('列高','Row height')} min={ROW_MIN} max={ROW_MAX} step={4} placeholder={auto} value={info.rowHeight}
     onCommit={v=>setRowHeight(editor,v)}/>
   </Field>
   <div className="tt-row tt-pair">
    <button type="button" name="reset-row-height" onMouseDown={keep} onClick={()=>setRowHeight(editor,'')}>{t('自動列高','Auto row height')}</button>
    <button type="button" name="distribute-rows" onMouseDown={keep} onClick={()=>distributeRows(editor)}
     title={adv.selectedRows>1?t('平均分配選取列的高度','Give the selected rows the same height'):t('平均分配所有列的高度','Give every row the same height')}>{t('平均列高','Distribute rows')}</button>
   </div>
   <span className="tt-hint">{t('拖曳列的下框線可調整列高。','Drag the bottom border of a row to change its height.')}</span>
  </div>

  <div className="tt-options" role="group" hidden={section!=='borders'} aria-label={t('框線','Borders')}>
   <Field label={t('粗細','Weight')}>
    <select name="border-width" aria-label={t('框線粗細','Border width')} value={border.width} onChange={e=>setBorder({...border,width:+e.target.value})}>{[1,2,3,4].map(w=><option key={w} value={w}>{w}px</option>)}</select>
   </Field>
   <Field label={t('顏色','Color')}>
    <input type="color" name="border-color" aria-label={t('框線色彩','Border color')} value={border.color} onChange={e=>setBorder({...border,color:e.target.value})}/>
   </Field>
   <Field label={t('套用範圍','Apply to')}>
    <select name="borders" value="" onChange={e=>preset(e.target.value)}>
     <option value="">{t('選擇…','Choose…')}</option><option value="all">{t('全部框線','All borders')}</option><option value="outer">{t('外框','Outside only')}</option>
     <option value="horizontal">{t('水平線','Horizontal lines')}</option><option value="none">{t('無框線','No borders')}</option></select>
   </Field>
   <SideBorders t={t} editor={editor} border={border} setBorder={setBorder} adv={adv}/>
  </div>

  <div className="tt-options" role="group" hidden={section!=='table'} aria-label={t('表格','Table')}>
   <Field label={t('標題列','Header')} title={t('標題列背景','Header row fill')}>
    <input type="color" name="header-background" defaultValue="#f2f4f4" onChange={e=>setHeaderBackground(editor,e.target.value)}/>
   </Field>
   <Field label={t('斑馬紋','Stripes')}>
    <select name="stripes" value="" onChange={e=>e.target.value&&setStripes(editor,e.target.value==='none'?null:e.target.value)}>
     <option value="">{t('選擇…','Choose…')}</option><option value="#f6f8fa">{t('淺灰','Light grey')}</option><option value="#eef6ff">{t('淺藍','Light blue')}</option>
     <option value="#fff8e1">{t('淺黃','Light yellow')}</option><option value="none">{t('移除','Remove')}</option></select>
   </Field>
   <Field label={t('內距','Padding')} title={t('所有儲存格的內距','Padding of every cell')}>
    <select name="padding" value={info.padding.replace('px','')} onChange={e=>setPadding(editor,e.target.value)}>
     <option value="">{t('預設','Default')}</option>{[0,4,8,12,16].map(p=><option key={p} value={p}>{p}px</option>)}</select>
   </Field>
   <Field label={t('寬度','Width')}>
    <select name="table-width" value={info.width} onChange={e=>setTableWidth(editor,e.target.value)}>
     <option value="">{auto}</option><option value="100%">100%</option></select>
   </Field>
   <Field label={t('固定寬度','Fixed width')} unit="px">
    <NumberField name="table-width-px" label={t('表格寬度（像素）','Table width in pixels')} min={TABLE_MIN} max={TABLE_MAX} step={10} placeholder={auto}
     value={info.width?'':info.tableWidth} onCommit={v=>setTableWidthPx(editor,v)}/>
   </Field>
   <Field label={t('寬度百分比','Width %')} unit="%">
    <NumberField name="table-width-percent" label={t('表格寬度（百分比）','Table width in percent')} min={PERCENT_MIN} max={PERCENT_MAX} step={5} placeholder={auto}
     value={adv.widthPercent} onCommit={v=>setTableWidthPercent(editor,v)}/>
   </Field>
   <Field label={t('表格對齊','Alignment')} title={t('表格在文章中的位置','Position of the table in the article')}>
    <select name="table-align" value={adv.align} onChange={e=>setTableAlign(editor,e.target.value)}>
     <option value="">{t('預設','Default')}</option><option value="left">{t('靠左','Left')}</option>
     <option value="center">{t('置中','Center')}</option><option value="right">{t('靠右','Right')}</option></select>
   </Field>
   {adv.supported&&<Field label={t('文字方向','Direction')} title={t('整個表格的文字方向','Text direction of the whole table')}>
    <select name="table-dir" value={adv.dir} onChange={e=>setTableDirection(editor,e.target.value,'table')}>
     <option value="">{t('繼承','Inherit')}</option><option value="ltr">{t('由左至右','Left to right')}</option>
     <option value="rtl">{t('由右至左','Right to left')}</option><option value="auto">{t('自動','Auto')}</option></select>
   </Field>}
   <span className="tt-hint">{t('拖曳表格右下角可等比例調整表格寬度。','Drag the bottom-right corner of the table to scale its width.')}</span>
  </div>

  <div className="tt-options" role="group" hidden={section!=='column'} aria-label={t('欄寬','Columns')}>
   <div className="tt-row">
    <span className="tt-position">{t(`第 ${info.col+1} 欄`,`Column ${info.col+1}`)}</span>
    <button type="button" name="move-left" disabled={info.col<=0} onMouseDown={keep} onClick={()=>moveColumn(editor,-1)} title={t('欄左移','Move column left')} aria-label={t('欄左移','Move column left')}>◀</button>
    <button type="button" name="move-right" disabled={info.col>=info.cols-1} onMouseDown={keep} onClick={()=>moveColumn(editor,1)} title={t('欄右移','Move column right')} aria-label={t('欄右移','Move column right')}>▶</button>
   </div>
   <Field label={t('欄寬','Width')} unit="px">
    <NumberField name="col-width" label={t('欄寬','Column width')} min={25} max={2000} step={10} placeholder={auto} value={info.colwidth}
     onCommit={v=>setColumnWidth(editor,v)}/>
   </Field>
   <button type="button" name="reset-width" className="tt-wide" onMouseDown={keep} onClick={()=>setColumnWidth(editor,0)}>{t('自動欄寬','Auto width')}</button>
   <button type="button" name="distribute" className="tt-wide" onMouseDown={keep} onClick={()=>distributeColumns(editor)}>{t('平均分配','Distribute evenly')}</button>
   <span className="tt-hint">{t('拖曳欄框線可調整欄寬。','Drag a column border to resize it.')}</span>
  </div>

  <AdvancedSection key={adv.pos} t={t} editor={editor} adv={adv} hidden={section!=='advanced'}/>
 </div>
}
