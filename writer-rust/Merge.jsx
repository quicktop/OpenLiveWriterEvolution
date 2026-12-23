import React,{useEffect,useMemo,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import {diffBlocks,changes,composeBlocks,pendingChoices,missingRemote,carryChoices,preview} from './merge-blocks.js'
import './merge.css'

const errors={
 conflict:['網站內容再次變更，請重新讀取後確認。','The remote item changed again. Reload it before saving.'],
 stale:['本機草稿已變更，未儲存合併結果。請先複製需要保留的內容，再關閉視窗並重新開啟草稿。','The local draft changed, so nothing was saved. Copy anything you need, then close this dialog and reopen the draft.'],
 pending:['發布結果仍待確認。','The publish outcome is still unconfirmed.'],
 disk:['無法儲存本機合併紀錄。請重新開啟草稿確認。','Could not save the local merge record. Reopen the draft to check it.']
}
/** Paragraph differences rendered per page. */
const SHOWN=200
const PREVIEW=400

function kindLabel(t,kind){
 return kind==='remote-only'?t('只在網站版本','Only on the site'):kind==='local-only'?t('只在本機草稿','Only in the local draft'):t('兩邊不同','Different')
}

function Side({t,blocks}){
 const [full,setFull]=useState(false)
 const text=blocks.join('').trim()
 if(!blocks.length)return <pre>{t('（無）','(none)')}</pre>
 return <><pre>{full?text:preview(blocks,PREVIEW)}</pre>
  {!full&&text.length>PREVIEW&&<button type="button" onClick={()=>setFull(true)}>{t(`顯示完整內容（${text.length} 字元）`,`Show all ${text.length} characters`)}</button>}</>
}

/** Paragraph-level choices between the merged draft and the remote version. */
export function ParagraphChoices({t,local,remote,images,busy,onApply,onReview}){
 const hunks=useMemo(()=>diffBlocks(local,remote,images),[local,remote,images])
 const list=useMemo(()=>changes(hunks),[hunks])
 // Indexes only mean something for the comparison they were made in.
 const [picked,setPicked]=useState({hunks,choices:{}})
 const [shown,setShown]=useState(SHOWN)
 const choices=useMemo(()=>picked.hunks===hunks?picked.choices:carryChoices(picked.hunks,picked.choices,hunks),[picked,hunks])
 const setChoices=next=>setPicked({hunks,choices:next})
 const pending=pendingChoices(hunks,choices),missing=missingRemote(hunks)
 useEffect(()=>{onReview?.({pending,missing})},[onReview,pending,missing])
 const all=c=>setChoices(Object.fromEntries(list.map(([,i])=>[i,c])))
 if(!list.length)return <section className="merge-paragraphs"><h3>{t('段落比較','Paragraph comparison')}</h3>
  <p>{t('本機草稿與網站版本的段落相同（忽略空白差異）。','The local draft and the remote version have the same paragraphs (ignoring whitespace).')}</p></section>
 return <section className="merge-paragraphs">
  <h3>{t(`段落差異（${list.length}）`,`Paragraph differences (${list.length})`)}</h3>
  <p>{t('逐段選擇要保留的內容，再按「套用段落選擇」更新左側草稿。預設保留本機段落，「兩者都保留」會依序保留本機與網站段落，不會遺失內容。','Choose what to keep for each paragraph, then press “Apply paragraph choices” to update the merged draft. Local paragraphs are kept by default; “Keep both” keeps the local and then the remote paragraph, so nothing is lost.')}</p>
  <div className="merge-bulk">
   <button disabled={busy} onClick={()=>all('local')}>{t('全部保留本機','Keep all local')}</button>
   <button disabled={busy} onClick={()=>all('remote')}>{t('全部採用網站','Use all remote')}</button>
   <button disabled={busy} onClick={()=>all('both')}>{t('全部兩者都保留','Keep both everywhere')}</button>
  </div>
  {list.length>shown&&<p role="note">{t(`目前顯示前 ${shown} 項，共 ${list.length} 項差異。上方的「全部」按鈕也會套用到未顯示的項目。`,`Showing ${shown} of ${list.length} differences. The “all” buttons above also apply to the ones not shown.`)} <button disabled={busy} onClick={()=>setShown(n=>n+SHOWN)}>{t('顯示更多','Show more')}</button></p>}
  <ol className="merge-hunks">
   {list.slice(0,shown).map(([h,i],n)=>{
    const c=choices[i]||'local'
    const set=v=>setChoices({...choices,[i]:v})
    return <li key={i} className={`merge-hunk merge-${h.kind}`}>
     <fieldset disabled={busy}>
      <legend>{t(`第 ${n+1} 處：`,`#${n+1}: `)}{kindLabel(t,h.kind)}</legend>
      {h.moved&&<p role="note">{t('相同段落也出現在另一處差異，可能只是移動位置。請一併檢查兩處，以免段落重複或遺失。','The same paragraph is also in another difference, so it may only have moved. Check both to avoid duplicating or losing it.')}</p>}
      <div className="merge-sides">
       <div><span>{t('本機','Local')}</span><Side key={h.local.join('')} t={t} blocks={h.local}/></div>
       <div><span>{t('網站','Remote')}</span><Side key={h.remote.join('')} t={t} blocks={h.remote}/></div>
      </div>
      <div className="merge-choice" role="radiogroup">
       <label><input type="radio" name={`merge-${i}`} checked={c==='local'} onChange={()=>set('local')}/>{t('保留本機','Keep local')}</label>
       <label><input type="radio" name={`merge-${i}`} checked={c==='remote'} onChange={()=>set('remote')}/>{t('採用網站','Use remote')}</label>
       <label><input type="radio" name={`merge-${i}`} checked={c==='both'} onChange={()=>set('both')}/>{t('兩者都保留','Keep both')}</label>
      </div>
     </fieldset>
    </li>
   })}
  </ol>
  <button disabled={busy||!pending} onClick={()=>onApply(composeBlocks(hunks,choices))}>{t(`套用段落選擇（${pending}）`,`Apply paragraph choices (${pending})`)}</button>
 </section>
}

export function Merge({t,draft:current,close,open,connection,block}){
 // The merged text starts from this revision; saving it over a newer one must fail as stale.
 const [draft]=useState(current)
 const [remote,setRemote]=useState(null),[title,setTitle]=useState(draft.title),[html,setHtml]=useState(draft.html)
 const [busy,setBusy]=useState(false),[error,setError]=useState('')
 const [history,setHistory]=useState([])
 const [review,setReview]=useState(null),[ack,setAck]=useState(null),[leaving,setLeaving]=useState(false)
 const running=useRef(false)
 const edited=title!==draft.title||html!==draft.html
 const leave=()=>{if(edited||review?.pending)setLeaving(true);else close()}
 // Site content that would be dropped; the confirmation only covers exactly what was reviewed.
 const dropped=remote&&review?review.missing+(title!==remote.title?1:0):0
 const accepted=!dropped||!!ack&&ack.remote===remote&&ack.title===title&&ack.html===html
 const ready=!!remote&&!!review&&!review.pending&&accepted&&!!title.trim()
 const replace=next=>{if(next!==html){setHistory(h=>[...h.slice(-19),html]);setHtml(next)}}
 const undo=()=>{if(!history.length)return;setHtml(history[history.length-1]);setHistory(h=>h.slice(0,-1))}
 async function run(save){
  if(running.current)return
  running.current=true
  setBusy(true);setError('');block?.(true)
  let saved
  try{
   const edit=save?{expect:remote.expect,title,html}:null
   const result=await invoke('merge_remote',{...connection,id:draft.id,revision:draft.revision,edit})
   if(save)saved=result
   else setRemote(result)
  }catch(e){
   const code=e?.message||String(e)
   setError(code)
   if(code==='conflict'){setRemote(null);setReview(null)}
  }finally{
   running.current=false;setBusy(false);block?.(false)
  }
  if(saved)open(saved)
 }
 return <Modal close={leave} locked={busy}><div className="merge-dialog">
  <h2>{t('合併網站與本機內容','Merge remote and local content')}</h2>
  <p>{t('比對標題與 HTML，再儲存合併後的本機草稿。網站會在下次發布時更新。','Compare the titles and HTML, then save the merged local draft. The site updates when you publish again.')}</p>
  <button disabled={busy} onClick={()=>run(false)}>{remote?t('重新讀取網站版本','Reload remote version'):t('讀取網站版本','Load remote version')}</button>
  <div className="merge-columns">
   <section>
    <h3>{t('合併後的本機草稿','Merged local draft')}</h3>
    <label>{t('標題','Title')}<input disabled={busy} value={title} onChange={e=>setTitle(e.target.value)}/></label>
    <label>HTML<textarea rows={14} disabled={busy} value={html} onChange={e=>setHtml(e.target.value)}/></label>
    <button disabled={busy||!history.length} onClick={undo}>{t('復原上一次套用','Undo last apply')}</button>
   </section>
   {remote&&<section>
    <h3>{t('網站版本','Remote version')}</h3>
    <label>{t('標題','Title')}<input readOnly value={remote.title}/></label>
    <button disabled={busy} onClick={()=>setTitle(remote.title)}>{t('採用網站標題','Use remote title')}</button>
    <label>HTML<textarea rows={14} readOnly value={remote.html}/></label>
    <button disabled={busy} onClick={()=>replace(remote.html)}>{t('採用網站 HTML','Use remote HTML')}</button>
   </section>}
  </div>
  {remote&&<ParagraphChoices t={t} local={html} remote={remote.html} images={remote.images} busy={busy} onApply={replace} onReview={setReview}/>}
  {error&&<p role="alert">{t(...(errors[error]||['無法讀取或合併網站內容。','Could not load or merge the remote item.']))}</p>}
  {!!review?.pending&&remote&&<p role="note">{t(`還有 ${review.pending} 項段落選擇尚未套用。請先套用，或改回「保留本機」。`,`${review.pending} paragraph choices are not applied yet. Apply them first, or set them back to “Keep local”.`)}</p>}
  {!!dropped&&!review.pending&&<label className="merge-confirm"><input type="checkbox" disabled={busy} checked={accepted} onChange={e=>setAck(e.target.checked?{remote,title,html}:null)}/>{t(`我已檢查：仍有 ${dropped} 處網站內容（含標題）未採用，下次發布會以本機草稿取代。`,`I have checked this: ${dropped} site differences (including the title) are not used, and the next publish replaces them with the local draft.`)}</label>}
  {leaving&&<div role="alert" className="merge-leave"><p>{t('合併內容尚未儲存，關閉後會捨棄。','The merged content is not saved and will be discarded.')}</p>
   <button disabled={busy} onClick={close}>{t('捨棄並關閉','Discard and close')}</button>
   <button autoFocus disabled={busy} onClick={()=>setLeaving(false)}>{t('繼續合併','Continue merging')}</button></div>}
  <button disabled={busy||!ready} onClick={()=>run(true)}>{t('儲存合併後的草稿','Save merged draft')}</button>
  <button disabled={busy} onClick={leave}>{t('關閉','Close')}</button>
 </div></Modal>
}
