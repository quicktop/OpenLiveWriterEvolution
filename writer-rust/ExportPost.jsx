import {DialogClose} from './DialogClose.jsx'
import React, {useEffect, useRef, useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import DOMPurify from 'dompurify'
import {articleArchive, exportName, formatArticle, missingList, prepareArticle, PRINT_TAGS} from './export-post.js'
import './export-post.css'

function download(name, blob) {
 const url = URL.createObjectURL(blob)
 const link = document.createElement('a')
 link.href = url
 link.download = name
 document.body.append(link)
 link.click()
 link.remove()
 setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

async function printArticle(title, html) {
 const sheet = document.createElement('div')
 sheet.className = 'export-post-print'
 const heading = document.createElement('h1')
 heading.textContent = title
 if (title) sheet.append(heading)
 sheet.append(DOMPurify.sanitize(html, {
  RETURN_DOM_FRAGMENT:true,
  ALLOWED_TAGS:PRINT_TAGS,
  ALLOWED_ATTR:['src', 'alt', 'colspan', 'rowspan', 'start'],
  ALLOW_DATA_ATTR:false,
  ALLOW_ARIA_ATTR:false
 }))
 document.body.append(sheet)
 try {
  await Promise.all(Array.from(sheet.querySelectorAll('img'), image => image.decode().catch(() => {})))
  document.body.classList.add('export-post-printing')
  window.print()
 } finally {
  document.body.classList.remove('export-post-printing')
  sheet.remove()
 }
}

export function ExportPost({t, draft, close}) {
 const dialog = useRef(null)
 const running = useRef(false)
 const [busy, setBusy] = useState(false)
 const [message, setMessage] = useState('')
 useEffect(() => {
  const element = dialog.current
  element.showModal()
  return () => element.close()
 }, [])

 async function run(format) {
  if (running.current) return
  running.current = true
  setBusy(true)
  setMessage('')
  try {
   const print = format === 'pdf'
   const title = draft?.title ?? ''
   const {html, files} = await prepareArticle(draft?.html, src => invoke('read_attachment', {src}), print)
   if (print) {
    // Close the top-layer modal while the print snapshot is taken.
    const element = dialog.current
    if (!element) return
    element.close()
    try { await printArticle(title, html) }
    finally { if (element.isConnected) element.showModal() }
   } else {
    const name = exportName(title)
    const filename = `${name}.${format}`
    const article = formatArticle(format, title, html, t('zh-Hant', 'en'))
    if (files.size) download(`${name}-${format}.zip`, articleArchive(filename, article, files))
    else download(filename, new Blob([article], {type:format === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8'}))
    setMessage(t('已啟動下載。', 'Download started.'))
   }
  } catch (error) {
   setMessage(error?.message === 'size'
    ? t('附件總大小超過匯出上限。', 'The attachments exceed the export size limit.')
    : error?.missing
     ? t(`無法匯出文章：${error.missing.length} 個本機圖片附件遺失或無法讀取（${missingList(error.missing)}）。請重新插入或移除這些圖片後再試一次。`,
      `Export failed: ${error.missing.length} local image attachment(s) are missing or unreadable (${missingList(error.missing)}). Reinsert or remove them and try again.`)
     : t('無法匯出文章。請確認本機附件仍可讀取後再試一次。', 'Export failed. Verify that local attachments are available and try again.'))
  } finally {
   running.current = false
   setBusy(false)
  }
 }

 return <dialog ref={dialog} aria-labelledby="export-post-title" onCancel={event => {
  event.preventDefault()
  if (!running.current) close()
 }}><DialogClose close={()=>{if(!running.current)close()}} locked={busy}/>
  <h2 id="export-post-title">{t('匯出文章', 'Export article')}</h2>
  <p>{t('含本機附件時，HTML 和 Markdown 會以 ZIP 下載。PDF 可在列印視窗中儲存，並會嵌入本機圖片。', 'HTML and Markdown download as a ZIP when the article includes local attachments. Choose Save as PDF in the print dialog. Local images are embedded.')}</p>
  <div className="row export-post-actions">
   <button disabled={busy} onClick={() => run('html')}>HTML</button>
   <button disabled={busy} onClick={() => run('md')}>Markdown</button>
   <button disabled={busy} onClick={() => run('pdf')}>{t('列印／PDF', 'Print / PDF')}</button>
   <button disabled={busy} onClick={close}>{t('關閉', 'Close')}</button>
  </div>
  <p role="status">{busy ? t('正在準備匯出…', 'Preparing export…') : message}</p>
 </dialog>
}
