import test from 'node:test'
import assert from 'node:assert/strict'
import {EditorState,EditorSelection,Transaction} from '@codemirror/state'
import {history,undo,redo,undoDepth} from '@codemirror/commands'
import {sourceLayout,toRaw,toDisplay} from '../source-layout.js'
import {normalize} from '../format.js'
import {build} from 'esbuild'
import {JSDOM} from 'jsdom'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

const mixed='<p>aaa</p>\r\n<p>bbb</p>\n<p>ccc</p>'
const packed='<div><p>'+'a'.repeat(250)+'</p>  <p>bbb</p><p>ccc</p></div>'
function editor(raw){
 const layout=sourceLayout(raw)
 const c={state:EditorState.create({doc:layout.doc,selection:EditorSelection.single(6,3),extensions:[layout.extensions,history()]}),raw}
 c.dispatch=tr=>{c.state=tr.state;c.raw=layout.update(tr)}
 c.edit=(from,to,insert,userEvent='input.type.compose')=>c.dispatch(c.state.update({
  changes:{from,to,insert},selection:{anchor:from+insert.length},userEvent
 }))
 return c
}
for(const [name,raw,gap,original] of [
 ['mixed LF',mixed,'\n<p>ccc','\n<p>ccc'],
 ['indentation',packed,'\n  <p>bbb','  <p>bbb']
])test('typing followed by composition across '+name,()=>{
 const c=editor(raw),start=c.state,initial=start.selection
 c.edit(3,3,'12345','input.type')
 const typed=raw.slice(0,3)+'12345'+raw.slice(3)
 assert.equal(c.raw,typed)
 const from=c.state.doc.toString().indexOf(gap)
 assert.ok(from>0)
 c.edit(from,from+gap.indexOf('<'),'漢')
 const phrase=raw===mixed?'漢':'漢字'
 if(phrase.length>1)c.edit(from,from+1,phrase)
 const expected=typed.replace(original,phrase+original.slice(original.indexOf('<')))
 assert.equal(c.raw,expected)
 // CodeMirror derives redo selection by mapping the original selection through
 // the joined change, even when the last edit was at a different cursor.
 const end=initial.map(start.changes([{from:3,insert:'12345'},
  {from:from-5,to:from-5+gap.indexOf('<'),insert:phrase}]),1)
 assert.equal(undoDepth(c.state),1)
 for(let i=0;i<2;i++){
  assert.ok(undo(c));assert.equal(c.raw,raw);assert.ok(c.state.selection.eq(initial))
  const pos=c.state.doc.toString().indexOf('ccc')
  assert.equal(toRaw(c.state,pos),normalize(raw).indexOf('ccc'))
  assert.equal(toDisplay(c.state,toRaw(c.state,pos)),pos)
  assert.ok(redo(c));assert.equal(c.raw,expected);assert.ok(c.state.selection.eq(end))
 }
})

test('consecutive composition changes restore multiple breaks after an unrecorded prefix',()=>{
 const raw=mixed+'\r<p>end</p>',c=editor(raw)
 for(const [tag,ch,event] of [['ccc','漢','input.type.compose.start'],['end','文','input.type.compose']]){
  const pos=c.state.doc.toString().indexOf('\n<p>'+tag)
  c.edit(pos,pos+1,ch+ch,event)
 }
 c.dispatch(c.state.update({changes:{from:0,insert:'前言'},annotations:Transaction.addToHistory.of(false)}))
 const final='前言'+raw.replace('\n<p>ccc','漢漢<p>ccc').replace('\r<p>end','文文<p>end')
 assert.equal(c.raw,final)
 assert.ok(undo(c));assert.equal(c.raw,'前言'+raw)
 assert.ok(redo(c));assert.equal(c.raw,final)
})

test('SourceTools Apply preserves untouched mixed line endings after textarea edits',async t=>{
 const dom=new JSDOM('<div id="root"></div>')
 const {window}=dom
 Object.assign(globalThis,{window,document:window.document,IS_REACT_ACT_ENVIRONMENT:true})
 const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL('../SourceTools.jsx',import.meta.url))],
  bundle:true,write:false,format:'cjs',jsx:'automatic',loader:{'.css':'empty'},external:['react','react/*','marked','turndown'],logLevel:'silent'})
 const mod={},require=createRequire(import.meta.url)
 new Function('module','require',outputFiles[0].text)(mod,require)
 const React=require('react'),{act}=React,root=require('react-dom/client').createRoot(document.querySelector('#root'))
 t.after(async()=>{
  await act(async()=>root.unmount())
  dom.window.close()
  delete globalThis.window;delete globalThis.document;delete globalThis.IS_REACT_ACT_ENVIRONMENT
 })
 let result
 const html=mixed+'\r<p>end</p>'
 await act(async()=>root.render(React.createElement(mod.exports.SourceTools,{html,t:(_,en)=>en,apply:h=>result=h})))
 const area=document.querySelector('.srctools-source')
 for(const value of [area.value.replace('aaa','漢\n字'),area.value.replace('aaa','漢\n字').replace('end','末')]){
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(area,value)
  await act(async()=>area.dispatchEvent(new window.Event('input',{bubbles:true})))
 }
 await act(async()=>[...document.querySelectorAll('button')].find(b=>b.textContent.startsWith('Apply to post')).click())
 assert.equal(result,html.replace('aaa','漢\r\n字').replace('end','末'))
})
