// Editor experience (#1): settings, counts, tag matching, folding, completion, IME undo
// isolation, invisible characters and entity-aware caret mapping. Bundled in memory (esbuild
// write:false) so CodeMirror/ProseMirror resolve to one instance each; no DOM, network or disk.
import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=await build({
 stdin:{contents:`export * from './editor-experience.js'
export {mapCaret,sourceStream,decodeText} from './caret.js'
export {EditorState,EditorSelection} from '@codemirror/state'
export {html} from '@codemirror/lang-html'
export {ensureSyntaxTree,foldable} from '@codemirror/language'
export {history,undo,redo,undoDepth} from '@codemirror/commands'
export {CompletionContext} from '@codemirror/autocomplete'
export {Schema} from '@tiptap/pm/model'
export {EditorState as PMState,TextSelection,Plugin,PluginKey} from '@tiptap/pm/state'
export {Decoration,DecorationSet} from '@tiptap/pm/view'`,resolveDir:root,loader:'js'},
 bundle:true,write:false,format:'esm',platform:'neutral',mainFields:['module','main'],logLevel:'silent'
})
const M=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].text).toString('base64'))

const memory=(init={})=>{const m=new Map(Object.entries(init));return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),m}}
const cmState=(doc,extra=[],selection)=>{
 const s=M.EditorState.create({doc,selection,extensions:[M.html(),...M.sourceExtensions,...extra]})
 M.ensureSyntaxTree(s,s.doc.length,5000)
 return s
}

test('settings are normalized, persisted and observable',()=>{
 assert.deepEqual(M.normalizeExperience(null),{...M.DEFAULTS})
 const bad=M.normalizeExperience({pageWidth:'abc',background:'__proto__',font:'comic',fontSize:99,lineHeight:-1,invisibles:'yes'})
 assert.equal(bad.pageWidth,0);assert.equal(bad.background,'default');assert.equal(bad.font,'default')
 assert.equal(bad.fontSize,32);assert.equal(bad.lineHeight,1.1);assert.equal(bad.invisibles,false)
 assert.equal(M.normalizeExperience({pageWidth:300}).pageWidth,0)
 assert.equal(M.normalizeExperience({pageWidth:900.4}).pageWidth,900)
 const store=memory({[M.EXPERIENCE_KEY]:'{broken'})
 assert.deepEqual(M.loadExperience(store),{...M.DEFAULTS})
 const s=M.createExperienceStore(store),seen=[]
 s.subscribe(v=>seen.push(v.background))
 s.set({background:'sepia'});s.set({background:'sepia'})
 assert.deepEqual(seen,['sepia'])
 assert.equal(JSON.parse(store.getItem(M.EXPERIENCE_KEY)).background,'sepia')
 s.reset();assert.equal(s.get().background,'default')
})

test('visual style only overrides what the user chose',()=>{
 const base=M.visualStyle(M.DEFAULTS)
 assert.deepEqual(Object.keys(base.attrs),['data-olw-exp'])
 assert.equal(base.vars['--olw-font-size'],'17px')
 const v=M.visualStyle({pageWidth:760,background:'night',font:'serif',lineHeight:2,invisibles:true})
 assert.equal(v.vars['--olw-page-width'],'760px');assert.equal(v.attrs['data-olw-bg'],'night')
 assert.match(v.vars['--olw-font'],/PMingLiU/);assert.ok('data-olw-invisibles' in v.attrs)
 const attrs=new Map(),props=new Map()
 const el={setAttribute:(k,x)=>attrs.set(k,x),removeAttribute:k=>attrs.delete(k),style:{setProperty:(k,x)=>props.set(k,x),removeProperty:k=>props.delete(k)}}
 M.applyVisual({pageWidth:760},el);assert.ok(attrs.has('data-olw-page'));assert.equal(props.get('--olw-page-width'),'760px')
 M.applyVisual(null,el);assert.equal(attrs.size,0);assert.equal(props.size,0)
})

test('counts treat CJK, emoji and combining marks as one character',()=>{
 assert.equal(M.countChars('中文字'),3)
 assert.equal(M.countChars('👍🏽e\u0301'),2)
 assert.equal(M.countChars('a\nb',{skipNewlines:true}),2)
 const s=cmState('<p>第一行</p>\n<p>中文abc</p>',[],M.EditorSelection.create([M.EditorSelection.range(17,19),M.EditorSelection.cursor(3)],0))
 const c=M.sourceCursor(s)
 assert.equal(c.line,2);assert.equal(c.cursors,2);assert.equal(c.selected,2);assert.equal(c.lines,2)
 const c2=M.sourceCursor(cmState('<p>中文字</p>',[],M.EditorSelection.single(6)))
 assert.equal(c2.col,7)
})

