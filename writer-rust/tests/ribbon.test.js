// Ribbon (alpha12 #01): pure model and jsdom rendering. No Tauri, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','DOMParser','Event','KeyboardEvent','MouseEvent','InputEvent','FocusEvent','Range','Selection','requestAnimationFrame','cancelAnimationFrame','localStorage','StorageEvent']){
 if(!(k in g)||k==='navigator'||k==='localStorage')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[],NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
dom.window.document.elementFromPoint=()=>null
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.Range.prototype.getBoundingClientRect=()=>({top:0,left:0,right:0,bottom:0,width:0,height:0})
dom.window.HTMLElement.prototype.getClientRects=function(){return [{}]}
// Controllable prefers-color-scheme.
const media={matches:false,listeners:new Set(),addEventListener(_,f){this.listeners.add(f)},removeEventListener(_,f){this.listeners.delete(f)}}
g.matchMedia=()=>media;dom.window.matchMedia=()=>media

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-ribbon-test-'))
await build({
 stdin:{contents:`export * from './Ribbon.jsx'
export * from './toolbar.js'
export {EditorToolbar,RIBBON_PRESENCE_ATTR as TB_ATTR,RIBBON_PRESENCE_EVENT as TB_EVENT,COMPACT_EXPANDED_KEY} from './EditorToolbar.jsx'
export {default as Image} from '@tiptap/extension-image'
export {Editor} from '@tiptap/core'
export {default as StarterKit} from '@tiptap/starter-kit'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const en=(_,e)=>e
const make=(content='<p>Hello world</p>')=>new M.Editor({element:document.createElement('div'),extensions:[M.StarterKit.configure({link:{openOnClick:false,autolink:false}}),M.Image.configure({allowBase64:true}),...M.visualExtensions],content})
async function mount(props){
 localStorage.clear()
 const el=document.createElement('div');document.body.append(el)
 const r=M.createRoot(el)
 await M.act(async()=>r.render(M.React.createElement(M.Ribbon,{t:en,...props})))
 const rerender=async p=>M.act(async()=>r.render(M.React.createElement(M.Ribbon,{t:en,...props,...p})))
 return {el,rerender,unmount:async()=>{await M.act(async()=>r.unmount());el.remove()}}
}
const btn=(el,id)=>el.querySelector(`[data-ribbon="${id}"]`)
const tab=(el,id)=>el.querySelector('#olw-rb-tab-'+id)
const click=async b=>M.act(async()=>b.dispatchEvent(new window.MouseEvent('click',{bubbles:true})))
const key=async(target,k,extra={})=>M.act(async()=>target.dispatchEvent(new window.KeyboardEvent('keydown',{key:k,bubbles:true,...extra})))

test('ribbon model: every tab, unique ids per group, all contract actions reachable',()=>{
 assert.deepEqual(M.TABS.map(x=>x.id),['file','home','insert','picture','table','wp','tools','settings'])
 const used=new Set()
 for(const t of M.TABS){
  assert.ok(t.label.length===2&&t.groups.length)
  const ids=new Set(t.groups.map(g=>g.id));assert.equal(ids.size,t.groups.length,t.id)
  for(const g of t.groups)for(const i of g.items){assert.ok(i.icon&&i.label.length===2,i.id);if(i.action)used.add(i.action)}
 }
 for(const k of M.ACTION_KEYS)assert.ok(used.has(k),k)
})

test('ribbon fitGroups keeps leading groups and reserves the overflow button',()=>{
 assert.equal(M.fitGroups([100,100,100],0),3)
 assert.equal(M.fitGroups([100,100,100],300),3)
 assert.equal(M.fitGroups([100,100,100],299,44),2)
 assert.equal(M.fitGroups([100,100,100],143,44),0)
})

test('ribbon theme helpers normalize, resolve and cycle',()=>{
 assert.equal(M.normalizeTheme('bogus'),'system')
 assert.equal(M.resolveTheme('system',true),'dark')
 assert.equal(M.resolveTheme('system',false),'light')
 assert.equal(M.resolveTheme('dark',false),'dark')
 assert.deepEqual(['system','light','dark'].map(M.nextTheme),['light','dark','system'])
})

test('ribbon itemState: missing callback, busy guard, publish permission, save dirty state',()=>{
 const item=id=>M.TABS.flatMap(t=>t.groups.flatMap(g=>g.items)).find(i=>i.action===id)
 const f=()=>{}
 assert.equal(M.itemState(item('site'),{actions:{}}).disabled,true)
 assert.equal(M.itemState(item('site'),{actions:{site:f},busy:true}).disabled,false)
 assert.equal(M.itemState(item('save'),{actions:{save:f},busy:true}).disabled,true)
 assert.equal(M.itemState(item('save'),{actions:{save:f},dirty:false}).disabled,true)
 assert.equal(M.itemState(item('save'),{actions:{save:f}}).disabled,false)
 assert.equal(M.itemState(item('publish'),{actions:{publish:f},canPublish:false}).disabled,true)
 assert.equal(M.itemState(item('publish'),{actions:{publish:f},canPublish:true}).disabled,false)
})

test('ribbon renders accessible tabs, switches with arrow keys and runs actions',async()=>{
 const calls=[],actions=Object.fromEntries(M.ACTION_KEYS.map(k=>[k,()=>calls.push(k)]))
 const r=await mount({actions,canPublish:true,dirty:true})
 const tabs=[...r.el.querySelectorAll('[role=tab]')]
 assert.equal(tabs.length,8)
 assert.equal(tab(r.el,'home').getAttribute('aria-selected'),'true')
 assert.equal(tabs.filter(x=>x.tabIndex===0).length,1)
 await key(tab(r.el,'home'),'ArrowRight')
 assert.equal(tab(r.el,'insert').getAttribute('aria-selected'),'true')
 assert.equal(localStorage.getItem(M.TAB_KEY),'insert')
 await key(tab(r.el,'insert'),'Home')
 assert.equal(tab(r.el,'file').getAttribute('aria-selected'),'true')
 assert.ok(r.el.querySelector('.olw-rb-dot'),'unsaved marker')
 await click(btn(r.el,'save'));await click(btn(r.el,'publish'));await click(btn(r.el,'newPost'))
 assert.deepEqual(calls,['save','publish','newPost'])
 await r.rerender({busy:true})
 assert.equal(btn(r.el,'publish').disabled,true);assert.equal(btn(r.el,'center').disabled,false)
 await click(tab(r.el,'wp'))
 for(const id of ['preflight','previewTheme','site','library','accounts','transfer']){await click(btn(r.el,id))}
 assert.deepEqual(calls.slice(3),['preflight','previewTheme','site','library','accounts'])
 // Panel roving focus and Escape back to the tab.
 const first=r.el.querySelector('#olw-rb-panel button:not([disabled])');first.focus()
 await key(first,'ArrowRight');assert.notEqual(document.activeElement,first)
 await key(document.activeElement,'Escape');assert.equal(document.activeElement,tab(r.el,'wp'))
 await r.unmount()
})

test('ribbon keeps supplemental editor commands and disables them in source mode',async()=>{
 const editor=make('<h2><strong>Hello</strong> world</h2>')
 const r=await mount({editor,mode:0})
 try {
  await M.act(async()=>editor.commands.setTextSelection({from:1,to:6}))
  await click(btn(r.el,'clearStructure'))
  assert.match(editor.getHTML(),/^<p>Hello world<\/p>/)
  await click(tab(r.el,'table'))
  assert.equal(btn(r.el,'headerColumn').disabled,true)
  await M.act(async()=>editor.commands.insertTable({rows:2,cols:2,withHeaderRow:false}))
  assert.equal(btn(r.el,'headerColumn').disabled,false)
  await click(btn(r.el,'headerColumn'))
  assert.equal(editor.getJSON().content.find(node=>node.type==='table').content[0].content[0].type,'tableHeader')
  await r.rerender({mode:1})
  assert.equal(btn(r.el,'headerColumn').disabled,true)
 } finally {
  await r.unmount()
  editor.destroy()
 }
})

test('ribbon exposes the six new actions through their tabs',async()=>{
 const calls=[]
 const actions=Object.fromEntries(M.ACTION_KEYS.map(id=>[id,()=>calls.push(id)]))
 const r=await mount({actions})
 try {
  assert.equal(btn(r.el,'clearStructure').disabled,true)
  for(const [name, ids] of [
   ['home',['organizer','stages','related']],['file',['exportPost']],
   ['picture',['imageManager']],['tools',['merge']],
  ]){
   await click(tab(r.el,name))
   for(const id of ids)await click(btn(r.el,id))
  }
  assert.deepEqual(calls,['organizer','stages','related','exportPost','imageManager','merge'])
 } finally {
  await r.unmount()
 }
})

test('ribbon collapse with Ctrl+F1 persists and peeks the panel on tab click',async()=>{
 const r=await mount({})
 assert.ok(r.el.querySelector('#olw-rb-panel'))
 await key(window,'F1',{ctrlKey:true})
 assert.equal(r.el.querySelector('#olw-rb-panel'),null)
 assert.equal(localStorage.getItem(M.COLLAPSE_KEY),'1')
 await click(tab(r.el,'tools'))
 assert.ok(r.el.querySelector('.olw-rb-peek #olw-rb-panel'))
 await M.act(async()=>document.body.dispatchEvent(new window.MouseEvent('mousedown',{bubbles:true})))
 assert.equal(r.el.querySelector('#olw-rb-panel'),null)
 await click(r.el.querySelector('[name=ribbon-collapse]'))
 assert.ok(r.el.querySelector('#olw-rb-panel'));assert.equal(localStorage.getItem(M.COLLAPSE_KEY),'0')
 await r.unmount()
})

test('ribbon theme: system follows media, buttons persist and set data-theme',async()=>{
 const r=await mount({})
 const html=document.documentElement
 assert.equal(html.dataset.theme,'light')
 media.matches=true;await M.act(async()=>{for(const f of media.listeners)f({matches:true})})
 assert.equal(html.dataset.theme,'dark')
 await click(tab(r.el,'settings'))
 await click(btn(r.el,'theme-light'))
 assert.equal(html.dataset.theme,'light');assert.equal(localStorage.getItem(M.THEME_KEY),'light')
 assert.equal(btn(r.el,'theme-light').getAttribute('aria-pressed'),'true')
 await click(r.el.querySelector('[name=ribbon-theme]'))
 assert.equal(localStorage.getItem(M.THEME_KEY),'dark');assert.equal(html.dataset.theme,'dark')
 media.matches=false
 await r.unmount()
})

test('ribbon quick view toggles call left, right and focus',async()=>{
 const calls=[]
 const r=await mount({actions:{left:()=>calls.push('l'),right:()=>calls.push('r'),focus:()=>calls.push('f')}})
 for(const k of ['left','right','focus'])await click(r.el.querySelector(`[name=ribbon-quick-${k}]`))
 assert.deepEqual(calls,['l','r','f'])
 await r.unmount()
})

// ---- integrated ribbon #1: formatting, contextual tabs, quick access toolbar, density, DPI overflow ----
const zh=z=>z
const change=async(el,value)=>M.act(async()=>{el.value=value;el.dispatchEvent(new window.Event('change',{bubbles:true}))})
const tabIds=el=>[...el.querySelectorAll('[role=tab]')].map(x=>x.id.replace('olw-rb-tab-',''))
const selected=el=>el.querySelector('[role=tab][aria-selected=true]').id.replace('olw-rb-tab-','')
const imagePos=editor=>{let pos=-1;editor.state.doc.descendants((n,p)=>{if(n.type.name==='image')pos=p});return pos}
const PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

test('ribbon model: contextual tabs, command registry and bilingual labels',()=>{
 assert.deepEqual(M.CONTEXT_TABS.map(x=>x.id),['pictureFormat','tableDesign','tableLayout'])
 assert.deepEqual(M.contextTabsFor(null),[])
 assert.deepEqual(M.contextTabsFor({image:-1,table:true}).map(x=>x.id),['tableDesign','tableLayout'])
 assert.deepEqual(M.contextTabsFor({image:4,table:false}).map(x=>x.id),['pictureFormat'])
 for(const t of M.CONTEXT_TABS){
  assert.ok(t.label[0]&&t.label[1]&&t.set[0]&&t.set[1],t.id)
  assert.equal(new Set(t.groups.map(g=>g.id)).size,t.groups.length,t.id)
  for(const g of t.groups){assert.ok(g.label[0]&&g.label[1]);for(const i of g.items)assert.ok(i.icon&&i.label[0]&&i.label[1],i.id)}
 }
 // Every docked EditorToolbar command is reachable from the integrated ribbon.
 for(const id of ['undo','redo','block','font','size','lineHeight','bold','italic','underline','strike','code','subscript','superscript',
  'color','highlight','clear','left','center','right','justify','bulletList','orderedList','outdent','indent','blockquote','rule',
  'link','unlink','image','insertTable','rowBefore','rowAfter','colBefore','colAfter','deleteRow','deleteCol','merge','split',
  'headerRow','deleteTable','editImage','alt','imageWidth','removeImage'])assert.ok(M.COMMANDS.has(id),id)
 const used=new Set(M.CONTEXT_TABS.flatMap(t=>t.groups.flatMap(g=>g.items.map(i=>i.action)).filter(Boolean)))
 for(const k of M.CONTEXT_ACTION_KEYS)assert.ok(used.has(k),k)
 assert.ok(!M.QAT_CANDIDATES.includes('font')&&M.QAT_CANDIDATES.includes('bold')&&M.QAT_CANDIDATES.includes('save'))
})

test('ribbon quick access helpers normalize, toggle, move and persist',()=>{
 localStorage.clear()
 assert.deepEqual(M.loadQat(),M.DEFAULT_QAT)
 assert.deepEqual(M.normalizeQat('junk'),M.DEFAULT_QAT)
 assert.deepEqual(M.normalizeQat(['bold','bogus',3,'bold','save']),['bold','save'])
 assert.deepEqual(M.normalizeQat([]),[])
 assert.deepEqual(M.toggleQat(['save'],'bold'),['save','bold'])
 assert.deepEqual(M.toggleQat(['save','bold'],'save'),['bold'])
 assert.deepEqual(M.toggleQat(['save'],'font'),['save'],'selects cannot be pinned')
 const full=M.QAT_CANDIDATES.slice(0,M.QAT_LIMIT)
 assert.equal(M.toggleQat(full,M.QAT_CANDIDATES[M.QAT_LIMIT]),full)
 assert.deepEqual(M.moveQat(['a','b','c'],'c',-1),['a','c','b'])
 assert.deepEqual(M.moveQat(['a','b'],'a',-1),['a','b'])
 M.saveQat(['publish','bold'])
 assert.deepEqual(M.loadQat(),['publish','bold'])
 localStorage.setItem(M.QAT_KEY,'{broken')
 assert.deepEqual(M.loadQat(),M.DEFAULT_QAT)
})

test('ribbon planRibbon drops captions before moving groups into overflow',()=>{
 assert.deepEqual(M.planRibbon([100,100],[50,50],0),{tight:false,count:2})
 assert.deepEqual(M.planRibbon([100,100],[0,0],250),{tight:false,count:2})
 assert.deepEqual(M.planRibbon([100,0],[0,0],150),{tight:false,count:2},'measure full widths first')
 assert.deepEqual(M.planRibbon([100,100],[0,0],150),{tight:true,count:2},'then measure icon-only widths')
 assert.deepEqual(M.planRibbon([100,100],[60,60],150),{tight:true,count:2})
 assert.deepEqual(M.planRibbon([100,100,100],[60,60,60],150,44),{tight:true,count:1})
 assert.equal(M.normalizeDensity('bogus'),'compact')
})

test('ribbon Home and Insert carry the formatting set: marks, selects, colour, paragraph and table grid',async()=>{
 const editor=make('<p>Hello world</p><p>Second</p>')
 const r=await mount({editor,mode:0,actions:{image:()=>{}}})
 try{
  await M.act(async()=>editor.commands.setTextSelection({from:1,to:6}))
  assert.equal(selected(r.el),'home')
  assert.equal(btn(r.el,'bold').getAttribute('aria-label'),'Bold (Ctrl+B)')
  await click(btn(r.el,'bold'))
  assert.match(editor.getHTML(),/<strong>Hello<\/strong>/)
  assert.equal(btn(r.el,'bold').getAttribute('aria-pressed'),'true')
  await change(btn(r.el,'font'),'Arial, sans-serif')
  assert.match(editor.getHTML(),/font-family: Arial/)
  assert.equal(btn(r.el,'font').value,'Arial, sans-serif')
  await change(btn(r.el,'block'),'h2')
  assert.match(editor.getHTML(),/^<h2>/)
  await click(btn(r.el,'color'))
  const pop=r.el.querySelector('.olw-rb-pop[role=dialog]');assert.ok(pop)
  await click(pop.querySelector('button[aria-label="#c0392b"]'))
  assert.match(editor.getHTML(),/color: (#c0392b|rgb\(192, 57, 43\))/)
  assert.equal(r.el.querySelector('.olw-rb-pop'),null)
  await click(btn(r.el,'center'))
  assert.match(editor.getHTML(),/text-align: center/)
  assert.equal(btn(r.el,'indent').disabled,true,'indent needs a list')
  await M.act(async()=>editor.commands.setTextSelection(editor.state.doc.content.size-2))
  await click(btn(r.el,'bulletList'))
  assert.match(editor.getHTML(),/<ul>/)
  await click(btn(r.el,'undo'))
  assert.doesNotMatch(editor.getHTML(),/<ul>/)
  // Insert: table grid popover, picture action stays a workflow action.
  await click(tab(r.el,'insert'))
  assert.equal(btn(r.el,'image').disabled,false)
  await M.act(async()=>editor.commands.setTextSelection(editor.state.doc.content.size-1))
  await click(btn(r.el,'insertTable'))
  await click(r.el.querySelector('.olw-rb-grid [data-cell="2x3"]'))
  const table=editor.getJSON().content.find(n=>n.type==='table')
  assert.equal(table.content.length,2);assert.equal(table.content[0].content.length,3)
  assert.equal(selected(r.el),'tableDesign','table context opens Table Design')
  // Source mode disables formatting and hides contextual tabs.
  await r.rerender({mode:1})
  assert.ok(!tabIds(r.el).includes('tableDesign'))
  await click(tab(r.el,'home'))
  assert.equal(btn(r.el,'bold').disabled,true);assert.equal(btn(r.el,'font').disabled,true)
 }finally{await r.unmount();editor.destroy()}
})

test('ribbon contextual tabs follow table and picture selection and reach the properties panel',async()=>{
 const calls=[]
 const editor=make(`<p>Intro</p><table><tbody><tr><td><p>a</p></td><td><p>b</p></td></tr><tr><td><p>c</p></td><td><p>d</p></td></tr></tbody></table><p><img src="${PNG}" alt="old"></p><p>End</p>`)
 const actions={properties:info=>calls.push(['properties',info]),editImage:a=>calls.push(['editImage',a])}
 const r=await mount({editor,mode:0,actions})
 try{
  assert.deepEqual(tabIds(r.el),['file','home','insert','picture','table','wp','tools','settings'])
  let cell=-1;editor.state.doc.descendants((n,p)=>{if(cell<0&&n.type.name==='tableCell')cell=p})
  await M.act(async()=>editor.commands.setTextSelection(cell+2))
  assert.deepEqual(tabIds(r.el).slice(-2),['tableDesign','tableLayout'])
  assert.equal(selected(r.el),'tableDesign')
  assert.equal(tab(r.el,'tableDesign').dataset.context,'table')
  assert.equal(localStorage.getItem(M.TAB_KEY),null,'contextual tabs are never persisted')
  await click(btn(r.el,'tableProperties'))
  assert.deepEqual(calls.pop(),['properties',{kind:'table'}])
  await click(btn(r.el,'headerRow'))
  assert.equal(editor.getJSON().content[1].content[0].content[0].type,'tableHeader')
  await click(tab(r.el,'tableLayout'))
  await click(btn(r.el,'rowAfter'))
  assert.equal(editor.getJSON().content[1].content.length,3)
  assert.equal(btn(r.el,'moveColLeft').disabled,true)
  assert.equal(btn(r.el,'moveColRight').disabled,false)
  // Leaving the table removes the contextual tabs and returns to the last normal tab.
  await M.act(async()=>editor.commands.setTextSelection(2))
  assert.ok(!tabIds(r.el).includes('tableLayout'))
  assert.equal(selected(r.el),'home')
  // Picture selection opens Picture Format.
  await M.act(async()=>editor.commands.setNodeSelection(imagePos(editor)))
  assert.equal(selected(r.el),'pictureFormat')
  await click(btn(r.el,'editImage'))
  const [kind,attrs]=calls.pop();assert.equal(kind,'editImage');assert.equal(attrs.src,PNG);assert.equal(attrs.pos,imagePos(editor))
  await click(btn(r.el,'imageProperties'))
  assert.equal(calls.pop()[1].kind,'image')
  await change(btn(r.el,'imageWidth'),'50%')
  assert.equal(editor.state.doc.nodeAt(imagePos(editor)).attrs.width,'50%')
  await click(btn(r.el,'alt'))
  const form=r.el.querySelector('.olw-rb-form'),input=form.querySelector('input')
  assert.equal(input.value,'old')
  input.value='  New alt  '
  await M.act(async()=>form.dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})))
  assert.equal(editor.state.doc.nodeAt(imagePos(editor)).attrs.alt,'New alt')
  await click(btn(r.el,'removeImage'))
  assert.equal(imagePos(editor),-1)
  assert.ok(!tabIds(r.el).includes('pictureFormat'))
 }finally{await r.unmount();editor.destroy()}
})

test('ribbon autoContext={false} shows contextual tabs without switching',async()=>{
 const editor=make('<table><tbody><tr><td><p>a</p></td></tr></tbody></table>')
 const r=await mount({editor,mode:0,autoContext:false})
 try{
  await M.act(async()=>editor.commands.setTextSelection(3))
  assert.ok(tabIds(r.el).includes('tableDesign'))
  assert.equal(selected(r.el),'home')
 }finally{await r.unmount();editor.destroy()}
})

test('ribbon quick access toolbar: defaults, right-click pinning, customize panel and reset',async()=>{
 const calls=[],actions=Object.fromEntries(M.ACTION_KEYS.map(k=>[k,()=>calls.push(k)]))
 const r=await mount({actions,canPublish:true,t:zh})
 try{
  const qat=()=>[...r.el.querySelectorAll('.olw-rb-qat [data-qat]')].map(b=>b.dataset.qat)
  assert.equal(r.el.querySelector('.olw-rb-qat').getAttribute('aria-label'),'快速存取工具列')
  assert.deepEqual(qat(),M.DEFAULT_QAT)
  assert.equal(r.el.querySelector('[name=ribbon-qat-undo]').disabled,true,'no editor')
  await click(r.el.querySelector('[name=ribbon-qat-save]'))
  assert.deepEqual(calls,['save'])
  await M.act(async()=>btn(r.el,'organizer').dispatchEvent(new window.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:40,clientY:50})))
  const menu=r.el.querySelector('.olw-rb-menu[role=menu]');assert.ok(menu)
  assert.equal(menu.querySelector('[name=ribbon-qat-toggle]').textContent,'加入快速存取工具列')
  await click(menu.querySelector('[name=ribbon-qat-toggle]'))
  assert.deepEqual(qat(),[...M.DEFAULT_QAT,'organizer'])
  assert.deepEqual(JSON.parse(localStorage.getItem(M.QAT_KEY)),[...M.DEFAULT_QAT,'organizer'])
  await click(r.el.querySelector('[name=ribbon-qat-organizer]'))
  assert.equal(calls.at(-1),'organizer')
  // Customize panel: reorder, remove, add, reset.
  await click(r.el.querySelector('[name=ribbon-qat-customize]'))
  const panel=r.el.querySelector('.olw-rb-qatpanel');assert.ok(panel)
  await click(panel.querySelector('[aria-label="上移 · 文章整理"]'))
  assert.deepEqual(qat().slice(-2),['organizer','publish'])
  await click(panel.querySelector('[aria-label="移除 · 復原"]'))
  assert.ok(!qat().includes('undo'))
  await change(panel.querySelector('select[name=command]'),'site')
  await M.act(async()=>panel.querySelector('.olw-rb-qatadd').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})))
  assert.equal(qat().at(-1),'site')
  await click(panel.querySelector('[name=ribbon-qat-reset]'))
  assert.deepEqual(qat(),M.DEFAULT_QAT)
  // Outside click closes the panel.
  await M.act(async()=>document.body.dispatchEvent(new window.MouseEvent('mousedown',{bubbles:true})))
  assert.equal(r.el.querySelector('.olw-rb-qatpanel'),null)
  // Remove through the context menu of the QAT button itself.
  await M.act(async()=>r.el.querySelector('[name=ribbon-qat-publish]').dispatchEvent(new window.MouseEvent('contextmenu',{bubbles:true,cancelable:true})))
  assert.equal(r.el.querySelector('[name=ribbon-qat-toggle]').textContent,'從快速存取工具列移除')
  await click(r.el.querySelector('[name=ribbon-qat-toggle]'))
  assert.ok(!qat().includes('publish'))
 }finally{await r.unmount()}
})

test('ribbon density toggles compact and standard and persists',async()=>{
 const r=await mount({})
 try{
  const root=r.el.querySelector('.olw-ribbon')
  assert.equal(root.dataset.density,'compact')
  await click(r.el.querySelector('[name=ribbon-density]'))
  assert.equal(root.dataset.density,'standard');assert.ok(root.classList.contains('olw-rb-standard'))
  assert.equal(localStorage.getItem(M.DENSITY_KEY),'standard')
 }finally{await r.unmount()}
})

test('ribbon overflow: icon-only first, then More, re-measured after DPI and density changes',async()=>{
 const proto=window.HTMLElement.prototype
 const ow=Object.getOwnPropertyDescriptor(proto,'offsetWidth'),cw=Object.getOwnPropertyDescriptor(window.Element.prototype,'clientWidth')
 const dpr=Object.getOwnPropertyDescriptor(window,'devicePixelRatio')
 let panelWidth=500
 Object.defineProperty(proto,'offsetWidth',{configurable:true,get(){return this.classList?.contains('olw-rb-group')?(this.closest('.olw-rb-tight')?60:120):0}})
 Object.defineProperty(window.Element.prototype,'clientWidth',{configurable:true,get(){return this.id==='olw-rb-panel'?panelWidth:0}})
 const r=await mount({})
 try{
  const root=r.el.querySelector('.olw-ribbon')
  const groups=()=>[...r.el.querySelectorAll('.olw-rb-groups > .olw-rb-group')].length
  // Home has five groups: 5×126 > 492 full, 5×66 fits icon-only.
  assert.ok(root.classList.contains('olw-rb-tight'));assert.equal(groups(),5)
  assert.equal(r.el.querySelector('[name=ribbon-more]'),null)
  panelWidth=250
  Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:1.5})
  await M.act(async()=>{for(const f of [...media.listeners])f({matches:false})})
  assert.equal(root.dataset.dpr,'1.5')
  assert.equal(groups(),3,'44 + 3×66 fits in 242')
  await click(r.el.querySelector('[name=ribbon-more]'))
  assert.equal(r.el.querySelectorAll('.olw-rb-overflow .olw-rb-group').length,2)
  panelWidth=900
  await click(r.el.querySelector('[name=ribbon-density]'))
  assert.ok(!root.classList.contains('olw-rb-tight'));assert.equal(groups(),5)
 }finally{
  await r.unmount()
  Object.defineProperty(proto,'offsetWidth',ow);Object.defineProperty(window.Element.prototype,'clientWidth',cw)
  if(dpr)Object.defineProperty(window,'devicePixelRatio',dpr);else delete window.devicePixelRatio
 }
})

test('integrated ribbon slims EditorToolbar, keeps link dialog and lets the full bar come back',async()=>{
 localStorage.clear()
 assert.equal(M.TB_ATTR,M.RIBBON_PRESENCE_ATTR);assert.equal(M.TB_EVENT,M.RIBBON_PRESENCE_EVENT)
 const editor=make('<p>Hello world</p>')
 const host=document.createElement('div');document.body.append(host)
 const tr=M.createRoot(host)
 await M.act(async()=>tr.render(M.React.createElement(M.EditorToolbar,{editor,t:en,storage:null})))
 const bar=()=>host.querySelector('.etb[role=toolbar]')
 try{
  assert.ok(host.querySelector('.etb-g'),'full toolbar without a ribbon')
  const r=await mount({editor,mode:0})
  assert.equal(document.documentElement.dataset.olwRibbon,'integrated')
  assert.equal(bar().dataset.compact,'1')
  assert.equal(host.querySelector('.etb-g'),null)
  assert.ok(host.querySelector('[aria-label="Zoom editor in"]'),'zoom stays')
  // Ribbon Link opens the toolbar link dialog in the slim bar.
  await M.act(async()=>editor.commands.setTextSelection({from:1,to:6}))
  await click(tab(r.el,'insert'));await click(btn(r.el,'link'))
  const form=host.querySelector('.etb-compact-link .etb-form');assert.ok(form)
  await M.act(async()=>{const i=form.querySelector('input');const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;set.call(i,'https://example.test');i.dispatchEvent(new window.Event('input',{bubbles:true}))})
  await M.act(async()=>form.dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})))
  assert.match(editor.getHTML(),/<a [^>]*href="https:\/\/example.test"[^>]*>Hello<\/a>/)
  // The expand switch restores the full toolbar while the ribbon stays.
  await M.act(async()=>host.querySelector('[name=etb-expand]').click())
  assert.ok(host.querySelector('.etb-g'));assert.equal(bar().dataset.compact,undefined)
  await M.act(async()=>host.querySelector('[name=etb-expand]').click())
  assert.equal(host.querySelector('.etb-g'),null)
  await r.unmount()
  assert.equal(document.documentElement.dataset.olwRibbon,undefined)
  assert.ok(host.querySelector('.etb-g'),'full toolbar returns when the ribbon unmounts (focus mode)')
  assert.equal(host.querySelector('[name=etb-expand]'),null)
 }finally{await M.act(async()=>tr.unmount());host.remove();editor.destroy()}
})

test('EditorToolbar compact prop overrides ribbon detection',async()=>{
 const editor=make()
 const host=document.createElement('div');document.body.append(host)
 const tr=M.createRoot(host)
 try{
  await M.act(async()=>tr.render(M.React.createElement(M.EditorToolbar,{editor,t:zh,storage:null,compact:true})))
  assert.equal(host.querySelector('.etb').dataset.compact,'1')
  assert.ok(host.querySelector('.etb-compact-note').textContent.includes('功能區'))
  await M.act(async()=>tr.render(M.React.createElement(M.EditorToolbar,{editor,t:zh,storage:null,compact:false})))
  assert.ok(host.querySelector('.etb-g'))
 }finally{await M.act(async()=>tr.unmount());host.remove();editor.destroy()}
})
