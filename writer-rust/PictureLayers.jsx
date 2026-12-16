import React from 'react'
import {LIMITS,layerLabel,updateLayer,removeLayer,reorderLayer,layerStage,paintOrder} from './picture-tools.js'
import {scaleLayer,rotateLayer,canRotate,duplicateLayer,alignLayer,alignLayers,layerSelection,groupLayers,ALIGN_MODES} from './picture-transform.js'

/**
 * Layer list for the picture editor: select, reorder, edit and delete annotations.
 * Top of the list is the front-most layer. Props: {t,layers,selected,select(id|null),change(list)}.
 * Optional `watermark` ({mark,logo,markAt,logoAt}) lists the watermark text and logo as draggable
 * items (ids '@mark' / '@logo'); `resetWatermark(part)` puts one back on its anchor position.
 * 圖層面板：最上方為最前面的圖層；可選取、調整順序、編輯顏色／粗細／文字與刪除。
 * 浮水印文字與標誌也列在此，可選取後拖曳，或還原到原本的錨點位置。
 * The selected layer can be resized, rotated, copied and aligned; `dims` ({w,h}) is the preview
 * size used for aspect-correct alignment. Slider edits call change(list,{merge:true}) so the
 * editor may fold a drag of the slider into one undo step. 選取的圖層可縮放、旋轉、複製與對齊。
 */
