import React,{useEffect,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Modal} from './Picture'
import {automaticReleaseState,releasePage,setAutomaticReleaseCheck} from './diagnostics.js'
import './Diagnostics.css'

export function Diagnostics({t,close}) {
 const [info,setInfo] = useState(null)
 const [busy,setBusy] = useState(false)
 const [status,setStatus] = useState('')
 const [auto,setAuto] = useState(automaticReleaseState)
 const [manual,setManual] = useState(null)

 useEffect(() => {
  let live = true
  invoke('diagnostics_info').then(value => { if (live) setInfo(value) })
   .catch(() => { if (live) setStatus(t('無法讀取版本資訊。','Could not read build information.')) })
  const refresh = () => setAuto(automaticReleaseState())
  window.addEventListener('storage',refresh)
  return () => { live = false; window.removeEventListener('storage',refresh) }
 }, [])

 async function run(action) {
  setBusy(true)
  setStatus('')
  try { await action() }
  finally { setBusy(false) }
 }

 const exportReport = () => run(async () => {
  try {
   const directory = await invoke('storage_pick')
   if (directory) {
    await invoke('diagnostics_export',{directory})
    setStatus(t('已儲存 writer-rust-diagnostics.json。','Saved writer-rust-diagnostics.json.'))
   }
  } catch (code) {
   setStatus(code === 'exists'
    ? t('此資料夾已有同名檔案。請選擇其他資料夾。','This folder already contains the report. Choose another folder.')
    : t('無法匯出診斷報告。','Could not export the diagnostics report.'))
  }
 })

 const check = () => run(async () => {
  setManual(null)
  try { setManual(await invoke('diagnostics_release_check')) }
  catch { setStatus(t('無法確認 GitHub 發行版本。','Could not check GitHub releases.')) }
 })

 function toggle(enabled) {
  try {
   setAutomaticReleaseCheck(enabled)
   setAuto(automaticReleaseState())
  } catch {
   setStatus(t('無法儲存版本檢查設定。','Could not save the release check setting.'))
  }
 }

 const result = manual || (info && auto.result?.current === info.version ? auto.result : null)
 const url = releasePage(result?.update)
 return <Modal close={close} locked={busy}><section className="writer-diagnostics">
  <h2>{t('診斷與版本','Diagnostics and releases')}</h2>
  <section>
   <h3>{t('診斷報告','Diagnostics report')}</h3>
   {info && <p>Writer Rust {info.version} · {info.os} · {info.architecture}</p>}
   <p>{t('報告只包含程式版本、作業系統類型、處理器架構與報告格式版本。',
    'The report contains the app version, OS family, processor architecture, and report format version.')}</p>
   <button type="button" disabled={busy} onClick={exportReport}>{t('匯出 JSON…','Export JSON…')}</button>
  </section>
  <section>
   <h3>{t('Writer Rust 發行版本','Writer Rust releases')}</h3>
   <p>{t('檢查會向 GitHub 讀取公開版本清單。','Checking reads the public release list from GitHub.')}</p>
   <button type="button" disabled={busy} onClick={check}>{t('立即檢查','Check now')}</button>
   <label><input type="checkbox" checked={auto.enabled} disabled={busy}
    onChange={e => toggle(e.target.checked)}/>{t('啟動時檢查，每 24 小時最多一次','Check at startup, at most once every 24 hours')}</label>
   {result && <p aria-live="polite">{url
    ? t(`有新版本 ${result.update}。`,`Version ${result.update} is available.`)
    : t('目前沒有可用的新版本。','No newer release is available.')}</p>}
   {url && <input className="writer-release-url" readOnly value={url} aria-label={t('GitHub 發行頁面網址','GitHub release page URL')}
     onFocus={e => e.target.select()}/>}
  </section>
  <p role="status">{status}</p>
  <button type="button" disabled={busy} onClick={close}>{t('關閉','Close')}</button>
 </section></Modal>
}
