// Editing tools (α40 #1): draft timeline across remounts, find/replace engine (visual and
// source, regex, cross-paragraph, CJK, width folding) and format painter. In-memory bundle, no
// DOM, network or disk.
import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=await build({
 stdin:{contents:`export * from './editing-tools.js'
export {EditorState,EditorSelection} from '@codemirror/state'
export {html} from '@codemirror/lang-html'
export {ensureSyntaxTree} from '@codemirror/language'
export {Schema} from '@tiptap/pm/model'
export {EditorState as PMState,TextSelection} from '@tiptap/pm/state'`,resolveDir:root,loader:'js'},
 bundle:true,write:false,format:'esm',platform:'neutral',mainFields:['module','main'],logLevel:'silent'
})
const M=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].text).toString('base64'))

function fakeTimers(){
 let now=0,seq=0;const q=new Map()
 return {now:()=>now,setTimeout:(f,ms)=>{const id=++seq;q.set(id,{f,at:now+ms});return id},clearTimeout:id=>q.delete(id),
  tick(ms){now+=ms;for(const [id,x] of [...q])if(x.at<=now){q.delete(id);x.f()}}}
}

test('timeline: edits, native undo/redo moves and floating states keep the redo branch',()=>{
 const t=M.createTimeline('A')
 t.commit('B');t.commit('C')
 assert.deepEqual(t.state.entries,['A','B','C'])
 assert.equal(t.commit('B','undo'),true);assert.equal(t.state.cursor,1)          // native undo landed on B
 assert.equal(t.commit('C','redo'),true);assert.equal(t.state.cursor,2)
 t.commit('Cx','undo')                                                          // partial native undo
 assert.deepEqual(t.state.floating,{html:'Cx',dir:-1})
 assert.equal(t.undo(),'B');assert.equal(t.redo(),'C')
 t.commit('Cx','undo');t.commit('D','edit')                                     // typing after a partial undo
 assert.deepEqual(t.state.entries,['A','B','Cx','D'])
 assert.equal(t.undo(),'Cx');assert.equal(t.undo(),'B');assert.equal(t.undo(),'A');assert.equal(t.undo(),null)
 assert.equal(t.redo(),'B')
 t.commit('E');assert.deepEqual(t.state.entries,['A','B','E']);assert.equal(t.canRedo(),false)
 const small=M.createTimeline('0',{limit:3});for(const x of '1234')small.commit(x)
 assert.deepEqual(small.state.entries,['2','3','4'])
})

test('draft history debounces, isolates drafts, renames unsaved drafts and spans remounts',()=>{
 const tm=fakeTimers()
 const h=M.createDraftHistory({delay:500,maxWait:3000,timers:tm,now:tm.now})
 h.record('a','<p>1</p>')                       // first sight: base snapshot
 h.record('a','<p>12</p>');h.record('a','<p>123</p>')
 assert.equal(h.canUndo('a'),true)               // pending edit counts as undoable
 tm.tick(499);assert.equal(h.timeline('a').entries.length,1)
 tm.tick(1);assert.deepEqual(h.timeline('a').entries,['<p>1</p>','<p>123</p>'])
 // Continuous typing still commits at maxWait.
 for(let i=0;i<8;i++){h.record('a','<p>123'+'x'.repeat(i+1)+'</p>');tm.tick(400)}
 assert.ok(h.timeline('a').entries.length>=3)
 // Switching drafts flushes the old one; drafts stay independent.
 h.record('b','<p>B</p>');h.record('b','<p>B2</p>')
 h.record('a',h.latest('a'))
 assert.deepEqual(h.timeline('b').entries,['<p>B</p>','<p>B2</p>'])
 assert.equal(h.undo('b'),'<p>B</p>');assert.equal(h.redo('b'),'<p>B2</p>')
 // Unsaved draft keeps its timeline when it gets an id.
 h.record(undefined,'<p>n</p>');h.record(undefined,'<p>new</p>');h.flush()
 assert.equal(h.rename(undefined,'c'),true);assert.equal(h.undo('c'),'<p>n</p>')
 assert.equal(h.has(undefined),false)
 h.clear()
})

