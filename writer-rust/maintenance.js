// #16 文庫維護的純邏輯（不依賴 React／Tauri，可在 node --test 測試）。
// Framework-free helpers for the library maintenance dialog.
//
// 後端指令 / Backend commands (src/maintenance.rs):
//   maintenance_overview({policy?, keep})            -> {policy, at, history, attachments, archives, quarantine}
//   maintenance_save_policy({policy})                -> policy
//   maintenance_archive_history({policy, at, token}) -> batch | null
//   maintenance_restore_history({batch})             -> restored count
//   maintenance_quarantine({policy, at, token, keep})-> {batch, moved, skipped, returned}
//   maintenance_restore_attachments({batch})         -> {restored, kept}
//   maintenance_integrity()                          -> read-only report
// 一律先預覽（overview 回傳 token），確認後才套用；後端在 token 不符時回 'changed'。
// Always preview first; applying with a stale token is refused with 'changed'.

import {RECOVERY_PREFIX} from './autosave.js'

export const DEFAULT_POLICY = Object.freeze({keepVersions: 20, keepDays: 90, graceDays: 7})
export const POLICY_LIMITS = Object.freeze({
  keepVersions: [1, 10000],
  keepDays: [0, 36500],
  graceDays: [1, 3650],
})

// 夾住並轉為整數；非數字回到預設。Clamp to integers within the backend limits.
export function normalizePolicy(p) {
  const out = {}
  for (const [k, [lo, hi]] of Object.entries(POLICY_LIMITS)) {
    const n = Math.round(Number(p?.[k]))
    out[k] = Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : DEFAULT_POLICY[k]
  }
  return out
}

export const samePolicy = (a, b) =>
  !!a && !!b && Object.keys(POLICY_LIMITS).every(k => Number(a[k]) === Number(b[k]))

// 必須保留的文字：未儲存的編輯內容與當機復原日誌，傳給後端做附件引用掃描。
// Texts whose attachment references must stay protected: open editors (extra)
// and every crash-recovery journal entry in storage. Never throws.
export function keepTexts({storage, extra = []} = {}) {
  const out = []
  const push = v => { if (typeof v === 'string' && v) out.push(v) }
  for (const e of extra) {
    if (typeof e === 'string') push(e)
    else if (e && typeof e === 'object') { push(e.html); push(e.title) }
  }
  try {
    for (let i = 0; i < (storage?.length || 0); i++) {
      const key = storage.key(i)
      if (!key || !key.startsWith(RECOVERY_PREFIX)) continue
      // 整筆原文都掃描，解析失敗也不會漏掉。Scan the raw value so a broken entry still counts.
      push(storage.getItem(key))
    }
  } catch {}
  return out
}

