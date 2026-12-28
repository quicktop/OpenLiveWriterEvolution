// 自動儲存、版本歷史、當機復原與多視窗衝突的前端。邏輯在 autosave.js，這裡只是 React 接線。
// Autosave, version history, crash recovery and multi-window conflict UI. Logic lives in autosave.js.
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import DOMPurify from 'dompurify'
import { History as HistoryIcon, RotateCcw, Check, CloudOff, LoaderCircle, TriangleAlert, LifeBuoy, X } from 'lucide-react'
import { preview } from './format'
import { createAutosave, createJournal, createRecoveryStore, same, isBlank, planRecovery, RECOVERY_PREFIX, SAVED_KEY } from './autosave.js'
import { saveErrorText } from './recovery.js'
import './autosave.css'

const clean = (s, config) => DOMPurify.sanitize(s, config)
const storage = () => { try { return window.localStorage } catch { return null } }

/**
 * useAutosave — 取代 App 內的 save/saved/saving/busy/problem。
 * @param {object} p
 * @param {object} p.draft      目前草稿（React state）
 * @param {Function} p.setDraft React setState
 * @param {Function} p.load     (draft)=>void，把草稿放進編輯器（setDraft + newKey + setMode(0) + search('')）
 * @param {Function} p.invoke   Tauri invoke
 * @param {Function} [p.onSaved]  (Draft)=>void 更新文章清單
 * @param {Function} [p.onRemote] ()=>void 其他視窗儲存後（可重新載入清單）
 * @param {number}   [p.delay=1500]
 */
export function useAutosave({ draft, setDraft, load, invoke, onSaved, onRemote, delay = 1500 }) {
  const cb = useRef({}); cb.current = { setDraft, load, invoke, onSaved, onRemote }
  const [status, setStatus] = useState(null)
  const [recovery, setRecovery] = useState([])
  const ref = useRef(null)
  if (!ref.current) {
    let overflow
    try { overflow = createRecoveryStore(window.indexedDB) } catch {}
    const journal = createJournal({ storage: storage(), overflow, locks: navigator.locks })
    const ctl = createAutosave({
      delay, journal,
      save: d => cb.current.invoke('save', { draft: d }),
      latestOf: async id => cb.current.invoke('load_draft', { id }),
      onStatus: setStatus,
      onSaved: r => cb.current.onSaved?.(r),
      onApply: r => cb.current.setDraft(c => ({ ...c, id: r.id, revision: r.revision, updated: r.updated })),
      onBroadcast: msg => broadcast(msg),
      onStale: newest => { ctl.open(newest); cb.current.load(newest) },
    })
    ctl.open(draft)
    ref.current = { ctl, journal, channel: null }
  }
  const { ctl, journal } = ref.current
  function broadcast(msg) {
    const r = ref.current
    if (r?.channel) {
      try { r.channel.postMessage(msg); return } catch {}
    }
    try { storage()?.setItem(SAVED_KEY, JSON.stringify({ ...msg, at: Date.now() })) } catch {}
  }

  // 每次草稿變更交給控制器。Feed every draft change.
  useLayoutEffect(() => { ctl.edit(draft) }, [draft])

  const scanVersion = useRef(0)
  const scan = useCallback(async () => {
    const version = ++scanVersion.current
    const entries = await journal.scan()
    if (version === scanVersion.current) setRecovery(entries)
  }, [journal])

  useEffect(() => {
    const r = ref.current
    if (typeof BroadcastChannel === 'function') {
      try {
        r.channel = new BroadcastChannel(SAVED_KEY)
        r.channel.onmessage = e => { ctl.remote(e.data); cb.current.onRemote?.(e.data) }
      } catch {}
    }
    function onStorage(e) {
      if (e.key === SAVED_KEY && e.newValue) {
        try { const m = JSON.parse(e.newValue); ctl.remote(m); cb.current.onRemote?.(m) } catch {}
      } else if (!e.key || e.key.startsWith(RECOVERY_PREFIX)) scan()
    }
    window.addEventListener('storage', onStorage)
    journal?.beat(); scan()
    const beat = setInterval(() => { journal.beat(); scan() }, 5000)
    const checkpoint = () => { if (document.visibilityState === 'hidden') ctl.checkpoint() }
    const bye = event => {
      if (event.persisted) ctl.checkpoint()
      else { ctl.dispose(); journal.end() }
    }
    const resume = () => { journal.beat(); scan() }
    document.addEventListener('visibilitychange', checkpoint)
    window.addEventListener('pagehide', bye)
    window.addEventListener('pageshow', resume)
    return () => {
      clearInterval(beat)
      scanVersion.current++
      ctl.checkpoint()
      journal.end()
      document.removeEventListener('visibilitychange', checkpoint)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pagehide', bye)
      r.channel?.close(); r.channel = null
    }
  }, [])

  const st = status || ctl.status()
  const dirty = !same(draft, st.base) && !isBlank(draft)
  const leaving = useRef(0)

  // 離開目前文章前先儲存；失敗（衝突／錯誤）才詢問是否捨棄。
  // Save before leaving; only ask to discard when saving failed. ask(proceed) shows a confirm, proceed() discards and continues.
  async function leave(action, ask) {
    if (ctl.status().paused) return
    const token = ++leaving.current
    const session = ctl.session
    if (ctl.dirty || ctl.status().saving) await ctl.settle()
    if (token !== leaving.current || session !== ctl.session || ctl.status().paused) return // 有更新的離開要求 / superseded by a newer request
    if (!ctl.dirty) return action()
    ask(() => { if (token === leaving.current && session === ctl.session && !ctl.status().paused) { ctl.discard(); return action() } })
  }
  function open(d) { ctl.open(d); cb.current.load(d) }

  async function recover(entry, ask) {
    await leave(async () => {
      const session = ctl.session
      const token = leaving.current
      const recoverLocked = async () => {
        const e = await journal.peek(entry.key, entry)
        if (!e) return
        let newest
        if (e.id) {
          try { newest = await cb.current.invoke('load_draft', { id: e.id }) }
          catch (error) {
            if (String(error?.message ?? error) !== 'missing') return
          }
        }
        if (e.id && !await journal.peek(e.key, e)) return
        if (session !== ctl.session || token !== leaving.current || ctl.dirty || ctl.status().paused) return
        const plan = planRecovery(e, newest)
        if (plan.kind === 'same') { await journal.drop(e.key, e); return }
        ctl.open(plan.base || { id: '', revision: 0, updated: 0, title: '', html: '' })
        ctl.edit(plan.draft)
        const checkpoint = ctl.checkpoint()
        cb.current.load(plan.draft)
        if (await checkpoint) await journal.drop(e.key, e)
      }
      const locks = navigator.locks
      if (locks) await locks.request(entry.key, recoverLocked)
      else await recoverLocked()
      scan()
    }, ask)
  }
  async function dismiss(entry) {
    const drop = () => journal.drop(entry.key, entry)
    if (navigator.locks) await navigator.locks.request(entry.key, drop)
    else await drop()
    scan()
  }

  async function restore(version) {
    const session = ctl.session
    if (ctl.dirty) await ctl.flush()
    const s = ctl.status()
    if (s.session !== session || s.conflict || s.paused || ctl.dirty) return false
    const restored = { ...ctl.latest, title: version.title, html: version.html }
    ctl.edit(restored)
    cb.current.load(restored)
    return true
  }
  async function reload() {
    const draft = ctl.latest
    const session = ctl.session
    if (!draft?.id) return
    const newest = await cb.current.invoke('load_draft', { id: draft.id }).catch(() => undefined)
    if (newest && ctl.session === session && ctl.latest === draft && !ctl.status().saving) {
      ctl.discard()
      open(newest)
    }
  }

  return {
    status: st, dirty, busy: st.saving, recovery,
    open, leave, recover, dismiss, restore, reload,
    save: () => ctl.flush(),
    saveCopy: () => ctl.saveCopy(),
    overwrite: () => ctl.overwrite(),
    discard: () => ctl.discard(),
    pause: v => ctl.pause(v),
    controller: ctl,
  }
}

