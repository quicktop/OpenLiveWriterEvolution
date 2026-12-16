import {DialogClose} from './DialogClose.jsx'
import React, {useEffect, useRef, useState} from 'react'
import {TEMPLATE_FILE_LIMIT, exportTemplates, importTemplates, loadTemplates, renderTemplate,
 saveTemplates, starterTemplates, templateVariables} from './templates.js'
import './templates.css'

export function Templates({t, close, apply, html}) {
 const dialog = useRef(null)
 const [library, setLibrary] = useState(() => {
  try { return loadTemplates(window.localStorage) }
  catch { return null }
 })
 const [selected, select] = useState(0)
 const [values, setValues] = useState({})
 const [editing, setEditing] = useState(null)
 const [message, setMessage] = useState('')
 const [busy, setBusy] = useState(false)
 const starters = starterTemplates(t)
 const current = [...starters, ...(library ?? [])][selected]
 const customIndex = selected - starters.length
 const variables = templateVariables(current)
 const preview = renderTemplate(current, values)

 useEffect(() => {
  const element = dialog.current
  element.showModal()
  return () => element.close()
 }, [])

 function choose(index) {
  select(index)
  setValues({})
  setMessage('')
 }

 function update(entries) {
  setLibrary(saveTemplates(window.localStorage, entries))
 }

 function save(event) {
  event.preventDefault()
  const entries = [...library]
  const index = editing.index ?? entries.length
  entries[index] = {name: editing.name, html: editing.html}
  try {
   update(entries)
   choose(starters.length + index)
   setEditing(null)
  } catch {
   setMessage(t('無法儲存範本。請檢查名稱、HTML、變數格式或儲存空間。', 'Could not save the template. Check its name, HTML, variable syntax or available storage.'))
  }
 }

 function remove() {
  if (!window.confirm(t('刪除這份自訂範本？', 'Delete this custom template?'))) return
  try {
   update(library.filter((_, index) => index !== customIndex))
   choose(0)
  } catch {
   setMessage(t('無法刪除範本。', 'Could not delete the template.'))
  }
 }

 async function importFile(event) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  setBusy(true)
  try {
   if (file.size > TEMPLATE_FILE_LIMIT) throw new Error('file too large')
   const imported = importTemplates(await file.text())
   const entries = [...library]
   for (const entry of imported) {
    if (!entries.some(item => item.name === entry.name && item.html === entry.html)) entries.push(entry)
   }
   update(entries)
   const added = entries.length - library.length
   setMessage(t(`已新增 ${added} 份範本。`, `Templates added: ${added}.`))
  } catch {
   setMessage(t('匯入失敗。請檢查 JSON、HTML 或範本庫大小。', 'Import failed. Check the JSON, HTML or library size.'))
  } finally {
   setBusy(false)
  }
 }

 function download() {
  const blob = new Blob([exportTemplates(library)], {type: 'application/json'})
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'article-templates.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
 }

 async function applyTemplate() {
  const question = html?.trim()
   ? t('要以這份範本覆蓋目前文章的全部內容嗎？', 'Replace the entire current article with this template?')
   : t('將這份範本套用到文章？', 'Apply this template to the article?')
  if (!window.confirm(question)) return
  setBusy(true)
  try {
   await apply(preview)
   close()
  } catch {
   setMessage(t('無法套用範本。', 'Could not apply the template.'))
  } finally {
   setBusy(false)
  }
 }

 return <dialog className="article-templates" ref={dialog} aria-labelledby="article-template-heading"
  onCancel={event => {event.preventDefault(); if (!busy) close()}}><DialogClose close={close} locked={busy}/>
  <h2 id="article-template-heading">{t('文章範本', 'Article templates')}</h2>
  {library === null && <p role="alert">{t('無法讀取自訂範本庫。', 'Could not read the custom template library.')}</p>}
  {editing ? <form onSubmit={save}>
   <label>{t('名稱', 'Name')}<input required maxLength={100} value={editing.name}
    onChange={event => setEditing({...editing, name: event.target.value})}/></label>
   <label>{t('範本 HTML', 'Template HTML')}<textarea required rows={10} maxLength={16000} value={editing.html}
    onChange={event => setEditing({...editing, html: event.target.value})}/></label>
   <p>{t('可使用基本文章標籤，以及文字變數 {{name}}。HTML 屬性、連結及媒體不適用。',
    'Use basic article tags and text variables such as {{name}}. Attributes, links and media are unsupported.')}</p>
   <div className="article-template-actions">
    <button type="submit">{t('儲存範本', 'Save template')}</button>
    <button type="button" onClick={() => {setEditing(null); setMessage('')}}>{t('取消編輯', 'Cancel editing')}</button>
   </div>
  </form> : <fieldset disabled={busy}>
   <label>{t('範本', 'Template')}
    <select value={selected} onChange={event => choose(Number(event.target.value))}>
     <optgroup label={t('內建', 'Built-in')}>
      {starters.map((item, index) => <option key={index} value={index}>{item.name}</option>)}
     </optgroup>
     {library?.length > 0 && <optgroup label={t('自訂', 'Custom')}>
      {library.map((item, index) => <option key={index} value={starters.length + index}>{item.name}</option>)}
     </optgroup>}
    </select>
   </label>
   {library !== null && <div className="article-template-actions">
    <button type="button" onClick={() => {setMessage(''); setEditing({name: '', html: ''})}}>{t('新增範本', 'New template')}</button>
    <button type="button" onClick={() => {setMessage(''); setEditing({...current, index: customIndex >= 0 ? customIndex : undefined})}}>
     {customIndex >= 0 ? t('編輯範本', 'Edit template') : t('建立自訂副本', 'Customize a copy')}
    </button>
    {customIndex >= 0 && <button type="button" onClick={remove}>{t('刪除範本', 'Delete template')}</button>}
   </div>}
   {variables.map(name => <label key={name}>{name}
    <input maxLength={2000} value={Object.hasOwn(values, name) ? values[name] : ''}
     onChange={event => setValues({...values, [name]: event.target.value})}/>
   </label>)}
   <h3>{t('預覽', 'Preview')}</h3>
   <div className="article-template-preview" dangerouslySetInnerHTML={{__html: preview}}/>
   <div className="article-template-actions">
    <button type="button" onClick={applyTemplate}>{t('套用範本', 'Apply template')}</button>
    {library !== null && <>
     <button type="button" disabled={!library.length} onClick={download}>{t('匯出自訂範本', 'Export custom templates')}</button>
     <label>{t('匯入自訂範本', 'Import custom templates')}
      <input type="file" accept=".json,application/json" onChange={importFile}/>
     </label>
    </>}
   </div>
  </fieldset>}
  {message && <p role="status">{message}</p>}
  <button type="button" disabled={busy} onClick={close}>{t('關閉', 'Close')}</button>
 </dialog>
}
