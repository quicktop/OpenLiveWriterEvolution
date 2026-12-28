// 自動儲存、當機復原與多視窗衝突的純邏輯（不依賴 React／Tauri，可在 node --test 中測試）。
// Framework-free autosave, crash-recovery journal and multi-window conflict logic.
//
// 原則 / Rules
// - 不自動覆蓋較新內容：儲存一律帶 revision，後端回 'conflict' 即停止自動儲存，只有使用者明確選擇才覆蓋。
//   Never overwrite newer content automatically: a 'conflict' stops autosave until the user decides.
// - 切換文章不交錯：每次 open() 換新 session，舊 session 的儲存結果不會套用到新文章。
//   Switching drafts never interleaves: results of an older session are never applied to the current one.
// - 儲存期間不遺失輸入：送出的是快照，完成後只合併 id/revision/updated，之後的輸入維持未儲存並再排程。
//   Input typed during a save is kept: only id/revision/updated are merged and another save is scheduled.

export const RECOVERY_PREFIX = 'writer.recovery.'
export const ALIVE_PREFIX = 'writer.alive.'
export const SAVED_KEY = 'writer.saved'

export const same = (a, b) => !!a && !!b && a.title === b.title && a.html === b.html
export const isConflict = e => String(e?.message ?? e) === 'conflict'
export function isBlank(d) {
  if (!d || d.id) return false
  const html = String(d.html || '')
  if (/<(img|iframe|video|audio|embed|object|hr|table|svg)\b/i.test(html)) return false
  if (/<!--\s*wp:[\w/-]+\s*(?:\{(?:(?!-->)[\s\S])*?\}\s*)?\/-->/i.test(html)) return false
  return !String(d.title || '').trim() && !html.replace(/<[^>]*>/g, '').replace(/&nbsp;|\s/gi, '')
}

const randomId = () => {
  try { return crypto.randomUUID() } catch { return Math.random().toString(36).slice(2) + Date.now().toString(36) }
}

// ---------------------------------------------------------------------------
// 當機復原日誌 / Crash-recovery journal (localStorage-like storage).
// 每個視窗（owner）定期寫入心跳；心跳過期的 owner 留下的未儲存內容才會被視為可復原。
// Each window writes a heartbeat; only entries whose owner heartbeat is stale are offered for recovery,
// so a second window never "recovers" the live, unsaved work of another open window.
// IndexedDB stores snapshots that exceed localStorage quota. Resolve writes only after commit.
export function createRecoveryStore(indexedDB) {
  if (!indexedDB) return null
  let opening
  function database() {
    opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('writer-recovery', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('entries', { keyPath: 'key' })
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => { db.close(); opening = undefined }
        resolve(db)
      }
      request.onerror = () => reject(request.error)
    }).catch(error => { opening = undefined; throw error })
    return opening
  }
  async function transact(mode, operation) {
    const db = await database()
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('entries', mode)
      const request = operation(transaction.objectStore('entries'))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  }
  return {
    get: key => transact('readonly', store => store.get(key)),
    list: () => transact('readonly', store => store.getAll()),
    put: entry => transact('readwrite', store => store.put(entry)),
    remove: key => transact('readwrite', store => store.delete(key)),
  }
}

