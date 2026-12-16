import React, {useEffect, useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture.jsx'
import {FORMATS, loadPresets, presetName} from './picture-tools.js'
import {loadWorkflows, newWorkflow, saveWorkflows, workflowExample} from './image-workflow.js'
import './ImageWorkflow.css'

export function ImageWorkflow({t, close}) {
  const [config, setConfig] = useState(loadWorkflows)
  const [editing, setEditing] = useState(()=>config.active || config.workflows[0]?.id || '')
  const [draft, setDraft] = useState(()=>config.workflows.find(item=>item.id === editing) ?? newWorkflow)
  const [sites, setSites] = useState([])
  const [site, setSite] = useState('')
  const [error, setError] = useState('')
  const presets = loadPresets(localStorage)
  useEffect(()=>{
    let active = true
    invoke('accounts').then(accounts=>{if (active) setSites(accounts)},
      ()=>{if (active) setError('accounts')})
    return ()=>{active = false}
  }, [])

  function persist(next) {
    try { setConfig(saveWorkflows(next)); setError(''); return true }
    catch { setError('save'); return false }
  }
  function select(id) {
    setEditing(id)
    setDraft(config.workflows.find(item=>item.id === id) ?? newWorkflow)
  }
  function patch(key, value) { setDraft(previous=>({...previous, [key]:value})) }
  function save() {
    const id = editing || crypto.randomUUID()
    const record = {...draft, id}
    const workflows = editing ? config.workflows.map(item=>item.id === id ? record : item) : [...config.workflows, record]
    if (persist({...config, workflows})) setEditing(id)
  }
  function remove() {
    const workflows = config.workflows.filter(item=>item.id !== editing)
    if (persist({...config, workflows})) select('')
  }
  function changeSite(value) {
    const rules = {...config.sites}
    if (value === 'inherit') delete rules[site]
    else rules[site] = value
    persist({...config, sites:rules})
  }
  const options = config.workflows.map(item=><option key={item.id} value={item.id}>{item.name}</option>)

  return <Modal close={close}>
    <section className="image-workflow" aria-label={t('剪貼簿圖片工作流程','Clipboard image workflows')}>
      <h2>{t('剪貼簿圖片工作流程','Clipboard image workflows')}</h2>
      <label>{t('預設工作流程','Default workflow')}
        <select value={config.active} onChange={event=>persist({...config, active:event.target.value})}>
          <option value="">{t('沿用圖片偏好設定','Use image preferences')}</option>{options}
        </select>
      </label>
      {sites.length > 0 && <fieldset>
        <legend>{t('網站規則','Site rule')}</legend>
        <label>{t('網站','Site')}<select value={site} onChange={event=>setSite(event.target.value)}>
          <option value="">{t('選擇網站','Select a site')}</option>
          {sites.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}
        </select></label>
        <label>{t('工作流程','Workflow')}<select disabled={!site}
          value={Object.hasOwn(config.sites,site) ? config.sites[site] : 'inherit'} onChange={event=>changeSite(event.target.value)}>
          <option value="inherit">{t('沿用預設工作流程','Use default workflow')}</option>
          <option value="">{t('沿用圖片偏好設定','Use image preferences')}</option>{options}
        </select></label>
      </fieldset>}
      <form onSubmit={event=>{event.preventDefault(); save()}}>
        <fieldset>
          <legend>{t('編輯工作流程','Edit workflow')}</legend>
          <label>{t('工作流程','Workflow')}<select value={editing} onChange={event=>select(event.target.value)}>
            <option value="">{t('新增工作流程','New workflow')}</option>{options}
          </select></label>
          <label>{t('名稱','Name')}<input required maxLength={80} value={draft.name} onChange={event=>patch('name',event.target.value)}/></label>
          <label><input type="checkbox" checked={draft.original} onChange={event=>patch('original',event.target.checked)}/>
            {t('保留原始圖片位元組','Keep original image bytes')}
          </label>
          <fieldset disabled={draft.original}>
            <legend>{t('圖片輸出','Image output')}</legend>
            <label>{t('最大寬度（像素）','Maximum width (px)')}
              <input type="number" min={1} max={8192} value={draft.width ?? ''} placeholder={t('原始寬度','Original width')}
                onChange={event=>patch('width',event.target.value === '' ? null : event.target.valueAsNumber)}/>
            </label>
            <label>{t('格式','Format')}<select value={draft.format} onChange={event=>patch('format',event.target.value)}>
              {FORMATS.map(format=><option key={format} value={format}>{format === 'auto' ? t('自動','Auto') : format.toUpperCase()}</option>)}
            </select></label>
            <label>{t('品質','Quality')}<input type="number" min={1} max={100} required value={draft.quality}
              onChange={event=>patch('quality',event.target.value === '' ? '' : event.target.valueAsNumber)}/></label>
            <label>{t('浮水印範本','Watermark preset')}<select value={presets.some(item=>item.id === draft.presetId) ? draft.presetId : ''}
              onChange={event=>patch('presetId',event.target.value)}>
              <option value="">{t('無','None')}</option>
              {presets.map(item=><option key={item.id} value={item.id}>{presetName(item,t)}</option>)}
            </select></label>
          </fieldset>
          <label><input type="checkbox" checked={draft.linkOriginal} onChange={event=>patch('linkOriginal',event.target.checked)}/>
            {t('連結至原圖','Link to original')}
          </label>
          <label>{t('本機匯出資料夾的絕對路徑','Absolute path to local export folder')}
            <input maxLength={1024} value={draft.exportDirectory} placeholder={t('留空以停用','Leave blank to disable')}
              onChange={event=>patch('exportDirectory',event.target.value)}/>
          </label>
          <label>{t('檔名格式','Filename pattern')}
            <input maxLength={80} value={draft.exportName} onChange={event=>patch('exportName',event.target.value)}/>
          </label>
          <small>{t('可用欄位','Available fields')} {'{title} {date} {hash} {seq}'}</small>
          <output aria-live="polite">{t('範例檔名','Example filename')} · {workflowExample(draft,site)}</output>
        </fieldset>
        <footer>
          <button type="submit" disabled={!draft.name.trim() || (!editing && config.workflows.length >= 50)}>{t('儲存工作流程','Save workflow')}</button>
          {editing && <button type="button" onClick={remove}>{t('刪除工作流程','Delete workflow')}</button>}
          <button type="button" onClick={close}>{t('關閉','Close')}</button>
        </footer>
      </form>
      {error && <p role="alert">{error === 'save' ? t('無法儲存工作流程。','Could not save workflows.') : t('無法讀取網站清單。','Could not load sites.')}</p>}
    </section>
  </Modal>
}

export default ImageWorkflow
