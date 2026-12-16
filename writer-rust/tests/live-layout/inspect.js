// Generic layout probe, evaluated inside the live WebView. Returns measured problems only.
(()=>{
 const W=innerWidth,H=innerHeight,out={viewport:[W,H,devicePixelRatio],docOverflowX:document.documentElement.scrollWidth-W,docOverflowY:document.documentElement.scrollHeight-H}
 const vis=e=>{const s=getComputedStyle(e);if(s.visibility==='hidden'||s.display==='none'||+s.opacity===0)return false;const r=e.getBoundingClientRect();return r.width>1&&r.height>1}
 const label=e=>(e.getAttribute('aria-label')||e.title||e.innerText||e.value||e.placeholder||e.className||e.tagName).toString().replace(/\s+/g,' ').trim().slice(0,28)
 const root=document.querySelector('dialog[open]')||document.body
 const controls=[...root.querySelectorAll('button,input,select,textarea,a[href],[role=tab],summary')].filter(e=>!e.closest('[hidden]')&&vis(e))
 // Off-screen or clipped by an ancestor that hides overflow.
 out.offscreen=[];out.clipped=[]
 for(const e of controls){
  const r=e.getBoundingClientRect()
  let inScroller=false
  for(let p=e.parentElement;p&&p!==document.documentElement;p=p.parentElement){const s=getComputedStyle(p);if(/(auto|scroll)/.test(s.overflowX+s.overflowY)&&(p.scrollHeight>p.clientHeight+1||p.scrollWidth>p.clientWidth+1)){inScroller=true;break}}
  if(inScroller)continue
  if(r.right>W+1||r.bottom>H+1||r.left<-1||r.top<-1){out.offscreen.push(label(e)+' ['+[r.left,r.top,r.right,r.bottom].map(Math.round)+']');continue}
  for(let p=e.parentElement;p&&p!==document.body;p=p.parentElement){
   const s=getComputedStyle(p);if(s.overflowX==='visible'&&s.overflowY==='visible')continue
   const q=p.getBoundingClientRect()
   const scroller=/(auto|scroll)/.test(s.overflowX+s.overflowY)
   if(!scroller&&(r.right>q.right+1||r.left<q.left-1||r.bottom>q.bottom+1||r.top<q.top-1)){out.clipped.push(label(e)+' by .'+(p.className||p.tagName).toString().slice(0,30));break}
   if(scroller)break
  }
 }
 // Text cut without ellipsis.
 out.cutText=[...root.querySelectorAll('button,label,span,h1,h2,h3,p,td,th,li,div')].filter(e=>vis(e)&&e.children.length===0&&e.innerText?.trim()).filter(e=>{
  const s=getComputedStyle(e);return (s.overflowX==='hidden'||s.overflow==='hidden')&&s.textOverflow!=='ellipsis'&&e.scrollWidth>e.clientWidth+2}).map(label).slice(0,15)
 // Overlapping interactive controls (topmost hit test).
 out.covered=[]
 for(const e of controls){
  const r=e.getBoundingClientRect();if(r.right>W||r.bottom>H||r.left<0||r.top<0)continue
  const h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)
  if(h&&h!==e&&!e.contains(h)&&!h.contains(e)&&!(e.tagName==='INPUT'&&h.tagName==='LABEL'&&h.control===e)&&!(h.closest('label')&&h.closest('label').contains(e)))out.covered.push(label(e)+' <- '+label(h))
 }
 out.covered=out.covered.slice(0,20)
 // Horizontal scrollbars inside the UI.
 out.hScroll=[...document.querySelectorAll('*')].filter(e=>vis(e)&&/(auto|scroll)/.test(getComputedStyle(e).overflowX)&&e.scrollWidth>e.clientWidth+1).map(e=>(e.className||e.tagName).toString().slice(0,30)+' '+e.scrollWidth+'/'+e.clientWidth)
 // Multi-line buttons (over-wrapping).
 out.wrapped=controls.filter(e=>e.tagName==='BUTTON'&&e.innerText.trim()&&!e.querySelector('br')).filter(e=>{const s=getComputedStyle(e);const lh=parseFloat(s.lineHeight)||parseFloat(s.fontSize)*1.3;const r=e.getBoundingClientRect();return r.height>lh*2.1+parseFloat(s.paddingTop)+parseFloat(s.paddingBottom)}).map(label).slice(0,15)
 out.dialogs=[...document.querySelectorAll('dialog[open]')].map(d=>({closeButtons:d.querySelectorAll('[aria-label=關閉],[aria-label=Close]').length,scroll:[d.scrollHeight,d.clientHeight]}))
 return JSON.stringify(out)
})()
