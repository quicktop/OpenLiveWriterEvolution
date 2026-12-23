// Serialized into the page by storage-layout-smoke.mjs. Keep self-contained.
export function inspectStorage(doc){
 const win=doc.defaultView,failures=[]
 const pane=doc.querySelector('.storage-pane')||doc.querySelector('.olw-storage-status')
 const scroller=doc.querySelector('.pref-page')||doc.documentElement
 if(scroller.scrollWidth>scroller.clientWidth+1)failures.push(`horizontal overflow ${scroller.scrollWidth} > ${scroller.clientWidth}`)
 const bounds=pane.getBoundingClientRect()
 const name=e=>e.tagName.toLowerCase()+'.'+e.className+' "'+(e.textContent||e.value||'').trim().slice(0,24)+'"'
 const channels=color=>{const n=color.match(/[\d.]+/g).map(Number);return {rgb:n.slice(0,3),a:n[3]??1}}
 const background=e=>{for(;e;e=e.parentElement){const c=channels(win.getComputedStyle(e).backgroundColor);if(c.a>.5)return c.rgb}return [255,255,255]}
 const luminance=rgb=>rgb.map(v=>(v/=255)<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0)
 for(const e of pane.querySelectorAll('*')){
  if(!e.getClientRects().length||e.closest('option')||e.closest('svg'))continue
  const box=e.getBoundingClientRect()
  if(box.left<bounds.left-1||box.right>bounds.right+1)failures.push(name(e)+' sticks out')
  const field=e.matches('input:not([type=checkbox],[type=file]),select,textarea')
  const text=field||[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())
  if(text&&!e.closest(':disabled')){
   const values=[luminance(channels(win.getComputedStyle(e).color).rgb),luminance(background(e))].sort((a,b)=>b-a)
   const ratio=(values[0]+.05)/(values[1]+.05)
   if(ratio<4.5)failures.push(name(e)+` contrast ${ratio.toFixed(2)}:1`)
  }
  if(field&&e.matches('input')&&box.width<Math.min(160,bounds.width))failures.push(name(e)+` only ${Math.round(box.width)}px wide`)
  if(field&&e.matches('input')&&e.scrollWidth>e.clientWidth+1&&e.title!==e.value)failures.push(name(e)+' long value cannot be read')
  if(e.matches('.storage-path span')&&box.width<Math.min(180,bounds.width-40))failures.push(name(e)+` path column only ${Math.round(box.width)}px`)
 }
 return [...new Set(failures)]
}
