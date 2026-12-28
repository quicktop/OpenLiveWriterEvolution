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
const SHOWN_ISSUES=200
// The textarea reports LF only, so work in LF to keep comparisons and selection offsets exact.
const toLF=s=>String(s??'').replace(/\r\n?/g,'\n')
// Keep the exact working copy for Apply and Undo. Align unchanged breaks on
// both sides of a textarea edit and use the first ending for new lines.
function editSource(raw,before,next){
 next=toLF(next)
 if(!raw.includes('\r'))return next
 const endings=raw.match(/\r\n?|\n/g)
 let start=0,end=0,right=0
 const limit=Math.min(before.length,next.length)
 while(start<limit&&before[start]===next[start])start++
 while(end<limit-start&&before.at(-1-end)===next.at(-1-end)){
  if(next.at(-1-end)==='\n')right++
  end++
 }
 const suffix=(next.match(/\n/g)||[]).length-right
 const endingAt=i=>i>=suffix?endings[endings.length-right+i-suffix]:
  i<endings.length-right?endings[i]:endings[0]
 let index=0
 return next.replace(/\n/g,(_,offset)=>{
  const ending=endingAt(index++)
  // A lone CR next to LF would collapse two textarea lines into one.
  return ending==='\r'&&next[offset+1]==='\n'&&endingAt(index)==='\n'?'\r\n':ending
 })
}

/**
 * HTML source tools dialog. Edits a private working copy; the editor is only changed when the
 * user presses Apply, which calls apply(html) once and then close(). Optional test hooks:
 * libs {marked,turndown} loader functions, createWorker, timeout (ms).
 */
