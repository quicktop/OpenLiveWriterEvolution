import React,{useState} from 'react'
import {cropRect} from './media-browser'

export function FeaturedCrop({t,src,apply,close}){
 const [ratio,setRatio]=useState(16/9),[zoom,setZoom]=useState(1)
 const [x,setX]=useState(50),[y,setY]=useState(50)
 const [image,setImage]=useState(null),[failed,setFailed]=useState(false)
 const rect=image&&cropRect(image.naturalWidth,image.naturalHeight,ratio,zoom,x,y)
 function crop(){
  try{
   const canvas=document.createElement('canvas')
   const scale=Math.min(1,1600/Math.max(rect.w,rect.h))
   canvas.width=Math.max(1,Math.round(rect.w*scale))
   canvas.height=Math.max(1,Math.round(rect.h*scale))
   canvas.getContext('2d').drawImage(image,rect.x,rect.y,rect.w,rect.h,0,0,canvas.width,canvas.height)
   const output=canvas.toDataURL('image/png')
   if(!output.startsWith('data:image/png;base64,'))throw Error('image')
   apply(output)
  }catch{setFailed(true)}
 }
 return <section aria-label={t('裁切精選圖片','Crop featured image')}>
  <img src={src} alt="" hidden onLoad={e=>setImage(e.currentTarget)} onError={()=>setFailed(true)}/>
  {rect&&<div role="img" aria-label={t('裁切預覽','Crop preview')} style={{
   width:'min(100%, 320px)',aspectRatio:`${rect.w}/${rect.h}`,
   backgroundImage:`url("${src}")`,
   backgroundSize:`${image.naturalWidth/rect.w*100}% ${image.naturalHeight/rect.h*100}%`,
   backgroundPosition:`${x}% ${y}%`,backgroundRepeat:'no-repeat'
  }}/>}
  <label>{t('比例','Aspect ratio')} <select value={ratio} onChange={e=>setRatio(+e.target.value)}>
   <option value={16/9}>16:9</option><option value={4/3}>4:3</option><option value={1}>1:1</option>
  </select></label>
  <label>{t('縮放','Zoom')} <input type="range" min="1" max="3" step=".05" value={zoom} onChange={e=>setZoom(+e.target.value)}/></label>
  <label>{t('水平位置','Horizontal position')} <input type="range" value={x} onChange={e=>setX(+e.target.value)}/></label>
  <label>{t('垂直位置','Vertical position')} <input type="range" value={y} onChange={e=>setY(+e.target.value)}/></label>
  {failed&&<p role="alert">{t('無法處理這張圖片。','Could not process this image.')}</p>}
  <button type="button" disabled={!rect} onClick={crop}>{t('使用裁切副本','Use cropped copy')}</button>
  <button type="button" onClick={close}>{t('取消','Cancel')}</button>
 </section>
}