export function createJournal({ storage, overflow, locks, owner = randomId(), now = Date.now, stale = 15000 } = {}) {
  const heartbeatKey = ALIVE_PREFIX + owner
  const keyOf = session => RECOVERY_PREFIX + owner + '.' + session
  const safe = fn => { try { return fn() } catch { return undefined } }
  const valid = v => v && typeof v.html === 'string' && typeof v.title === 'string'
  const read = key => safe(() => {
    const v = JSON.parse(storage?.getItem(key) ?? null)
    return valid(v) ? { ...v, key } : null
  })
  const remove = key => safe(() => { storage.removeItem(key); return true }) || false
  const queue = new Map()
  const overflowKeys = new Set()
  let lastAt = -Infinity
  function enqueue(key, operation) {
    const job = (queue.get(key) || Promise.resolve()).then(operation).catch(() => false)
    queue.set(key, job)
    job.then(() => { if (queue.get(key) === job) queue.delete(key) })
    return job
  }
  // Only snapshots written while holding a lifetime lock can rely on its absence.
  // A suspended window keeps the lock even when its heartbeat timer stops.
  let lifetime
  function protectOwner() {
    if (lifetime || !locks?.query || !locks.request) return
    const lease = { held: false }
    lifetime = lease
    const ended = new Promise(resolve => { lease.release = resolve })
    async function acquire() {
      try {
        await locks.request(heartbeatKey, lock => {
          if (!lock || lifetime !== lease) return
          lease.held = true
          return ended
        })
      } catch { /* Leave new snapshots on the heartbeat-only protocol. */ }
      finally { lease.held = false }
    }
    acquire()
  }
  async function heldOwners(entries) {
    if (!locks?.query || !entries.some(e => e.owner !== owner)) return
    try { return new Set((await locks.query()).held.map(lock => lock.name)) }
    catch { return undefined }
  }
  function isOrphan(entry, overflowBeat, held) {
    if (entry.owner === owner) return false
    const key = ALIVE_PREFIX + entry.owner
    // Synchronous callers cannot verify locks. A failed query is inconclusive too.
    // A lock may have been granted after this checkpoint was written.
    if (locks?.query && !held) return false
    if (held?.has(key)) return false
    const localBeat = safe(() => storage?.getItem(key) ?? null)
    if (localBeat === undefined) return false
    const beats = [localBeat, overflowBeat].filter(value => value != null).map(Number)
    const time = now()
    return !beats.some(beat => {
      if (!Number.isFinite(beat)) return true
      if (time - beat >= stale) return false
      // Small forward offsets still count as fresh. Never infer death from skew alone.
      return beat - time <= stale || !entry.ownerLocked || !held
    })
  }
  function localEntries() {
    const keys = []
    safe(() => { for (let i = 0; i < storage.length; i++) keys.push(storage.key(i)) })
    return keys.filter(key => key?.startsWith(RECOVERY_PREFIX)).map(read).filter(Boolean)
  }
  const sorted = entries => entries.sort((a, b) => b.at - a.at)
  const newer = (local, fallback) => !local || fallback?.at > local.at ? fallback : local
  const clearKey = key => {
    const local = remove(key)
    if (!overflow) return local
    return enqueue(key, async () => {
      await overflow.remove(key)
      overflowKeys.delete(key)
      return local || !read(key)
    })
  }
  async function peek(key, expected) {
    if (!key?.startsWith(RECOVERY_PREFIX)) return null
    // A failed read is inconclusive. Never authorize deletion from one store alone.
    let fallback, beat
    try { fallback = await overflow?.get(key) } catch { return null }
    const local = read(key)
    if (local === undefined) return null
    const entry = newer(local, valid(fallback) ? fallback : null)
    if (!entry) return null
    if (expected && (expected.owner !== entry.owner || expected.at !== entry.at ||
        expected.id !== entry.id || expected.revision !== entry.revision || !same(entry, expected))) return null
    try { beat = await overflow?.get(ALIVE_PREFIX + entry.owner) } catch { return null }
    return isOrphan(entry, beat?.at, await heldOwners([entry])) ? entry : null
  }
  return {
    owner,
    write(session, d) {
      const key = keyOf(session)
      lastAt = Math.max(now(), lastAt + 1)
      const entry = { key, owner, session, id: d.id || '', revision: d.revision || 0, title: d.title, html: d.html, at: lastAt }
      if (lifetime?.held) entry.ownerLocked = true
      const local = safe(() => { storage.setItem(key, JSON.stringify(entry)); return true }) || false
      if (!overflow) return local
      if (local && !queue.has(key) && !overflowKeys.has(key)) return true
      return enqueue(key, async () => {
        if (local) {
          await overflow.remove(key)
          overflowKeys.delete(key)
        } else {
          await overflow.put(entry)
          overflowKeys.add(key)
          // Keep the older local checkpoint until the replacement commits.
          if (read(key)?.at < entry.at) remove(key)
        }
        return true
      }).then(ok => local || ok)
    },
    clear(session) { return clearKey(keyOf(session)) },
    beat() {
      protectOwner()
      const at = now()
      const local = safe(() => { storage.setItem(heartbeatKey, String(at)); return true })
      if (!overflow) return
      if (!local) {
        enqueue(heartbeatKey, async () => {
          await overflow.put({ key: heartbeatKey, at })
          overflowKeys.add(heartbeatKey)
        })
      } else if (overflowKeys.has(heartbeatKey) || queue.has(heartbeatKey)) {
        // After clock rollback a superseded overflow beat may still be far in the future.
        enqueue(heartbeatKey, async () => {
          await overflow.remove(heartbeatKey)
          overflowKeys.delete(heartbeatKey)
        })
      }
    },
    end() {
      lifetime?.release()
      lifetime = undefined
      remove(heartbeatKey)
      if (overflow) enqueue(heartbeatKey, () => overflow.remove(heartbeatKey))
    },
    orphans() { return overflow ? [] : sorted(localEntries().filter(entry => isOrphan(entry))) },
    async scan() {
      let records
      try { records = overflow ? await overflow.list() : [] } catch { return [] }
      const fallback = new Map(records.map(entry => [entry.key, entry]))
      const entries = new Map(localEntries().map(entry => [entry.key, entry]))
      for (const entry of records) {
        if (!entry.key.startsWith(RECOVERY_PREFIX) || !valid(entry)) continue
        const local = read(entry.key)
        if (local === undefined) entries.delete(entry.key)
        else entries.set(entry.key, newer(local, entry))
      }
      const snapshots = [...entries.values()]
      const held = await heldOwners(snapshots)
      return sorted(snapshots.filter(entry => isOrphan(entry, fallback.get(ALIVE_PREFIX + entry.owner)?.at, held)))
    },
    peek,
    take(key) {
      if (overflow || !key?.startsWith(RECOVERY_PREFIX)) return null
      const entry = read(key)
      return entry && isOrphan(entry) && remove(key) ? entry : null
    },
    async drop(key, expected) {
      if (!await peek(key, expected)) return false
      return clearKey(key)
    },
  }
}