test('matching tags: open/close pairs, void, self-closing and mismatched tags',()=>{
 const doc='<div class="a"><p>文字 <b>粗</b></p><br><img src="x"/></div></span>'
 const s=cmState(doc)
 const m=M.matchTag(s,doc.indexOf('<p>')+2)
 assert.equal(m.name,'p');assert.equal(m.at,'open')
 assert.equal(s.sliceDoc(m.close.from,m.close.to),'p');assert.equal(m.close.from,doc.indexOf('</p>')+2)
 const back=M.matchTag(s,doc.indexOf('</div>')+3)
 assert.equal(back.at,'close');assert.equal(back.open.from,1)
 assert.equal(M.matchTag(s,doc.indexOf('<br>')+2).close,null)
 assert.equal(M.matchTag(s,doc.indexOf('文字')+1),null)
 assert.ok(M.matchTag(s,doc.indexOf('</span>')+3).mismatched)
 // Paired rename via multi-cursor selection, then one ordinary edit renames both.
 let state=cmState('<section>\n x\n</section>',[],M.EditorSelection.single(3))
 const view={get state(){return state},dispatch(spec){state=state.update(spec).state}}
 assert.ok(M.selectMatchingTagNames(view))
 assert.equal(state.selection.ranges.length,2)
 state=state.update(state.replaceSelection('article')).state
 assert.equal(state.doc.toString(),'<article>\n x\n</article>')
 state=cmState('<ul><li>a</li></ul>',[],M.EditorSelection.single(2))
 assert.ok(M.jumpToMatchingTag(view));assert.equal(state.selection.main.head,'<ul><li>a</li></'.length)
})

test('multi-line comments fold; elements still fold through lang-html',()=>{
 const doc='<!-- 註解\n第二行\n-->\n<div>\n<p>x</p>\n</div>'
 const s=cmState(doc)
 const c=M.foldable(s,0,s.doc.line(1).to)
 assert.deepEqual(c,{from:4,to:doc.indexOf('-->')})
 const d=M.foldable(s,s.doc.line(4).from,s.doc.line(4).to)
 assert.ok(d&&d.from===doc.indexOf('<div>')+5)
 assert.equal(M.foldable(cmState('<!-- one line -->'),0,17),null)
})

test('completion offers entities and WordPress markers',()=>{
 const s=cmState('a &nb')
 const r=M.entityCompletions(new M.CompletionContext(s,5,false))
 assert.equal(r.from,2);assert.ok(r.options.some(o=>o.label==='&nbsp;'))
 assert.equal(M.entityCompletions(new M.CompletionContext(cmState('abc'),3,false)),null)
 const w=M.markerCompletions(new M.CompletionContext(cmState('<!--mo'),6,false))
 assert.ok(w.options.some(o=>o.label==='<!--more-->'))
})

test('IME composition is its own undo step and never merges with earlier typing',()=>{
 let s=M.EditorState.create({doc:'',extensions:[M.history(),...M.sourceExtensions]})
 const step=(insert,userEvent,at=s.doc.length)=>{s=s.update({changes:{from:at,insert},selection:{anchor:at+insert.length},userEvent}).state}
 step('abc ','input.type')
 step('中','input.type.compose.start')
 step('文','input.type.compose')
 assert.equal(s.doc.toString(),'abc 中文')
 assert.equal(M.undoDepth(s),2)
 step('！','input.type')
 assert.equal(M.undoDepth(s),3)
 const target={get state(){return s},dispatch(tr){s=tr.state}}
 M.undo(target);assert.equal(s.doc.toString(),'abc 中文')
 M.undo(target);assert.equal(s.doc.toString(),'abc ')
 M.undo(target);assert.equal(s.doc.toString(),'')
 M.redo(target);M.redo(target);assert.equal(s.doc.toString(),'abc 中文')
})

