// Picture surfaces in light and dark themes, checked in a real Chromium engine with synthetic pictures.
// Usage: node tests/image-dark-ui-smoke.mjs   (WRITER_SHOTS=<dir> also saves screenshots)
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {startBrowser} from './fixtures/image-dark-browser.mjs'

const failures=[]
let checks=0
const check=(ok,label)=>{checks++;if(!ok)failures.push(label)}
const browser=await startBrowser()
const {evaluate,until,press,send,open,contrast,focusInfo}=browser
const shot=async name=>{if(process.env.WRITER_SHOTS)writeFileSync(join(process.env.WRITER_SHOTS,name+'.png'),Buffer.from((await send('Page.captureScreenshot')).data,'base64'))}
// Text needs 4.5:1, icons 3:1. Disabled controls are exempt but must not vanish (2:1).
async function readable(selector,at){
 const rows=await contrast(selector)
 check(rows.length>0,at+': nothing measured')
 for(const r of rows){
  const need=r.disabled?2:r.kind==='icon'?3:4.5
  check(r.ratio>=need,`${at}: ${r.ratio}:1 < ${need} ${r.el} ${r.fg} on ${r.bg}`)
 }
}
const ring=(info,at)=>check(info.style!=='none'&&info.width>=2&&info.ratio>=3,`${at}: focus ring ${info.el} ${info.style} ${info.width}px ${info.ratio}:1`)
// No sideways scrolling and nothing outside the window.
const fits=async(selector,at)=>check(await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}),r=e.getBoundingClientRect()
 return e.scrollWidth<=e.clientWidth+1&&r.left>=-1&&r.right<=innerWidth+1})()`),at+': '+selector+' does not fit the window width')
const addPictures=async()=>{
 await evaluate(`(async()=>{const d=new DataTransfer();d.items.add(await __file('a.png'));d.items.add(await __file('a-long-synthetic-picture-file-name.png'))
  const i=document.querySelector('input[type=file][multiple]');i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}))})()`)
 await until("document.querySelectorAll('.batch-list li').length===2")
}
const selectPicture=async()=>{
 await evaluate("(()=>{let p;__editor.state.doc.descendants((n,i)=>{if(n.type.name==='image')p=i});__editor.chain().focus().setNodeSelection(p).run()})()")
 await until("!!document.querySelector('.etb-float-image')&&document.querySelectorAll('.etb-handle').length===8")
 await wait(250)
}

try{
 for(const theme of ['light','dark'])for(const lang of ['zh-TW','en'])for(const [width,height] of [[900,800],[360,480]]){
  const at=`${theme} ${lang} ${width}x${height}`,tag=`${theme}-${lang}-${width}`

  // Article picture batch: an aria-modal panel that must own focus.
  await open({view:'batch',width,height,lang,theme,ready:'#opener'})
  await evaluate("document.querySelector('#opener').focus()");await press('Enter')
  await until("!!document.querySelector('.article-batch')")
  check(await evaluate("document.activeElement===document.querySelector('.article-batch')"),at+': the batch panel did not take focus')
  await readable('.article-batch',at+' batch');await fits('.article-batch',at)
  for(let i=0;i<12;i++){await press('Tab');const f=await focusInfo();check(f.inDialog,at+': Tab left the batch panel: '+f.el);ring(f,at+' batch')}
  for(let i=0;i<8;i++){await press('Tab',8);check((await focusInfo()).inDialog,at+': Shift+Tab left the batch panel')}
  await evaluate("document.querySelector('.ab-actions button').click()");await until("!!document.querySelector('.ab-summary')")
  check((await focusInfo()).inDialog,at+': focus was lost after processing')
  await readable('.article-batch',at+' batch done');await shot('batch-'+tag)
  await press('Escape');await until("!document.querySelector('.article-batch')")
  check(await evaluate("document.activeElement.id==='opener'"),at+': focus did not return to the opener')

  // Batch pictures dialog, including the file list, per-site presets and the collage mode.
  await open({view:'picture-batch',width,height,lang,theme,ready:'dialog .batch'})
  await addPictures()
  await readable('dialog',at+' picture batch');await fits('dialog',at);await shot('picture-batch-'+tag)
  await evaluate("document.querySelectorAll('.batch-modes input')[2].click()");await until("!!document.querySelector('.collage-preview figcaption')")
  await readable('dialog',at+' collage');await fits('dialog',at)

  await open({view:'picture',width,height,lang,theme,ready:'dialog .pic-editor'});await wait(400)
  await readable('dialog',at+' picture editor')

  // Floating picture toolbar and resize handles over a picture in the frame's own teal.
  await open({view:'editor',width,height,lang,theme,ready:'.ProseMirror img'})
  await selectPicture()
  await readable('.etb-float-image',at+' picture toolbar');await fits('.etb-float-image',at)
  await evaluate("document.querySelector('.etb-float-image button').focus()");await press('ArrowRight')
  ring(await focusInfo(),at+' picture toolbar')
  await evaluate("document.querySelector('.etb-float-image .etb-anchor button').click()");await until("!!document.querySelector('.etb-float-image .etb-pop')")
  await readable('.etb-float-image',at+' alt form')
  check(await evaluate("getComputedStyle(document.querySelector('.etb-float-image button.on')).boxShadow.includes('inset')"),at+': the open tool has no selection ring')
  check(await evaluate("getComputedStyle(document.querySelector('.etb-resize')).boxShadow!=='none'&&getComputedStyle(document.querySelector('.etb-handle')).boxShadow!=='none'"),at+': frame or handles have no contrasting halo')
  await evaluate("document.querySelector('.etb-handle.etb-h-se').focus()");await press('Tab',8);await press('Tab')
  const handle=await evaluate(`(()=>{const s=getComputedStyle(document.activeElement);return {c:document.activeElement.className,o:s.outlineStyle+' '+s.outlineColor,sh:s.boxShadow}})()`)
  check(handle.c.includes('etb-h-se')&&handle.o==='solid rgb(255, 255, 255)'&&handle.sh.includes('rgb(11, 26, 31)'),at+': handle focus has no two-tone ring '+JSON.stringify(handle))
  await shot('editor-'+tag)
 }
}finally{await browser.close()}
assert.deepEqual(failures,[])
console.log(`image dark-UI smoke: ${checks} checks passed`)
