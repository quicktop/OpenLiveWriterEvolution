import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal, defaultSettings, readFile} from './Picture.jsx'
import {watermarkImages} from './PictureBatch.jsx'
import {dataUrlBytes, formatBytes, LIMITS} from './picture-tools.js'
import {isAttachment} from './parts.js'
import {arrangeImages, attachmentReferences, canGroupImages, editImages, repairImageSource, replacementPatches, scanImages, storeWatermarks} from './image-manager.js'
import {localImagePreview, referenceCounts, verifiedAssociations} from './staging-recovery.js'
import {canExportImage, DEFAULT_IMAGE_NAME_RULE, exportLocalImage, imageNameFromRule, seoImageStem} from './image-export.js'
import {clipboardOptions} from './preferences.js'
import './ImageManager.css'

function PictureRow({uid, number, row, t, file, status, urls, duplicate, proofs, repair, selected, select, edit, up, down, suggestedName, exportCopy}) {
  const [size, setSize] = useState('')
  const [name, setName] = useState(null)
  const preview = localImagePreview(row.src)
  const bytes = file?.bytes ?? (row.src.startsWith('data:') ? dataUrlBytes(row.src) : undefined)
  return <li className="image-manager-row" data-row={uid}>
    <label className="image-manager-preview">
      <input type="checkbox" checked={selected} onChange={select} aria-label={t(`選取圖片 ${number}`, `Select image ${number}`)}/>
      {preview && <img src={preview} alt="" loading="lazy" referrerPolicy="no-referrer"
        onLoad={event=>setSize(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)}/>}
    </label>
    <div className="image-manager-fields">
      <div className="image-manager-path">{file?.path || (row.src.startsWith('data:') ? t('內嵌圖片', 'Embedded image') : row.src || t('缺少圖片來源', 'Missing image source'))}</div>
      <div>{[size, bytes === undefined ? '' : formatBytes(bytes), status].filter(Boolean).join(' · ')}</div>
      {urls.length > 0 && <div>
        {t('已記錄的遠端網址', 'Recorded remote URLs')}
        <ul>{urls.map(url=><li className="image-manager-path" key={url}>{url}</li>)}</ul>
      </div>}
      {duplicate > 1 && <div>{t('相同來源的圖片次數','Images with the same source')} · {duplicate}</div>}
      {proofs.length > 0 && <details>
        <summary>{t('本機和已驗證的遠端圖片','Local and verified remote images')}</summary>
        {proofs.map(({local,remote})=><div className="image-manager-path" key={local+' '+remote}>
          <div>{t('本機附件','Local attachment')} · {local}</div>
          <div>{t('遠端網址','Remote URL')} · {remote}</div>
          <div className="image-manager-comparison">
            <figure><img src={local} alt=""/><figcaption>{t('本機','Local')}</figcaption></figure>
            <figure><img src={local} alt=""/><figcaption>{t('遠端（驗證時的相同位元組）','Remote (same bytes at verification)')}</figcaption></figure>
          </div>
        </div>)}
      </details>}
      {repair && <button type="button" onClick={repair}>
        {isAttachment(row.src) ? t('用已驗證的遠端網址修復','Repair with verified remote URL') :
          t('用已驗證的附件修復失效網址','Repair broken URL with verified attachment')}
      </button>}
      <label>{t('替代文字', 'ALT')}<input value={row.alt} onChange={event=>edit({alt:event.target.value})}/></label>
      <label>{t('標題', 'Title')}<input value={row.title} onChange={event=>edit({title:event.target.value})}/></label>
      {row.canCaption && <label>{t('圖說', 'Caption')}<input value={row.captionText} onChange={event=>edit({caption:event.target.value})}/></label>}
      {row.canCaption && row.richCaption && <small>{t('這段圖說含有連結或格式，修改後只會保留純文字。', 'This caption has links or formatting. Editing it keeps plain text only.')}</small>}
      {row.captionImage && <small>{t('圖說內含圖片，請在原始碼中編輯。', 'The caption contains a picture. Edit it in source view.')}</small>}
      {exportCopy && <div className="image-manager-export">
        <label>{t('匯出檔名', 'Export filename')}<input value={name ?? suggestedName}
          onChange={event=>setName(event.target.value)}/></label>
        <button type="button" disabled={!(name ?? suggestedName).trim()} onClick={()=>exportCopy(seoImageStem(name ?? suggestedName))}>
          {t('以此檔名儲存副本', 'Save named copy')}
        </button>
      </div>}
    </div>
    <div className="image-manager-move">
      <button type="button" data-move="up" disabled={!up} onClick={up || undefined} aria-label={t(`上移圖片 ${number}`, `Move image ${number} up`)}>↑</button>
      <button type="button" data-move="down" disabled={!down} onClick={down || undefined} aria-label={t(`下移圖片 ${number}`, `Move image ${number} down`)}>↓</button>
    </div>
  </li>
}

