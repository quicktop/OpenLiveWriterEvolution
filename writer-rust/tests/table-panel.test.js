// Table panel, table/row drag, style presets, enhanced context menu and picture drag move,
// isolated in jsdom (no Tauri, no network, no user data).
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','DOMParser','Event','KeyboardEvent','MouseEvent','InputEvent','FocusEvent','ClipboardEvent','Range','Selection','requestAnimationFrame','cancelAnimationFrame','localStorage']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[], NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
dom.window.document.elementFromPoint=()=>null
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.Range.prototype.getBoundingClientRect=()=>({top:0,left:0,right:0,bottom:0,width:0,height:0})
dom.window.HTMLElement.prototype.getClientRects=function(){return [{}]}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-table-panel-test-'))
await build({
 stdin:{contents:`export * from './article-tools.js'
export * as Resize from './toolbar-resize.js'
export {visualExtensions} from './toolbar.js'
export {fidelityExtensions,prepare,starterKitOptions} from './fidelity.js'
export {TableTools} from './TableTools.jsx'
export {EditorContext} from './EditorContext.jsx'
export {Properties} from './Properties.jsx'
export {DraftTabs,useTabs} from './Tabs.jsx'
export * from './picture-layout.js'
export {Editor} from '@tiptap/core'
export {default as StarterKit} from '@tiptap/starter-kit'
export {default as Image} from '@tiptap/extension-image'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const zh=z=>z, en=(_,e)=>e
const extensions=()=>[M.StarterKit.configure(M.starterKitOptions),M.Image.configure({allowBase64:true}),...M.visualExtensions,...M.tableExtensions,...M.fidelityExtensions(en)]
const make=(content='<p>x</p>')=>{
 const host=document.createElement('div');document.body.append(host)
 const e=new M.Editor({element:host,extensions:extensions(),content})
 e.on('destroy',()=>host.remove())
 return e
}
const cellPos=(e,row,col)=>{
 const rows=[]
 e.state.doc.descendants((n,p)=>{if(n.type.name!=='tableRow')return;const list=[];n.forEach((_,off)=>list.push(p+1+off));rows.push(list);return false})
 return rows[row][col]+2
}
const grid=e=>{
 let t=null
 e.state.doc.descendants(n=>{if(!t&&n.type.name==='table')t=n;return !t})
 const rows=[];t.forEach(r=>{const row=[];r.forEach(c=>row.push({type:c.type.name,style:c.attrs.style,colwidth:c.attrs.colwidth,align:c.attrs.align}));rows.push({style:r.attrs.style,cells:row})})
 return {style:t.attrs.style,rows,cells:rows.flatMap(r=>r.cells)}
}
const table3=()=>{const e=make('<p>x</p>');e.commands.insertTable({rows:3,cols:3,withHeaderRow:true});return e}
const rectOf=(el,r)=>{el.getBoundingClientRect=()=>({...r,width:r.right-r.left,height:r.bottom-r.top,x:r.left,y:r.top})}
const mouse=(type,x,y,extra={})=>new dom.window.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0,buttons:type==='mouseup'?0:1,...extra})
async function render(el){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 await M.act(async()=>r.render(el))
 return {host,r,done:async()=>{await M.act(async()=>r.unmount());host.remove()}}
}
const act=f=>M.act(async()=>f())
// Tiptap's focus() runs one animation frame later; let it settle before the next menu.
const frame=()=>M.act(()=>new Promise(r=>setTimeout(r,40)))

// ---- geometry ------------------------------------------------------------------------------
test('edge hit, drag size and proportional column scaling',()=>{
 const row={left:0,right:300,top:40,bottom:70}, table={left:0,right:300,top:0,bottom:100}
 assert.equal(M.edgeHit({row,table},150,71),'row')
 assert.equal(M.edgeHit({row,table},150,60),null)
 assert.equal(M.edgeHit({row,table},298,98),'table','the corner wins over the last row border')
 assert.equal(M.edgeHit({row,table},400,70),null)
 assert.equal(M.edgeHit({},1,1),null)
 assert.equal(M.dragSize(30,40,16,2000),70)
 assert.equal(M.dragSize(30,-100,16,2000),16)
 assert.equal(M.dragSize(30,5000,16,2000),2000)
 assert.deepEqual(M.scaleWidths([100,200,100],800),[200,400,200])
 assert.deepEqual(M.scaleWidths([100,0,100],600),[200,200,200],'unknown widths take the known average')
 const odd=M.scaleWidths([0,0,0],400)
 assert.equal(odd.reduce((a,b)=>a+b,0),400)
 assert.ok(odd.every(w=>w>=133))
 assert.deepEqual(M.scaleWidths([100,100],10),[25,25],'never below the column minimum')
 assert.deepEqual(M.scaleWidths([],100),[])
})

test('drop indicator geometry and drag threshold',()=>{
 const {Resize:R}=M
 assert.equal(R.pastThreshold(2,2),false)
 assert.equal(R.pastThreshold(3,3),true)
 assert.deepEqual(R.dropIndicator({left:100,top:50,bottom:70}),{left:99,top:50,width:2,height:20,inline:true})
 assert.equal(R.dropIndicator({left:100,top:50,bottom:52}).height,16,'a caret is at least 16px tall')
 assert.deepEqual(R.dropIndicator({left:100,top:50,bottom:70},{inline:false,host:{left:20,right:620}}),{left:20,top:49,width:600,height:2,inline:false})
 assert.equal(R.dropIndicator({left:5000,top:10,bottom:30},{view:{width:800,height:600}}).left,798,'clamped to the viewport')
 assert.equal(R.dropIndicator(null),null)
})

// ---- presets and cell properties ------------------------------------------------------------
test('table style presets restyle the whole table in one undoable step',()=>{
 const e=table3()
 e.commands.setTextSelection(cellPos(e,1,1))
 assert.ok(M.setCellBackground(e,'#ff0000'))
 assert.ok(M.TABLE_PRESETS.length>=6)
 assert.ok(M.TABLE_PRESETS.every(p=>p.zh&&p.en&&p.id))
 assert.ok(M.applyTablePreset(e,'striped'))
 let t=grid(e)
 assert.equal(t.style,'border-collapse: collapse')
 assert.ok(t.rows[0].cells.every(c=>c.style==='background-color: #e8eef3; padding: 8px; border-bottom: 1px solid #d8dee4'))
 assert.ok(t.rows[1].cells.every(c=>c.style==='padding: 8px; border-bottom: 1px solid #d8dee4'),'the old fill is replaced')
 assert.ok(t.rows[2].cells.every(c=>c.style==='background-color: #f6f8fa; padding: 8px; border-bottom: 1px solid #d8dee4'))
 assert.ok(M.applyTablePreset(e,'boxed'))
 assert.equal(grid(e).style,'border-collapse: collapse; border: 2px solid #33413f')
 e.commands.undo()
 assert.deepEqual(grid(e),t,'one undo per preset')
 assert.ok(M.applyTablePreset(e,'plain'))
 t=grid(e)
 assert.equal(t.style,null)
 assert.ok(t.cells.every(c=>c.style===null))
 assert.equal(M.applyTablePreset(e,'nope'),false)
 assert.equal(M.applyTablePreset(e,'plain'),false,'nothing left to change')
 e.destroy()
})

test('cell properties: text color, alignment, padding and row height round-trip through HTML',()=>{
 const e=table3()
 e.commands.setTextSelection(cellPos(e,1,0))
 assert.ok(M.setCellColor(e,'#123456'))
 assert.ok(M.setCellAlign(e,'center'))
 assert.ok(M.setCellPadding(e,12))
 assert.ok(M.setRowHeight(e,48))
 assert.equal(M.setCellAlign(e,'evil'),false)
 assert.equal(M.setRowHeight(e,3),false)
 assert.equal(M.setCellColor(e,'red;x'),false)
 const info=M.tableInfo(e)
 assert.deepEqual([info.color,info.align,info.padding,info.rowHeight,info.row,info.col],['#123456','center','12px',48,1,0])
 let t=grid(e)
 assert.equal(t.rows[1].style,'height: 48px')
 assert.equal(t.rows[1].cells[0].style,'color: #123456; padding: 12px')
 assert.equal(t.rows[1].cells[1].style,null,'only the selected cell')
 assert.match(e.getHTML(),/<tr style="height: 48px;?">/)
 const again=make(e.getHTML())
 assert.equal(grid(again).rows[1].style,'height: 48px')
 assert.equal(grid(again).rows[1].cells[0].align,'center')
 const s=M.prepare(e.getHTML(),extensions())
 assert.equal(s.report.protected,0,'a table edited here stays editable after reload')
 assert.ok(M.setRowHeight(e,''))
 assert.equal(grid(e).rows[1].style,null)
 again.destroy();e.destroy()
})

test('table width in px scales the columns and drops a 100% width',()=>{
 const e=table3()
 e.commands.setTextSelection(cellPos(e,1,0))
 M.setColumnWidth(e,100)
 M.setTableWidth(e,'100%')
 assert.ok(M.setTableWidthPx(e,600))
 const t=grid(e)
 assert.deepEqual(t.rows[0].cells.map(c=>c.colwidth[0]),[200,200,200])
 assert.equal(t.style,null)
 assert.equal(M.tableInfo(e).tableWidth,600)
 assert.equal(M.setTableWidthPx(e,10),false)
 assert.ok(M.setTableWidthPx(e,''))
 assert.ok(grid(e).cells.every(c=>c.colwidth===null))
 assert.equal(M.tableInfo(e).tableWidth,0)
 e.destroy()
})

// ---- dragging in the editor -----------------------------------------------------------------
test('dragging a row border sets the row height with a live guide; Escape cancels',()=>{
 const e=table3()
 const table=e.view.dom.querySelector('table'), tr=e.view.dom.querySelectorAll('tr')[1], td=tr.querySelector('td')
 rectOf(table,{left:0,right:300,top:0,bottom:100})
 rectOf(tr,{left:0,right:300,top:40,bottom:70})
 // hover shows the row cursor
 td.dispatchEvent(mouse('mousemove',100,70,{buttons:0}))
 assert.ok(e.view.dom.classList.contains('olw-row-resize'))
 td.dispatchEvent(mouse('mousedown',100,70))
 const guide=document.querySelector('.olw-table-guide')
 assert.ok(guide)
 dom.window.dispatchEvent(mouse('mousemove',100,110))
 assert.equal(guide.textContent,'70 px')
 assert.equal(guide.style.top,'109px')
 dom.window.dispatchEvent(mouse('mouseup',100,110))
 assert.equal(document.querySelector('.olw-table-guide'),null)
 assert.equal(grid(e).rows[1].style,'height: 70px')
 e.commands.undo()
 assert.equal(grid(e).rows[1].style,null)
 // Escape: nothing is written
 const tr2=e.view.dom.querySelectorAll('tr')[1]
 rectOf(tr2,{left:0,right:300,top:40,bottom:70})
 tr2.firstChild.dispatchEvent(mouse('mousedown',100,70))
 dom.window.dispatchEvent(mouse('mousemove',100,150))
 dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))
 assert.equal(document.querySelector('.olw-table-guide'),null)
 dom.window.dispatchEvent(mouse('mouseup',100,150))
 assert.equal(grid(e).rows[1].style,null)
 e.destroy()
})

test('dragging the table corner scales every column to the new width',()=>{
 const e=table3()
 const table=e.view.dom.querySelector('table'), last=[...e.view.dom.querySelectorAll('tr')].at(-1)
 rectOf(table,{left:0,right:300,top:0,bottom:100})
 rectOf(last,{left:0,right:300,top:70,bottom:100})
 last.lastChild.dispatchEvent(mouse('mousedown',298,98))
 dom.window.dispatchEvent(mouse('mousemove',398,98))
 assert.equal(document.querySelector('.olw-table-guide').textContent,'400 px')
 dom.window.dispatchEvent(mouse('mouseup',398,98))
 const widths=grid(e).rows[0].cells.map(c=>c.colwidth[0])
 assert.equal(widths.reduce((a,b)=>a+b,0),400)
 assert.ok(grid(e).cells.every(c=>c.colwidth?.[0]>=133))
 e.commands.undo()
 assert.ok(grid(e).cells.every(c=>c.colwidth===null),'one undo step')
 e.destroy()
})

// ---- table panel ----------------------------------------------------------------------------
test('TableTools panel: presets, cell properties, section events and both languages',async()=>{
 const e=table3()
 e.commands.setTextSelection(cellPos(e,1,0))
 const v=await render(M.React.createElement(M.TableTools,{t:en,editor:e}))
 const bar=v.host.querySelector('.tt-bar')
 assert.equal(bar.getAttribute('aria-orientation'),'vertical')
 assert.match(v.host.textContent,/Row 2, column 1/)
 const shown=()=>[...v.host.querySelectorAll('.tt-options:not([hidden])')]
 assert.equal(shown().length,1)
 assert.ok(shown()[0].querySelector('[name="row-height"]'),'cells is the default section')
 // style presets
 await act(()=>v.host.querySelector('[name="tt-style"]').click())
 assert.equal(shown()[0].querySelectorAll('.tt-preset').length,M.TABLE_PRESETS.length)
 await act(()=>v.host.querySelector('[name="preset-grid"]').click())
 assert.ok(grid(e).cells.every(c=>/border: 1px solid #c9d3d1/.test(c.style)))
 // the context menu's event switches the section
 await act(()=>e.emit(M.TABLE_PROPERTIES_EVENT,{section:'table'}))
 assert.ok(shown()[0].querySelector('[name="table-width-px"]'))
 await act(()=>e.emit(M.TABLE_PROPERTIES_EVENT,{section:'bogus'}))
 assert.ok(shown()[0].querySelector('[name="table-width-px"]'))
 await act(()=>e.emit(M.TABLE_PROPERTIES_EVENT,{section:'cells'}))
 // number field commits on Enter
 const input=v.host.querySelector('[name="row-height"]')
 await act(()=>{
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(input,'60')
  input.dispatchEvent(new dom.window.Event('input',{bubbles:true}))
 })
 await act(()=>input.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})))
 assert.equal(grid(e).rows[1].style,'height: 60px')
 assert.equal(v.host.querySelector('[name="row-height"]').value,'60')
 const halign=v.host.querySelector('select[name="halign"]')
 await act(()=>{
  Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype,'value').set.call(halign,'right')
  halign.dispatchEvent(new dom.window.Event('change',{bubbles:true}))
 })
 assert.equal(grid(e).rows[1].cells[0].align,'right')
 await v.done()
 const z=await render(M.React.createElement(M.TableTools,{t:zh,editor:e,section:'column'}))
 assert.match(z.host.textContent,/第 2 列，第 1 欄/)
 assert.match(z.host.textContent,/拖曳欄框線可調整欄寬/)
 assert.ok(z.host.querySelector('.tt-options:not([hidden]) [name="distribute"]'))
 await z.done()
 e.destroy()
})

test('panel CSS keeps every label horizontal in a narrow panel',()=>{
 const css=readFileSync(join(root,'TableTools.css'),'utf8')
 assert.match(css,/\.tt-bar\{[^}]*writing-mode:horizontal-tb/)
 assert.match(css,/\.tt-bar\{[^}]*word-break:keep-all/)
 assert.match(css,/\.tt-bar button,\.tt-bar \.tt-label,\.tt-bar \.tt-position,\.tt-bar \.tt-preset-name\{[^}]*white-space:nowrap[^}]*text-overflow:ellipsis/)
 assert.match(css,/@container tt \(max-width:210px\)\{[^}]*\.tt-field\{grid-template-columns:minmax\(0,1fr\)/)
 assert.doesNotMatch(css,/writing-mode:\s*vertical|word-break:\s*break-all/)
})

// ---- context menu ---------------------------------------------------------------------------
const menu=()=>document.querySelector('.olw-editor-context')
const item=id=>menu()?.querySelector(`[data-action="${id}"]`)
const contextual=async target=>{
 const ev=new dom.window.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:40,clientY:40})
 await act(()=>target.dispatchEvent(ev))
}

test('table context menu: groups, style submenu, properties and header column',async()=>{
 const e=table3()
 e.view.posAtCoords=()=>null
 const sections=[], panel=[]
 const r=await render(M.React.createElement(M.EditorContext,{editor:e,t:en,onTableProperties:s=>sections.push(s)}))
 const p=await render(M.React.createElement(M.TableTools,{t:en,editor:e}))
 e.on(M.TABLE_PROPERTIES_EVENT,x=>panel.push(x.section))
 try{
  await contextual(e.view.dom.querySelectorAll('td p')[0])
  const items=[...menu().querySelectorAll('[role=menuitem]')]
  assert.ok(menu().querySelectorAll('[role=separator]').length>=4)
  for(const id of ['rowBefore','colAfter','merge','split','headerRow','headerColumn','distribute','tableStyle','cellProps','tableProps','deleteTable'])assert.ok(item(id),id)
  assert.ok(items.every(b=>!b.textContent.includes('undefined')))
  assert.equal(item('merge').disabled,true)
  assert.equal(document.activeElement,items.find(b=>!b.disabled))
  // submenu: closed, opens with click / ArrowRight
  assert.equal(item('preset-grid'),null)
  await act(()=>item('tableStyle').focus())
  await act(()=>item('tableStyle').dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true})))
  assert.equal(item('tableStyle').getAttribute('aria-expanded'),'true')
  assert.ok(item('preset-teal'))
  assert.match(item('preset-teal').textContent,/Teal/)
  await act(()=>item('preset-teal').click())
  await frame()
  assert.equal(menu(),null)
  assert.ok(grid(e).rows[0].cells.every(c=>/background-color: #d4eee8/.test(c.style)))
  await act(()=>e.commands.undo())
  assert.ok(grid(e).cells.every(c=>c.style===null))
  // properties open the panel section
  await contextual(e.view.dom.querySelectorAll('td p')[0])
  await act(()=>item('tableProps').click())
  await frame()
  assert.deepEqual(panel,['table']);assert.deepEqual(sections,['table'])
  assert.ok(p.host.querySelector('.tt-options:not([hidden]) [name="table-width-px"]'))
  await contextual(e.view.dom.querySelectorAll('td p')[0])
  await act(()=>item('cellProps').click())
  await frame()
  assert.deepEqual(panel,['table','cells'])
  // header column
  await contextual(e.view.dom.querySelectorAll('td p')[0])
  await act(()=>item('headerColumn').click())
  assert.equal(grid(e).rows[1].cells[0].type,'tableHeader')
 }finally{
  await r.done();await p.done();e.destroy()
 }
})

test('Chinese context menu labels for the new table items',async()=>{
 const e=table3()
 e.view.posAtCoords=()=>null
 const r=await render(M.React.createElement(M.EditorContext,{editor:e,t:zh}))
 try{
  await contextual(e.view.dom.querySelectorAll('td p')[0])
  assert.equal(item('headerColumn').textContent,'標題欄')
  assert.equal(item('cellProps').textContent,'儲存格屬性…')
  assert.match(item('tableStyle').textContent,/表格樣式/)
  await act(()=>item('tableStyle').click())
  assert.match(item('preset-warm').textContent,/暖色/)
 }finally{await r.done();e.destroy()}
})

// ---- picture drag move ----------------------------------------------------------------------
const attachment='attachments/'+'a'.repeat(64)+'.webp'
const pictureDoc=`<p>Alpha</p><img src="${attachment}" alt="pic" width="120"><p>Bravo</p><p>Charlie</p>`
const imagePos=e=>{let at=-1;e.state.doc.descendants((n,p)=>{if(n.type.name==='image')at=p});return at}
const order=e=>{const o=[];e.state.doc.forEach(n=>o.push(n.type.name==='image'?'img':n.textContent));return o}

test('dragging a picture moves it with a live drop indicator and keeps its attachment path',async()=>{
 const e=make(pictureDoc)
 const r=await render(M.React.createElement(M.EditorContext,{editor:e,t:en}))
 // inside "Charlie" → dropPoint chooses a block boundary next to it
 let target=null
 e.view.posAtCoords=()=>target
 e.view.coordsAtPos=()=>({left:30,right:30,top:200,bottom:220})
 rectOf(e.view.dom,{left:10,right:610,top:0,bottom:400})
 try{
  const img=e.view.dom.querySelector('img')
  // the browser's own image drag is refused (it would drop a copy with a resolved src)
  const native=new dom.window.Event('dragstart',{bubbles:true,cancelable:true})
  img.dispatchEvent(native)
  assert.equal(native.defaultPrevented,true)
  // early in "Charlie": the picture lands before that paragraph
  let charlie=-1;e.state.doc.forEach((n,off)=>{if(n.textContent==='Charlie')charlie=off+2})
  target={pos:charlie,inside:-1}
  await act(()=>img.dispatchEvent(mouse('mousedown',50,50)))
  await act(()=>dom.window.dispatchEvent(mouse('mousemove',51,51)))
  assert.equal(document.querySelector('.olw-drop-indicator'),null,'below the drag threshold')
  await act(()=>dom.window.dispatchEvent(mouse('mousemove',60,210)))
  const ind=document.querySelector('.olw-drop-indicator')
  assert.ok(ind)
  assert.ok(ind.classList.contains('is-block'))
  assert.equal(ind.style.top,'199px')
  assert.equal(ind.style.width,'600px')
  assert.ok(e.view.dom.classList.contains('olw-moving-picture'))
  await act(()=>dom.window.dispatchEvent(mouse('mouseup',60,210)))
  assert.equal(document.querySelector('.olw-drop-indicator'),null)
  assert.equal(e.view.dom.classList.contains('olw-moving-picture'),false)
  assert.deepEqual(order(e),['Alpha','Bravo','img','Charlie'])
  const moved=e.state.doc.nodeAt(imagePos(e))
  assert.equal(moved.attrs.src,attachment,'relative attachment path kept byte for byte')
  assert.equal(moved.attrs.alt,'pic')
  assert.equal(String(moved.attrs.width),'120')
  assert.equal(e.state.selection.node?.type.name,'image')
  assert.ok(e.getHTML().includes(`src="${attachment}"`))
  assert.doesNotMatch(e.getHTML(),/data:|http:\/\/localhost/)
  await act(()=>e.commands.undo())
  assert.deepEqual(order(e),['Alpha','img','Bravo','Charlie'],'one undo step')
 }finally{await r.done();e.destroy()}
})

test('picture drag: Escape and no-op drops leave the document alone',async()=>{
 const e=make(pictureDoc)
 const r=await render(M.React.createElement(M.EditorContext,{editor:e,t:en}))
 let target=null
 e.view.posAtCoords=()=>target
 e.view.coordsAtPos=()=>({left:30,right:30,top:200,bottom:220})
 try{
  const before=e.state.doc
  target={pos:e.state.doc.content.size-3,inside:-1}
  await act(()=>e.view.dom.querySelector('img').dispatchEvent(mouse('mousedown',50,50)))
  await act(()=>dom.window.dispatchEvent(mouse('mousemove',60,210)))
  assert.ok(document.querySelector('.olw-drop-indicator'))
  await act(()=>dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
  assert.equal(document.querySelector('.olw-drop-indicator'),null)
  await act(()=>dom.window.dispatchEvent(mouse('mouseup',60,210)))
  assert.equal(e.state.doc,before)
  // dropping onto its own place: no indicator, no change
  target={pos:imagePos(e),inside:-1}
  await act(()=>e.view.dom.querySelector('img').dispatchEvent(mouse('mousedown',50,50)))
  await act(()=>dom.window.dispatchEvent(mouse('mousemove',60,70)))
  assert.equal(document.querySelector('.olw-drop-indicator'),null)
  await act(()=>dom.window.dispatchEvent(mouse('mouseup',60,70)))
  assert.equal(e.state.doc,before)
  // a modifier key leaves the pointer to the browser and ProseMirror
  target={pos:e.state.doc.content.size-3,inside:-1}
  await act(()=>e.view.dom.querySelector('img').dispatchEvent(mouse('mousedown',50,50,{shiftKey:true})))
  await act(()=>dom.window.dispatchEvent(mouse('mousemove',60,210)))
  assert.equal(document.querySelector('.olw-drop-indicator'),null)
  await act(()=>dom.window.dispatchEvent(mouse('mouseup',60,210)))
  assert.deepEqual(order(e),['Alpha','img','Bravo','Charlie'])
 }finally{await r.done();e.destroy()}
})

test('picture drop outside the visible editor cancels a previously valid guide',async()=>{
 const e=make(pictureDoc)
 const r=await render(M.React.createElement(M.EditorContext,{editor:e,t:zh}))
 try{
  rectOf(e.view.dom,{left:10,right:610,top:0,bottom:400})
  e.view.posAtCoords=()=>({pos:e.state.doc.content.size-3,inside:-1})
  e.view.coordsAtPos=()=>({left:30,right:30,top:200,bottom:220})
  const before=e.state.doc
  await act(()=>e.view.dom.querySelector('img').dispatchEvent(mouse('mousedown',50,50)))
  await act(()=>dom.window.dispatchEvent(mouse('mousemove',60,210)))
  assert.equal(document.querySelector('.olw-drop-indicator span').textContent,'移動圖片到這裡')
  await act(()=>dom.window.dispatchEvent(mouse('mouseup',750,210)))
  assert.equal(document.querySelector('.olw-drop-indicator'),null)
  assert.equal(e.state.doc,before)
 }finally{await r.done();e.destroy()}
})

test('picture wrap and margin edits preserve imported vertical spacing and use the correct side',async()=>{
 const src=attachment
 const e=make(`<img src="${src}" style="margin: 5px 2em 7px 3px; border: 1px solid red; float: left"> <p>Next</p>`)
 e.commands.setNodeSelection(imagePos(e))
 const r=await render(M.React.createElement(M.Properties,{editor:e,t:en,close:()=>{}}))
 try{
  const group=r.host.querySelector('.properties-margins')
  assert.equal(group.querySelector('input').value,'5')
  const side=[...group.querySelectorAll('input')][1]
  assert.equal(side.placeholder,'2em')
  await act(()=>{side.focus();side.value='20';side.blur()})
  let style=e.state.selection.node.attrs.style
  assert.match(style,/border: 1px solid red/)
  assert.match(style,/margin-right: 20px/)
  assert.equal(M.readPictureLayout(style,document).margins.bottom,'7px')
  await act(()=>r.host.querySelector('.properties-check input').click())
  style=e.state.selection.node.attrs.style
  assert.equal(M.readPictureLayout(style,document).align,'left')
  assert.equal(M.readPictureLayout(style,document).wrap,false)
  assert.equal(group.querySelectorAll('input:disabled').length,2)
  assert.equal(e.state.selection.node.attrs.src,src)
  await act(()=>assert.equal(e.commands.undo(),true))
  assert.equal(M.readPictureLayout(e.state.selection.node.attrs.style,document).wrap,true)
 }finally{await r.done();e.destroy()}
})

test('floating table handles insert at the selected interior boundaries',async()=>{
 const e=make('<table><tbody><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></tbody></table>')
 try{
  e.commands.setTextSelection(cellPos(e,0,0))
  const table=e.view.dom.querySelector('table')
  rectOf(table,{left:50,right:250,top:50,bottom:130})
  rectOf(table.rows[0],{left:50,right:250,top:50,bottom:90})
  rectOf(table.rows[0].cells[0],{left:50,right:150,top:50,bottom:90})
  dom.window.dispatchEvent(new dom.window.Event('resize'))
  const row=document.querySelector('.olw-table-edge[data-edge=row-inside]:not([hidden])')
  const column=document.querySelector('.olw-table-edge[data-edge=column-inside]:not([hidden])')
  assert.ok(row&&column)
  assert.equal(row.style.top,'90px')
  assert.equal(column.style.left,'150px')
  row.click()
  column.click()
  const contents=[]
  e.state.doc.firstChild.forEach(rowNode=>{
   const cells=[]
   rowNode.forEach(cell=>cells.push(cell.textContent))
   contents.push(cells)
  })
  assert.deepEqual(contents,[['A','','B'],['','',''],['C','','D']])
 }finally{e.destroy()}
})

test('tab context menu supports keyboard actions and pointer drags detach beyond the strip',async()=>{
 const calls=[]
 const tabs={items:[{key:1,id:'one',title:'One'},{key:2,id:'two',title:'Two'}],activeKey:1,closed:[],
  canDetach:()=>true,canSaveAll:true,detachTab:key=>calls.push(['detach',key]),closeOthers:key=>calls.push(['close',key]),
  saveAll:()=>calls.push(['save']),selectTab:key=>calls.push(['select',key]),move:(...args)=>calls.push(['move',...args])}
 const r=await render(M.React.createElement(M.DraftTabs,{tabs,t:en}))
 const key=(target,key,extra={})=>target.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key,bubbles:true,...extra}))
 const pointer=(target,type,x,y)=>target.dispatchEvent(new dom.window.PointerEvent(type,{
  pointerId:1,pointerType:'mouse',button:0,buttons:type==='pointerup'?0:1,clientX:x,clientY:y,bubbles:true
 }))
 try{
  const tab=r.host.querySelector('.draft-tabs-select')
  const nav=r.host.querySelector('nav')
  rectOf(nav,{left:10,right:400,top:10,bottom:45})
  await act(()=>key(tab,'F10',{shiftKey:true}))
  assert.equal(document.activeElement.textContent,'Move to new window')
  await act(()=>key(document.activeElement,'ArrowDown'))
  assert.equal(document.activeElement.textContent,'Close Others')
  await act(()=>document.activeElement.click())
  assert.deepEqual(calls,[['close',1]])
  await act(()=>pointer(tab,'pointerdown',30,20))
  await act(()=>pointer(tab,'pointermove',30,100))
  assert.equal(r.host.querySelector('.draft-tabs-detach-guide').textContent,'Release to move to a new window')
  await act(()=>pointer(tab,'pointerup',30,100))
  assert.deepEqual(calls,[['close',1],['detach',1]])
  assert.equal(r.host.querySelector('.draft-tabs-detach-guide'),null)
 }finally{await r.done()}
})
