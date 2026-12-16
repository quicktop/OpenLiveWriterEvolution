import {DialogClose} from './DialogClose.jsx'
import React,{useEffect,useMemo,useRef,useState} from 'react'
import {checkHtml,formatHtml,runBounded,htmlToMarkdown,markdownToHtml,conversionLoss,previewDocument} from './source-tools.js'
import './SourceTools.css'

// Libraries are loaded on demand; the parent installs `marked` and `turndown`.
const LIBS={
 marked:()=>import('marked').then(m=>m.marked??m.default??m),
 turndown:()=>import('turndown').then(m=>m.default??m)
}
const TABS=['check','format','find','markdown']

/**
 * HTML source tools dialog. Edits a private working copy; the editor is only changed when the
 * user presses Apply, which calls apply(html) once and then close(). Optional test hooks:
 * libs {marked,turndown} loader functions, createWorker, timeout (ms).
 */
export function SourceTools({t,html,apply,close,libs=LIBS,createWorker,timeout=1500}){
 const ref=useRef(null),area=useRef(null),tabRefs=useRef([])
 const original=String(html??'')
 const [work,setWorkRaw]=useState(original),[history,setHistory]=useState([])
 const [tab,setTab]=useState('check'),[note,setNote]=useState('')
 const [indent,setIndent]=useState('2')
 const [find,setFind]=useState({find:'',replace:'',regex:false,caseSensitive:false,wholeWord:false})
 const [found,setFound]=useState(null),[busy,setBusy]=useState(false)
 const [md,setMd]=useState(''),[preview,setPreview]=useState(null),[mdError,setMdError]=useState('')
 const [force,setForce]=useState(false)
 const issues=useMemo(()=>checkHtml(work),[work])
 const errors=issues.filter(i=>i.severity==='error').length
 const changed=work!==original

 useEffect(()=>{const d=ref.current;if(d?.showModal&&!d.open)d.showModal();else d?.setAttribute('open','');return ()=>{try{d?.close?.()}catch{}}},[])
 useEffect(()=>{setForce(false)},[work])

 const typing=useRef(false)
 const setWork=(next,msg='')=>{typing.current=false;if(next===work){setNote(msg);return}setHistory(h=>[...h.slice(-49),work]);setWorkRaw(next);setFound(null);setNote(msg)}
 // Typing is coalesced into one undo step per run of keystrokes.
 const type=next=>{if(!typing.current)setHistory(h=>[...h.slice(-49),work]);typing.current=true;setWorkRaw(next);setFound(null);setNote('')}
 const undo=()=>{if(!history.length)return;typing.current=false;setWorkRaw(history.at(-1));setHistory(h=>h.slice(0,-1));setFound(null);setNote(t('已復原','Undone'))}
 const reset=()=>setWork(original,t('已還原為原始 HTML','Restored the original HTML'))
 const select=(start,len=0)=>{const a=area.current;if(!a)return;a.focus();a.setSelectionRange?.(start,start+len)}

 const doFormat=()=>{
  const r=formatHtml(work,{indent})
  if(!r.ok)return setNote(t('格式化未通過安全檢查，未做任何變更','Formatting failed the safety check; nothing changed'))
  setWork(r.html,r.changed?t('已重新縮排（僅調整區塊間空白）','Re-indented (block whitespace only)'):t('已是整齊格式','Already formatted'))
 }
 const runFind=async mode=>{
  if(!find.find||busy)return
  setBusy(true);setNote('')
  try{
   const r=await runBounded({...find,mode,source:work,multiline:true,limit:200},{timeout,...(createWorker?{createWorker}:{})})
   if(r?.error)setNote(t('正規表示式無效：','Invalid pattern: ')+(r.message||''))
   else if(mode==='find')setFound(r)
   else if(!r.count)setNote(t('沒有符合項目','No matches'))
   else setWork(r.result,t(`已取代 ${r.count} 處`,`Replaced ${r.count} match(es)`))
  }catch(e){
   setNote(e.message==='timeout'?t(`搜尋超過 ${timeout} ms 已中止，請簡化表示式`,`Search stopped after ${timeout} ms; simplify the pattern`):t('無法啟動背景搜尋','Background search is unavailable'))
  }finally{setBusy(false)}
 }
 const toMarkdown=async()=>{
  setMdError('')
  try{const Turndown=await libs.turndown();setMd(htmlToMarkdown(work,Turndown));setPreview(null)}
  catch{setMdError(t('無法載入 HTML→Markdown 轉換器','Could not load the HTML→Markdown converter'))}
 }
 const doPreview=async()=>{
  setMdError('')
  try{const marked=await libs.marked();const out=markdownToHtml(md,marked);setPreview({md,html:out,loss:conversionLoss(work,out)})}
  catch{setMdError(t('無法載入 Markdown 轉換器','Could not load the Markdown converter'))}
 }
 const fresh=preview&&preview.md===md
 const useMarkdown=()=>{if(fresh)setWork(preview.html,t('已用 Markdown 預覽結果取代工作副本','Working copy replaced with the Markdown preview'))}
 const finish=()=>{if(!changed||(errors&&!force))return;apply?.(work);close?.()}

 const onTabKey=e=>{
  const i=TABS.indexOf(tab),k={ArrowRight:1,ArrowLeft:-1}[e.key]
  if(e.key==='Home'||e.key==='End'||k){e.preventDefault();const n=e.key==='Home'?0:e.key==='End'?TABS.length-1:(i+k+TABS.length)%TABS.length;setTab(TABS[n]);tabRefs.current[n]?.focus()}
 }
 const label={check:t(`檢查（${issues.length}）`,`Check (${issues.length})`),format:t('格式化','Format'),find:t('尋找取代','Find & replace'),markdown:'Markdown'}
 const opt=(k,text)=><label className="srctools-check"><input type="checkbox" checked={find[k]} onChange={e=>setFind({...find,[k]:e.target.checked})}/>{text}</label>

 return <dialog ref={ref} className="srctools" aria-labelledby="srctools-title" onCancel={e=>{e.preventDefault();close?.()}}><DialogClose close={()=>close?.()}/>
  <h2 id="srctools-title">{t('HTML 原始碼工具','HTML source tools')}</h2>
  <div className="srctools-body">
   <textarea ref={area} className="srctools-source" spellCheck={false} aria-label={t('HTML 工作副本','HTML working copy')} value={work} onChange={e=>type(e.target.value)}/>
   <div className="srctools-side">
    <div role="tablist" className="srctools-tabs" aria-label={t('工具','Tools')} onKeyDown={onTabKey}>
     {TABS.map((k,i)=><button key={k} ref={el=>tabRefs.current[i]=el} type="button" role="tab" id={'srctools-tab-'+k} aria-controls="srctools-panel" aria-selected={tab===k} tabIndex={tab===k?0:-1} onClick={()=>setTab(k)}>{label[k]}</button>)}
    </div>
    <div role="tabpanel" id="srctools-panel" aria-labelledby={'srctools-tab-'+tab} className="srctools-panel">
     {tab==='check'&&(issues.length?<ul className="srctools-issues">
      {issues.map((i,n)=><li key={n} className={'srctools-'+i.severity}><button type="button" onClick={()=>select(i.start)}>
       <b>{i.severity==='error'?t('錯誤','Error'):t('警告','Warning')}</b> {t(`第 ${i.line} 行，第 ${i.col} 欄`,`Line ${i.line}, col ${i.col}`)}: {t(...i.message)}</button></li>)}
     </ul>:<p className="srctools-ok">{t('沒有發現語法問題','No syntax problems found')}</p>)}
     {tab==='format'&&<div className="srctools-form">
      <label>{t('縮排','Indent')}<select value={indent} onChange={e=>setIndent(e.target.value)}>
       <option value="2">{t('2 個空格','2 spaces')}</option><option value="4">{t('4 個空格','4 spaces')}</option><option value="tab">Tab</option></select></label>
      <p>{t('只調整區塊標籤之間的空白；<pre>、<textarea>、<script>、<style> 與 white-space:pre 內容保持原樣。','Only whitespace between block tags changes; <pre>, <textarea>, <script>, <style> and white-space:pre content is untouched.')}</p>
      <button type="button" onClick={doFormat}>{t('重新縮排','Re-indent')}</button>
     </div>}
     {tab==='find'&&<div className="srctools-form">
      <label>{t('尋找','Find')}<input value={find.find} onChange={e=>{setFind({...find,find:e.target.value});setFound(null)}}/></label>
      <label>{t('取代為','Replace with')}<input value={find.replace} onChange={e=>setFind({...find,replace:e.target.value})}/></label>
      <div className="srctools-opts">{opt('regex',t('正規表示式','Regex'))}{opt('caseSensitive',t('大小寫相符','Match case'))}{opt('wholeWord',t('全字','Whole word'))}</div>
      <div className="srctools-row">
       <button type="button" disabled={!find.find||busy} onClick={()=>runFind('find')}>{t('尋找','Find')}</button>
       <button type="button" disabled={!find.find||busy} onClick={()=>runFind('replace')}>{t('全部取代','Replace all')}</button>
      </div>
      {found&&<><p aria-live="polite">{t(`共 ${found.count} 處符合`,`${found.count} match(es)`)}{found.count>found.matches.length?t(`，顯示前 ${found.matches.length} 處`,`, showing ${found.matches.length}`):''}</p>
       <ul className="srctools-matches">{found.matches.map(m=><li key={m.index}><button type="button" onClick={()=>select(m.index,m.length)}>{t(`第 ${m.line} 行`,`Line ${m.line}`)}: <code>{m.text}</code></button></li>)}</ul></>}
     </div>}
     {tab==='markdown'&&<div className="srctools-form">
      <div className="srctools-row"><button type="button" onClick={toMarkdown}>{t('由 HTML 轉成 Markdown','Convert HTML to Markdown')}</button></div>
      <label>Markdown<textarea className="srctools-md" spellCheck={false} value={md} onChange={e=>setMd(e.target.value)}/></label>
      <div className="srctools-row">
       <button type="button" disabled={!md.trim()} onClick={doPreview}>{t('預覽','Preview')}</button>
       <button type="button" disabled={!fresh} onClick={useMarkdown}>{t('套用到工作副本','Use in working copy')}</button>
      </div>
      {mdError&&<p role="alert" className="srctools-error">{mdError}</p>}
      {preview&&!fresh&&<p className="srctools-warning">{t('Markdown 已修改，請重新預覽','Markdown changed; preview again')}</p>}
      {fresh&&preview.loss.length>0&&<p className="srctools-warning">{t('轉換後減少的元素／屬性：','Fewer elements/attributes after conversion: ')}{preview.loss.slice(0,8).map(l=>`${l.name} ${l.before}→${l.after}`).join(', ')}</p>}
      {preview&&<iframe className="srctools-preview" title={t('Markdown 預覽','Markdown preview')} sandbox="" srcDoc={previewDocument(preview.html)}/>}
     </div>}
    </div>
   </div>
  </div>
  <p className="srctools-status" aria-live="polite">{note||(changed?t('工作副本已修改，尚未套用','Working copy changed, not applied yet'):t('尚未修改','No changes'))}</p>
  {changed&&errors>0&&<label className="srctools-check srctools-force"><input type="checkbox" checked={force} onChange={e=>setForce(e.target.checked)}/>{t(`仍有 ${errors} 個錯誤，確定套用`,`Apply despite ${errors} error(s)`)}</label>}
  <div className="srctools-row srctools-footer">
   <button type="button" disabled={!history.length} onClick={undo}>{t('復原','Undo')}</button>
   <button type="button" disabled={!changed} onClick={reset}>{t('還原原始','Reset')}</button>
   <span/>
   <button type="button" onClick={()=>close?.()}>{t('取消','Cancel')}</button>
   <button type="button" className="srctools-apply" disabled={!changed||(errors>0&&!force)} onClick={finish}>{t('套用到文章','Apply to post')}</button>
  </div>
 </dialog>
}
