import test from 'node:test'
import assert from 'node:assert/strict'
import {EditorState} from '@codemirror/state'
import {EditorView} from '@codemirror/view'
import {history,undo,redo} from '@codemirror/commands'
import {sourceLayout,toDisplay,toRaw} from '../source-layout.js'
import {annotateReadingPositions,captureReadingPosition,restoreReadingPosition} from '../reading-position.js'
import {renderPreview} from '../split-editor.js'
import {normalize} from '../format.js'
import {JSDOM} from 'jsdom'
import {getSchema} from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import {EditorState as VisualState} from '@tiptap/pm/state'
import {prepare,serialize,fidelityExtensions,starterKitOptions} from '../fidelity.js'

function editor(raw,readable=true){
 const layout=sourceLayout(raw,readable)
 const c={raw,state:EditorState.create({doc:layout.doc,extensions:[layout.extensions,history()]})}
 c.dispatch=tr=>{c.state=tr.state;c.raw=layout.update(tr)}
 c.edit=changes=>c.dispatch(c.state.update({changes}))
 return c
}

const comment='<!-- 備註 <p>👩‍💻</p> -->'
const code='<pre><code>甲 &lt; 乙\r\n  顯示😀 &amp; 𠮷</code></pre>'
const packed=n=>'<section>'+Array.from({length:n},(_,i)=>`<p>段落${i}，繁中👩‍💻</p>`).join('  ')+'</section>'

test('visual text edits survive reopening source with original entities, comments and code',t=>{
 const dom=new JSDOM('<body></body>')
 for(const key of ['window','document','DOMParser','Node','HTMLElement','Element']){
  const old=Object.getOwnPropertyDescriptor(globalThis,key)
  Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true})
  t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key]})
 }
 t.after(()=>dom.window.close())
 const extensions=[StarterKit.configure(starterKitOptions),...fidelityExtensions(zh=>zh)]
 const schema=getSchema(extensions)
 const raw=comment+'\r\n<p>繁中 &#x1F600; 修改 &amp; 𠮷</p>\r\n'+code+packed(20)
 const session=prepare(raw,extensions)
 const doc=schema.nodeFromJSON(session.content)
 assert.equal(serialize(session,doc),raw)
 let pos
 doc.descendants((node,p)=>{if(node.isText&&node.text.includes('修改'))pos=p+node.text.indexOf('修改')})
 assert.ok(pos>0)
 const changed=VisualState.create({doc}).tr.insertText('更新👩‍💻',pos,pos+2).doc
 const source=serialize(session,changed)
 assert.equal(source,raw.replace('修改','更新👩‍💻'))
 const c=editor(source)
 c.edit({from:c.state.doc.toString().indexOf('更新'),insert:'再'})
 const reopened=prepare(c.raw,extensions)
 assert.equal(serialize(reopened,schema.nodeFromJSON(reopened.content)),source.replace('更新','再更新'))
})

for(const [n,readable] of [[20,false],[20,true],[1500,true]]){
 test(`source and split copy retain offsets and bytes for ${n} paragraphs, readable=${readable}`,async()=>{
  const raw=comment+'\n'+packed(n)+code+'\r\n<p>末段</p>'
  const c=editor(raw,readable), display=c.state.doc.toString()
  assert.equal(c.state.doc.lines>n,readable)
  assert.ok(display.includes(normalize(code)))
  assert.ok(display.includes(comment))
  const {html}=await renderPreview(annotateReadingPositions(display),{clean:s=>s})
  for(const word of ['段落0，',`段落${n-1}，`,'末段']){
   const at=display.indexOf(word)-3, offset=normalize(raw).indexOf(word)-3
   assert.equal(toRaw(c.state,at),offset)
   assert.equal(toDisplay(c.state,offset),at)
   assert.ok(html.includes(`<p data-olw-line="${c.state.doc.lineAt(at).number}" data-olw-reading-offset="${at}">${word}`))
  }
  c.edit(['段落0，','顯示','末段'].map(word=>({from:display.indexOf(word),insert:'新😀'})))
  const changed=raw.replace(/段落0，|顯示|末段/g,'新😀$&')
  assert.equal(c.raw,changed)
  assert.ok(undo(c));assert.equal(c.raw,raw)
  assert.ok(redo(c));assert.equal(c.raw,changed)
 })
}

for(const [title,head,tail] of [['only','',''],['first','','\n尾'],['middle','首\n','\n尾']]){
 test(`undo restores the ${title} CRLF after deleting a code line break`,()=>{
  const raw=head+code+tail,c=editor(raw)
  const from=normalize(raw).indexOf('\n  顯示')
  c.edit({from,to:from+1})
  assert.equal(c.raw,raw.replace('\r\n',''))
  assert.ok(undo(c));assert.equal(c.raw,raw)
  assert.ok(redo(c));assert.equal(c.raw,raw.replace('\r\n',''))
 })
}

test('split preview restores the visible part of a tall block and a backward source selection',t=>{
 const raw=packed(30)+'\r\n'+code+'<p>尾</p>', c=editor(raw)
 const at=c.state.doc.toString().indexOf('<pre>'), offset=normalize(raw).indexOf('<pre>')
 const cm={state:c.state,documentPadding:{top:0},defaultLineHeight:18,
  scrollDOM:{scrollHeight:1500,clientHeight:400,scrollTop:0,getBoundingClientRect:()=>({left:0,top:0})},
  contentDOM:{getBoundingClientRect:()=>({left:0})},lineBlockAtHeight:()=>({from:0,top:0,height:18}),
  lineBlockAt:()=>({from:at,top:500,height:18}),dispatch:spec=>{cm.state=cm.state.update(spec).state}}
 cm.dispatch({selection:{anchor:at+5,head:at}})
 t.mock.method(EditorView,'findFromDOM',()=>cm)
 const root=new EventTarget(),frame=new EventTarget(),doc=frame.contentDocument=new EventTarget()
 root.querySelector=s=>s==='.split-preview'?frame:cm
 frame.dataset={olwReadingReady:'true',olwReadingPane:'preview'}
 frame.matches=()=>false
 const scroll=doc.scrollingElement={scrollTop:600,scrollHeight:2000,clientHeight:400}
 doc.querySelector=()=>true
 doc.querySelectorAll=()=>[[at,0,1000],[at+normalize(code).length,1010,50]].map(([pos,y,height])=>({
  getAttribute:()=>String(pos),
  getBoundingClientRect:()=>({top:y-scroll.scrollTop,bottom:y+height-scroll.scrollTop,height})
 }))
 const snapshot=captureReadingPosition('split',{root})
 assert.equal(snapshot.offset,offset)
 assert.equal(snapshot.fraction,.6)
 assert.deepEqual(snapshot.selection,[offset+5,offset])
 scroll.scrollTop=0
 cm.dispatch({selection:{anchor:0}})
 let flush
 for(const [key,value] of Object.entries({requestAnimationFrame:fn=>{flush=fn},cancelAnimationFrame:()=>{}})){
  const old=globalThis[key]
  globalThis[key]=value
  t.after(()=>{if(old)globalThis[key]=old;else delete globalThis[key]})
 }
 const stop=restoreReadingPosition('split',snapshot,{root})
 try{flush()}finally{stop()}
 assert.equal(scroll.scrollTop,600)
 assert.equal(cm.state.selection.main.anchor,at+5)
 assert.equal(cm.state.selection.main.head,at)
})
