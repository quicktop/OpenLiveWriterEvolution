import React,{useEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import {EXTENSION,readFile,errorText,normalizeSummary,displayTitle,facts,validDraft,importNote,addFiles,update,importable,busy as anyBusy,sizeText} from './legacy-import.js'
import './LegacyImport.css'

/**
 * Imports classic Open Live Writer .wpost files picked in the browser file picker.
 * The source is only read; every import creates a brand-new local draft with its own copies of the
 * embedded pictures. open(fullDraft) is handled by the parent (unsaved-change guard, closes dialog).
 * 匯入舊版 .wpost：只讀取來源，每次匯入都建立全新且獨立的本機草稿。
 */
export function LegacyImport({t,close,open}){
 const en=t('','en')==='en'
 const untitled=t('未命名文章','Untitled')
 const [rows,setRows]=useState([])
 const rowsRef=useRef(rows);rowsRef.current=rows
 const alive=useRef(true)
 useEffect(()=>()=>{alive.current=false},[])
 const input=useRef()
 const patch=(key,p)=>{if(alive.current)setRows(r=>update(r,key,p))}
 const working=anyBusy(rows)

 async function inspect(row){
  try{
   const data=await readFile(row.file).catch(()=>{throw 'read'})
   const summary=normalizeSummary(await invoke('legacy_inspect',{name:row.name,data}))
   patch(row.key,{status:'ready',summary,error:null})
  }catch(e){patch(row.key,{status:'error',error:e})}
 }

 function pick(e){
  const files=[...(e.target.files||[])]
  e.target.value=''
  const before=new Set(rowsRef.current.map(r=>r.key))
  const next=addFiles(rowsRef.current,files)
  setRows(next)
  for(const row of next)if(!before.has(row.key)&&row.status==='reading')inspect(row)
 }

 async function importRow(row){
  patch(row.key,{status:'importing',error:null})
  try{
   const data=await readFile(row.file).catch(()=>{throw 'read'})
   const r=await invoke('legacy_import',{name:row.name,data})
   if(!validDraft(r?.draft))throw 'format'
   // The picked File is released once a local copy exists.
   patch(row.key,{status:'imported',draft:r.draft,file:null,note:importNote(t,r)})
   return r.draft
  }catch(e){patch(row.key,{status:'ready',error:e});return null}
 }

 async function importAll(){
  for(const row of importable(rowsRef.current)){
   if(!alive.current)return
   await importRow(row)
  }
 }

 const remove=key=>setRows(r=>r.filter(x=>x.key!==key))
 const ready=importable(rows).length

 return <Modal close={close} locked={working}>
  <div className="legacy-import">
   <h2>{t('匯入舊版 Open Live Writer 文章','Import classic Open Live Writer posts')}</h2>
   <p className="li-intro">{t(
    '選擇一或多個 .wpost 檔。原檔只會被讀取、不會修改；每次匯入都會建立全新的本機草稿並另存內嵌圖片。分類、標籤等資訊僅供參考，不會寫入草稿。',
    'Choose one or more .wpost files. Originals are only read, never changed; each import creates a brand-new local draft with its own copies of embedded pictures. Categories and tags are shown for reference and are not stored in the draft.')}</p>
   <div className="row li-pick">
    <input ref={input} type="file" accept={EXTENSION} multiple hidden onChange={pick} aria-label={t('選擇 .wpost 檔案','Choose .wpost files')}/>
    <button className="primary" disabled={working} onClick={()=>input.current?.click()}>{t('選擇檔案…','Choose files…')}</button>
   </div>
   {rows.length===0?<p className="li-empty">{t('尚未選擇檔案。','No files chosen yet.')}</p>:
   <ul className="li-list">{rows.map(row=>{
    const s=row.summary
    return <li key={row.key} className={'li-row li-'+row.status}>
     <div className="li-main">
      <strong className="li-title">{displayTitle(s,row.name,untitled)}</strong>
      <span className="li-file">{row.name} · {sizeText(row.size)}</span>
      {s&&<span className="li-facts">{facts(t,s,en).join(' · ')}</span>}
      {row.status==='reading'&&<span className="li-state">{t('讀取中…','Reading…')}</span>}
      {row.status==='importing'&&<span className="li-state">{t('匯入中…','Importing…')}</span>}
      {row.error&&<span className="li-error" role="alert">{errorText(t,row.error)}</span>}
      {row.note&&<span className="li-note success">{row.note}</span>}
     </div>
     <div className="li-actions">
      {row.status==='ready'&&<button onClick={()=>importRow(row)}>{t('匯入','Import')}</button>}
      {row.status==='imported'&&<button className="primary" onClick={()=>open(row.draft)}>{t('開啟','Open')}</button>}
      {row.status!=='reading'&&row.status!=='importing'&&<button className="li-remove" title={t('從清單移除','Remove from list')} aria-label={t('從清單移除','Remove from list')} onClick={()=>remove(row.key)}>×</button>}
     </div>
    </li>})}</ul>}
   <div className="row">
    <button disabled={working} onClick={close}>{t('關閉','Close')}</button>
    <button className="primary" disabled={working||!ready} onClick={importAll}>{ready>1?t(`全部匯入（${ready}）`,`Import all (${ready})`):t('匯入','Import')}</button>
   </div>
  </div>
 </Modal>
}
