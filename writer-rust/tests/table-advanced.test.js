// Advanced table properties (table-advanced.js) and their TableTools panel controls,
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
const out=mkdtempSync(join(tmpdir(),'olw-table-advanced-test-'))
await build({
 stdin:{contents:`export * from './article-tools.js'
export * as A from './table-advanced.js'
export {visualExtensions} from './toolbar.js'
export {fidelityExtensions,starterKitOptions} from './fidelity.js'
export {TableTools,TABLE_SECTIONS} from './TableTools.jsx'
export {Editor} from '@tiptap/core'
export {closeHistory} from '@tiptap/pm/history'
export {default as StarterKit} from '@tiptap/starter-kit'
export {default as Image} from '@tiptap/extension-image'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
const A=M.A
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const zh=z=>z, en=(_,e)=>e
const extensions=(advanced=true)=>[M.StarterKit.configure(M.starterKitOptions),M.Image.configure({allowBase64:true}),...M.visualExtensions,
 ...M.tableExtensions,...(advanced?A.tableAdvancedExtensions:[]),...M.fidelityExtensions(en)]
const make=(content='<p>x</p>',advanced=true)=>{
 const host=document.createElement('div');document.body.append(host)
 const e=new M.Editor({element:host,extensions:extensions(advanced),content})
 e.on('destroy',()=>host.remove())
 return e
}
const table3=(advanced=true)=>{const e=make('<p>x</p>',advanced);e.commands.insertTable({rows:3,cols:3,withHeaderRow:true});return e}
const cellPos=(e,row,col)=>{
 const rows=[]
 e.state.doc.descendants((n,p)=>{if(n.type.name!=='tableRow')return;const list=[];n.forEach((_,off)=>list.push(p+1+off));rows.push(list);return false})
 return rows[row][col]+2
}
const tableNode=e=>{let t=null;e.state.doc.descendants(n=>{if(!t&&n.type.name==='table')t=n;return !t});return t}
const grid=e=>{
 const t=tableNode(e), rows=[]
 t.forEach(r=>{const row=[];r.forEach(c=>row.push({style:c.attrs.style,align:c.attrs.align,dir:c.attrs.dir}));rows.push({style:r.attrs.style,cells:row})})
 return {attrs:t.attrs,rows}
}
// Selects the cell rectangle from (r1,c1) to (r2,c2).
const selectCells=(e,r1,c1,r2,c2)=>e.commands.setCellSelection({anchorCell:cellPos(e,r1,c1)-2,headCell:cellPos(e,r2,c2)-2})
async function render(el){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 await M.act(async()=>r.render(el))
 return {host,done:async()=>{await M.act(async()=>r.unmount());host.remove()}}
}
const act=f=>M.act(async()=>f())
// Starts a new undo group, so undo() reverts only what follows.
const fence=e=>e.view.dispatch(M.closeHistory(e.state.tr))
const setValue=async(el,value)=>act(()=>{
 const proto=el.tagName==='SELECT'?dom.window.HTMLSelectElement:el.tagName==='TEXTAREA'?dom.window.HTMLTextAreaElement:dom.window.HTMLInputElement
 Object.getOwnPropertyDescriptor(proto.prototype,'value').set.call(el,value)
 el.dispatchEvent(new dom.window.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))
})
const enter=el=>act(()=>el.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})))

// ---- commands -------------------------------------------------------------------------------
test('nine-point alignment sets both axes of the selection in one undoable step',()=>{
 const e=table3()
 selectCells(e,1,0,2,1)
 fence(e)
 assert.ok(A.setCellPosition(e,{h:'right',v:'bottom'}))
 const t=grid(e)
 for(const r of [1,2])for(const c of [0,1]){assert.equal(t.rows[r].cells[c].align,'right');assert.match(t.rows[r].cells[c].style,/vertical-align: bottom/)}
 assert.equal(t.rows[1].cells[2].align,null,'cells outside the selection are untouched')
 assert.equal(A.setCellPosition(e,{h:'right',v:'bottom'}),false,'nothing left to change')
 assert.equal(A.setCellPosition(e,{h:'middle'}),false,'invalid axis value')
 e.commands.undo()
 assert.equal(grid(e).rows[1].cells[0].align,null)
 assert.equal(grid(e).rows[1].cells[0].style,null)
 e.commands.setTextSelection(cellPos(e,1,1))
 assert.ok(A.setCellPosition(e,{h:'center',v:'middle'}))
 const info=A.tableAdvancedInfo(e)
 assert.equal(info.h,'center');assert.equal(info.v,'middle')
 assert.ok(A.setCellPosition(e,{}),'empty resets both axes')
 assert.equal(grid(e).rows[1].cells[1].style,null)
 e.destroy()
})

test('direction, id and class need the advanced attributes and round-trip through HTML',()=>{
 const e=table3()
 assert.ok(A.tableAdvancedSupported(e))
 e.commands.setTextSelection(cellPos(e,1,1))
 assert.ok(A.setTableDirection(e,'rtl'))
 assert.ok(A.setTableDirection(e,'ltr','cells'))
 assert.equal(A.setTableDirection(e,'sideways'),false)
 assert.ok(A.setTableId(e,'prices'))
 assert.equal(A.setTableId(e,'1bad'),false,'ids start with a letter')
 assert.ok(A.setTableClass(e,'wide  striped wide'))
 assert.equal(A.setTableClass(e,'ok bad"class'),false)
 const html=e.getHTML()
 assert.match(html,/<table[^>]* id="prices"/)
 assert.match(html,/<table[^>]* class="wide striped"/)
 assert.match(html,/<table[^>]* dir="rtl"/)
 assert.match(html,/<td[^>]* dir="ltr"/)
 const copy=make(html)
 assert.equal(copy.getHTML(),html,'stable after reload')
 const t=tableNode(copy)
 assert.deepEqual([t.attrs.id,t.attrs.class,t.attrs.dir],['prices','wide striped','rtl'])
 copy.commands.setTextSelection(cellPos(copy,1,1))
 const info=A.tableAdvancedInfo(copy)
 assert.deepEqual([info.id,info.className,info.dir,info.cellDir],['prices','wide striped','rtl','ltr'])
 copy.destroy()
 // a second table cannot take the same id
 e.commands.setTextSelection(e.state.doc.content.size-1)
 e.commands.insertContent('<table><tbody><tr><td><p>b</p></td></tr></tbody></table>')
 let second=null
 e.state.doc.descendants((n,p)=>{if(n.type.name==='table'&&!n.attrs.id)second=p;return true})
 e.commands.setTextSelection(second+4)
 assert.equal(A.setTableId(e,'prices'),false,'duplicate id refused')
 assert.ok(A.setTableId(e,'other'))
 assert.ok(A.setTableId(e,''),'empty removes the id')
 e.destroy()
 // without tableAdvancedExtensions the attribute commands refuse and the rest still works
 const plain=table3(false)
 plain.commands.setTextSelection(cellPos(plain,1,1))
 assert.equal(A.tableAdvancedSupported(plain),false)
 assert.equal(A.setTableId(plain,'x'),false)
 assert.equal(A.setTableDirection(plain,'rtl'),false)
 assert.ok(A.setTableAlign(plain,'center'))
 assert.equal(A.tableAdvancedInfo(plain).supported,false)
 plain.destroy()
})

test('individual borders follow the selection block and keep other cell styles',()=>{
 const e=table3()
 selectCells(e,0,0,1,1)
 assert.ok(A.setCellBorders(e,{side:'outside',width:2,style:'dashed',color:'#336699'}))
 let t=grid(e)
 const line='2px dashed #336699'
 assert.deepEqual(A.borderSides(t.rows[0].cells[0].style),{top:line,right:'',bottom:'',left:line})
 assert.deepEqual(A.borderSides(t.rows[1].cells[1].style),{top:'',right:line,bottom:line,left:''})
 assert.equal(t.rows[2].cells[2].style,null,'outside the selection')
 assert.match(t.attrs.style,/border-collapse: collapse/,'borders collapse so adjacent lines merge')
 assert.ok(A.setCellBorders(e,{side:'inside',width:1,style:'dotted',color:'#999999'}))
 t=grid(e)
 assert.deepEqual(A.borderSides(t.rows[0].cells[0].style),{top:line,right:'1px dotted #999999',bottom:'1px dotted #999999',left:line})
 assert.ok(A.setCellBorders(e,{side:'all',width:1,style:'solid',color:'#000000'}))
 assert.equal(grid(e).rows[0].cells[0].style,'border: 1px solid #000000','equal sides collapse to one shorthand')
 assert.ok(A.setCellBorders(e,{side:'top',width:3,style:'double',color:'#ff0000'}))
 assert.deepEqual(A.borderSides(grid(e).rows[0].cells[1].style),{top:'3px double #ff0000',right:'1px solid #000000',bottom:'1px solid #000000',left:'1px solid #000000'})
 assert.equal(A.borderSides(grid(e).rows[1].cells[1].style).top,'1px solid #000000','top touches only the first row')
 // other styles survive a border change
 e.commands.setTextSelection(cellPos(e,2,2))
 assert.ok(M.setCellBackground(e,'#eeeeee'))
 assert.ok(A.setCellBorders(e,{side:'bottom',width:1,style:'solid',color:'#123456'}))
 assert.equal(grid(e).rows[2].cells[2].style,'background-color: #eeeeee; border-bottom: 1px solid #123456')
 assert.ok(A.setCellBorders(e,{side:'none'}))
 assert.equal(grid(e).rows[2].cells[2].style,'background-color: #eeeeee')
 for(const bad of [{side:'diagonal'},{style:'wavy'},{color:'red; x'},{width:11}])assert.equal(A.setCellBorders(e,bad),false)
 // survives a reload
 const html=e.getHTML(), copy=make(html)
 assert.equal(copy.getHTML(),html)
 copy.destroy();e.destroy()
})

test('rows distribute to the average or a given height',()=>{
 const e=table3()
 e.commands.setTextSelection(cellPos(e,0,0))
 assert.equal(A.distributeRows(e),false,'no known heights in jsdom')
 assert.ok(M.setRowHeight(e,40))
 e.commands.setTextSelection(cellPos(e,2,0))
 assert.ok(M.setRowHeight(e,80))
 assert.ok(A.distributeRows(e))
 assert.deepEqual(grid(e).rows.map(r=>r.style),['height: 60px','height: 60px','height: 60px'])
 selectCells(e,1,0,2,0)
 fence(e)
 assert.ok(A.distributeRows(e,{height:30}))
 assert.deepEqual(grid(e).rows.map(r=>r.style),['height: 60px','height: 30px','height: 30px'],'only the selected rows')
 assert.equal(A.distributeRows(e,{height:5}),false,'below the row minimum')
 e.commands.undo()
 assert.deepEqual(grid(e).rows.map(r=>r.style),['height: 60px','height: 60px','height: 60px'])
 e.destroy()
})

test('table alignment and percentage width keep other margins and coexist with the old width options',()=>{
 const e=table3()
 e.commands.setTextSelection(cellPos(e,1,1))
 assert.ok(A.setTableAlign(e,'center'))
 assert.equal(grid(e).attrs.style,'margin-left: auto; margin-right: auto')
 assert.equal(A.tableAdvancedInfo(e).align,'center')
 assert.ok(A.setTableAlign(e,'right'))
 assert.equal(grid(e).attrs.style,'margin-left: auto')
 assert.ok(A.setTableCss(e,'margin-left: auto; margin-right: 12px'))
 assert.ok(A.setTableAlign(e,''))
 assert.equal(grid(e).attrs.style,'margin-right: 12px','non-auto margins are kept')
 assert.equal(A.setTableAlign(e,'justify'),false)
 assert.ok(A.setTableWidthPercent(e,60))
 assert.match(grid(e).attrs.style,/width: 60%/)
 assert.equal(A.tableAdvancedInfo(e).widthPercent,60)
 assert.equal(M.tableInfo(e).width,'','the old 100% selector stays on Auto')
 assert.equal(A.setTableWidthPercent(e,5),false)
 assert.equal(A.setTableWidthPercent(e,101),false)
 assert.ok(M.setTableWidth(e,'100%'))
 assert.equal(A.tableAdvancedInfo(e).widthPercent,100)
 assert.ok(A.setTableWidthPercent(e,''))
 assert.doesNotMatch(grid(e).attrs.style||'',/width/)
 assert.equal(A.setTableWidthPercent(e,''),false,'nothing to clear')
 // percentage width and alignment survive a reload (pixel widths are recomputed by Tiptap)
 A.setTableWidthPercent(e,75);A.setTableAlign(e,'center')
 const copy=make(e.getHTML())
 assert.match(tableNode(copy).attrs.style,/width: 75%/)
 assert.match(tableNode(copy).attrs.style,/margin-left: auto; margin-right: auto|margin-right: auto/)
 copy.destroy();e.destroy()
})

test('safe CSS: whitelisted declarations only, table replace and cell merge',()=>{
 const s=A.sanitizeTableCss('border-collapse: collapse;\ncolor: #333; background: url(x.png); width: expression(alert(1)); behavior: url(a.htc); font-family: "Noto Sans", serif; padding-left: calc(1em + 2px); color: red !important')
 assert.equal(s.style,'border-collapse: collapse; color: #333; font-family: "Noto Sans", serif; padding-left: calc(1em + 2px)')
 assert.deepEqual(s.rejected,['background','width','behavior','color'])
 assert.deepEqual(A.sanitizeTableCss('min-width: 300px; width: 400px').rejected,['min-width','width'],'Tiptap would drop these on reload')
 assert.deepEqual(A.sanitizeTableCss('text-align: center',{scope:'cells'}).rejected,['text-align'],'cells use the align attribute')
 assert.deepEqual(A.sanitizeTableCss('color: var(--x); width: 50%').rejected,['color'])
 const e=table3()
 e.commands.setTextSelection(cellPos(e,1,1))
 assert.equal(A.setTableCss(e,'color: #333; background-image: url(evil)'),false,'any unsafe declaration refuses the whole change')
 assert.equal(grid(e).attrs.style,null)
 assert.ok(A.setTableCss(e,'border-collapse: collapse; width: 80%'))
 assert.equal(grid(e).attrs.style,'border-collapse: collapse; width: 80%')
 assert.equal(A.tableAdvancedInfo(e).css,'border-collapse: collapse; width: 80%')
 assert.ok(M.setCellBackground(e,'#ffeeee'))
 assert.ok(A.setTableCss(e,'color: #0000ff; font-weight: bold','cells'))
 assert.equal(grid(e).rows[1].cells[1].style,'background-color: #ffeeee; color: #0000ff; font-weight: bold','merged, not replaced')
 assert.ok(A.setTableCss(e,''),'empty clears the table style')
 assert.equal(grid(e).attrs.style,null)
 e.destroy()
})

test('Edit HTML emits olwEditHtml with the table position',()=>{
 const e=table3()
 const seen=[]
 e.on('olwEditHtml',p=>seen.push(p))
 e.commands.setTextSelection(e.state.doc.content.size-1)
 assert.equal(A.editTableHtml(e),false,'outside a table')
 e.commands.setTextSelection(cellPos(e,2,2))
 assert.ok(A.editTableHtml(e))
 assert.equal(seen.length,1)
 assert.equal(A.TABLE_EDIT_HTML_EVENT,'olwEditHtml')
 assert.equal(e.state.doc.nodeAt(seen[0].pos).type.name,'table')
 e.destroy()
})

// ---- panel ----------------------------------------------------------------------------------
test('panel: advanced controls in each section, advanced tab and both languages',async()=>{
 const e=table3()
 const seen=[]
 e.on('olwEditHtml',p=>seen.push(p))
 e.commands.setTextSelection(cellPos(e,1,0))
 const v=await render(M.React.createElement(M.TableTools,{t:en,editor:e}))
 const q=s=>v.host.querySelector(s)
 const shown=()=>[...v.host.querySelectorAll('.tt-options:not([hidden])')]
 assert.deepEqual(M.TABLE_SECTIONS,['style','cells','borders','table','column','advanced'])
 assert.equal(v.host.querySelectorAll('.tt-switch button').length,6)
 assert.equal(shown().length,1)
 // cells: nine-point, direction, row distribution
 assert.equal(v.host.querySelectorAll('.tt-nine button').length,9)
 await act(()=>q('[name="pos-bottom-right"]').click())
 assert.equal(grid(e).rows[1].cells[0].align,'right')
 assert.equal(q('[name="pos-bottom-right"]').getAttribute('aria-pressed'),'true')
 assert.equal(q('[name="pos-top-left"]').getAttribute('aria-pressed'),'false')
 assert.equal(q('select[name="halign"]').value,'right','the existing selector follows')
 await setValue(q('select[name="cell-dir"]'),'rtl')
 assert.equal(grid(e).rows[1].cells[0].dir,'rtl')
 await act(()=>assert.ok(M.setRowHeight(e,50)))
 await act(()=>q('[name="distribute-rows"]').click())
 assert.deepEqual(grid(e).rows.map(r=>r.style),['height: 50px','height: 50px','height: 50px'])
 // borders: style + individual sides
 await act(()=>q('[name="tt-borders"]').click())
 assert.ok(shown()[0].querySelector('[name="side-top"]'))
 await setValue(q('select[name="border-style"]'),'dashed')
 await act(()=>q('[name="side-bottom"]').click())
 assert.equal(A.borderSides(grid(e).rows[1].cells[0].style).bottom,'1px dashed #cccccc')
 assert.match(v.host.textContent,/Current cell: bottom 1px dashed #cccccc/)
 await setValue(q('select[name="borders"]'),'all')
 assert.equal(grid(e).rows[1].cells[0].style.includes('border: 1px solid #cccccc'),true,'presets still draw solid lines')
 // table: percent width, alignment, direction
 await act(()=>e.emit(M.TABLE_PROPERTIES_EVENT,{section:'table'}))
 const pct=q('[name="table-width-percent"]')
 await setValue(pct,'70');await enter(pct)
 assert.match(grid(e).attrs.style,/width: 70%/)
 await setValue(q('select[name="table-align"]'),'center')
 assert.match(grid(e).attrs.style,/margin-left: auto; margin-right: auto/)
 await setValue(q('select[name="table-dir"]'),'rtl')
 assert.equal(grid(e).attrs.dir,'rtl')
 // advanced: id, class, CSS, edit HTML
 await act(()=>e.emit(M.TABLE_PROPERTIES_EVENT,{section:'advanced'}))
 assert.ok(shown()[0].querySelector('[name="table-css"]'))
 const id=q('[name="table-id"]')
 await setValue(id,'9no');await enter(id)
 assert.equal(grid(e).attrs.id,null)
 assert.match(v.host.textContent,/Invalid or already used ID/)
 await setValue(q('[name="table-id"]'),'prices');await enter(q('[name="table-id"]'))
 assert.equal(grid(e).attrs.id,'prices')
 assert.equal(q('[name="table-id"]').getAttribute('aria-invalid'),null)
 await setValue(q('[name="table-class"]'),'wide');await enter(q('[name="table-class"]'))
 assert.equal(grid(e).attrs.class,'wide')
 assert.match(q('[name="table-css"]').value,/width: 70%;\nmargin-left: auto/,'one declaration per line')
 await setValue(q('[name="table-css"]'),'border-collapse: collapse; background: url(x)')
 await act(()=>q('[name="apply-css"]').click())
 assert.match(q('[role="status"]').textContent,/refused: background/)
 assert.match(grid(e).attrs.style,/width: 70%/,'refused CSS changes nothing')
 await setValue(q('[name="table-css"]'),'border-collapse: collapse')
 await act(()=>q('[name="apply-css"]').click())
 assert.equal(grid(e).attrs.style,'border-collapse: collapse')
 await setValue(q('select[name="css-scope"]'),'cells')
 await setValue(q('[name="table-css"]'),'font-style: italic')
 await act(()=>q('[name="apply-css"]').click())
 assert.match(grid(e).rows[1].cells[0].style,/font-style: italic/)
 await act(()=>q('[name="edit-table-html"]').click())
 assert.equal(e.state.doc.nodeAt(seen[0].pos).type.name,'table')
 await v.done()
 // Chinese labels
 const z=await render(M.React.createElement(M.TableTools,{t:zh,editor:e,section:'advanced'}))
 assert.match(z.host.textContent,/進階/)
 assert.match(z.host.textContent,/編輯表格 HTML/)
 assert.match(z.host.textContent,/個別框線/)
 assert.ok(z.host.querySelector('[aria-label="垂直靠上・水平靠左"]'))
 await z.done()
 e.destroy()
})

test('panel without tableAdvancedExtensions hides id, class and direction but keeps the rest',async()=>{
 const e=table3(false)
 e.commands.setTextSelection(cellPos(e,1,1))
 const v=await render(M.React.createElement(M.TableTools,{t:en,editor:e,section:'advanced'}))
 assert.equal(v.host.querySelector('[name="table-id"]'),null)
 assert.equal(v.host.querySelector('[name="cell-dir"]'),null)
 assert.equal(v.host.querySelector('[name="table-dir"]'),null)
 assert.match(v.host.textContent,/Advanced table attributes are not loaded/)
 assert.ok(v.host.querySelector('[name="edit-table-html"]'))
 assert.ok(v.host.querySelector('[name="table-align"]'))
 await v.done();e.destroy()
})

test('advanced panel CSS stays compact and horizontal in a narrow panel',()=>{
 const css=readFileSync(join(root,'TableTools.css'),'utf8')
 assert.match(css,/\.tt-nine\{[^}]*grid-template-columns:repeat\(3,30px\)/)
 assert.match(css,/@container tt \(max-width:210px\)\{[^}]*\.tt-sides\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/)
 assert.match(css,/\.tt-bar textarea\{[^}]*min-width:0/)
 assert.doesNotMatch(css,/writing-mode:\s*vertical|word-break:\s*break-all/)
})
