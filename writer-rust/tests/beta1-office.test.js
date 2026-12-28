import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame','innerHeight','innerWidth'])
 Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.Range.prototype.getBoundingClientRect=()=>({left:0,right:0,top:0,bottom:0})
dom.window.document.elementFromPoint=()=>null

const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {visualExtensions}=await import('../toolbar.js')
const {tableExtensions}=await import('../article-tools.js')
const {tableAdvancedExtensions}=await import('../table-advanced.js')
const {fidelityExtensions,starterKitOptions}=await import('../fidelity.js')
const {layoutExtensions}=await import('../layout-blocks.js')
const {legacyTableExtensions}=await import('../legacy-tables.js')
const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions((zh,en)=>en)]
import createDOMPurify from 'dompurify'
import {preparePaste} from '../office-paste.js'
const purifier=createDOMPurify(dom.window)
function insert(t,html){
 const editor=new Editor({extensions,content:'<p></p>'})
 t.after(()=>editor.destroy())
 const before=editor.getJSON()
 const data=preparePaste({html},'clean',purifier.sanitize)
 assert.equal(data.type,'html')
 assert.ok(editor.commands.insertContent(data.html))
 checkHistory(editor,before)
 return {root:editor.view.dom,html:data.html}
}
function checkHistory(editor,before){
 editor.state.doc.check()
 const after=editor.getJSON()
 assert.ok(editor.commands.undo())
 assert.deepEqual(editor.getJSON(),before)
 assert.ok(editor.commands.redo())
 assert.deepEqual(editor.getJSON(),after)
}

test('Word block indentation disappears while inline spaces and pre survive insertion',t=>{
 const {root}=insert(t,'<p class=MsoNormal><b>one</b>  <i>two</i></p>\r\n  <p>甲\n 乙</p>\n<pre>a\n  b</pre>\n<p>end</p>')
 assert.deepEqual([...root.querySelectorAll('p,pre')].map(n=>n.textContent),['one  two','甲乙','a\n  b','end'])
})

test('Excel indentation does not create rows, cells or paragraphs',t=>{
 const {root}=insert(t,`<p class=MsoNormal>start</p>
 <table>
  <tbody>
   <tr>
    <td>A</td>
    <td>B</td>
   </tr>
   <tr>
    <td>C</td>
    <td></td>
   </tr>
  </tbody>
 </table>
 <p>end</p>`)
 assert.deepEqual([...root.querySelectorAll('tr')].map(r=>[...r.cells].map(c=>c.textContent)),[['A','B'],['C','']])
 assert.deepEqual([...root.querySelectorAll('p')].map(p=>p.textContent),['start','A','B','C','','end'])
})

test('Excel cell marks stay inside aligned paragraphs',t=>{
 const {root,html}=insert(t,'<style>.xl65{background:yellow;font-weight:bold;text-align:center}</style><table><tr><td class=xl65><p>A</p>\n<p align=right>B</p></td></tr></table><p>end</p>')
 assert.doesNotMatch(html,/<(?:mark|strong)[^>]*>\s*<p/)
 assert.deepEqual([...root.querySelectorAll('td p')].map(p=>[p.style.textAlign,p.querySelector('mark')?.textContent,p.querySelector('strong')?.textContent]),[['center','A','A'],['right','B','B']])
})

function pasteColumn(t,html){
 const editor=new Editor({extensions,content:'<table><tr><td>old</td></tr><tr><td>guard</td></tr></table><p>end</p>'})
 t.after(()=>editor.destroy())
 editor.commands.setTextSelection(4)
 const before=editor.getJSON()
 const event=new dom.window.Event('paste',{bubbles:true,cancelable:true})
 Object.defineProperty(event,'clipboardData',{value:{files:[],items:[],getData:key=>key==='text/html'?html:'A\r\nB\r\n'}})
 editor.view.dom.dispatchEvent(event)
 assert.ok(event.defaultPrevented)
 checkHistory(editor,before)
 return editor
}

test('single Excel cell with unquoted line break leaves following row intact',t=>{
 const editor=pasteColumn(t,'<table><tr><td>A<br style="mso-data-placement:same-cell">B</td></tr></table>')
 assert.deepEqual([...editor.view.dom.querySelectorAll('td')].map(c=>c.textContent),['AB','guard'])
 assert.equal(editor.state.doc.firstChild.firstChild.firstChild.firstChild.child(1).type.name,'hardBreak')
})

test('one column with two source cells still fills two rows',t=>{
 const editor=pasteColumn(t,'<table><tr><td>A</td></tr><tr><td>B</td></tr></table>')
 assert.deepEqual([...editor.view.dom.querySelectorAll('td')].map(c=>c.textContent),['A','B'])
})
