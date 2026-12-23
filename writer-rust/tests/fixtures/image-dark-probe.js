// Contrast measurement run inside the page. 頁面內量測文字、圖示與框線對比。
export function probe(rootSelector){
 const parse=c=>{const m=c.match(/[\d.]+/g);if(!m)return [0,0,0,0];const n=m.map(Number)
  if(c.startsWith('color('))return [n[0]*255,n[1]*255,n[2]*255,n[3]??1]
  return [n[0],n[1],n[2],n[3]??1]}
 const over=(top,bottom)=>[0,1,2].map(i=>top[i]*top[3]+bottom[i]*(1-top[3])).concat(1)
 const canvas=()=>getComputedStyle(document.documentElement).colorScheme==='dark'?[18,18,18,1]:[255,255,255,1]
 const backdrop=el=>{const chain=[];for(let n=el;n;n=n.parentElement)chain.unshift(parse(getComputedStyle(n).backgroundColor))
  return chain.reduce((acc,c)=>over(c,acc),canvas())}
 const lum=c=>{const f=v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4};return .2126*f(c[0])+.7152*f(c[1])+.0722*f(c[2])}
 const ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}
 const opacity=el=>{let o=1;for(let n=el;n;n=n.parentElement)o*=+getComputedStyle(n).opacity;return o}
 const name=el=>el.tagName.toLowerCase()+(typeof el.className==='string'&&el.className?'.'+el.className.trim().split(/\s+/).join('.'):'')+' "'+(el.textContent||el.getAttribute('aria-label')||el.title||el.value||'').trim().slice(0,28)+'"'
 const roots=[...document.querySelectorAll(rootSelector)],out=[]
 for(const root of roots)for(const el of [root,...root.querySelectorAll('*')]){
  if(el.closest('svg')&&el.tagName.toLowerCase()!=='svg')continue
  if(el.tagName==='OPTION'||el.tagName==='CANVAS'||el.tagName==='IMG')continue
  const r=el.getBoundingClientRect(),s=getComputedStyle(el)
  if(!r.width||!r.height||s.visibility==='hidden')continue
  const icon=el.tagName.toLowerCase()==='svg'
  const field=el.matches('select,textarea,input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file])')
  const text=field||[...el.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())
  if(!icon&&!text)continue
  const bg=backdrop(el),fg=parse(s.color);fg[3]*=opacity(el)
  out.push({el:name(el),kind:icon?'icon':'text',disabled:!!el.closest(':disabled'),ratio:+ratio(over(fg,bg),bg).toFixed(2),fg:s.color,bg:'rgb('+bg.slice(0,3).map(Math.round)+')'})
 }
 return out
}
// Focused element: outline (or border) colour against what surrounds it.
export function focusInfo(){
 const el=document.activeElement,s=getComputedStyle(el)
 const parse=c=>(c.match(/[\d.]+/g)||[0,0,0,0]).map(Number)
 let bg=[255,255,255];const chain=[];for(let n=el.parentElement;n;n=n.parentElement)chain.unshift(parse(getComputedStyle(n).backgroundColor))
 if(document.documentElement.dataset.theme==='dark')bg=[18,18,18]
 for(const c of chain){const a=c[3]??1;bg=bg.map((v,i)=>c[i]*a+v*(1-a))}
 const lum=c=>{const f=v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4};return .2126*f(c[0])+.7152*f(c[1])+.0722*f(c[2])}
 const o=parse(s.outlineColor),x=lum(o),y=lum(bg)
 return {el:el.tagName+'.'+el.className+' '+(el.getAttribute('aria-label')||el.textContent||'').trim().slice(0,30),
  style:s.outlineStyle,width:parseFloat(s.outlineWidth),ratio:+((Math.max(x,y)+.05)/(Math.min(x,y)+.05)).toFixed(2),outline:s.outlineColor,bg:'rgb('+bg.map(Math.round)+')',
  shadow:s.boxShadow,inDialog:!!el.closest('[role=dialog],dialog')}
}
