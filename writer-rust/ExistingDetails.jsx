import {DialogClose} from './DialogClose.jsx'
import React,{useEffect,useMemo,useRef,useState} from 'react'
import {pictureDetails,patchDetails,safeHref,captionHtmlProblem} from './existing-images.js'
import './ExistingDetails.css'

// Caption, link and alt text of a picture inside a protected block (Gutenberg image or
// gallery, linked figure, inline image). target is protectedTarget() output; apply(source)
// receives the complete patched block source and may return false when it could not be
// applied (for example the block changed meanwhile). Every other byte of the block is kept.

const MESSAGES={
 href:['連結網址無效：只接受 http(s)、mailto、tel 或相對網址，且不可含空白或引號。','Invalid link: use http(s), mailto, tel or a relative URL without spaces or quotes.'],
 link:['此連結還包住其他內容，無法只移除這張圖的連結；請在原始碼模式修改。','This link also wraps other content, so it cannot be removed for this picture alone. Edit it in source mode.'],
 caption:['這張圖不在 <figure> 內，或說明文字標記不完整，無法安全加入或修改說明。','This picture is not inside a complete <figure>, so a caption cannot be added or changed safely.'],
 'caption-html':['說明文字 HTML 只能包含完整成對的行內標記（如 <a>、<em>、<strong>、<br>）。','Caption HTML may only contain complete inline markup such as <a>, <em>, <strong> and <br>.'],
 'caption-markup':['原說明含格式，請以 HTML 模式修改以免遺失格式。','The caption has formatting. Edit it as HTML so the formatting is not lost.'],
 image:['此圖片已在其他地方變更，請關閉後重新開啟。','This picture changed elsewhere. Close and open it again.'],
 overlap:['無法同時套用這些變更，請分次修改。','These changes overlap. Apply them one at a time.'],
 changed:['區塊已變更，未套用任何修改。','The block changed, so nothing was applied.']
}
const message=(t,code)=>{const m=MESSAGES[code]||MESSAGES.image;return t(m[0],m[1])}

function Dialog({children,close,busy}){
 const ref=useRef()
 useEffect(()=>{const d=ref.current;d?.showModal?.();return ()=>d?.close?.()},[])
 return <dialog ref={ref} className="existing-details" onCancel={e=>{e.preventDefault();if(!busy)close()}}><DialogClose close={close} locked={busy}/>{children}</dialog>
}

function Alternatives({t,list}){
 if(!list?.length)return null
 return <details className="ed-alternatives">
  <summary>{t('響應式來源','Responsive sources')}（{list.length}）</summary>
  <ul>{list.map((a,i)=><li key={i}>
   <b>{a.kind==='source'?'<source>':a.kind}</b>{a.media?' '+a.media:''}{a.type?' '+a.type:''}
   <code>{a.value}</code>
  </li>)}</ul>
 </details>
}

