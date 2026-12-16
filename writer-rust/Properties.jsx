import React from 'react'
import {useEditorState} from '@tiptap/react'
import {PanelRightClose} from 'lucide-react'
import {hasLayoutBlock} from './block-properties.js'
import {BlockProperties} from './BlockProperties.jsx'
import {ResponsiveTable} from './ResponsiveTable.jsx'
import {TableTools} from './TableTools.jsx'
import {setStyle,styleValue} from './article-tools.js'
import {lineHeights,selectedImage,updateImageAt} from './toolbar.js'
import {changePictureMargin,pictureMarginLimit,pictureMarginSides,positionPicture,readPictureLayout} from './picture-layout.js'
import './Properties.css'

const alignments=[
 ['left','靠左','Left'],['center','置中','Center'],['right','靠右','Right']
]
const lineBlocks=['paragraph','heading']
const mixed='__mixed'

const marginLabels={top:['上','Top'],right:['右','Right'],bottom:['下','Bottom'],left:['左','Left']}

function paragraphState(editor){
 const {doc,selection:{from,to}}=editor.state
 const blocks=[]
 doc.nodesBetween(from,to,(node,pos)=>{
  if(lineBlocks.includes(node.type.name))blocks.push({attrs:node.attrs,pos})
 })
 return blocks
}

export function Properties({t,editor,close,editImage}){
 const state=useEditorState({editor,selector:({editor:e})=>{
  if(!e?.isEditable)return null
  const image=selectedImage(e)
  return {
   image,table:e.isActive('table'),layout:hasLayoutBlock(e),
   blocks:image?[]:paragraphState(e)
  }
 }})
 const image=state?.image
 const layout=image&&readPictureLayout(image.attrs.style,editor.view.dom.ownerDocument)
 const {align,wrap,margins}=layout??{}
 const blocks=state?.blocks??[]
 const alignment=blocks[0]?.attrs.textAlign||''
 const height=styleValue(blocks[0]?.attrs.style,'line-height')
 const alignValue=blocks.every(b=>(b.attrs.textAlign||'')===alignment)?alignment:mixed
 const heightValue=blocks.every(b=>styleValue(b.attrs.style,'line-height')===height)?height:mixed
 function setHeight(value){
  const tr=editor.state.tr
  for(const {attrs,pos} of paragraphState(editor)){
   const style=setStyle(attrs.style,{'line-height':value})
   if(style!==attrs.style&&'style' in attrs)tr.setNodeMarkup(pos,undefined,{...attrs,style})
  }
  if(tr.docChanged)editor.view.dispatch(tr)
 }
 function setImageStyle(style){
  if(editor.isDestroyed||!editor.isEditable||editor.view.composing)return
  const current=selectedImage(editor)
  if(current?.pos!==image.pos||current.attrs!==image.attrs||style===image.attrs.style)return
  updateImageAt(editor,image.pos,{style},{separate:true})
 }
 return <div className="properties-panel" role="complementary" aria-label={t('屬性','Properties')}>
  <div className="properties-heading">
   <h2>{t('屬性','Properties')}</h2>
   <button type="button" onClick={close} aria-label={t('收合屬性面板','Collapse properties panel')}
    title={t('收合屬性面板','Collapse properties panel')}><PanelRightClose aria-hidden="true"/></button>
  </div>
  <div className="properties-body">
   {state?.table&&<div className="properties-group">
    <h3>{t('表格','Table')}</h3>
    <TableTools t={t} editor={editor}/>
    <ResponsiveTable t={t} editor={editor}/>
   </div>}
   {state?.layout&&!state.table&&!image&&<BlockProperties editor={editor} t={t}/>}
   {image&&<div className="properties-group">
    <h3>{t('圖片','Picture')}</h3>
    <label>{t('圖片位置','Picture position')}
     <select value={align} onChange={e=>setImageStyle(positionPicture(image.attrs.style,layout,e.target.value,wrap))}>
      <option value="">{t('預設','Default')}</option>
      {alignments.map(([id,z,e])=><option key={id} value={id}>{t(z,e)}</option>)}
     </select>
    </label>
    <label className="properties-check">
     <input type="checkbox" checked={wrap} disabled={align==='center'}
      onChange={e=>setImageStyle(positionPicture(image.attrs.style,layout,align||'left',e.target.checked))}/>
     {t('文繞圖','Wrap text around picture')}
    </label>
    <fieldset className="properties-margins">
     <legend>{t('圖片邊界留白（像素）','Picture margins (px)')}</legend>
     {pictureMarginSides.map(side=>{
      const value=/^(?:\d+px|0)$/.test(margins[side])?String(parseInt(margins[side],10)):''
      const disabled=!wrap&&(side==='left'||side==='right')
      return <label key={side}>{t(...marginLabels[side])}
       <input type="number" key={image.pos+':'+margins[side]} min={0} max={pictureMarginLimit} step={1}
        defaultValue={value} placeholder={value?'':margins[side]} disabled={disabled}
        onBlur={e=>{
         if(e.target.value===value)return
         if(e.target.validity.valid)setImageStyle(changePictureMargin(image.attrs.style,layout,side,e.target.value))
         else e.target.value=value
        }}
        onKeyDown={e=>{
         if(e.key==='Escape')e.currentTarget.value=value
         if(e.key==='Enter'||e.key==='Escape'){e.preventDefault();e.currentTarget.blur()}
        }}/>
      </label>
     })}
     {!wrap&&<small>{t('啟用文繞圖後可調整左右留白。','Enable text wrap to adjust left and right margins.')}</small>}
    </fieldset>
    {editImage&&<button type="button" onClick={()=>editImage({...image.attrs,pos:image.pos})}>{t('編輯圖片…','Edit picture…')}</button>}
   </div>}
   {blocks.length>0&&<div className="properties-group">
    <h3>{t('段落','Paragraph')}</h3>
    <label>{t('段落對齊','Paragraph alignment')}
     <select value={alignValue} onChange={e=>e.target.value?editor.commands.setTextAlign(e.target.value):editor.commands.unsetTextAlign()}>
      {alignValue===mixed&&<option value={mixed} disabled>{t('混合','Mixed')}</option>}
      <option value="">{t('預設','Default')}</option>
      {[...alignments,['justify','左右對齊','Justify']].map(([id,z,e])=><option key={id} value={id}>{t(z,e)}</option>)}
     </select>
    </label>
    <label>{t('行高','Line height')}
     <select value={heightValue} onChange={e=>setHeight(e.target.value)}>
      {lineHeights.map(value=><option key={value} value={value}>{value||t('預設','Default')}</option>)}
      {heightValue===mixed&&<option value={mixed} disabled>{t('混合','Mixed')}</option>}
      {heightValue!==mixed&&!lineHeights.includes(heightValue)&&<option value={heightValue}>{heightValue}</option>}
     </select>
    </label>
   </div>}
   {!state?.table&&!state?.layout&&!image&&!blocks.length&&<p>{t('選取段落、圖片或表格以編輯屬性。','Select a paragraph, picture or table to edit its properties.')}</p>}
  </div>
 </div>
}