export function ImageManager({t, draft, apply, close, exportImages}) {
  const [base] = useState(()=>({id:draft.id, html:draft.html}))
  const [html, setHtml] = useState(base.html)
  const [patches, setPatches] = useState(()=>new Map())
  const [selected, setSelected] = useState(()=>new Set())
  const [info, setInfo] = useState(null)
  const [diskError, setDiskError] = useState(false)
  const [alt, setAlt] = useState('')
  const [title, setTitle] = useState('')
  const [mark, setMark] = useState('')
  const [busy, setBusy] = useState(false)
  const [replacementFiles, setReplacementFiles] = useState([])
  const [filePickerVersion, setFilePickerVersion] = useState(0)
  const [notice, setNotice] = useState(null)
  const [nameRule, setNameRule] = useState(DEFAULT_IMAGE_NAME_RULE)
  const [directory, setDirectory] = useState('')
  const rows = useMemo(()=>scanImages(html), [html])
  // Source offsets change on every rewrite; these keep row state with its picture.
  const [uids, setUids] = useState(()=>rows.map((_,index)=>index))
  const list = useRef(null)
  const moved = useRef(null)
  useLayoutEffect(()=>{
    if (!moved.current) return
    const {uid, direction} = moved.current
    moved.current = null
    const row = list.current?.querySelector(`[data-row="${uid}"]`)
    const button = [direction, direction === 'up' ? 'down' : 'up']
      .map(name=>row?.querySelector(`[data-move="${name}"]`)).find(node=>node && !node.disabled)
    button?.focus()
  }, [html])
  const counts = referenceCounts(rows.map(row=>row.src))
  const verified = verifiedAssociations.forDraft(base.id)
  const checked = rows.filter(row=>selected.has(row.id))
  const stale = draft.id !== base.id || draft.html !== base.html
  const result = ()=>editImages(html, rows, patches)

  useEffect(()=>{
    let active = true
    clipboardOptions(localStorage.getItem('writerAccount')).then(options=>{
      if(active) setDirectory(previous=>previous || options.exportDirectory || '')
    })
    return ()=>{active = false}
  }, [])

  async function exportCopy(src, name) {
    setBusy(true)
    setNotice(null)
    try {
      const path = await exportLocalImage(invoke, {src, directory, name})
      setNotice([`已儲存副本到 ${path}`, `Saved copy to ${path}`])
    } catch {
      setNotice(['無法儲存副本，請檢查圖片和本機資料夾。', 'Could not save the copy. Check the image and local folder.'])
    } finally {
      setBusy(false)
    }
  }

  useEffect(()=>{
    let active = true
    setInfo(null)
    setDiskError(false)
    const references = attachmentReferences(html, rows)
    const sources = [...new Set(rows.map(row=>row.src).filter(src=>/^https?:\/\//i.test(src)))]
    invoke('image_inventory', {id:base.id, references, sources}).then(
      value=>{if(active) setInfo(value)},
      ()=>{if(active) setDiskError(true)})
    return ()=>{active = false}
  }, [base.id, html, rows])

  function update(targets, patch) {
    setPatches(previous=>{
      const next = new Map(previous)
      for (const row of targets) next.set(row.id, {...next.get(row.id), ...patch})
      return next
    })
  }

  function commitArrangement(indices, arranged, gallery) {
    const edited = result()
    const current = scanImages(edited)
    const target = indices.map(index=>current[index])
    if (target.some(row=>!row)) return
    const sorted = [...target].sort((a,b)=>a.id-b.id)
    if (!canGroupImages(edited, sorted)) return
    setHtml(arrangeImages(edited, arranged.map(index=>current[index]), gallery))
    setUids(previous=>{
      const next = [...previous]
      ;[...indices].sort((a,b)=>a-b).forEach((position,i)=>{next[position] = previous[arranged[i]]})
      return next
    })
    setPatches(new Map())
    setSelected(new Set())
  }

  async function replaceImages() {
    setBusy(true)
    setNotice(null)
    try {
      const replacements = await replacementPatches(checked, replacementFiles, readFile,
        src=>invoke('save_attachment', {src}), LIMITS.fileBytes)
      const combined = new Map(patches)
      for (const [id, patch] of replacements) combined.set(id, {...combined.get(id), ...patch})
      setHtml(editImages(html, rows, combined))
      setPatches(new Map())
      setSelected(new Set())
      setReplacementFiles([])
      setFilePickerVersion(version=>version+1)
      setNotice(['已暫存替換結果。請套用至文章。', 'Replacements are ready. Apply them to the article.'])
    } catch {
      setNotice(['無法儲存替換圖片。請確認檔案格式及大小。', 'Could not save replacement images. Check the file formats and sizes.'])
    } finally {
      setBusy(false)
    }
  }

  async function watermark() {
    setBusy(true)
    setNotice(null)
    try {
      const {patches: saved, failed} = await storeWatermarks(checked,
        images=>watermarkImages(images, {...defaultSettings(images[0].src), mark:mark.trim()}, {keep:false}),
        src=>invoke('save_attachment', {src}))
      setHtml(editImages(html, rows, saved))
      // Offsets can change after replacing the source. Rebase pending text edits by row order.
      const updated = scanImages(editImages(html, rows, saved))
      setPatches(new Map(rows.flatMap((row, index)=>patches.has(row.id) && updated[index] ?
        [[updated[index].id, patches.get(row.id)]] : [])))
      setSelected(new Set())
      setNotice(failed ? [`${failed} 張圖片未能加上浮水印。`, `${failed} images could not be watermarked.`] :
        ['已加上浮水印。', 'Watermarks added.'])
    } catch {
      setNotice(['無法加上浮水印。', 'Could not add watermarks.'])
    } finally {
      setBusy(false)
    }
  }

  return <Modal close={close} locked={busy}>
    <section className="image-manager" aria-label={t('圖片管理', 'Image manager')}>
      <h2>{t('圖片管理', 'Image manager')}</h2>
      {exportImages&&<button disabled={busy||stale} onClick={async()=>{setBusy(true);try{setNotice(await exportImages(result()))}finally{setBusy(false)}}}>{t('依文章匯出圖片','Export post images')}</button>}
      {stale && <p role="alert">{t('文章已變更。請重新開啟圖片管理。', 'The article has changed. Reopen Image manager.')}</p>}
      {diskError && <p role="alert">{t('無法讀取附件清單。', 'Could not read the attachment inventory.')}</p>}
      <fieldset disabled={busy || stale}>
        <legend>{t('批次編輯', 'Batch edit')}</legend>
        <button type="button" disabled={!rows.length} onClick={()=>setSelected(new Set(checked.length === rows.length ? [] : rows.map(row=>row.id)))}>
          {rows.length && checked.length === rows.length ? t('取消全選', 'Clear selection') : t('全選', 'Select all')}
        </button>
        <label>{t('替代文字', 'ALT')} <input value={alt} onChange={event=>setAlt(event.target.value)}/></label>
        <button type="button" disabled={!checked.length} onClick={()=>update(checked,{alt})}>{t('套用替代文字', 'Set ALT')}</button>
        <label>{t('標題', 'Title')} <input value={title} onChange={event=>setTitle(event.target.value)}/></label>
        <button type="button" disabled={!checked.length} onClick={()=>update(checked,{title})}>{t('套用標題', 'Set title')}</button>
        <button type="button" disabled={!canGroupImages(html, checked)} onClick={()=>{
          const indices = checked.map(row=>rows.indexOf(row))
          commitArrangement(indices, indices, true)
        }}>{t('將相鄰的圖片合成圖庫', 'Group adjacent images into gallery')}</button>
        <label>{t('浮水印文字', 'Watermark text')} <input value={mark} onChange={event=>setMark(event.target.value)}/></label>
        <button type="button" disabled={!mark.trim() || !checked.length || checked.length > LIMITS.batch || checked.some(row=>!row.canWatermark)}
          onClick={watermark}>{t('加上浮水印', 'Add watermark')}</button>
      </fieldset>
      <fieldset disabled={busy || stale}>
        <legend>{t('批次替換圖片', 'Batch replace images')}</legend>
        <p>{t('選擇一個檔案以替換所有勾選的圖片，或依文章順序為每張勾選的圖片選擇一個檔案。', 'Choose one file for all selected images, or one file per selected image in article order.')}</p>
        {checked.some(row=>!row.canReplace) && <p>{t('請取消勾選使用 picture 或 srcset 的圖片。', 'Deselect images that use picture or srcset.')}</p>}
        <label>{t('替換檔案', 'Replacement files')} <input key={filePickerVersion} type="file" multiple
          accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
          onChange={event=>setReplacementFiles(Array.from(event.target.files))}/></label>
        {replacementFiles.length > 0 && <ol>{replacementFiles.map((file,index)=><li key={index}>{file.name}</li>)}</ol>}
        <button type="button" disabled={!checked.length || checked.some(row=>!row.canReplace) ||
          (replacementFiles.length !== 1 && replacementFiles.length !== checked.length)}
          onClick={replaceImages}>{t('替換勾選的圖片', 'Replace selected images')}</button>
      </fieldset>
      <fieldset className="image-manager-naming" disabled={busy || stale}>
        <legend>{t('SEO 檔名與本機匯出', 'SEO filenames and local export')}</legend>
        <label>{t('檔名規則', 'Filename rule')}<input value={nameRule} onChange={event=>setNameRule(event.target.value)}/></label>
        <small>{t('可使用 {alt} 替代文字、{title} 圖片標題、{article} 文章標題、{seq} 圖片序號。', 'Use {alt} for alt text, {title} for the image title, {article} for the article title, or {seq} for the image number.')}</small>
        <label>{t('本機資料夾路徑', 'Local folder path')}<input value={directory} onChange={event=>setDirectory(event.target.value)}/></label>
      </fieldset>
      {busy && <p role="status">{t('正在處理圖片…', 'Processing images…')}</p>}
      {notice && <p role="status">{t(...notice)}</p>}
      <fieldset disabled={busy || stale}>
        <legend>{t('文章圖片', 'Article images')}</legend>
        {!rows.length && <p>{t('文章沒有圖片。', 'This article has no images.')}</p>}
        <ul ref={list}>{rows.map((row, index)=>{
          const missing = info?.missing.includes(row.src)
          const url = info?.uploaded[row.src]
          const urls = info?.associations?.[row.src] ?? []
          const status = missing ? t('附件遺失', 'Missing attachment') :
            url ? t('已有上傳紀錄', 'Recorded upload') : t('上傳狀態不明', 'Upload status unknown')
          const patch = patches.get(row.id)
          const current = {...row, ...patch, captionText:patch?.caption ?? row.captionText}
          const proofs = verified.filter(pair=>(pair.remote === row.src || pair.local === row.src) &&
            Object.hasOwn(info?.files ?? {},pair.local))
          const replacement = repairImageSource(row,info,verified)
          const repair = replacement && (() => {
            if (stale || busy) return
            const prompt = t('要修復此圖片來源嗎？請確認替換後再套用至文章。','Repair this broken image source? Confirm the replacement, then apply it to the article.')
            if (window.confirm(prompt+'\n\n'+row.src+' → '+replacement)) update([row],{src:replacement})
          })
          const swap = other=>canGroupImages(html, rows.slice(Math.min(index, other), Math.max(index, other)+1)) ?
            ()=>{
              moved.current = {uid:uids[index], direction:other < index ? 'up' : 'down'}
              commitArrangement([index,other],[other,index],false)
            } : undefined
          return <PictureRow key={`${uids[index]}:${row.src.startsWith('data:') ? 'embedded' : row.src}`}
            uid={uids[index]} number={index+1}
            row={current} t={t}
            suggestedName={imageNameFromRule(nameRule,{alt:current.alt,title:current.title,article:draft.title,index:index+1})}
            exportCopy={directory.trim()&&canExportImage(current.src)?name=>exportCopy(current.src,name):null}
            file={info?.files[row.src]} status={status} urls={urls}
            duplicate={counts.get(row.src)} proofs={proofs} repair={patch?.src ? null : repair}
            selected={selected.has(row.id)} select={()=>setSelected(previous=>{
              const next = new Set(previous)
              if (!next.delete(row.id)) next.add(row.id)
              return next
            })} edit={patch=>update([row],patch)} up={index > 0 && swap(index-1)} down={index+1 < rows.length && swap(index+1)}/>
        })}</ul>
      </fieldset>
      {info?.pending && <p>{t('上一次發佈仍待確認。', 'The last publish attempt is pending confirmation.')}</p>}
      {info?.missing.length > 0 && <details><summary>{t('找不到的本機附件', 'Missing local attachments')} ({info.missing.length})</summary>
        <ul>{info.missing.map(src=><li className="image-manager-path" key={src}>{src}</li>)}</ul>
      </details>}
      {info?.unused.length > 0 && <details><summary>{t('本文未引用的本機附件', 'Local attachments unused by this article')} ({info.unused.length})</summary>
        <ul>{info.unused.map(src=><li className="image-manager-path" key={src}>{info.files[src].path} · {formatBytes(info.files[src].bytes)}</li>)}</ul>
      </details>}
      <footer>
        <button type="button" disabled={busy} onClick={close}>{t('取消', 'Cancel')}</button>
        <button type="button" disabled={busy || stale} onClick={()=>apply(result())}>{t('套用至文章', 'Apply to article')}</button>
      </footer>
    </section>
  </Modal>
}

export default ImageManager