const time = (ms, en) => new Date(ms).toLocaleString(en ? 'en-US' : 'zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const isEn = t => t('0', '1') === '1'

// 狀態列小字 / status indicator for the footer.
export function AutosaveStatus({ auto, t }) {
  const s = auto.status, en = isEn(t)
  const recoveryWarning = auto.dirty && !s.journalOk && (
    <span role="status">? {t('無法寫入復原資料', 'Recovery storage unavailable')}</span>
  )
  if (s.conflict) return <span className="autosave warn-state"><TriangleAlert />{t('有衝突，已暫停自動儲存', 'Conflict, autosave paused')}{recoveryWarning}</span>
  if (s.paused) return <span className="autosave">{t('發布中，暫停自動儲存', 'Publishing, autosave paused')}{recoveryWarning}</span>
  if (s.saving) return <span className="autosave"><LoaderCircle className="spin" />{t('自動儲存中…', 'Saving…')}{recoveryWarning}</span>
  if (s.state === 'error') return <span className="autosave warn-state" title={s.error}><CloudOff />{saveErrorText(t, s.error)}{recoveryWarning}</span>
  if (auto.dirty) return <span className="autosave">●　{t('尚未儲存', 'Unsaved')}{s.journalOk ? '' : ' · ' + t('無法寫入復原資料', 'recovery unavailable')}</span>
  if (s.at) return <span className="autosave"><Check />{t('已自動儲存', 'Saved')} {time(s.at, en)}</span>
  return <span className="autosave"><Check />{auto.status.base?.id ? t('已儲存於本機', 'Saved locally') : t('新草稿', 'New draft')}</span>
}

// 衝突橫幅。覆蓋需按兩次。Conflict banner; overwrite needs a second click.
export function ConflictBar({ auto, t }) {
  const [armed, arm] = useState('')
  const c = auto.status.conflict
  useEffect(() => { arm('') }, [c])
  if (!c) return null
  const twice = (k, f) => () => { if (armed === k) { arm(''); f() } else arm(k) }
  return <div className="warn autosave-conflict" role="alert">
    <span>{c.kind === 'remote'
      ? t('此草稿已在其他視窗存成較新版本。你的變更尚未儲存。', 'This draft was saved in another window. Your changes are not saved.')
      : t('草稿已在其他視窗變更或刪除，未自動覆蓋。', 'Draft changed or deleted elsewhere; nothing was overwritten.')}</span>
    <button disabled={auto.busy} onClick={() => auto.saveCopy()}>{t('另存副本', 'Save a copy')}</button>
    <button disabled={auto.busy} onClick={twice('reload', () => auto.reload())}>{armed === 'reload' ? t('確定捨棄我的變更？', 'Discard my changes?') : t('載入最新版本', 'Load newest')}</button>
    <button disabled={auto.busy} onClick={twice('over', () => auto.overwrite())}>{armed === 'over' ? t('確定覆蓋？', 'Really overwrite?') : t('以我的版本覆蓋', 'Overwrite with mine')}</button>
  </div>
}

// 當機復原對話框。ask(proceed) 與 App 的捨棄確認相同。Crash-recovery dialog.
export function RecoveryDialog({ auto, t, ask }) {
  const [later, hide] = useState(false)
  if (later || !auto.recovery.length) return null
  const en = isEn(t)
  return <div className="overlay"><div role="dialog" aria-modal="true" className="autosave-recovery" aria-label={t('復原未儲存的內容', 'Recover unsaved work')}>
    <h3><LifeBuoy />{t('找到上次未儲存的內容', 'Unsaved work found')}</h3>
    <p>{t('程式可能曾異常結束。復原不會覆蓋較新的已儲存版本；若已有較新版本，會另存為新草稿。', 'The app may have closed unexpectedly. Recovering never overwrites a newer saved version; it becomes a new draft instead.')}</p>
    <ul>{auto.recovery.map(e => <li key={e.key}>
      <div><strong>{e.title || t('未命名文章', 'Untitled')}</strong><time>{time(e.at, en)}{e.id ? '' : ' · ' + t('未曾儲存', 'never saved')}</time></div>
      <button onClick={() => auto.dismiss(e)}><X />{t('捨棄', 'Discard')}</button>
      <button className="primary" onClick={() => auto.recover(e, ask)}><RotateCcw />{t('復原', 'Recover')}</button>
    </li>)}</ul>
    <div className="row"><button onClick={() => hide(true)}>{t('稍後', 'Later')}</button></div>
  </div></div>
}

// 版本歷史。History panel: Load only the selected revision's body.
export function HistoryPanel({ Preview, auto, t, invoke, id, close }) {
  const [list, setList] = useState(null), [pick, choose] = useState(0), [problem, error] = useState('')
  const en = isEn(t)
  useEffect(() => {
    let live = true
    if (!id) { setList([]); return }
    error('');setList(null)
    invoke('draft_history_index', { id }).then(x => { if (live) { setList(x || []); choose(0) } }, e => live && error(String(e)))
    return () => { live = false }
  }, [id, auto.status.base?.revision])
  const seq=list?.[pick]?.seq
  const [body,loaded]=useState(null)
  const v=body&&body.id===id&&body.seq===seq?body.draft:null
  useEffect(()=>{
    if(seq==null)return
    let live=true
    error('')
    invoke('draft_history_version',{id,seq}).then(draft=>{
      if(live)loaded({id,seq,draft})
    },e=>{if(live)error(String(e))})
    return ()=>{live=false}
  },[id,seq])
  async function apply() {
    error('')
    if (!(await auto.restore(v))) error(t('目前的變更無法儲存，未還原。', 'Current changes could not be saved; nothing restored.'))
    else close()
  }
  return <div className="overlay"><div role="dialog" aria-modal="true" className="autosave-history" aria-label={t('版本歷史', 'Version history')}>
    <h3><HistoryIcon />{t('版本歷史', 'Version history')}<button className="close" title={t('關閉', 'Close')} onClick={close}><X /></button></h3>
    {problem && <div className="warn">{problem}</div>}
    {!list ? <p>{t('載入中…', 'Loading…')}</p> : !list.length ? <p>{t('儲存後才會有版本紀錄。', 'Versions appear after saving.')}</p> :
      <div className="autosave-versions">
        <ol>{list.map((d, i) => <li key={d.seq}><button className={i === pick ? 'on' : ''} onClick={() => choose(i)}>
          <strong>#{d.revision}{d.current ? ' · ' + t('目前', 'current') : ''}</strong><time>{time(d.updated, en)}</time><small>{d.title || t('未命名文章', 'Untitled')}</small>
        </button></li>)}</ol>
        {!v?<p>{problem?'':t('載入中…','Loading…')}</p>:<section>
          {Preview?<Preview html={v.html}/>:<iframe title="History preview" sandbox="" srcDoc={preview(v.html, clean)} />}
          <div className="row">
            <span>{v.html.length.toLocaleString()} {t('字元', 'chars')}</span>
            <button className="primary" disabled={pick === 0 && same(v, auto.controller.latest)} onClick={apply}><RotateCcw />{t('還原此版本', 'Restore this version')}</button>
          </div>
        </section>}
      </div>}
  </div></div>
}
