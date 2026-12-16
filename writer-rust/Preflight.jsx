import {DialogClose} from './DialogClose.jsx'
import React, {useEffect, useId, useRef, useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {checkPreflight} from './preflight.js'
import './preflight.css'

const messages = {
 missingTitle:['文章沒有標題。','The post has no title.'],
 emptyBody:['內文沒有可見內容。','The post has no visible body content.'],
 bodyToken:['內文含有未替換的範本變數。','The body contains an unresolved template variable.'],
 metadataToken:['發佈欄位含有未替換的範本變數。','A publishing field contains an unresolved template variable.'],
 metadata:['進階發佈設定有無效值。','An advanced publishing field has an invalid value.'],
 slug:['代稱不可超過 200 字或包含控制字元、/、? 或 #。','The slug must be at most 200 characters and cannot contain controls, /, ? or #.'],
 slugSpace:['代稱含有空格，WordPress 可能會將其改寫。','The slug contains spaces that WordPress may rewrite.'],
 seo:['SEO 設定有無效值。','An SEO setting has an invalid value.'],
 seo_title:['SEO 標題有無效值。','The SEO title is invalid.'],
 seo_description:['SEO 描述有無效值。','The SEO description is invalid.'],
 seo_focus:['SEO 焦點關鍵字有無效值。','The SEO focus keyword is invalid.'],
 seo_canonical:['SEO 正規網址無效。','The SEO canonical URL is invalid.'],
 noindex:['已要求搜尋引擎不要將文章編入索引。','Search engines are asked to keep this post out of their index.'],
 html:['HTML 有語法錯誤，瀏覽器可能會自動修正。','The HTML has syntax errors that the browser may repair.'],
 headingOrder:['標題層級有跳級。','The heading hierarchy skips a level.'],
 headingCount:['內文有多個 H1 標題。','The body contains multiple H1 headings.'],
 alt:['缺少替代文字屬性。裝飾圖片可使用空的替代文字。','The alt attribute is missing. Use empty alt text for a decorative image.'],
 imageData:['內嵌圖片無效、格式不支援，或超過 12 MB。','The embedded image is invalid, unsupported, or larger than 12 MB.'],
 imageSource:['圖片來源缺失或無法發佈。','The image source is missing or cannot be published.'],
 imageRelative:['相對圖片網址在網站上可能無法顯示。','The relative image URL may fail on the published site.'],
 imageSrcset:['圖片只有 srcset，請確認其中的網址可在網站上使用。','The image uses srcset without src. Verify that its URLs work on the site.'],
 imageMarkup:['發佈程式無法讀取 HTML 中的圖片來源。','The publisher could not extract an image source from the HTML.'],
 attachment:['本機附件遺失、損毀或無法讀取。','The local attachment is missing, damaged or unreadable.'],
 attachmentUnchecked:['無法檢查本機附件。','The local attachment could not be checked.'],
 link:['連結為空、格式不正確或只在本機有效。','The link is empty, malformed or only usable locally.'],
 linkUnsafe:['連結含有不安全的網址配置。','The link uses an unsafe URL scheme.'],
 anchor:['找不到此連結指向的頁內錨點。','The target of this in-page link is missing.'],
 checkFailed:['檢查無法完成。請重試。','The check could not finish. Try again.'],
}
const linkCodes = new Set(['link', 'linkUnsafe', 'anchor'])
const readAttachment = src => invoke('read_attachment', {src})

export function Preflight({t, close, draft, options, seo, proceed}) {
 const dialog = useRef(null)
 const headingId = useId()
 const [attempt, retry] = useState(0)
 const [result, setResult] = useState(null)
 const [running, setRunning] = useState(false)
 const [proceedFailed, setProceedFailed] = useState(false)
 const handoff = useRef(false)
 const title = draft?.title
 const html = draft?.html
 const current = result && result.attempt === attempt && result.title === title &&
  result.html === html && result.options === options && result.seo === seo ? result.issues : null
 const blocked = current?.some(issue => issue.severity === 'blocking')

 useEffect(() => {
  const node = dialog.current
  node.showModal()
  return () => node.close()
 }, [])
 useEffect(() => {
  let active = true
  const finish = issues => {
   if (active) setResult({issues, attempt, title, html, options, seo})
  }
  checkPreflight({draft:{title, html}, options, seo, readAttachment})
   .then(finish, () => finish([{code:'checkFailed', severity:'blocking'}]))
  return () => { active = false }
 }, [title, html, options, seo, attempt])

 async function continuePublish() {
  if (!current || blocked || handoff.current) return
  handoff.current = true
  setRunning(true)
  setProceedFailed(false)
  try {
   await proceed()
  } catch {
   setProceedFailed(true)
  } finally {
   handoff.current = false
   setRunning(false)
  }
 }

 return <dialog className="publish-preflight" ref={dialog} aria-labelledby={headingId}
  onCancel={event => { event.preventDefault(); if (!running) close() }}><DialogClose close={close} locked={running}/>
  <h2 id={headingId}>{t('發佈前檢查', 'Publish preflight')}</h2>
  <p>{t('檢查文章與本機附件。外部網址僅檢查格式。', 'Checks the post and local attachments. External URLs are checked for syntax only.')}</p>
  <p role="status">{current === null ? t('檢查中…', 'Checking…') :
   !current.length ? t('未發現問題。', 'No issues found.') :
   blocked ? t('請修正阻擋項目後再繼續。', 'Resolve blocking issues before continuing.') :
   t('有警告項目待確認，仍可繼續。', 'Review the warnings before continuing.')}</p>
  {current?.length > 0 && <ul className="publish-preflight-issues">{current.map(({severity, code, index}, row) =>
   <li key={row}>
    <strong>{severity === 'blocking' ? t('阻擋', 'Blocking') : t('警告', 'Warning')}</strong>
    <span>{index && <>{linkCodes.has(code) ? t('連結', 'Link') : t('圖片', 'Image')} {index}. </>}
     {t(...messages[code])}</span>
   </li>)}</ul>}
  {proceedFailed && <p role="alert">{t('無法繼續。請重試。', 'Could not continue. Try again.')}</p>}
  <div className="publish-preflight-actions">
   <button type="button" disabled={running} onClick={close}>{t('關閉', 'Close')}</button>
   <button type="button" disabled={!current || running} onClick={() => retry(old => old + 1)}>{t('重新檢查', 'Run again')}</button>
   {proceed && <button type="button" disabled={!current || blocked || running} onClick={continuePublish}>
    {t('繼續', 'Continue')}
   </button>}
  </div>
 </dialog>
}
