const key = 'writer.releaseCheck'
const day = 24 * 60 * 60 * 1000
const versionPattern = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9][0-9]*))?(?![\s\S])/

function isVersion(value) {
 return typeof value === 'string' && value.length <= 48 && versionPattern.test(value)
}

export function releasePage(version) {
 return isVersion(version)
  ? 'https://github.com/quicktop/OpenLiveWriterEvolution/releases/tag/writer-rust-v' + version
  : null
}

export function automaticReleaseState(storage = globalThis.localStorage) {
 try {
  const saved = JSON.parse(storage.getItem(key))
  if (saved?.enabled === true) {
   const result = saved.result
   return {
    enabled: true,
    checkedAt: Number.isFinite(saved.checkedAt) ? saved.checkedAt : null,
    result: isVersion(result?.current) && (result.update === null || isVersion(result.update)) ? result : null
   }
  }
 } catch {}
 return {enabled: false, checkedAt: null, result: null}
}

export function setAutomaticReleaseCheck(enabled, storage = globalThis.localStorage) {
 if (enabled === true) storage.setItem(key, JSON.stringify({enabled: true}))
 else storage.removeItem(key)
}

// Called by the main window once on startup. A failed attempt also waits until
// the next check interval and an opt-out during the request discards its result.
export async function runAutomaticReleaseCheck(invoke, storage = globalThis.localStorage, now = Date.now()) {
 const state = automaticReleaseState(storage)
 if (!state.enabled || (state.checkedAt !== null && now - state.checkedAt < day)) return null
 try {
  storage.setItem(key, JSON.stringify({...state, checkedAt: now, result: null}))
  const result = await invoke('diagnostics_release_check')
  const latest = automaticReleaseState(storage)
  if (!latest.enabled || latest.checkedAt !== now) return null
  storage.setItem(key, JSON.stringify({...latest, result}))
  return result
 } catch {
  return null
 }
}
