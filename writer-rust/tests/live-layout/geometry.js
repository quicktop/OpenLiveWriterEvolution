(()=>{
 const q=s=>document.querySelector(s)
 const measure=s=>{
  const el=q(s)
  if(!el)return undefined
  const {x,width,height}=el.getBoundingClientRect()
  return [x,width,height,el.scrollWidth-el.clientWidth].map(Math.round)
 }
 const table=q('.ac-table')
 if(table)return {list:measure('.ac-table'),rows:Math.floor((table.clientHeight-q('.ac-head').offsetHeight)/(q('.ac-list .ac-line')?.offsetHeight||1)),main:measure('.ac-main'),detail:measure('.ac-detail'),preview:measure('.ac-preview')}
 const tab=q('.olw-rb-tabs [aria-selected=true]')?.getBoundingClientRect()
 const bar=q('.olw-rb-tabs')?.getBoundingClientRect()
 return {paper:measure('.paper'),props:measure('.properties-panel'),head:measure('article>header'),drafts:measure('aside section'),tab:!!tab&&tab.left>=bar.left-1&&tab.right<=bar.right+1}
})()
