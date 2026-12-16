import React,{useEffect,useMemo,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import {diffBlocks,changes,composeBlocks,pendingChoices,preview} from './merge-blocks.js'
import './merge.css'

const errors={
 conflict:['網站內容再次變更，請重新讀取後確認。','The remote item changed again. Reload it before saving.'],
 stale:['本機草稿已變更，請關閉視窗後重新開啟。','The local draft changed. Close and reopen this dialog.'],
 pending:['發布結果仍待確認。','The publish outcome is still unconfirmed.'],
 disk:['無法儲存本機合併紀錄。請重新開啟草稿確認。','Could not save the local merge record. Reopen the draft to check it.']
}
/** Most paragraph differences rendered at once; the rest stay local until applied. */
const SHOWN=200

function kindLabel(t,kind){
 return kind==='remote-only'?t('只在網站版本','Only on the site'):kind==='local-only'?t('只在本機草稿','Only in the local draft'):t('兩邊不同','Different')
}

/** Paragraph-level choices between the merged draft and the remote version. */
export function ParagraphChoices({t,local,remote,busy,onApply}){
 const hunks=useMemo(()=>diffBlocks(local,remote),[local,remote])
 const list=useMemo(()=>changes(hunks),[hunks])
 const [choices,setChoices]=useState({})
 useEffect(()=>setChoices({}),[hunks])
 const pending=pendingChoices(hunks,choices)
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
  {list.length>SHOWN&&<p role="note">{t(`只顯示前 ${SHOWN} 項差異；其餘維持本機內容。`,`Showing the first ${SHOWN} differences; the rest keep the local content.`)}</p>}
  <ol className="merge-hunks">
   {list.slice(0,SHOWN).map(([h,i],n)=>{
    const c=choices[i]||'local'
    const set=v=>setChoices(x=>({...x,[i]:v}))
    return <li key={i} className={`merge-hunk merge-${h.kind}`}>
     <fieldset disabled={busy}>
      <legend>{t(`第 ${n+1} 處：`,`#${n+1}: `)}{kindLabel(t,h.kind)}</legend>
      <div className="merge-sides">
       <div><span>{t('本機','Local')}</span><pre>{h.local.length?preview(h.local):t('（無）','(none)')}</pre></div>
       <div><span>{t('網站','Remote')}</span><pre>{h.remote.length?preview(h.remote):t('（無）','(none)')}</pre></div>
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

export function Merge({t,draft,close,open,connection,block}){
 const [remote,setRemote]=useState(null),[title,setTitle]=useState(draft.title),[html,setHtml]=useState(draft.html)
 const [busy,setBusy]=useState(false),[error,setError]=useState('')
 const [history,setHistory]=useState([])
 const running=useRef(false)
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
   if(code==='conflict')setRemote(null)
  }finally{
   running.current=false;setBusy(false);block?.(false)
  }
  if(saved)open(saved)
 }
 return <Modal close={close} locked={busy}><div className="merge-dialog">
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
  {remote&&<ParagraphChoices t={t} local={html} remote={remote.html} busy={busy} onApply={replace}/>}
  {error&&<p role="alert">{t(...(errors[error]||['無法讀取或合併網站內容。','Could not load or merge the remote item.']))}</p>}
  <button disabled={busy||!remote||!title.trim()} onClick={()=>run(true)}>{t('儲存合併後的草稿','Save merged draft')}</button>
  <button disabled={busy} onClick={close}>{t('關閉','Close')}</button>
 </div></Modal>
}
