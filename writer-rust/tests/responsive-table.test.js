import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {Editor} from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import {TableKit} from '@tiptap/extension-table'
import createDOMPurify from 'dompurify'
import {styleValue, tableExtensions} from '../article-tools.js'
import {responsiveTableState, setResponsiveLayout, setResponsiveSticky, tablePreviewDocument} from '../responsive-table.js'

const {window} = new JSDOM('<!doctype html>',{pretendToBeVisual:true})
for (const key of ['window','document','navigator','MutationObserver','DOMParser','getComputedStyle','requestAnimationFrame','cancelAnimationFrame']) {
 Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?window:window[key]})
}
test.after(()=>window.close())

function make(t, html=`<table style="color: red"><tbody>
 <tr><th colwidth="480" style="background-color: pink">Head</th><th colwidth="390">Second</th></tr>
 <tr><td colwidth="480">First</td><td colwidth="390">Second</td></tr>
 </tbody></table>`) {
 const host = document.createElement('div')
 const editor = new Editor({element:host, extensions:[StarterKit,TableKit,...tableExtensions],content:html})
 editor.commands.setTextSelection(4)
 t.after(()=>editor.destroy())
 return editor
}

const table = editor => responsiveTableState(editor).table
const cell = (editor,row,col) => table(editor).child(row).child(col)
const prop = (node,name) => styleValue(node.attrs.style,name)

test('scroll and fit serialize inline, and undo restores fixed columns and table styles',t=>{
 const editor = make(t)
 assert.equal(setResponsiveLayout(editor,'scroll'),true)
 assert.equal(responsiveTableState(editor).layout,'scroll')
 assert.match(editor.getHTML(),/overflow: auto/)
 assert.deepEqual(cell(editor,0,0).attrs.colwidth,[480])
 const scrolled = editor.getJSON()
 assert.equal(setResponsiveLayout(editor,'fit'),true)
 assert.equal(responsiveTableState(editor).layout,'fit')
 assert.equal(prop(table(editor),'overflow-wrap'),'anywhere')
 assert.equal(prop(table(editor),'color'),'red')
 assert.equal(prop(cell(editor,0,0),'background-color'),'pink')
 assert.equal(cell(editor,0,0).attrs.colwidth,null)
 assert.doesNotMatch(editor.getHTML(),/width: 480px/)
 assert.equal(editor.commands.undo(),true)
 assert.deepEqual(editor.getJSON(),scrolled)
})

test('sticky axes combine at the corner and can be switched off independently',t=>{
 const editor = make(t)
 setResponsiveLayout(editor,'scroll')
 setResponsiveSticky(editor,'firstColumn',true)
 setResponsiveSticky(editor,'header',true)
 assert.equal(responsiveTableState(editor).stickyHeader,true)
 assert.equal(responsiveTableState(editor).stickyColumn,true)
 assert.equal(prop(cell(editor,0,0),'z-index'),'3')
 assert.equal(prop(cell(editor,0,1),'top'),'0')
 assert.equal(prop(cell(editor,1,0),'inset-inline-start'),'0')
 assert.equal(prop(cell(editor,1,1),'position'),'')
 assert.equal(prop(table(editor),'max-height'),'min(70vh, 32rem)')
 const reloaded = make(t,editor.getHTML())
 assert.equal(responsiveTableState(reloaded).stickyHeader,true,editor.getHTML())
 assert.equal(responsiveTableState(reloaded).stickyColumn,true)
 assert.equal(responsiveTableState(reloaded).layout,'scroll')
 setResponsiveSticky(editor,'header',false)
 assert.equal(prop(cell(editor,0,0),'z-index'),'1')
 assert.equal(prop(cell(editor,0,0),'background-color'),'pink')
 assert.equal(prop(cell(editor,0,1),'position'),'')
 assert.equal(prop(table(editor),'max-height'),'')
 setResponsiveSticky(editor,'firstColumn',false)
 assert.equal(prop(cell(editor,0,0),'background-color'),'pink')
 assert.equal(prop(cell(editor,1,0),'background-color'),'')
 assert.equal(editor.commands.undo(),true)
 assert.equal(responsiveTableState(editor).stickyColumn,true)
})

test('first-column stickiness respects rowspan and skips cells spanning multiple columns',t=>{
 const editor = make(t,`<table><tbody>
 <tr><th colspan="2">Heading</th></tr>
 <tr><td rowspan="2">First</td><td>Second</td></tr>
 <tr><td>Third</td></tr>
 </tbody></table>`)
 setResponsiveSticky(editor,'firstColumn',true)
 assert.equal(responsiveTableState(editor).stickyColumn,true)
 assert.equal(prop(cell(editor,0,0),'position'),'')
 assert.equal(prop(cell(editor,1,0),'position'),'sticky')
 assert.equal(prop(cell(editor,2,0),'position'),'')
})

test('controls are unavailable outside tables',t=>{
 const editor = make(t,'<p>Outside the table</p>')
 assert.equal(responsiveTableState(editor),null)
 assert.equal(setResponsiveLayout(editor,'scroll'),false)
 assert.equal(setResponsiveSticky(editor,'header',true),false)
})

test('preview preserves table styles and removes navigation and resource attributes',t=>{
 const editor = make(t)
 setResponsiveLayout(editor,'scroll')
 const purifier = createDOMPurify(window)
 const html = tablePreviewDocument(table(editor),document,(_,options)=>purifier.sanitize(`
  <table style="overflow: auto"><tr><td style="color: red"><a href="https://example.test">Read</a>
  <img src="https://example.test/pixel" onerror="alert(1)"><script>alert(2)</script>
  <iframe srcdoc="<script>alert(3)</script>"></iframe></td></tr></table>`,options))
 const preview = new window.DOMParser().parseFromString(html,'text/html')
 assert.equal(preview.querySelector('table').style.overflow,'auto')
 assert.equal(preview.querySelector('td').style.color,'red')
 assert.equal(preview.querySelector('a').textContent,'Read')
 assert.equal(preview.querySelector('[src],[href],[onerror],script,iframe'),null)
 assert.match(preview.querySelector('meta[http-equiv]').content,/default-src 'none'/)
 const serialized = tablePreviewDocument(table(editor),document,(body,options)=>purifier.sanitize(body,options))
 assert.match(serialized,/<th[^>]*>.*Head/)
})