export function formatBytes(n) {
  n = Number(n) || 0
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n, u = -1
  do { v /= 1024; u++ } while (v >= 1024 && u < units.length - 1)
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`
}

export function formatTime(ms, locale) {
  const d = new Date(Number(ms) || 0)
  if (!Number(ms) || Number.isNaN(d.getTime())) return '—'
  try { return d.toLocaleString(locale, {dateStyle: 'medium', timeStyle: 'short'}) } catch { return d.toISOString() }
}

// 批次 id 形如 `<13 位毫秒>-<uuid>`。Batch ids are `<13-digit ms>-<uuid>`.
export const batchTime = batch => {
  const m = /^(\d{13})-/.exec(String(batch || ''))
  return m ? Number(m[1]) : 0
}

export function errorText(e, t) {
  const code = String(e?.message ?? e ?? '')
  const known = {
    changed: t('資料在預覽後已變更，請重新預覽。', 'The library changed after the preview. Preview again.'),
    busy: t('資料庫忙碌中，請稍後再試。', 'The database is busy. Try again shortly.'),
    schema: t('資料庫版本不符，請先重新開啟 Writer。', 'Unexpected database version. Restart Writer first.'),
    corrupt: t('資料庫可能損毀，請先執行完整性檢查並備份。', 'The database may be damaged. Run the integrity check and back up first.'),
    policy: t('保留設定超出允許範圍。', 'The retention settings are out of range.'),
    batch: t('找不到這個批次，或已還原。', 'That batch was not found or is already restored.'),
    keep: t('未儲存內容過大，無法安全掃描。', 'Unsaved content is too large to scan safely.'),
  }
  if (known[code]) return known[code]
  if (code.startsWith('scan:')) return t('無法掃描檔案：', 'Could not scan file: ') + code.slice(5).trim()
  return code || t('未知錯誤', 'Unknown error')
}

// 完整性報告 → 顯示列。Integrity report → rows {level:'ok'|'warn'|'error', text}.
export function integrityRows(r, t) {
  if (!r) return []
  const rows = []
  const db = Array.isArray(r.database) ? r.database : []
  if (db.length === 1 && db[0] === 'missing') rows.push({level: 'ok', text: t('尚未建立資料庫。', 'No database yet.')})
  else if (db.length === 1 && db[0] === 'ok') rows.push({level: 'ok', text: t('資料庫完整性正常', 'Database integrity OK') + ` · ${r.drafts} / ${r.versions}`})
  else rows.push({level: 'error', text: t('資料庫檢查發現問題：', 'Database check found problems: ') + db.join('; ')})
  if (Array.isArray(r.archive) && r.archive.length && !(r.archive.length === 1 && r.archive[0] === 'ok'))
    rows.push({level: 'error', text: t('歷史封存檔有問題：', 'History archive problems: ') + r.archive.join('; ')})
  if (r.missingBlobs)
    rows.push({level: 'error', text: t('缺少內嵌圖片資料：', 'Missing inline image data: ') + r.missingBlobs})
  if (r.unindexed) rows.push({level: 'warn', text: t('未建立搜尋索引的文章：', 'Drafts missing from the search index: ') + r.unindexed})
  rows.push({level: 'ok', text: t('附件檔案：', 'Attachment files: ') + (r.attachments || 0)})
  for (const name of r.damaged || []) rows.push({level: 'error', text: t('附件內容與檔名不符：', 'Attachment content does not match its name: ') + name})
  for (const m of r.missing || [])
    rows.push({level: m.quarantined ? 'warn' : 'error', text: (m.quarantined
      ? t('被引用的附件在隔離區，可還原：', 'Referenced attachment is in quarantine and can be restored: ')
      : t('被引用的附件不存在：', 'Referenced attachment is missing: ')) + m.name})
  return rows
}

// 套用前的確認文字。Confirmation text shown before an action is applied.
export function confirmText(action, t) {
  switch (action?.kind) {
    case 'archive': return t(`將 ${action.count} 個舊版本（${formatBytes(action.bytes)}）移入歷史封存檔。目前版本不受影響，可隨時還原。`,
      `Move ${action.count} old versions (${formatBytes(action.bytes)}) into the history archive. Current drafts are not affected; you can restore at any time.`)
    case 'quarantine': return t(`將 ${action.count} 個未使用附件（${formatBytes(action.bytes)}）移入隔離區。不會刪除任何檔案，可隨時還原。`,
      `Move ${action.count} unused attachments (${formatBytes(action.bytes)}) into quarantine. Nothing is deleted; you can restore at any time.`)
    case 'restoreHistory': return t('將此批次的版本放回文章歷史。', 'Put this batch of versions back into draft history.')
    case 'restoreFiles': return t('將此批次的附件移回附件資料夾，不會覆蓋現有檔案。', 'Move this batch back into the attachments folder without replacing existing files.')
    default: return ''
  }
}

export const backendPolicy = p => {
  const n = normalizePolicy(p)
  return {keepVersions: n.keepVersions, keepDays: n.keepDays, graceDays: n.graceDays}
}
