import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {fileURLToPath} from 'node:url'

const dom=new JSDOM('<!doctype html>',{url:'http://localhost/',pretendToBeVisual:true})
for(const key of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','DOMParser','localStorage','requestAnimationFrame','cancelAnimationFrame']){
 Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:dom.window[key]})
}
dom.window.scrollBy=()=>{}
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.HTMLElement.prototype.getClientRects=()=>[{}]
const channels=[],NativeChannel=globalThis.MessageChannel
globalThis.MessageChannel=class{constructor(){const channel=new NativeChannel();channels.push(channel);return channel}}
globalThis.IS_REACT_ACT_ENVIRONMENT=true

const {outputFiles:[bundle]}=await build({
 stdin:{contents:`
 export * from './table-clipboard.js'
 export * from './article-tools.js'
 export * from './ribbon-layout.js'
 export {Ribbon} from './Ribbon.jsx'
 export {visualExtensions} from './toolbar.js'
 export {Editor} from '@tiptap/core'
 export {CellSelection} from '@tiptap/pm/tables'
 export {default as StarterKit} from '@tiptap/starter-kit'
 export {createElement,act} from 'react'
 export {createRoot} from 'react-dom/client'
 `,resolveDir:fileURLToPath(new URL('..',import.meta.url))},
 write:false,bundle:true,platform:'browser',format:'esm',jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'}
})
const M=await import('data:text/javascript;base64,'+Buffer.from(bundle.contents).toString('base64'))
test.after(()=>{dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const grid='<table><tbody><tr><td><p>A</p></td><td><p>B</p></td></tr><tr><td><p>C</p></td><td><p>D</p></td></tr></tbody></table>'
function editor(t,content=grid,editorProps={}){
 const host=document.createElement('div')
 document.body.append(host)
 const e=new M.Editor({element:host,content,editorProps,extensions:[M.StarterKit,...M.visualExtensions,...M.tableExtensions]})
 t.after(()=>{e.destroy();host.remove()})
 return e
}
function select(e,x=0,y=0,width=1,height=1){
 let start,table
 e.state.doc.descendants((node,pos)=>{
  if(node.type.name==='table'){table=node;start=pos+1;return false}
 })
 const cells=[]
 table.forEach((row,offset)=>{
  const positions=[]
  row.forEach((_,p)=>positions.push(start+offset+1+p))
  cells.push(positions)
 })
 if(width===1&&height===1)e.commands.setTextSelection(cells[y][x]+2)
 else e.view.dispatch(e.state.tr.setSelection(M.CellSelection.create(e.state.doc,cells[y][x],cells[y+height-1][x+width-1])))
}
function clipboard(e,name,values){
 const data=new Map(Object.entries(values))
 const event=new window.Event(name,{bubbles:true,cancelable:true})
 Object.defineProperty(event,'clipboardData',{value:{
  getData:key=>data.get(key)||'',
  setData:(key,value)=>data.set(key,value),
  clearData:()=>data.clear(),
  files:[]
 }})
 e.view.dom.dispatchEvent(event)
 return {data,event}
}

test('TSV quoting retains empty cells, quotes, embedded tabs and line breaks',()=>{
 const cells=[['a','"quoted"',''],['embedded\ttab','two\nlines',''],['','','']]
 assert.deepEqual(M.parseTableText(M.formatTableText(cells)+'\r\n'),cells)
 assert.deepEqual(M.parseTableText(M.formatTableText([['a'],['']])),[['a'],['']])
 assert.equal(M.parseTableText('"unclosed'),null)
})

test('clipboard copy exports selected cells and paste expands in one undo step',t=>{
 let fallback=0
 const e=editor(t,grid,{handlePaste:()=>{fallback++;return true}})
 select(e,0,0,2,2)
 const copy=clipboard(e,'copy',{})
 assert.equal(copy.event.defaultPrevented,true)
 assert.equal(copy.data.get('text/plain'),'A\tB\r\nC\tD')
 assert.match(copy.data.get('text/html'),/data-pm-slice/)
 clipboard(e,'paste',{'text/html':'<img src="test.png">'})
 assert.equal(M.tableText(M.tableRectangle(e.state),true),'A\tB\r\nC\tD')
 fallback=0
 select(e,1,1)
 const paste=clipboard(e,'paste',{'text/plain':'1\t2\t3\r\n4\t5\t6\r\n7\t8\t9','text/html':'<table><tr><td>1</td></tr></table>'})
 assert.equal(paste.event.defaultPrevented,true)
 assert.equal(fallback,0)
 assert.equal(M.tableText(M.tableRectangle(e.state),true),'A\tB\t\t\r\nC\t1\t2\t3\r\n\t4\t5\t6\r\n\t7\t8\t9')
 assert.equal(e.commands.undo(),true)
 assert.equal(M.tableText(M.tableRectangle(e.state),true),'A\tB\r\nC\tD')
})

test('paste repeats a value into a range and keeps a merged destination cell intact',t=>{
 const e=editor(t,'<table><tr><td colspan="2">AB</td></tr><tr><td>C</td><td>D</td></tr></table>')
 select(e,0,0)
 clipboard(e,'paste',{'text/plain':'one\ttwo\nthree\tfour'})
 assert.match(e.getHTML(),/colspan="2"/)
 assert.equal(M.tableText(M.tableRectangle(e.state),true),'one\t\r\nthree\tfour')
 clipboard(e,'paste',{'text/plain':'repeat'})
 assert.equal(M.tableText(M.tableRectangle(e.state),true),'repeat\t\r\nrepeat\trepeat')
})

test('text/table conversion preserves literal markup and keeps TSV whitespace after HTML round trip',t=>{
 const e=editor(t)
 select(e)
 assert.equal(M.convertTableToText(e),true)
 assert.equal(e.state.doc.firstChild.textContent,'A\tB\nC\tD')
 assert.match(e.getHTML(),/<pre><code>A\tB\nC\tD<\/code><\/pre>/)
 e.commands.setContent(e.getHTML().replace('A','&lt;img&gt;'))
 e.commands.setTextSelection({from:1,to:e.state.doc.firstChild.nodeSize-1})
 assert.equal(M.convertTextToTable(e),true)
 select(e)
 assert.equal(M.tableText(M.tableRectangle(e.state),true),'<img>\tB\r\nC\tD')
 assert.equal(e.view.dom.querySelector('img'),null)
})

test('edge handles track the selected table, append a row and column, and clean up',t=>{
 const e=editor(t)
 select(e)
 const table=e.view.dom.querySelector('table')
 table.getBoundingClientRect=()=>({width:200,height:80,left:50,top:50,right:250,bottom:130})
 window.dispatchEvent(new window.Event('resize'))
 const row=document.querySelector('[data-edge=row]'),column=document.querySelector('[data-edge=column]')
 assert.ok(!row.hidden&&!column.hidden)
 row.click()
 column.click()
 assert.equal(M.tableInfo(e).rows,3)
 assert.equal(M.tableInfo(e).cols,3)
 e.destroy()
 assert.equal(document.querySelector('.olw-table-edge'),null)
})

test('named table styles persist safe appearance and preserve contents and sizing',t=>{
 const e=editor(t)
 select(e)
 M.setBorders(e,{preset:'horizontal',width:3,color:'#123456'})
 M.setStripes(e,'#abcdef')
 M.setPadding(e,12)
 M.setColumnWidth(e,140)
 e.commands.setContent(e.getHTML())
 select(e)
 localStorage.clear()
 assert.equal(M.saveTableStyle(e,' Example ')[0].name,'Example')
 M.applyTablePreset(e,'plain')
 assert.ok(M.applyCustomTableStyle(e,'Example'))
 assert.match(e.getHTML(),/3px solid rgb\(18, 52, 86\)/)
 assert.match(e.getHTML(),/rgb\(171, 205, 239\)/)
 assert.equal(M.tableInfo(e).colwidth,140)
 assert.equal(M.tableText(M.tableRectangle(e.state),true),'A\tB\r\nC\tD')
 assert.deepEqual(M.deleteTableStyle('Example'),[])
})

test('ribbon hides and reorders within a group, persists on remount, and resets the tab',async()=>{
 localStorage.clear()
 const host=document.createElement('div')
 document.body.append(host)
 const props={t:(_,en)=>en,actions:{save(){},publish(){},newPost(){}}}
 const mount=async()=>{
  const root=M.createRoot(host)
  await M.act(async()=>root.render(M.createElement(M.Ribbon,props)))
  return root
 }
 const click=selector=>M.act(async()=>host.querySelector(selector).click())
 const order=()=>Array.from(host.querySelectorAll('[data-group=post] [data-ribbon]'),button=>button.dataset.ribbon)
 let root=await mount()
 await click('#olw-rb-tab-file')
 await click('[name=ribbon-customize]')
 await click('.olw-rb-layout summary')
 await click('.olw-rb-layout [aria-label="Move up Publish"]')
 await click('.olw-rb-layout details input')
 assert.deepEqual(order(),['publish','save','saveAll'])
 await M.act(async()=>root.unmount())
 root=await mount()
 assert.deepEqual(order(),['publish','save','saveAll'])
 await click('[name=ribbon-customize]')
 await click('.olw-rb-layout .olw-rb-poprow button')
 assert.deepEqual(order(),['newPost','save','publish','saveAll'])
 await M.act(async()=>root.unmount())
 host.remove()
})