test('hub: native history first, then the draft timeline through apply(); IME blocks both',async()=>{
 const tm=fakeTimers()
 const hub=M.createEditing({history:M.createDraftHistory({timers:tm,now:tm.now})})
 let html='<p>A</p>',remounts=0
 const apply=h=>{html=h;remounts++;hub.record('d',h)}
 hub.bind('d',apply,html);hub.record('d',html)
 html='<p>AB</p>';hub.record('d',html);tm.tick(600)
 // A remounted editor with native history.
 let depth=1,composing=false,nativeUndos=0
 const target={kind:'source',composing:()=>composing,undoDepth:()=>depth,redoDepth:()=>0,undo(){nativeUndos++;depth--;hub.noteChange('undo');return true},redo:()=>false}
 const off=hub.register(target)
 composing=true;assert.equal(hub.undo(),false);composing=false
 assert.equal(hub.undo(),true);assert.equal(nativeUndos,1);assert.equal(remounts,0)
 hub.record('d','<p>AB</p>')                     // native undo reached the mount's base (no change)
 assert.equal(hub.undo(),true);assert.equal(remounts,1);assert.equal(html,'<p>A</p>')
 tm.tick(600)
 assert.equal(hub.undo(),false)
 assert.equal(hub.redo(),true);assert.equal(html,'<p>AB</p>')
 // Fallback from an editor keymap refuses while composing.
 assert.equal(hub.fallback(-1,{composing:()=>true}),false)
 await new Promise(r=>queueMicrotask(r))
 assert.equal(typeof hub.status().canUndo,'boolean')
 off()
})

test('matcher: literal, regex, case, whole word with CJK, width folding and errors',()=>{
 const idx=M.rawIndex('Word words WORD 中文word字　ＡＢＣ abc')
 const q=(s,o)=>M.findMatches(idx,s,o).map(m=>m.m[0])
 assert.deepEqual(q('word'),['Word','word','WORD','word'])
 assert.deepEqual(q('word',{caseSensitive:true}),['word','word'])
 assert.deepEqual(q('word',{wholeWord:true}),['Word','WORD','word'])        // 中文word字: CJK is a boundary
 assert.deepEqual(q('abc',{width:true}),['ＡＢＣ','abc'])
 assert.deepEqual(q('w(o)rd',{regex:true,caseSensitive:true}),['word','word'])
 assert.throws(()=>M.buildMatcher('(',{regex:true}),e=>e.code==='syntax')
 assert.throws(()=>M.buildMatcher(''),e=>e.code==='empty')
 assert.equal(M.findMatches(M.rawIndex('aaa'),'x*',{regex:true}).length,0) // empty matches skipped
 const capped=M.findMatches(M.rawIndex('a'.repeat(50)),'a',{},{limit:10})
 assert.equal(capped.length,10);assert.equal(capped.truncated,true)
})

test('replacement expansion supports groups, names and escapes in regex mode only',()=>{
 const m=/(?<y>\d{4})-(\d\d)/u.exec('2026-12')
 assert.equal(M.expandReplacement('$2/$<y> [$&] $$ \\n',m,{regex:true}),'12/2026 [2026-12] $ \n')
 assert.equal(M.expandReplacement('$1\\n',m,{}),'$1\\n')
 assert.equal(M.expandReplacement('$9',m,{regex:true}),'$9')
})

const schema=new M.Schema({
 nodes:{doc:{content:'block+'},paragraph:{group:'block',content:'inline*',attrs:{textAlign:{default:null},olwKey:{default:null}}},
  heading:{group:'block',content:'inline*',attrs:{level:{default:1},textAlign:{default:null},olwKey:{default:null}}},
  bulletList:{group:'block',content:'listItem+'},listItem:{content:'paragraph+'},
  text:{group:'inline'},hardBreak:{group:'inline',inline:true},image:{group:'inline',inline:true,atom:true,attrs:{src:{default:''}}}},
 marks:{bold:{},italic:{},link:{attrs:{href:{}}},textStyle:{attrs:{color:{default:null},fontSize:{default:null},fontFamily:{default:null},lineHeight:{default:null}}},highlight:{attrs:{color:{default:null}}}},
})
const p=(...c)=>schema.node('paragraph',null,c.map(x=>typeof x==='string'?schema.text(x):x))
const pm=(...blocks)=>M.PMState.create({doc:schema.node('doc',null,blocks)})
const textOf=s=>{const a=[];s.doc.forEach(n=>a.push(n.textContent));return a}

