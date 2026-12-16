import {DialogClose} from './DialogClose.jsx'
import React, { useEffect, useId, useRef, useState } from 'react'
import { blockTemplateHtml, blockTemplates } from './block-templates.js'
import './BlockTemplates.css'

export function BlockTemplates({ t, close, insert }) {
  const dialogRef = useRef(null)
  const titleId = useId()
  const [selected, setSelected] = useState(blockTemplates[0].id)
  const [edits, setEdits] = useState({})
  const [failed, setFailed] = useState(false)
  const template = blockTemplates.find(({ id }) => id === selected)
  const values = Object.fromEntries(template.fields.map(([key], index) =>
    [key, edits[selected]?.[key] ?? t(...template.defaults[index])]))
  const headings = selected === 'pros-cons' ? [t('優點', 'Pros'), t('缺點', 'Cons')] : []
  const html = blockTemplateHtml(selected, values, { headings })
  const preview = blockTemplateHtml(selected, values, { headings, preview: true })

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog.open) return
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
  }, [])

  function edit(key, value) {
    setEdits(previous => ({ ...previous, [selected]: { ...previous[selected], [key]: value } }))
    setFailed(false)
  }

  function submit(event) {
    event.preventDefault()
    if (!html) return
    if (insert(html) === false) {
      setFailed(true)
      return
    }
    close()
  }

  return (
    <dialog ref={dialogRef} className="block-templates" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); close() }}><DialogClose close={close}/>
      <form onSubmit={submit}>
        <h2 id={titleId}>{t('插入區塊範本', 'Insert block template')}</h2>
        <label>
          {t('範本', 'Template')}
          <select value={selected} onChange={event => { setSelected(event.target.value); setFailed(false) }}>
            {blockTemplates.map(({ id, label }) => <option key={id} value={id}>{t(...label)}</option>)}
          </select>
        </label>
        {template.fields.map(([key, label, type]) => (
          <label key={key}>
            {t(...label)}
            {type === 'multiline'
              ? <textarea rows={2} value={values[key]} onChange={event => edit(key, event.target.value)} />
              : <input type={type ?? 'text'} value={values[key]} onChange={event => edit(key, event.target.value)} />}
          </label>
        ))}
        {!html && <p role="status">{t('請輸入連結文字及有效的 HTTP 或 HTTPS 網址。', 'Enter link text and a valid HTTP or HTTPS URL.')}</p>}
        <section aria-label={t('預覽', 'Preview')} className="block-templates-preview">
          <h3>{t('預覽', 'Preview')}</h3>
          <div dangerouslySetInnerHTML={{ __html: preview }} />
        </section>
        {failed && <p role="alert">{t('無法插入區塊。', 'The block could not be inserted.')}</p>}
        <footer>
          <button type="button" onClick={close}>{t('取消', 'Cancel')}</button>
          <button type="submit" disabled={!html}>{t('插入', 'Insert')}</button>
        </footer>
      </form>
    </dialog>
  )
}
