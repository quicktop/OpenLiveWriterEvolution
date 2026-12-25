// Run on the isolated seeded WebView after reloading it with mockd attached.
(async()=>{
 const wait=ms=>new Promise(r=>setTimeout(r,ms))
 document.querySelector('.drafts-toggle[aria-expanded=false]')?.click()
 await wait(100)
 const open=async title=>{const field=document.querySelector('aside input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,title);field.dispatchEvent(new Event('input',{bubbles:true}));await wait(600);const b=[...document.querySelectorAll('aside button.item')].find(b=>b.textContent.includes(title));if(!b)throw Error(title);b.click();await wait(450)}
 for(const title of ['非常非常','Supercal','短標題','表格屬性測試文章','模擬已發布'])await open(title)
 const q=s=>document.querySelector(s)
 const active=q('.draft-tabs-select[aria-current]').parentElement.getBoundingClientRect()
 const actions=q('.draft-tabs-actions').getBoundingClientRect()
 if(active.right>actions.left+1||actions.right>innerWidth+1)throw Error('tab overflow')
 if([...document.querySelectorAll('.olw-table-edge[hidden]')].some(e=>e.offsetWidth))throw Error('hidden handles')
 q('article>header button.publish').click()
 await wait(700)
 const link=q('dialog .link code')?.innerText
 if(link!=='https://example.invalid/a56-layout-check-slug/')throw Error('unexpected slug '+link)
 const dialog=q('dialog')
 dialog.querySelector('details').open=true
 await wait(250)
 dialog.scrollTop=420
 const gap=dialog.querySelector('.dialog-corner button').getBoundingClientRect().left-
  Math.max(...[...dialog.querySelectorAll('input,select,textarea')].map(e=>e.getBoundingClientRect().right))
 if(gap<0)throw Error('close overlaps fields')
 dialog.querySelector('.dialog-corner button').click()
 await wait(200)
 ;[...document.querySelectorAll('.draft-tabs-select')].find(e=>e.textContent.includes('表格')).click()
 await wait(450)
 const cell=q('.ProseMirror td')
 getSelection().collapse(cell.querySelector('p')||cell,0)
 cell.click()
 await wait(250)
 if(!q('.properties-panel'))document.querySelectorAll('article>header button')[4].click()
 await wait(250)
 if(!q('.properties-panel .tt-bar'))throw Error('table panel')
 return {link,gap}
})()