export function SourceTools({t,html='',apply,close,libs=LIBS,createWorker,timeout=1500}){
 const ref=useRef(null),area=useRef(null),tabRefs=useRef([])
 const latest=useMemo(()=>toLF(html),[html])
 // `original` is the post HTML the working copy started from.
 const [originalRaw,setOriginal]=useState(html)
 const [raw,setWorkRaw]=useState(html),[history,setHistory]=useState([])
 const original=useMemo(()=>toLF(originalRaw),[originalRaw])
 const work=useMemo(()=>toLF(raw),[raw])
 const [tab,setTab]=useState('check'),[note,setNote]=useState('')
 const [indent,setIndent]=useState('2')
 const [find,setFind]=useState({find:'',replace:'',regex:false,caseSensitive:false,wholeWord:false})
 const [found,setFound]=useState(null),[busy,setBusy]=useState(false)
 const [md,setMd]=useState(''),[preview,setPreview]=useState(null),[mdError,setMdError]=useState('')
 const [force,setForce]=useState(false)
 const issues=useMemo(()=>checkHtml(work),[work])
 const errors=issues.filter(i=>i.severity==='error').length
 const changed=work!==original
 const conflict=html!==originalRaw
 const search=useRef(null),applied=useRef(false),current=useRef({})
 current.current={work,md}
 // Drops a running search so its result can never land on newer content or options.
 const cancel=()=>{const c=search.current;if(!c)return false;search.current=null;c.abort();setBusy(false);return true}
 const cancelled=()=>cancel()?t('已取消進行中的搜尋','Cancelled the running search'):''

 useEffect(()=>{const d=ref.current;if(d?.showModal&&!d.open)d.showModal();else d?.setAttribute('open','');return ()=>{try{d?.close?.()}catch{}}},[])
 useEffect(()=>{setForce(false)},[work])
 useEffect(()=>()=>{search.current?.abort();search.current=null},[])
 // The post changed behind the dialog: an untouched copy follows it, an edited one is kept.
 useEffect(()=>{
  if(html===originalRaw)return
  cancel();setFound(null)
  if(work===original){setWorkRaw(html);setHistory([]);setOriginal(html)}
  else if(work===latest){setWorkRaw(html);setOriginal(html)}
 },[html])

 const typing=useRef(false)
 const setWork=(next,msg='',exact=editSource(raw,work,next))=>{typing.current=false;if(next===work){setNote(msg);return}cancel();setHistory(h=>[...h.slice(-49),raw]);setWorkRaw(exact);setFound(null);setNote(msg)}
 // Typing is coalesced into one undo step per run of keystrokes.
 const type=next=>{if(!typing.current)setHistory(h=>[...h.slice(-49),raw]);typing.current=true;setWorkRaw(editSource(raw,work,next));setFound(null);setNote(cancelled())}
 const undo=()=>{if(!history.length)return;cancel();typing.current=false;setWorkRaw(history.at(-1));setHistory(h=>h.slice(0,-1));setFound(null);setNote(t('已復原','Undone'))}
 const reset=()=>setWork(original,t('已還原為原始 HTML','Restored the original HTML'),originalRaw)
 const loadLatest=()=>{setOriginal(html);setWork(latest,t('已載入最新內容；按「復原」可取回剛才的工作副本','Loaded the latest content; Undo brings back your working copy'),html)}
 const changeFind=(k,v)=>{setFind({...find,[k]:v});setFound(null);setNote(cancelled())}
 const select=(start,len=0)=>{const a=area.current;if(!a)return;a.focus();a.setSelectionRange?.(start,start+len)}

 const doFormat=()=>{
  const r=formatHtml(work,{indent})
  if(!r.ok)return setNote(t('格式化未通過安全檢查，未做任何變更','Formatting failed the safety check; nothing changed'))
  setWork(r.html,r.changed?t('已重新縮排（僅調整區塊間空白）','Re-indented (block whitespace only)'):t('已是整齊格式','Already formatted'))
 }
 const runFind=async mode=>{
  if(!find.find||search.current)return
  const c=search.current=new AbortController()
  setBusy(true);setNote('')
  try{
   const r=await runBounded({...find,mode,source:work,multiline:true,limit:200},{timeout,signal:c.signal,...(createWorker?{createWorker}:{})})
   if(search.current!==c)return
   if(r?.error)setNote(t('正規表示式無效：','Invalid pattern: ')+(r.message||''))
   else if(mode==='find')setFound(r)
   else if(!r.count)setNote(t('沒有符合項目','No matches'))
   else setWork(r.result,t(`已取代 ${r.count} 處`,`Replaced ${r.count} match(es)`))
  }catch(e){
   if(search.current!==c)return
   setNote(e.message==='timeout'?t(`搜尋超過 ${timeout} ms 已中止，請簡化表示式`,`Search stopped after ${timeout} ms; simplify the pattern`):t('無法啟動背景搜尋','Background search is unavailable'))
  }finally{if(search.current===c){search.current=null;setBusy(false)}}
 }
 // Converters load on demand; a result for text that has since changed is discarded.
 const outdated=()=>current.current.work!==work||current.current.md!==md
 const discarded=()=>setNote(t('內容在轉換期間已變更，請再按一次','The content changed while converting; please try again'))
 const toMarkdown=async()=>{
  setMdError('')
  try{const Turndown=await libs.turndown();if(outdated())return discarded();setMd(htmlToMarkdown(work,Turndown));setPreview(null)}
  catch{setMdError(t('無法載入 HTML→Markdown 轉換器','Could not load the HTML→Markdown converter'))}
 }
 const doPreview=async()=>{
  setMdError('')
  try{const marked=await libs.marked();if(outdated())return discarded();const out=markdownToHtml(md,marked);setPreview({md,work,html:out,loss:conversionLoss(work,out)})}
  catch{setMdError(t('無法載入 Markdown 轉換器','Could not load the Markdown converter'))}
 }
 const fresh=preview&&preview.md===md&&preview.work===work
 const useMarkdown=()=>{if(!fresh)return;setWork(preview.html,t('已用 Markdown 預覽結果取代工作副本','Working copy replaced with the Markdown preview'));setPreview({...preview,work:preview.html})}
 const finish=()=>{
  if(applied.current||!changed||conflict||(errors&&!force))return
  applied.current=true
  apply?.(raw)
  close?.()
 }

 const onTabKey=e=>{
  const i=TABS.indexOf(tab),k={ArrowRight:1,ArrowLeft:-1}[e.key]
  if(e.key==='Home'||e.key==='End'||k){e.preventDefault();const n=e.key==='Home'?0:e.key==='End'?TABS.length-1:(i+k+TABS.length)%TABS.length;setTab(TABS[n]);tabRefs.current[n]?.focus()}
 }
 const label={check:t(`檢查（${issues.length}）`,`Check (${issues.length})`),format:t('格式化','Format'),find:t('尋找取代','Find & replace'),markdown:'Markdown'}
 const opt=(k,text)=><label className="srctools-check"><input type="checkbox" checked={find[k]} onChange={e=>changeFind(k,e.target.checked)}/>{text}</label>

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
      {issues.slice(0,SHOWN_ISSUES).map((i,n)=><li key={n} className={'srctools-'+i.severity}><button type="button" onClick={()=>select(i.start)}>
       <b>{i.severity==='error'?t('錯誤','Error'):t('警告','Warning')}</b> {t(`第 ${i.line} 行，第 ${i.col} 欄`,`Line ${i.line}, col ${i.col}`)}: {t(...i.message)}</button></li>)}
      {issues.length>SHOWN_ISSUES&&<li>{t(`共 ${issues.length} 項，僅顯示前 ${SHOWN_ISSUES} 項`,`${issues.length} issues; showing the first ${SHOWN_ISSUES}`)}</li>}
     </ul>:<p className="srctools-ok">{t('沒有發現語法問題','No syntax problems found')}</p>)}
     {tab==='format'&&<div className="srctools-form">
      <label>{t('縮排','Indent')}<select value={indent} onChange={e=>setIndent(e.target.value)}>
       <option value="2">{t('2 個空格','2 spaces')}</option><option value="4">{t('4 個空格','4 spaces')}</option><option value="tab">Tab</option></select></label>
      <p>{t('只調整區塊標籤之間的空白；<pre>、<textarea>、<script>、<style> 與 white-space:pre 內容保持原樣。','Only whitespace between block tags changes; <pre>, <textarea>, <script>, <style> and white-space:pre content is untouched.')}</p>
      <button type="button" onClick={doFormat}>{t('重新縮排','Re-indent')}</button>
     </div>}
     {tab==='find'&&<div className="srctools-form">
      <label>{t('尋找','Find')}<input value={find.find} onChange={e=>changeFind('find',e.target.value)}/></label>
      <label>{t('取代為','Replace with')}<input value={find.replace} onChange={e=>changeFind('replace',e.target.value)}/></label>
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
      {preview&&!fresh&&<p className="srctools-warning">{preview.md!==md?t('Markdown 已修改，請重新預覽','Markdown changed; preview again'):t('HTML 工作副本已修改，請重新預覽','The HTML working copy changed; preview again')}</p>}
      {fresh&&preview.loss.length>0&&<p className="srctools-warning">{t('轉換後減少的元素／屬性：','Fewer elements/attributes after conversion: ')}{preview.loss.slice(0,8).map(l=>`${l.name} ${l.before}→${l.after}`).join(', ')}</p>}
      {preview&&<iframe className="srctools-preview" title={t('Markdown 預覽','Markdown preview')} sandbox="" srcDoc={previewDocument(preview.html)}/>}
     </div>}
    </div>
   </div>
  </div>
  <p className="srctools-status" aria-live="polite">{note||(changed?t('工作副本已修改，尚未套用','Working copy changed, not applied yet'):t('尚未修改','No changes'))}</p>
  {conflict&&<div role="alert" className="srctools-row srctools-warning">
   <span>{t('文章內容在開啟工具後已變更，為避免覆蓋，暫停套用。','The post changed after this tool opened. Apply is disabled so nothing is overwritten.')}</span>
   <button type="button" onClick={loadLatest}>{t('載入最新內容','Load latest')}</button>
  </div>}
  {changed&&!conflict&&errors>0&&<label className="srctools-check srctools-force"><input type="checkbox" checked={force} onChange={e=>setForce(e.target.checked)}/>{t(`仍有 ${errors} 個錯誤，確定套用`,`Apply despite ${errors} error(s)`)}</label>}
  <div className="srctools-row srctools-footer">
   <button type="button" disabled={!history.length} onClick={undo}>{t('復原','Undo')}</button>
   <button type="button" disabled={!changed} onClick={reset}>{t('還原原始','Reset')}</button>
   <span/>
   <button type="button" onClick={()=>close?.()}>{t('取消','Cancel')}</button>
   <button type="button" className="srctools-apply" disabled={!changed||conflict||(errors>0&&!force)} onClick={finish}>{t('套用到文章','Apply to post')}</button>
  </div>
 </dialog>
}
