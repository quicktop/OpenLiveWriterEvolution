import {useEffect,useRef} from 'react'

// Buttons here are disabled while a command runs and are replaced between steps,
// which drops keyboard focus on <body>. Returns [rootRef, keep]; keep(name) sends
// focus to [name=…] after the next idle render, keep() back to the current element.
// 指令執行中停用或換掉按鈕時，把鍵盤焦點帶回下一步。
export function useFocusKeeper(busy){
 const root=useRef(),next=useRef()
 useEffect(()=>{
  const want=next.current
  if(busy||!want)return
  const el=typeof want==='string'?root.current?.querySelector(`[name="${want}"]`):want
  if(typeof want==='string'&&!el)return
  next.current=null
  const now=el?.ownerDocument.activeElement
  if(el?.isConnected&&(typeof want==='string'||now===el.ownerDocument.body))el.focus()
 })
 const keep=want=>{next.current=want||document.activeElement}
 return [root,keep]
}