export function ExistingDetails({t,target,close,apply}){
 const details=useMemo(()=>{
  try{return target?pictureDetails(target.source,target.index):null}catch{return null}
 },[target?.source,target?.index])
 const valid=!!details&&details.src===target?.src
 const html=!!details?.caption&&!details.caption.plain
 const initial={
  alt:details?.alt??'',
  caption:details?.caption?(html?details.caption.html:details.caption.text):'',
  href:details?.link?.href??''
 }
 const [alt,setAlt]=useState(initial.alt)
 const [caption,setCaption]=useState(initial.caption)
 const [href,setHref]=useState(initial.href)
 const [busy,setBusy]=useState(false)
 const [failure,setFailure]=useState('')

 const changes={}
 if(alt!==initial.alt)changes.alt=alt
 if(details?.captionEditable&&caption!==initial.caption)changes[html?'captionHtml':'caption']=caption
 if(details?.linkEditable&&href.trim()!==initial.href.trim())changes.href=href
 const changed=Object.keys(changes)
 const result=useMemo(()=>{
  if(!valid||!changed.length)return {}
  try{return {source:patchDetails(target.source,target.index,target.src,changes)}}catch(e){return {error:e.message}}
 },[valid,target?.source,target?.index,alt,caption,href])

 const hrefProblem=href.trim()&&!safeHref(href)?'href':!href.trim()&&details?.link&&!details.link.removable?'link':''
 const captionProblem=html&&caption.trim()&&captionHtmlProblem(caption)?'caption-html':''
 const problem=hrefProblem||captionProblem||result.error||''

 async function submit(e){
  e?.preventDefault?.()
  if(busy||!result.source)return
  setBusy(true);setFailure('')
  try{
   const ok=await apply(result.source)
   if(ok===false){setFailure('changed');return}
   close()
  }catch{setFailure('changed')}
  finally{setBusy(false)}
 }

 if(!valid)return <Dialog close={close}>
  <h2>{t('圖片說明與連結','Picture details')}</h2>
  <p role="alert">{message(t,'image')}</p>
  <div className="row"><button type="button" onClick={close}>{t('關閉','Close')}</button></div>
 </Dialog>

 const labels={alt:t('替代文字','Alt text'),caption:t('說明文字','Caption'),captionHtml:t('說明文字','Caption'),href:t('連結','Link')}
 return <Dialog close={close} busy={busy}>
  <form className="ed-form" onSubmit={submit}>
   <h2>{t('圖片說明與連結','Picture details')}</h2>
   <p className="ed-src" title={details.src}>{details.src.startsWith('data:')?t('內嵌圖片','Embedded picture'):details.src}</p>
   {details.block&&<p className="ed-note">{t('Gutenberg 區塊','Gutenberg block')}：{details.block}。{t('只修改這張圖的對應標記，其餘原文（含註解與屬性）保持不變。','Only this picture\'s markup changes; the rest of the source, comments and attributes included, stays as is.')}</p>}

   <label>{t('替代文字（alt）','Alt text (alt)')}
    <input name="alt" value={alt} onChange={e=>setAlt(e.target.value)} placeholder={t('描述圖片內容；純裝飾圖可留空','Describe the picture; leave empty for decoration')}/>
   </label>

   <label>{t('說明文字','Caption')}{html&&<span className="ed-tag">HTML</span>}
    {html?<textarea name="caption" rows={3} value={caption} disabled={!details.captionEditable} onChange={e=>setCaption(e.target.value)}/>
     :<input name="caption" value={caption} disabled={!details.captionEditable} onChange={e=>setCaption(e.target.value)} placeholder={details.captionEditable?t('留空則移除說明','Leave empty to remove the caption'):''}/>}
   </label>
   {!details.captionEditable&&<p className="ed-note">{t('這張圖不在 <figure> 內，無法安全加入說明。','This picture is not inside a <figure>, so a caption cannot be added safely.')}</p>}
   {details.captionShared&&<p className="ed-note">{t('這段說明屬於整組圖片。','This caption belongs to the whole group of pictures.')}</p>}

   <label>{t('連結網址','Link URL')}
    <input name="href" value={href} disabled={!details.linkEditable} onChange={e=>setHref(e.target.value)} placeholder={details.link?'':t('https://…（留空表示不加連結）','https://… (empty for no link)')}/>
   </label>
   {!details.linkEditable&&<p className="ed-note">{t('連結標記不完整，請在原始碼模式修改。','The link markup is incomplete. Edit it in source mode.')}</p>}

   {details.responsive&&<div className="ed-responsive">
    <p>{t('這張圖有多組響應式來源。修改說明、連結或替代文字不會更動這些來源；若要裁剪或加浮水印，需另外確認以單一編輯後檔案取代整組來源。',
     'This picture has responsive alternatives. Caption, link and alt changes keep them all; cropping or watermarking needs a separate confirmation to replace the whole group with one edited file.')}</p>
    <Alternatives t={t} list={details.alternatives}/>
   </div>}

   {changed.length>0&&!problem&&<p className="ed-summary">{t('將修改：','Will change: ')}{changed.map(k=>labels[k]).join('、')}</p>}
   {(problem||failure)&&<p className="ed-error" role="alert">{message(t,failure||problem)}</p>}
   <div className="row">
    <button type="button" disabled={busy} onClick={close}>{t('取消','Cancel')}</button>
    <button type="submit" className="primary" disabled={busy||!result.source||!!problem}>{t('套用','Apply')}</button>
   </div>
  </form>
 </Dialog>
}

// Deliberate consent before the image editor may replace a responsive group (<picture>
// sources, srcset, sizes) with one edited file. accept() is called only after the checkbox.
export function ResponsiveConsent({t,target,close,accept}){
 const details=useMemo(()=>{try{return target?pictureDetails(target.source,target.index):null}catch{return null}},[target?.source,target?.index])
 const [sure,setSure]=useState(false)
 const list=details?.alternatives||[]
 return <Dialog close={close}>
  <h2>{t('取代響應式圖片？','Replace responsive picture?')}</h2>
  <p>{t(`這張圖有 ${list.length} 組替代來源。編輯後會以單一本機附件取代整組來源（移除 <picture> 的 <source>、srcset 與 sizes），區塊其他標記與註解保持不變，可用「復原」還原。`,
   `This picture has ${list.length} alternative source(s). After editing, one local attachment replaces the whole group (the <picture> <source> elements, srcset and sizes are removed). Other markup and comments stay, and Undo restores it.`)}</p>
  <Alternatives t={t} list={list}/>
  <label className="confirm"><input type="checkbox" checked={sure} onChange={e=>setSure(e.target.checked)}/>{t('我了解替代來源將被移除','I understand the alternatives will be removed')}</label>
  <div className="row">
   <button type="button" onClick={close}>{t('取消','Cancel')}</button>
   <button type="button" className="primary" disabled={!sure||!details?.responsive} onClick={()=>accept({...target,consent:true})}>{t('繼續編輯','Continue editing')}</button>
  </div>
 </Dialog>
}

export default ExistingDetails
