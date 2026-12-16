import {DialogClose} from './DialogClose.jsx'
import React,{useEffect,useId,useRef,useState} from 'react'
import {codeHtml,codeLanguages,customTagHtml,symbols} from './insert-tools.js'
import './InsertTools.css'

export function InsertTools({t,editor,close,insert}){
 const ref=useRef(null), title=useId()
 const [kind,setKind]=useState('tag'), [tag,setTag]=useState('span'), [css,setCss]=useState('')
 const [text,setText]=useState(()=>editor?.state.doc.textBetween(editor.state.selection.from,editor.state.selection.to,'\n')||'')
 const [code,setCode]=useState(''), [language,setLanguage]=useState('plain'), [symbol,setSymbol]=useState(symbols[0])
 const [failed,setFailed]=useState(false)
 const kinds=[
  ['tag',t('自訂標籤與樣式','Custom tag and style')],
  ['symbol',t('特殊符號','Special symbol')],
  ['rule',t('水平線','Horizontal rule')],
  ['more',t('繼續閱讀分隔標記','More marker')],
  ['code',t('程式碼區塊','Code block')]
 ]
 useEffect(()=>{
  const dialog=ref.current
  if(dialog?.showModal&&!dialog.open)dialog.showModal()
  else dialog?.setAttribute('open','')
 },[])
 const html={tag:customTagHtml(tag,text,css),symbol,rule:'<hr>',more:'<!--more-->',code:codeHtml(code,language)}[kind]
 function submit(event){
  event.preventDefault()
  if(!html)return
  if(insert(html)===false){setFailed(true);return}
  close()
 }
 return <dialog ref={ref} className="insert-tools" aria-labelledby={title} onCancel={event=>{event.preventDefault();close()}}><DialogClose close={close}/>
  <form onSubmit={submit}>
   <h2 id={title}>{t('插入內容','Insert content')}</h2>
   <label>{t('類型','Type')}<select value={kind} onChange={event=>{setKind(event.target.value);setFailed(false)}}>
    {kinds.map(([key,label])=><option key={key} value={key}>{label}</option>)}
   </select></label>
   {kind==='tag'&&<>
    <label>{t('標籤名稱','Tag name')}<input value={tag} onChange={event=>setTag(event.target.value)}/></label>
    <label>{t('文字','Text')}<textarea value={text} onChange={event=>setText(event.target.value)}/></label>
    <label>{t('CSS 樣式','CSS style')}<input placeholder="color: #064" value={css} onChange={event=>setCss(event.target.value)}/></label>
    {!html&&<p role="status">{t('請輸入有效的標籤名稱及支援的 CSS 樣式。','Enter a valid tag name and supported CSS styles.')}</p>}
   </>}
   {kind==='symbol'&&<div className="insert-tools-symbols" role="group" aria-label={t('特殊符號','Special symbols')}>
    {symbols.map(value=><button type="button" key={value} aria-pressed={symbol===value} onClick={()=>setSymbol(value)}>{value}</button>)}
   </div>}
   {kind==='code'&&<>
    <label>{t('語言','Language')}<select value={language} onChange={event=>setLanguage(event.target.value)}>
     {codeLanguages.map(value=><option key={value} value={value}>{value==='plain'?t('純文字','Plain text'):value}</option>)}
    </select></label>
    <label>{t('程式碼','Code')}<textarea className="insert-tools-code" rows={8} value={code} onChange={event=>setCode(event.target.value)}/></label>
    {code&&<div className="insert-tools-preview" aria-label={t('語法上色預覽','Syntax highlighting preview')} dangerouslySetInnerHTML={{__html:html}}/>}
   </>}
   {failed&&<p role="alert">{t('無法插入內容。','The content could not be inserted.')}</p>}
   <footer><button type="button" onClick={close}>{t('取消','Cancel')}</button><button type="submit" disabled={!html}>{t('插入','Insert')}</button></footer>
  </form>
 </dialog>
}

export default InsertTools
