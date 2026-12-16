import React,{useEffect,useState} from 'react'
import {formatBytes,sizeComparison,dataUrlBytes,mimeOf} from './picture-tools.js'

function useDims(src){
 const [d,setD]=useState(null)
 useEffect(()=>{
  let live=true;setD(null)
  if(!src)return
  const img=new Image();img.onload=()=>live&&setD({width:img.naturalWidth||img.width,height:img.naturalHeight||img.height});img.src=src
  return ()=>{live=false}
 },[src])
 return d
}
const kind=src=>(mimeOf(src).split('/')[1]||'?').toUpperCase()
function Figure({t,title,src}){
 const d=useDims(src)
 return <figure><img src={src} alt={title}/><figcaption><b>{title}</b> {kind(src)} · {formatBytes(dataUrlBytes(src))}{d&&` · ${d.width}×${d.height}`}</figcaption></figure>
}
/**
 * Side-by-side comparison of the current picture (and the kept original, when different) with the
 * processed output, including file sizes. Props: {t,before,after,original}.
 * 並排比較目前圖片／原圖與輸出結果的檔案大小與尺寸。
 */
export function PictureCompare({t,before,after,original}){
 const [split,setSplit]=useState(50)
 const [base,setBase]=useState('current')
 const c=sizeComparison(before,after)
 const sign=c.percent>0?'+':''
 return <section className="pic-compare" aria-label={t('輸出大小比較','Output size comparison')}>
  <div className="pic-compare-wipe" style={{'--split':split+'%'}} aria-hidden="true">
   <img src={base==='original'&&original?original:before} alt=""/>
   <img src={after} alt=""/>
   <span/>
  </div>
  <div className="pic-compare-controls">
   {original&&original!==before&&<label>{t('比較基準','Compare against')}
    <select value={base} onChange={e=>setBase(e.target.value)}>
     <option value="current">{t('目前','Current')}</option>
     <option value="original">{t('原圖','Original')}</option>
    </select>
   </label>}
   <label>{t('輸出顯示比例','Output reveal')}
    <input type="range" min="0" max="100" value={split} onChange={e=>setSplit(Number(e.target.value))} aria-valuetext={split+'%'}/>
   </label>
  </div>
  <div className="pic-compare-grid">
   {original&&original!==before&&<Figure t={t} title={t('原圖','Original')} src={original}/>}
   <Figure t={t} title={t('目前','Current')} src={before}/>
   <Figure t={t} title={t('輸出','Output')} src={after}/>
  </div>
  <p className={c.saved>=0?'pic-saved':'pic-grew'}>{c.before&&c.after?(c.saved>=0
   ?t(`輸出縮小 ${formatBytes(c.saved)}（${sign}${c.percent}%）。`,`Output is ${formatBytes(c.saved)} smaller (${sign}${c.percent}%).`)
   :t(`輸出增加 ${formatBytes(-c.saved)}（${sign}${c.percent}%），可改用 WebP／AVIF 或降低品質。`,`Output is ${formatBytes(-c.saved)} larger (${sign}${c.percent}%); try WebP/AVIF or a lower quality.`)):t('無法計算大小。','Size unavailable.')}</p>
 </section>
}