test('visual index maps text, paragraph breaks and atoms back to document positions',()=>{
 const s=pm(p('第一段',schema.node('hardBreak'),'x'),p('第二',schema.node('image'),'段'))
 const idx=M.visualIndex(s.doc)
 assert.equal(idx.text,'第一段\nx\n第二\ufffc段')
 const m=M.findMatches(idx,'段\nx\n第',{})
 assert.equal(m.length,1)
 const r=M.rangeOf(idx,m[0]);assert.equal(s.doc.textBetween(r.from,r.to,'|','*'),'段*x|第'.replace('*','\n').replace('段\n','段*'))
 assert.equal(M.findMatches(idx,'x\n第',{cross:false}).length,0)                // block break blocked
 assert.equal(M.findMatches(idx,'段\nx',{cross:false}).length,1)                // hard break is not a paragraph
})

test('visual replace: regex across paragraphs joins/splits, keeps marks, skips atoms and containers',()=>{
 const bold=schema.marks.bold.create()
 let s=pm(p(schema.text('舊標題',[bold])),p('段落 A'),p('段落 B'))
 let idx=M.visualIndex(s.doc)
 let r=M.visualReplacements(s,idx,M.findMatches(idx,'舊',{}),'新')
 s=s.apply(r.tr)
 assert.equal(r.replaced,1);assert.equal(textOf(s)[0],'新標題');assert.ok(s.doc.firstChild.firstChild.marks.some(m=>m.type.name==='bold'))
 idx=M.visualIndex(s.doc)
 r=M.visualReplacements(s,idx,M.findMatches(idx,'A\\n段落',{regex:true}),'A＋')   // join two paragraphs
 s=s.apply(r.tr);assert.deepEqual(textOf(s),['新標題','段落 A＋ B'])
 idx=M.visualIndex(s.doc)
 r=M.visualReplacements(s,idx,M.findMatches(idx,'＋ ',{}),'\\n',{regex:true})     // split into two
 s=s.apply(r.tr);assert.deepEqual(textOf(s),['新標題','段落 A','B'])
 // Atoms and different containers are skipped; replace-all is a single transaction.
 s=pm(p('a',schema.node('image'),'b'),schema.node('bulletList',null,[schema.node('listItem',null,[p('x1')])]),p('x2 x3'))
 idx=M.visualIndex(s.doc)
 const ms=M.findMatches(idx,'a.b|1\\nx|x',{regex:true,cross:true})
 r=M.visualReplacements(s,idx,ms,'Y',{regex:true})
 assert.equal(r.skipped,2);assert.equal(r.replaced,ms.length-2)
 s=s.apply(r.tr);assert.deepEqual(textOf(s),['ab','Y1','x2 Y3'])                                // '1\nx' consumed x2 and was skipped
 // Only one index.
 s=pm(p('cat cat cat'));idx=M.visualIndex(s.doc)
 r=M.visualReplacements(s,idx,M.findMatches(idx,'cat',{}),'dog',{},[1])
 assert.deepEqual(textOf(s.apply(r.tr)),['cat dog cat'])
})

const cm=(doc,sel)=>{const s=M.EditorState.create({doc,selection:sel,extensions:[M.html()]});M.ensureSyntaxTree(s,s.doc.length,5000);return s}

