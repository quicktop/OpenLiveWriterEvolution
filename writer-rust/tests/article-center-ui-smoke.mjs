// Article Center layout and keyboard checks in a real Chromium engine with fixture data.
// Usage: node tests/article-center-ui-smoke.mjs   (WRITER_SHOTS=<dir> also saves screenshots)
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {startBrowser} from './fixtures/article-center-browser.mjs'

// Desktop, default and minimum window, then the minimum window at 150% and 200%.
const sizes=[[1440,900,1],[1240,820,1],[1024,720,1.25],[860,560,1],[573,426,1.5],[430,320,2]]
const failures=[]
let checks=0
const check=(ok,label)=>{checks++;if(!ok)failures.push(label)}
const browser=await startBrowser()
const {evaluate,until,press,send}=browser
const q=selector=>`document.querySelector(${JSON.stringify(selector)})`
const settle=()=>evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')
const click=async selector=>{await evaluate(q(selector)+'.click()');await settle()}
const focus=selector=>evaluate(q(selector)+'.focus()')
const focused=selector=>evaluate(`!!document.activeElement&&document.activeElement===${q(selector)}`)
const closed=()=>evaluate('window.__closed')
const inDialog=selector=>evaluate(`(()=>{const a=${q(selector)}.getBoundingClientRect(),d=${q('dialog')}.getBoundingClientRect()
 return a.width>0&&a.left>=d.left-1&&a.right<=d.right+1&&a.top>=d.top-1&&a.bottom<=d.bottom+1})()`)
const shot=async name=>{if(process.env.WRITER_SHOTS)writeFileSync(join(process.env.WRITER_SHOTS,name+'.png'),Buffer.from((await send('Page.captureScreenshot')).data,'base64'))}

