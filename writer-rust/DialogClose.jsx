import React from 'react'

export function DialogClose({close,locked=false}){
 const label=globalThis.localStorage?.lang==='en'?'Close':'關閉'
 return <div className="dialog-corner">
  <button type="button" aria-label={label} title={label} disabled={locked} onClick={()=>close()}>
   <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M4 4L14 14M14 4L4 14"/></svg>
  </button>
 </div>
}