test('IME guard ignores undo/redo input events only while composing',()=>{
 let prevented=0
 const e=(inputType,isComposing)=>({inputType,isComposing,preventDefault(){prevented++}})
 assert.equal(M.visualBeforeInput({composing:true},e('historyUndo',true)),true)
 assert.equal(M.visualBeforeInput({composing:false},e('historyUndo',false)),false)
 assert.equal(M.visualBeforeInput({composing:true},e('insertCompositionText',true)),false)
 const key={key:'Z',ctrlKey:true,shiftKey:true,preventDefault(){prevented++}}
 assert.equal(M.compositionHistoryKey({composing:true},key),true)
 assert.equal(M.compositionHistoryKey({composing:false},key),false)
 assert.equal(M.compositionHistoryKey({composing:true},{...key,altKey:true}),false)
 assert.equal(prevented,2)
})

test('invisible characters are found and decorated in the visual editor',()=>{
 assert.deepEqual(M.findInvisibles('a\u00a0b\u3000c\u200b\t').map(r=>r.kind),['nbsp','ideo','zw','tab'])
 const schema=new M.Schema({nodes:{doc:{content:'block+'},paragraph:{group:'block',content:'inline*'},text:{group:'inline'},
  hardBreak:{group:'inline',inline:true}}})
 const p=schema.node('paragraph',null,[schema.text('中\u3000文'),schema.node('hardBreak'),schema.text('x\u00a0y')])
 const doc=schema.node('doc',null,[p,schema.node('paragraph',null,[schema.text('第二段')])])
 const plugin=M.visualInvisiblesPlugin(M)
 const state=M.PMState.create({doc,plugins:[plugin]})
 const set=plugin.props.decorations.call(plugin,state)
 const found=set.find()
 assert.equal(found.length,3)
 assert.deepEqual(found.filter(d=>d.from<d.to).map(d=>[d.from,d.type.attrs.class]),[[2,'olw-inv olw-inv-ideo'],[6,'olw-inv olw-inv-nbsp']])
 const c=M.visualCursor(state.apply(state.tr.setSelection(M.TextSelection.create(state.doc,state.doc.content.size-2))))
 assert.deepEqual([c.block,c.blocks,c.col,c.selected],[2,2,3,0])
 const sel=M.visualCursor(state.apply(state.tr.setSelection(M.TextSelection.create(state.doc,1,8))))
 assert.equal(sel.selected,6)
})

// Minimal visual doc: runs [pos,text] in document order.
const runs=list=>({descendants(visit){for(const [pos,text] of list)visit({isText:true,text},pos)}})
test('caret mapping counts entities as one character and never lands inside one',()=>{
 const html='<p>A&amp;B &lt;中&gt; &#x6587;&nbsp;x</p>'
 assert.deepEqual(M.sourceStream(html).map(u=>u.ch).join(''),'A&B <中> 文\u00a0x')
 const doc=runs([[1,'A&B <中> 文\u00a0x']])
 const src=k=>M.mapCaret(html,doc,1+k,true)
 assert.equal(src(1),html.indexOf('&amp;'))
 assert.equal(src(2),html.indexOf('B'))
 assert.equal(src(5),html.indexOf('中'))
 assert.equal(src(9),html.indexOf('&nbsp;'))
 assert.equal(src(11),html.indexOf('</p>'))
 assert.equal(M.mapCaret(html,doc,html.indexOf('&amp;')+2,false),2) // inside &amp; -> before it
 assert.equal(M.mapCaret(html,doc,html.indexOf('B'),false),3)
 assert.equal(M.mapCaret(html,doc,html.lastIndexOf('x'),false),11)
})
test('caret mapping survives collapsed whitespace, unknown inline markup and legacy entities',()=>{
 const html='<p>\n  一二\n   三<span class="k">四</span>五 &copy2024</p>'
 const doc=runs([[1,'一二 三四五 ©2024']])
 assert.equal(M.mapCaret(html,doc,html.indexOf('四'),false),1+4)
 assert.equal(M.mapCaret(html,doc,1+4,true),html.indexOf('四'))
 assert.equal(M.mapCaret(html,doc,1+3,true),html.indexOf('三'))
 assert.equal(M.mapCaret(html,doc,1+2,true),html.indexOf('\n   三'))
 assert.equal(M.mapCaret(html,doc,1+8,true),html.indexOf('2024'))
 assert.equal(M.mapCaret(html,doc,html.indexOf('<span'),false),1+4)
 assert.equal(M.mapCaret(html,doc,1,true),html.indexOf('一'))
})
test('decodeText keeps CRLF and astral references aligned',()=>{
 const units=M.decodeText('a\r\n&#x1F600;b','a\n\u{1F600}b',10)
 assert.deepEqual(units.map(u=>[u.from,u.to]),[[10,11],[11,13],[13,22],[13,22],[22,23]])
})