export function PictureLayers({t,layers,selected,selection=selected?[selected]:[],select,change,watermark,resetWatermark,dims}){
 const list=paintOrder(layers).reverse()
 const picked=list.filter(a=>selection.includes(a.id))
 const cur=picked.length===1?picked[0]:null
 const group=picked[0]?.group
 const canGroup=picked.length>1&&(!group||picked.some(a=>a.group!==group))
 const canUngroup=picked.some(a=>a.group)
 const w=dims?.w||1000,h=dims?.h||1000
 const edit=(patch,merge)=>change(updateLayer(layers,cur.id,patch),merge?{merge:true}:undefined)
 const swap=(fn,merge)=>change((layers||[]).map(a=>a.id===cur.id?fn(a):a),merge?{merge:true}:undefined)
 const copy=()=>{const r=duplicateLayer(layers,cur.id);if(r.id){change(r.list);select(r.id)}}
 const pick=(e,id)=>{
  const extend=e.shiftKey||e.ctrlKey||e.metaKey
  const members=layerSelection(layers,[],id)
  const already=members.length===selection.length&&members.every(member=>selection.includes(member))
  select(!extend&&already?null:id,extend)
 }
 const align=()=> <select aria-label={t('對齊圖片','Align to picture')} value="" onChange={e=>{
  const mode=e.target.value
  if(mode){if(cur)swap(a=>alignLayer(a,mode,w,h));else change(alignLayers(layers,selection,mode,w,h))}
 }}>
  <option value="">{t('對齊圖片…','Align to picture…')}</option>
  {Object.entries(ALIGN_MODES).map(([k,l])=><option key={k} value={k}>{t(...l)}</option>)}
 </select>
 const wm=[watermark?.mark&&['mark',t('浮水印文字','Watermark text'),watermark.markAt],watermark?.logo&&['logo',t('標誌','Logo'),watermark.logoAt]].filter(Boolean)
 const fixed=wm.length>0&&<ul className="pic-wm" aria-label={t('浮水印','Watermark')}>
  {wm.map(([part,name,at])=><li key={part} className={selected==='@'+part?'on':''}>
   <button className="pic-layer-name" aria-pressed={selected==='@'+part} title={t('選取後可在圖上拖曳或用方向鍵移動','Select, then drag on the picture or use the arrow keys')} onClick={()=>select(selected==='@'+part?null:'@'+part)}>
    <span aria-hidden="true">{part==='logo'?'◪':'©'}</span>{name}{at&&<small> · {t('自訂位置','custom position')}</small>}</button>
   <button title={t('還原位置','Reset position')} aria-label={t(`還原${name}位置`,`Reset ${name} position`)} disabled={!at||!resetWatermark} onClick={()=>resetWatermark(part)}>⟲</button>
  </li>)}
 </ul>
 if(!list.length)return <aside className={'pic-layers'+(fixed?'':' empty')} aria-label={t('圖層','Layers')}>{fixed}<small>{t('尚無標註圖層。','No annotation layers yet.')}</small></aside>
 return <aside className="pic-layers" aria-label={t('圖層','Layers')}>
  {fixed}
  <h3>{t('圖層','Layers')} <small>{layers.length}/{LIMITS.annotations}</small></h3>
  <ul role="listbox" aria-multiselectable="true" aria-label={t('標註圖層','Annotation layers')}>
   {list.map((a,i)=><li key={a.id} className={selection.includes(a.id)?'on':''}>
    <button role="option" aria-selected={selection.includes(a.id)} className="pic-layer-name" onClick={e=>pick(e,a.id)}>
     <span className="pic-swatch" style={{background:a.type==='spotlight'?'#000':a.color}} aria-hidden="true"/>{layerLabel(a,t)}
     {a.group&&<abbr aria-label={t('已群組','Grouped')} title={t('已群組','Grouped')}>⛓</abbr>}</button>
    <button title={t('上移一層','Bring forward')} aria-label={t('上移一層','Bring forward')} disabled={!i||layerStage(a)!==layerStage(list[i-1])} onClick={()=>change(reorderLayer(layers,a.id,1))}>▲</button>
    <button title={t('下移一層','Send backward')} aria-label={t('下移一層','Send backward')} disabled={i===list.length-1||layerStage(a)!==layerStage(list[i+1])} onClick={()=>change(reorderLayer(layers,a.id,-1))}>▼</button>
    <button title={t('刪除圖層','Delete layer')} aria-label={t('刪除圖層','Delete layer')} onClick={()=>change(removeLayer(layers,a.id))}>×</button>
   </li>)}
  </ul>
  {(picked.length>1||canUngroup)&&<div className="pic-layer-edit pic-layer-group">
   {picked.length>1&&<small role="status">{t(`已選取 ${picked.length} 個圖層`,`${picked.length} layers selected`)}</small>}
   <div className="row">
    {canGroup&&<button onClick={()=>change(groupLayers(layers,selection))}>{t('群組','Group')}</button>}
    {canUngroup&&<button onClick={()=>change(groupLayers(layers,selection,{ungroup:true}))}>{t('取消群組','Ungroup')}</button>}
    {picked.length>1&&<button onClick={()=>change(layers.filter(a=>!selection.includes(a.id)))}>{t('刪除選取圖層','Delete selected')}</button>}
   </div>
   {picked.length>1&&align()}
  </div>}
  {cur&&<div className="pic-layer-edit">
   {!['mosaic','blur','spotlight'].includes(cur.type)&&<label>{t('顏色','Color')}<input type="color" value={cur.color} onChange={e=>edit({color:e.target.value})}/></label>}
   {!['spotlight','redact'].includes(cur.type)&&<label>{cur.type==='mosaic'?t('格子大小','Cell size'):cur.type==='blur'?t('模糊強度','Blur strength'):t('粗細','Size')} {cur.size}<input type="range" min="1" max="20" value={cur.size} onChange={e=>edit({size:+e.target.value},true)}/></label>}
   {cur.type==='spotlight'&&<label>{t('周圍暗度','Surround darkness')} {cur.opacity}%<input type="range" min="10" max="90" value={cur.opacity} onChange={e=>edit({opacity:+e.target.value},true)}/></label>}
   {cur.type==='magnify'&&<label>{t('放大倍率','Zoom')} {cur.zoom}×<input type="range" min="1.5" max="6" step="0.5" value={cur.zoom} onChange={e=>edit({zoom:+e.target.value},true)}/></label>}
   {canRotate(cur)&&<label>{t('旋轉','Rotate')} {cur.rot||0}°<input type="range" min="-180" max="180" value={cur.rot||0} onChange={e=>swap(a=>rotateLayer(a,+e.target.value),true)} onDoubleClick={()=>swap(a=>rotateLayer(a,0))}/></label>}
   <div className="row pic-layer-transform">
    <button title={t('縮小 10%','Shrink 10%')} aria-label={t('縮小圖層','Shrink layer')} onClick={()=>swap(a=>scaleLayer(a,1/1.1))}>−</button>
    <button title={t('放大 10%','Enlarge 10%')} aria-label={t('放大圖層','Enlarge layer')} onClick={()=>swap(a=>scaleLayer(a,1.1))}>＋</button>
    {canRotate(cur)&&<button title={t('旋轉 −15°','Rotate −15°')} aria-label={t('向左旋轉','Rotate left')} onClick={()=>swap(a=>rotateLayer(a,-15,{relative:true}))}>⟲</button>}
    {canRotate(cur)&&<button title={t('旋轉 +15°','Rotate +15°')} aria-label={t('向右旋轉','Rotate right')} onClick={()=>swap(a=>rotateLayer(a,15,{relative:true}))}>⟳</button>}
    <button title={t('複製圖層（Ctrl+D）','Duplicate layer (Ctrl+D)')} disabled={(layers||[]).length>=LIMITS.annotations} onClick={copy}>{t('複製','Duplicate')}</button>
    {align()}
   </div>
   {(cur.type==='text'||cur.type==='bubble')&&<label>{t('文字','Text')}<textarea rows="2" maxLength={LIMITS.textChars} value={cur.text} onChange={e=>edit({text:e.target.value})}/></label>}
   {(cur.type==='number'||cur.type==='numberedArrow')&&<label>{t('編號','Number')}<input type="number" min="1" max="999" value={cur.n} onChange={e=>edit({n:+e.target.value})}/></label>}
   <div className="row">
    <button onClick={()=>change(reorderLayer(layers,cur.id,'front'))}>{t('移到最前','To front')}</button>
    <button onClick={()=>change(reorderLayer(layers,cur.id,'back'))}>{t('移到最後','To back')}</button>
   </div>
  </div>}
 </aside>
}