try{
 for(const [width,height,scale] of sizes)for(const lang of ['zh-TW','en']){
  const at=`${lang} ${width}x${height} @${scale*100}%`
  await browser.open({width,height,scale,lang})
  check(await evaluate(`(()=>{const row=${q('.ac-main>.ac-actions')};return row.scrollWidth<=row.clientWidth+1})()`),at+': action buttons are cut off')
  await shot(`base-${lang}-${width}`)
  if(await evaluate(q('.ac-filter-toggle')+'.offsetWidth>0'))await click('.ac-filter-toggle')
  check(await evaluate(`[...document.querySelectorAll('.ac-server-search label,.ac-dates label')].every(label=>{
   const s=getComputedStyle(label);return s.paddingLeft==='0px'&&s.borderTopWidth==='0px'})`),at+': filter labels inherit boxed form styling')
  check(await evaluate(`[...document.querySelectorAll('.ac-server-search,.ac-filters,.ac-dates')].every(row=>row.scrollWidth<=row.clientWidth+1)`),at+': filter rows overflow')
  await shot(`filters-${lang}-${width}`)
  await click('.ac-sync button+button')
  await evaluate(q('.ac-sync>div')+".scrollIntoView({block:'nearest'})")
  check(await inDialog('.ac-sync>div'),at+': sync options leave the dialog')
  await click('.ac-sync button+button')
  await evaluate(q('.ac-columns summary')+".scrollIntoView({block:'nearest'})")
  await click('.ac-columns summary')
  await until(q('.ac-columns')+'.open')
  await evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')
  check(await inDialog('.ac-columns fieldset'),at+': column menu leaves the dialog')
  await shot(`columns-${lang}-${width}`)
  await evaluate("document.querySelectorAll('.ac-columns input[type=checkbox]:not(:checked)').forEach(box=>box.click())")
  await click('.ac-columns summary')
  check(await evaluate(`[...document.querySelectorAll('.ac-table .ac-line')].every(line=>line.scrollWidth<=line.clientWidth+1)`),at+': all columns spill out of their rows')
  check(await evaluate(`[...document.querySelectorAll('.ac-status')].every(pill=>pill.getBoundingClientRect().right<=pill.parentElement.getBoundingClientRect().right+1)`),at+': status label is clipped')
  await shot(`all-columns-${lang}-${width}`)
 }

 // Text stays readable at rest and under the pointer. Disabled controls are exempt; light secondary text is only held at 3:1.
 const faint=(scope,least)=>evaluate(`(()=>{
  const parse=c=>{const n=c.match(/[\\d.]+/g).map(Number);return c.startsWith('color(')?[n[0]*255,n[1]*255,n[2]*255,n[3]??1]:[n[0],n[1],n[2],n[3]??1]}
  const over=(a,b)=>[0,1,2].map(i=>a[i]*a[3]+b[i]*(1-a[3])).concat(1)
  const light=c=>{const [r,g,b]=c.slice(0,3).map(v=>(v/=255)<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b}
  const back=e=>{const all=[];for(let n=e;n;n=n.parentElement)all.unshift(parse(getComputedStyle(n).backgroundColor));return all.reduce((b,a)=>over(a,b),[255,255,255,1])}
  const bad=new Set(),walk=document.createTreeWalker(document.querySelector(${JSON.stringify(scope)}),NodeFilter.SHOW_TEXT)
  while(walk.nextNode()){
   const e=walk.currentNode.parentElement
   if(!walk.currentNode.data.trim()||!e.checkVisibility()||e.closest(':disabled,option'))continue
   const bg=back(e),fg=over(parse(getComputedStyle(e).color),bg),x=light(fg),y=light(bg),ratio=(Math.max(x,y)+.05)/(Math.min(x,y)+.05)
   if(ratio<${least})bad.add((e.closest('button')?'button ':'')+e.className+' "'+walk.currentNode.data.trim().slice(0,14)+'" '+ratio.toFixed(2))
  }
  return [...bad]})()`)
 for(const [theme,least] of [['dark',4.5],['light',3]]){
  const readable=async(name,scope='.article-center')=>{for(const line of await faint(scope,least))check(false,theme+' '+name+': '+line);checks++;await shot(theme+'-'+name)}
  await browser.open({width:860,height:560,theme})
  await click('.ac-filter-toggle');await click('.ac-columns summary');await readable('site-columns')
  await click('.ac-columns summary');await click('.ac-sync button+button');await readable('site-sync')
  await click('.ac-sync button+button')
  await click('.ac-list button');await focus('.ac-list button');await press('F10',8);await until('!!'+q('.ac-menu'));await readable('site-menu');await press('Escape')
  for(const selector of ['.ac-local','.ac-filter-toggle','.ac-offline','.ac-sync button','.ac-list li:nth-child(4) button','.ac-main>.ac-actions button:not(.primary):not(:disabled)','.ac-main>.ac-actions button.primary']){
   const at=await evaluate(`(()=>{const e=${q(selector)};e.scrollIntoView({block:'nearest'});const b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()`)
   await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:at[0],y:at[1]});await settle()
   check(await evaluate(q(selector)+".matches(':hover')"),selector+': pointer missed it')
   for(const line of await faint('.article-center',least))check(false,theme+' hover '+selector+': '+line)
  }
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1})
  await click('.ac-local');await until("document.querySelector('.ac-local').ariaPressed==='true'&&!!document.querySelector('.ac-list button:not(:disabled)')")
  await click('.ac-list button');await readable('local')
  await click('.ac-main>.ac-actions button.primary');await until('!!'+q('.ac-detail'));await readable('preview','.ac-detail')
 }

 // Escape closes only the innermost popup and hands focus back to its opener.
 for(const [popup,opener,isOpen,label] of [
  ['.ac-columns fieldset input:not(:disabled)','.ac-columns summary',q('.ac-columns')+'.open','column menu'],
  ['.ac-sync input','.ac-sync button+button','!!'+q('.ac-sync>div'),'sync options']]){
  const openPopup=async()=>{await browser.open({width:860,height:560});await focus(opener);await press('Enter');await until(isOpen)}
  await openPopup()
  await focus(popup);await press('Escape')
  check(!await evaluate(isOpen),label+': Escape leaves it open')
  check(await closed()===0,label+': Escape closes the whole Article Center')
  check(await focused(opener),label+': Escape loses focus')
  await openPopup()
  await evaluate(q('.article-center h2')+".dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");await settle()
  check(!await evaluate(isOpen),label+': outside click leaves it open')
 }
 await browser.open({width:860,height:560})

 // One tab stop for the list; arrows move the selection.
 const option=n=>`.ac-list li:nth-child(${n}) button`
 check(await evaluate("document.querySelectorAll('.ac-list button[tabindex=\"0\"]').length===1"),'list: every row is a tab stop')
 await focus(option(1));await press('ArrowDown')
 check(await focused(option(2))&&await evaluate(q(option(2))+".getAttribute('aria-selected')==='true'"),'list: ArrowDown does not move')
 await press('End')
 check(await focused('.ac-list li:last-child button'),'list: End does not move')
 await press('Home')
 check(await focused(option(1)),'list: Home does not move')
 await press('ArrowUp')
 check(await focused(option(1)),'list: ArrowUp leaves the first row')

 // Keyboard context menu.
 await settle();await press('F10',8);await until('!!'+q('.ac-menu'))
 const inMenu="!!document.activeElement.closest('.ac-menu')"
 check(await evaluate(inMenu),'context menu: focus stays outside the menu')
 const first=await evaluate('document.activeElement.textContent')
 await press('ArrowDown')
 check(await evaluate(inMenu)&&await evaluate('document.activeElement.textContent')!==first,'context menu: arrows do not move')
 await press('End');await press('ArrowDown')
 check(await evaluate('document.activeElement.textContent')===first,'context menu: arrows do not wrap')
 await press('Escape')
 check(!await evaluate('!!'+q('.ac-menu')),'context menu: Escape leaves it open')
 check(await focused(option(1)),'context menu: Escape loses the row focus')
 check(await closed()===0,'context menu: Escape closes the whole Article Center')
 await settle();await press('F10',8);await until('!!'+q('.ac-menu'));await press('Tab')
 check(!await evaluate('!!'+q('.ac-menu')),'context menu: Tab leaves it open')

 // With nothing open, Escape still closes the dialog.
 await press('Escape')
 check(await closed()===1,'dialog: Escape no longer closes it')
}finally{await browser.close()}
assert.deepEqual(failures,[],`${failures.length} of ${checks} checks failed`)
console.log(`Article Center: ${checks} layout and keyboard checks passed`)
