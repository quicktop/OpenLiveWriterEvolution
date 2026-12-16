// Reversible edit history for the picture editor. Pure: no DOM, no React.
// Snapshots are plain JSON-able objects; equal snapshots are never recorded twice, and quick
// successive edits of the same fields (slider drags, typing) are coalesced into one step.
// 圖片編輯的可逆歷程（復原／重做）：純函式，相同快照不重複記錄，連續調整同一欄位會合併為一步。

export const HISTORY_LIMIT=100
export const COALESCE_MS=600

const same=(a,b)=>a===b||JSON.stringify(a)===JSON.stringify(b)

/** New history whose present state is `present` (no undo or redo yet). */
export const createHistory=present=>({past:[],present:present??null,future:[],at:0,key:''})

/** Top-level keys whose values differ between two snapshots, sorted and joined (the coalescing key). */
export function changedKeys(a,b){
 const keys=new Set([...Object.keys(a||{}),...Object.keys(b||{})])
 return [...keys].filter(k=>!same(a?.[k],b?.[k])).sort().join(',')
}

/**
 * Record `snap` as the new present. Returns `h` itself when nothing changed (so React state
 * setters bail out). Options: now (ms), coalesce (false to force a new step), coalesceKeys
 * (only these fields may merge; null = any), limit.
 */
export function recordHistory(h,snap,{now=Date.now(),coalesce=true,coalesceKeys=null,limit=HISTORY_LIMIT}={}){
 if(!h||h.present==null)return createHistory(snap)
 if(same(h.present,snap))return h
 const key=changedKeys(h.present,snap)
 const merge=coalesce&&key&&key===h.key&&now-h.at<COALESCE_MS&&h.past.length&&(!coalesceKeys||key.split(',').every(k=>coalesceKeys.includes(k)))
 if(merge)
  return {past:h.past,present:snap,future:[],at:now,key}
 const past=[...h.past,h.present]
 return {past:past.length>limit?past.slice(past.length-limit):past,present:snap,future:[],at:now,key}
}
export const canUndo=h=>!!h?.past?.length
export const canRedo=h=>!!h?.future?.length
/** Step back; the returned history's `present` is the state to restore. */
export function undoHistory(h){
 if(!canUndo(h))return h
 const past=h.past.slice(0,-1)
 return {past,present:h.past[h.past.length-1],future:[h.present,...h.future],at:0,key:''}
}
export function redoHistory(h){
 if(!canRedo(h))return h
 const [next,...future]=h.future
 return {past:[...h.past,h.present],present:next,future,at:0,key:''}
}
/** Keyboard shortcut → 'undo' | 'redo' | '' (Ctrl/Cmd+Z, Ctrl+Y, Ctrl/Cmd+Shift+Z). */
export function historyShortcut(e){
 if(!e||!(e.ctrlKey||e.metaKey)||e.altKey)return ''
 const k=String(e.key||'').toLowerCase()
 if(k==='z')return e.shiftKey?'redo':'undo'
 if(k==='y'&&!e.shiftKey)return 'redo'
 return ''
}
/** True when the event target edits text natively (its own undo must win). */
export const editsText=el=>!!el&&(el.isContentEditable||/^(textarea|select)$/i.test(el.tagName||'')||(/^input$/i.test(el.tagName||'')&&!/^(checkbox|radio|range|color|button|submit|reset|file)$/i.test(el.type||'')))