// 決定如何復原：newest 為 history(id)[0]（不存在或已刪除時為 undefined）。
// Decide how to restore an entry given the newest stored version of the same draft.
//  - 'same'  : 內容與已儲存版本相同，直接捨棄日誌 / identical to stored, nothing to do
//  - 'apply' : 日誌基於最新 revision，套用為未儲存的編輯 / based on newest revision, reopen as unsaved edits
//  - 'copy'  : 已有較新版本或原稿已刪除，復原成新草稿，絕不覆蓋 / newer version exists or deleted: restore as a new copy
//  - 'new'   : 從未儲存過的新草稿 / never-saved draft
export function planRecovery(entry, newest) {
  const content = { title: entry.title, html: entry.html }
  if (!entry.id) return { kind: 'new', base: null, draft: { id: '', revision: 0, updated: 0, ...content } }
  if (newest && same(newest, entry)) return { kind: 'same', base: newest, draft: newest }
  if (newest && newest.id === entry.id && newest.revision === entry.revision)
    return { kind: 'apply', base: newest, draft: { ...newest, ...content } }
  return { kind: 'copy', base: null, draft: { id: '', revision: 0, updated: 0, ...content } }
}

// ---------------------------------------------------------------------------
// 自動儲存控制器 / Autosave controller.
//
// options:
//   save(draft) => Promise<Draft>    // invoke('save',{draft})；衝突時 reject 'conflict'
//   latestOf(id) => Promise<Draft|undefined>  // (await invoke('history',{id}))[0]
//   journal                          // createJournal(...)，可省略
//   delay=1500, maxWait=10000, journalDelay=700, retry=[3000,10000,30000,60000]
//   timers={set,clear}, now
//   onStatus(status)  每次狀態改變 / on every state change
//   onApply(result)   同一 session 儲存成功：請把 id/revision/updated 合併進目前草稿
//                     same-session success: merge id/revision/updated into the current draft (keep title/html!)
//   onSaved(result)   任何儲存成功（含舊 session），用來更新文章清單 / any success, for the library list
//   onBroadcast(msg)  通知其他視窗 {id,revision,owner} / tell other windows
//   onStale(newest)   其他視窗存了較新版本且本視窗沒有未儲存變更：可安全載入 / safe to adopt newer version
export function createAutosave(options) {
  const o = { delay: 1500, maxWait: 10000, journalDelay: 700, retry: [3000, 10000, 30000, 60000], now: Date.now, ...options }
  const timers = o.timers || { set: (f, ms) => setTimeout(f, ms), clear: id => clearTimeout(id) }
  const noop = () => {}
  const notify = (callback, value) => { try { callback(value) } catch (error) { console.error(error) } }
  const { onStatus = noop, onApply = noop, onSaved = noop, onBroadcast = noop, onStale = noop } = o
  const owner = o.journal?.owner || randomId()

  let session = 0, base = null, latest = null
  let timer = null, journalTimer = null, firstEdit = null
  let inflight = null, paused = false, conflict = null, failures = 0
  let state = 'idle', error = '', at = 0, journalOk = true, disposed = false

  const dirty = () => !!latest && !same(latest, base) && !isBlank(latest)
  // 舊 session 仍在途中的儲存不算目前文章在儲存。An older session's save is not this draft's save.
  const savingCurrent = () => inflight?.session === session
  const status = () => ({ state, error, at, conflict, paused, failures, journalOk, dirty: dirty(), base, session, saving: !!inflight })
  const emit = () => { if (!disposed) onStatus(status()) }
  const stop = () => { if (timer != null) timers.clear(timer); timer = null }

  let journalWrite = 0
  function writeJournal() {
    if (journalTimer != null) timers.clear(journalTimer)
    journalTimer = null
    if (!o.journal || !latest) return false
    const s = session
    const attempt = ++journalWrite
    if (!dirty() && (inflight?.session !== s || same(latest, inflight.snapshot))) return o.journal.clear(s)
    const result = o.journal.write(s, latest)
    const report = ok => {
      if (session === s && journalWrite === attempt && journalOk !== !!ok) {
        journalOk = !!ok
        emit()
      }
      return ok
    }
    return typeof result?.then === 'function' ? result.then(report, () => report(false)) : report(result)
  }
  function journalSoon() {
    if (o.journal && journalTimer == null) journalTimer = timers.set(writeJournal, o.journalDelay)
  }
  function schedule(ms) {
    stop()
    if (paused || conflict || !dirty() || disposed) return
    if (ms == null) {
      firstEdit ??= o.now()
      ms = Math.max(0, Math.min(typeof o.delay==='function'?o.delay():o.delay, o.maxWait - (o.now() - firstEdit)))
    }
    timer = timers.set(() => { timer = null; flush() }, ms)
  }

  // 開啟一篇草稿（新 session）。呼叫前請確認舊內容已儲存或使用者已同意捨棄。
  // Open a draft as a new session. The caller must have saved or discarded the previous one.
  function open(d) {
    stop()
    writeJournal()
    if (savingCurrent()) inflight.left = latest
    session++
    base = { ...d }; latest = { ...d }
    conflict = null; failures = 0; firstEdit = null; error = ''; state = 'idle'; at = 0; journalOk = true
    emit()
    return session
  }

  // 每次草稿改變（React state）都呼叫。id/revision/updated 由控制器掌握，只採用其他欄位。
  // Call on every draft change. id/revision/updated are owned by the controller; only content is taken.
  function edit(d) {
    if (!latest) return open(d)
    const next = { ...d, id: latest.id, revision: latest.revision, updated: latest.updated }
    if (same(next, latest)) { latest = next; return }
    latest = next
    if (!dirty()) {
      stop(); writeJournal()
      // 已改回儲存內容，沒有東西要重試。Back to the stored content: nothing left to retry.
      if (state === 'pending' || state === 'error') { state = 'idle'; failures = 0; error = '' }
      emit(); return
    }
    journalSoon()
    if (!conflict && !paused && !savingCurrent() && state !== 'error') state = 'pending'
    // 錯誤重試中保留退避計時，不因打字而密集重試。Keep the retry back-off while in error state.
    if (!(state === 'error' && timer != null) && !savingCurrent()) schedule()
    emit()
  }

  async function run(copy) {
    const requestedSession = session
    while (inflight) await inflight.catch(noop)
    if (requestedSession !== session || disposed || !latest) return status()
    if (!copy && (paused || conflict || !dirty())) return status()
    if (copy && isBlank(latest)) return status()
    stop()
    const s = session
    const snap = copy ? { ...latest, id: '', revision: 0, updated: 0 } : { ...latest }
    firstEdit = null
    state = 'saving'
    const job = (async () => {
      try {
        const r = await Promise.resolve().then(() => o.save(snap))
        notify(onSaved, r)
        notify(onBroadcast, { id: r.id, revision: r.revision, owner })
        if (s !== session || disposed) {
          // 離開時的內容已確實存入，清掉它的復原紀錄。What that session held is now stored.
          if (!disposed && same(job.left, snap)) o.journal?.clear(s)
          return
        }
        failures = 0; error = ''
        if (!(conflict?.revision > r.revision) || copy) conflict = null
        base = { ...r }
        latest = { ...latest, id: r.id, revision: r.revision, updated: r.updated }
        state = 'saved'; at = o.now()
        notify(onApply, r)
        if (dirty()) {
          writeJournal()
          state = conflict ? 'conflict' : 'pending'
          schedule()
        } else {
          o.journal?.clear(s)
        }
      } catch (e) {
        if (s !== session || disposed) return
        if (isConflict(e)) { conflict ||= { kind: 'save' }; state = 'conflict'; writeJournal() }
        else if (!copy && !dirty()) {
          state = 'idle'; failures = 0; error = ''
          writeJournal()
        }
        else {
          failures++; error = String(e?.message ?? e); state = 'error'
          writeJournal()
          schedule(o.retry[Math.min(failures, o.retry.length) - 1])
        }
      }
    })()
    job.session = s
    job.snapshot = snap
    inflight = job
    emit()
    try { await job } finally { if (inflight === job) inflight = null; emit() }
    return status()
  }

  // 立即儲存（Ctrl+S、切換文章前）。Save now (Ctrl+S, before leaving).
  const flush = () => run(false)
  // 另存為新草稿；成功後目前 session 改指向新草稿並解除衝突。Save as a new draft; clears the conflict.
  const saveCopy = () => run(true)

  // 離開文章前使用：儲存期間又有輸入就再存，遇錯誤／衝突／暫停即停，最多 limit 次。
  // Before leaving: save again if more was typed meanwhile; stop on error, conflict or pause.
  async function drain(limit = 3) {
    const s = session
    await flush()
    while (--limit > 0 && s === session && !disposed && !paused && !conflict && state !== 'error' && dirty()) await flush()
    return status()
  }

  // 使用者明確選擇以目前內容覆蓋較新版本。Explicit user choice: overwrite the newer stored version.
  async function overwrite() {
    const s = session
    while (inflight) await inflight.catch(noop)
    if (s !== session || disposed) return status()
    const id = latest?.id
    if (!id) return saveCopy()
    const before = conflict
    let newest
    try { newest = await o.latestOf(id) } catch (e) {
      if (String(e?.message ?? e) !== 'missing') {
        if (s === session && !disposed) { error = String(e?.message ?? e); emit() }
        return status()
      }
    }
    if (s !== session || disposed || latest.id !== id || inflight || conflict !== before) return status()
    if (!newest) return saveCopy() // 已被刪除 / deleted elsewhere
    latest = { ...latest, revision: newest.revision, updated: newest.updated }
    base = { ...newest }
    conflict = null; state = 'pending'
    return flush()
  }

  // 放棄目前的未儲存內容（使用者已確認）。Forget unsaved content (user confirmed discard).
  function discard() {
    stop()
    if (journalTimer != null) timers.clear(journalTimer)
    journalTimer = null
    o.journal?.clear(session)
    if (latest) latest = { ...latest, title: base?.title ?? '', html: base?.html ?? '' }
    conflict = null; state = 'idle'; firstEdit = null; failures = 0; error = ''
    emit()
  }

  // 其他視窗的儲存通知。Another window saved {id, revision, owner}.
  async function remote(msg) {
    if (!msg || msg.owner === owner || !latest?.id || msg.id !== latest.id) return
    if (!(msg.revision > Math.max(latest.revision, conflict?.revision || 0))) return
    if (dirty() || savingCurrent()) {
      // 有未儲存內容：暫停自動儲存並請使用者決定。Unsaved edits: pause and let the user decide.
      conflict = { kind: 'remote', revision: msg.revision }; state = 'conflict'; stop(); emit()
      return
    }
    const s = session
    const newest = await Promise.resolve().then(() => o.latestOf(msg.id)).catch(() => undefined)
    if (s !== session || disposed || !(msg.revision > Math.max(latest.revision, conflict?.revision || 0))) return
    if (!newest || newest.revision < msg.revision || dirty() || savingCurrent()) {
      if (dirty() || savingCurrent()) { conflict = { kind: 'remote', revision: msg.revision }; state = 'conflict'; stop(); emit() }
      return
    }
    onStale(newest)
  }

  function pause(v) {
    paused = !!v
    if (paused) stop()
    else if (dirty()) schedule()
    emit()
  }

  function dispose() {
    stop()
    writeJournal()
    disposed = true
  }

  return {
    open, edit, flush, settle: drain, saveCopy, overwrite, discard, remote, pause, dispose, status,
    checkpoint: writeJournal,
    get owner() { return owner },
    get latest() { return latest },
    get base() { return base },
    get session() { return session },
    get dirty() { return dirty() },
  }
}