test('source text-only index decodes entities, skips tags and refuses markup-crossing replaces',()=>{
 const html='<p>A&amp;B <b>粗</b>體</p>\n<!-- 註 --><p>第二&nbsp;段</p><script>x&lt;</script>'
 const idx=M.sourceTextIndex(html)
 assert.equal(idx.text,'A&B 粗體\n第二\u00a0段')
 const amp=M.findMatches(idx,'&B',{})[0],r=M.rangeOf(idx,amp)
 assert.equal(html.slice(r.from,r.to),'&amp;B')
 const ms=M.findMatches(idx,'粗體|A&B|體\\n第',{regex:true})
 const rep=M.sourceReplacements(idx,ms,'<x>',{regex:true})
 assert.equal(rep.replaced,1);assert.equal(rep.skipped,1)                       // 粗體 straddles </b>
 assert.deepEqual(rep.changes,[{from:3,to:10,insert:'&lt;x&gt;'}])
 const para=M.sourceReplacements(idx,M.findMatches(idx,'體\\n第',{regex:true}),'-',{regex:true})
 assert.equal(para.replaced,0);assert.equal(para.skipped,1)                     // paragraph break is markup
 assert.equal(M.sourceTextIndex('<p>a\n  b</p>').text,'a   b')
 // Raw mode: line breaks are paragraph separators; replacement is literal HTML.
 const raw=M.rawIndex('<p>a</p>\n<p>b</p>')
 assert.equal(M.findMatches(raw,'</p>\n<p>',{cross:false}).length,0)
 const all=M.sourceReplacements(raw,M.findMatches(raw,'</p>\\n<p>',{regex:true}),'<br>',{regex:true})
 assert.deepEqual(all.changes,[{from:4,to:12,insert:'<br>'}])
})

test('format painter: visual capture/paint, block format, source tags and cross conversions',()=>{
 const bold=schema.marks.bold.create(),red=schema.marks.textStyle.create({color:'#c00'}),link=schema.marks.link.create({href:'u'})
 let s=pm(schema.node('heading',{level:2,textAlign:'center',olwKey:'k1'},[schema.text('標題',[bold,red])]),p(schema.text('內文',[link,schema.marks.italic.create()]),'純文字'))
 s=s.apply(s.tr.setSelection(M.TextSelection.create(s.doc,1,3)))
 const f=M.captureVisualFormat(s)
 assert.deepEqual(f.marks.map(m=>m.type),['bold','textStyle'])
 assert.deepEqual(f.block,{type:'heading',attrs:{level:2,textAlign:'center'}})
 assert.deepEqual(f.tags.map(x=>x.open),['<strong>','<span style="color: #c00">'])
 // Paint onto the second paragraph: italic removed, link kept, heading applied, olwKey kept.
 const start=s.doc.firstChild.nodeSize+1,end=start+s.doc.child(1).content.size
 const tr=M.paintVisual(s,f,{from:start,to:end});s=s.apply(tr)
 const para=s.doc.child(1)
 assert.equal(para.type.name,'heading');assert.equal(para.attrs.level,2)
 assert.ok(para.firstChild.marks.some(m=>m.type.name==='link'));assert.ok(!para.firstChild.marks.some(m=>m.type.name==='italic'))
 assert.ok(para.lastChild.marks.some(m=>m.type.name==='bold'))
 // Partial selection: character format only.
 const part=M.captureVisualFormat(s.apply(s.tr.setSelection(M.TextSelection.create(s.doc,1,2))))
 assert.equal(part.block,null)
 // Source capture walks inline tags up to the block.
 const html='<p>一 <strong><span style="color: red">紅粗</span></strong> 二 三</p>'
 let c=cm(html,M.EditorSelection.single(html.indexOf('紅')+1))
 const sf=M.captureSourceFormat(c)
 assert.deepEqual(sf.tags.map(x=>x.name),['strong','span'])
 assert.deepEqual(sf.marks,[{type:'bold',attrs:{}},{type:'textStyle',attrs:{color:'red'}}])
 const at=html.indexOf('二')
 c=cm(html,M.EditorSelection.single(at,at+1))
 const spec=M.paintSource(c,sf)
 const after=c.update(spec).state
 assert.equal(after.doc.toString(),html.replace('二','<strong><span style="color: red">二</span></strong>'))
 assert.equal(after.sliceDoc(after.selection.main.from,after.selection.main.to),'<strong><span style="color: red">二</span></strong>')
 // Painting plain text format strips balanced inline tags in the selection.
 const plain=cm('<p><b>x</b><i>y</p>',M.EditorSelection.single(3,14))
 assert.equal(plain.update(M.paintSource(plain,{tags:[],marks:[]})).state.doc.toString(),'<p>x<i>y</p>')
 assert.deepEqual(M.tagsToMarks([{name:'font',open:'<font color="blue" face="Kai">'}]),[{type:'textStyle',attrs:{color:'blue',fontFamily:'Kai'}}])
 assert.equal(M.paintSource(cm('<p>x</p>'),sf),null)                              // empty selection
})
