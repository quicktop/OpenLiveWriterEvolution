// Toolbar logic and rendering, isolated in jsdom (no Tauri, no network).
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','DOMParser','Event','KeyboardEvent','MouseEvent','InputEvent','FocusEvent','ClipboardEvent','Range','Selection','requestAnimationFrame','cancelAnimationFrame']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
// React's scheduler opens MessageChannels; track and close them so the test process can exit.
const channels=[], NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
dom.window.document.elementFromPoint=()=>null
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.Range.prototype.getBoundingClientRect=()=>({top:0,left:0,right:0,bottom:0,width:0,height:0})
dom.window.HTMLElement.prototype.getClientRects=function(){return [{}]}

// Bundle the JSX component together with Tiptap/React so the test and component share one instance.
const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-toolbar-test-'))
await build({
 stdin:{contents:`export * from './toolbar.js'
export {EditorToolbar} from './EditorToolbar.jsx'
export {Editor} from '@tiptap/core'
export {default as StarterKit} from '@tiptap/starter-kit'
export {default as Image} from '@tiptap/extension-image'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'
export * as Layout from './toolbar-layout.js'
export * as Resize from './toolbar-resize.js'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const make=(content='<p>Hello world</p>')=>new M.Editor({
 element:document.createElement('div'),
 extensions:[M.StarterKit.configure({link:{openOnClick:false,autolink:false}}),M.Image.configure({allowBase64:true}),...M.visualExtensions],
 content
})
const zh=(z)=>z, en=(_,e)=>e

test('visualExtensions excludes StarterKit, Image, Link and Underline and has no duplicates',()=>{
 const names=M.visualExtensions.map(x=>x.name)
 for(const n of ['starterKit','image','link','underline'])assert.ok(!names.includes(n),n)
 assert.equal(new Set(names).size,names.length)
 const e=make(); assert.ok(e.schema.nodes.table&&e.schema.marks.highlight&&e.schema.marks.subscript); e.destroy()
})

test('safeUrl accepts web, mail and relative links and rejects script schemes',()=>{
 assert.equal(M.safeUrl('example.com/a?b=1'),'https://example.com/a?b=1')
 assert.equal(M.safeUrl(' https://例子.tw/路徑 '),'https://例子.tw/路徑')
 assert.equal(M.safeUrl('example.com:8080/x'),'https://example.com:8080/x')
 assert.equal(M.safeUrl('me@example.org'),'mailto:me@example.org')
 assert.equal(M.safeUrl('#top'),'#top')
 assert.equal(M.safeUrl('//cdn.example.com/x'),'https://cdn.example.com/x')
 assert.equal(M.safeUrl('/about'),'/about')
 assert.equal(M.safeUrl(''),'')
 for(const bad of ['javascript:alert(1)','JaVaScRiPt:x','java\tscript:x','data:text/html,x','vbscript:x','http://','hello world','//'])assert.equal(M.safeUrl(bad),null,bad)
})

test('labels are bilingual and include platform shortcuts',()=>{
 for(const [id,v] of Object.entries(M.strings)){assert.ok(v[0]&&v[1],id)}
 assert.equal(M.label(zh,'bold'),'粗體 (Ctrl+B)')
 assert.equal(M.label(en,'link'),'Link (Ctrl+K)')
 assert.equal(M.keys('h2',true),'⌘+⌥+2')
})

test('font, size, colour, highlight, alignment, line height and script marks',()=>{
 const e=make()
 e.commands.setTextSelection({from:1,to:6})
 e.chain().setFontFamily('Georgia, serif').setFontSize('20px').setColor('#c0392b').setHighlight({color:'#fff59d'}).toggleSubscript().setLineHeight('1.5').setTextAlign('center').run()
 const html=e.getHTML()
 assert.match(html,/text-align: center/)
 assert.match(html,/font-family: Georgia/)
 assert.match(html,/font-size: 20px/)
 assert.match(html,/[^-]color: (#c0392b|rgb\(192, 57, 43\))/)
 assert.match(html,/<mark data-color="#fff59d"/)
 assert.match(html,/<sub>/)
 const s=M.snapshot(e)
 assert.equal(s.align,'center'); assert.equal(s.size,'20px'); assert.equal(s.font,'Georgia, serif')
 assert.ok(s.marks.includes('subscript')&&s.marks.includes('highlight'))
 e.commands.keyboardShortcut('Mod-\\')
 assert.doesNotMatch(e.getHTML(),/<mark|<sub|font-size/)
 e.destroy()
})

test('block styles switch between headings, paragraph and code',()=>{
 const e=make()
 M.setBlock(e,'h4'); assert.equal(M.blockType(e),'h4'); assert.match(e.getHTML(),/<h4>/)
 M.setBlock(e,'codeBlock'); assert.equal(M.blockType(e),'codeBlock')
 M.setBlock(e,'paragraph'); assert.equal(M.blockType(e),'paragraph')
 e.destroy()
})

test('links: wrap selection, insert at caret, edit, new tab, unsafe refused, remove',()=>{
 const e=make()
 e.commands.setTextSelection({from:7,to:12})
 const saved=M.remember(e)
 e.commands.setTextSelection(1) // focus elsewhere, as when a popover input takes focus
 assert.ok(M.applyLink(e,{href:'example.com'},saved))
 assert.match(e.getHTML(),/<a [^>]*href="https:\/\/example.com"[^>]*>world<\/a>/)
 assert.equal(M.applyLink(e,{href:'javascript:alert(1)'},saved),false)
 assert.doesNotMatch(e.getHTML(),/javascript/)
 e.commands.setTextSelection(9)
 M.applyLink(e,{href:'https://b.example',newTab:true})
 assert.match(e.getHTML(),/<a (?=[^>]*target="_blank")(?=[^>]*rel="noopener noreferrer")[^>]*href="https:\/\/b.example"[^>]*>world/)
 e.commands.setTextSelection(1)
 M.applyLink(e,{href:'https://c.example',text:'新連結'})
 assert.match(e.getHTML(),/<a [^>]*href="https:\/\/c.example"[^>]*>新連結<\/a>Hello/)
 e.commands.setTextSelection(12) // inside "world", shifted by the inserted text
 M.applyLink(e,{href:''}); M.applyLink(e,{href:''},{from:2,to:2,node:false})
 assert.doesNotMatch(e.getHTML(),/b\.example|c\.example/)
 e.destroy()
})

test('Ctrl+K emits the link event and Ctrl+Alt+T inserts a table',()=>{
 const e=make(); let hits=0
 e.on(M.LINK_EVENT,()=>hits++)
 e.commands.keyboardShortcut('Mod-k'); assert.equal(hits,1)
 e.commands.keyboardShortcut('Mod-Alt-t')
 assert.match(e.getHTML(),/<table/); assert.equal((e.getHTML().match(/<th/g)||[]).length,3)
 e.destroy()
})

test('table operations add/remove rows and columns and delete the table',()=>{
 const e=make('<p>x</p>')
 e.commands.insertTable({rows:2,cols:2,withHeaderRow:true})
 assert.ok(M.snapshot(e).table)
 e.commands.addRowAfter(); e.commands.addColumnAfter()
 let html=e.getHTML()
 assert.equal((html.match(/<tr>/g)||[]).length,3)
 assert.equal((html.match(/<t[hd][ >]/g)||[]).length,9)
 e.commands.deleteRow(); e.commands.deleteColumn()
 html=e.getHTML(); assert.equal((html.match(/<t[hd][ >]/g)||[]).length,4)
 e.commands.deleteTable(); assert.doesNotMatch(e.getHTML(),/<table/)
 e.destroy()
})

test('image alt and width update keep the image selected',()=>{
 const src='data:image/png;base64,iVBORw0KGgo='
 const e=make(`<p>a</p><img src="${src}" alt="old">`)
 let pos=-1; e.state.doc.descendants((n,p)=>{if(n.type.name==='image')pos=p})
 e.commands.setNodeSelection(pos)
 assert.equal(M.selectedImage(e).pos,pos)
 assert.ok(M.updateImage(e,{alt:'貓咪',width:'50%'}))
 assert.match(e.getHTML(),/alt="貓咪"/); assert.match(e.getHTML(),/width="50%"/)
 assert.equal(M.snapshot(e).image,pos); assert.equal(M.snapshot(e).imageAlt,'貓咪')
 e.commands.setTextSelection(1); assert.equal(M.updateImage(e,{alt:'x'}),false)
 e.destroy()
})

test('restore ignores stale bookmarks beyond the document',()=>{
 const e=make()
 assert.ok(M.restore(e,{from:999,to:999}).run())
 assert.ok(M.restore(e,{from:2,to:4}).run()); assert.deepEqual([e.state.selection.from,e.state.selection.to],[2,4])
 e.destroy()
})

test('EditorToolbar renders bilingual controls, keeps selection and reacts to context',async()=>{
 const e=make('<p>Hello world</p>')
 const host=document.getElementById('root'), r=M.createRoot(host)
 const calls=[]
 let lang=zh
 const view=()=>M.React.createElement(M.EditorToolbar,{editor:e,t:lang,storage:null,insertImage:()=>calls.push('insert'),editImage:a=>calls.push(a)})
 await M.act(async()=>r.render(view()))
 const bar=host.querySelector('[role=toolbar]')
 assert.equal(bar.getAttribute('aria-label'),'編輯工具列')
 assert.ok(host.querySelector('button[aria-label="粗體 (Ctrl+B)"]'))
 // Bold via toolbar keeps the selection.
 e.commands.setTextSelection({from:1,to:6})
 await M.act(async()=>host.querySelector('button[aria-label="粗體 (Ctrl+B)"]').click())
 assert.match(e.getHTML(),/<strong>Hello<\/strong>/)
 assert.deepEqual([e.state.selection.from,e.state.selection.to],[1,6])
 assert.equal(host.querySelector('button[aria-label="粗體 (Ctrl+B)"]').getAttribute('aria-pressed'),'true')
 // Font select applies to the remembered range.
 const font=host.querySelector('select.etb-font')
 await M.act(async()=>{font.dispatchEvent(new dom.window.FocusEvent('focus'));font.dispatchEvent(new dom.window.FocusEvent('focusin',{bubbles:true}))})
 await M.act(async()=>{font.value='Arial, sans-serif';font.dispatchEvent(new dom.window.Event('change',{bubbles:true}))})
 assert.match(e.getHTML(),/font-family: Arial/)
 // Ctrl+K opens the link form; submitting an unsafe URL shows an error.
 await M.act(async()=>{e.commands.keyboardShortcut('Mod-k')})
 const input=host.querySelector('.etb-form input')
 assert.ok(input)
 const setValue=(el,v)=>{Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))}
 await M.act(async()=>setValue(input,'javascript:alert(1)'))
 await M.act(async()=>host.querySelector('.etb-form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true})))
 assert.ok(host.querySelector('.etb-error'))
 await M.act(async()=>setValue(input,'example.com'))
 await M.act(async()=>host.querySelector('.etb-form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true})))
 assert.match(e.getHTML(),/href="https:\/\/example.com"/)
 assert.equal(host.querySelector('.etb-form'),null)
 // Insert image delegates to the parent.
 await M.act(async()=>host.querySelector('button[aria-label="插入圖片"]').click())
 assert.deepEqual(calls,['insert'])
 // Table context bar appears inside a table.
 await M.act(async()=>{e.commands.setTextSelection(e.state.doc.content.size-1);e.commands.insertTable({rows:2,cols:2})})
 assert.ok(host.querySelector('[role=group][aria-label="表格"]'))
 // Floating picture toolbar (portal in body) delegates editing with the node position.
 const src='data:image/png;base64,iVBORw0KGgo='
 await M.act(async()=>{e.commands.setContent(`<p>a</p><img src="${src}">`);let p;e.state.doc.descendants((n,q)=>{if(n.type.name==='image')p=q});e.commands.setNodeSelection(p)})
 assert.ok(document.querySelector('.etb-float-image[role=toolbar][aria-label="圖片工具"]'))
 assert.equal(document.querySelectorAll('.etb-resize .etb-handle').length,8)
 await M.act(async()=>document.querySelector('button[aria-label="編輯圖片"]').click())
 assert.equal(calls[1].src,src); assert.equal(typeof calls[1].pos,'number')
 // English and disabled state when the editor is read-only.
 lang=en
 await M.act(async()=>{e.setEditable(false);r.render(view())})
 assert.equal(host.querySelector('[role=toolbar]').getAttribute('aria-label'),'Editor toolbar')
 assert.ok(host.querySelector('button[aria-label="Bold (Ctrl+B)"]').disabled)
 assert.ok(host.querySelector('button[aria-label="More tools"]'))
 await M.act(async()=>r.unmount())
 e.destroy()
})

// ---- 0.4.0-alpha: customizable layout, floating toolbars, eight resize handles ----
const memory=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),map:m}}

test('layout: defaults, normalization of junk, toggles, ordering and persistence',()=>{
 const {Layout:Y}=M
 const d=Y.defaultLayout()
 assert.deepEqual(d.order,Y.GROUPS.map(g=>g.id)); assert.equal(d.floating,true)
 assert.ok(d.float.every(id=>Y.FLOAT_ITEMS.includes(id)))
 for(const junk of [null,7,'x',[],{order:'x',hidden:{},float:5,floating:'yes'}])assert.deepEqual(Y.normalizeLayout(junk),{...d,float:junk&&junk.float===5?d.float:d.float})
 const n=Y.normalizeLayout({order:['insert','nope','insert'],hidden:['bold','bogus','bold'],float:['link','table','bold'],floating:false})
 assert.equal(n.order[0],'insert'); assert.equal(n.order.length,Y.GROUPS.length); assert.equal(new Set(n.order).size,n.order.length)
 assert.deepEqual(n.hidden,['bold']); assert.deepEqual(n.float,['link','bold']); assert.equal(n.floating,false)
 let l=Y.toggleItem(d,'undo'); l=Y.toggleItem(l,'redo')
 assert.ok(!Y.visibleGroups(l).some(g=>g.id==='history'),'empty groups are dropped')
 assert.deepEqual(Y.toggleItem(l,'undo').hidden,['redo'])
 assert.deepEqual(Y.moveGroup(d,'insert',-1).order.slice(-2),['insert','lists'])
 assert.deepEqual(Y.moveGroup(d,'history',-1).order,d.order,'cannot move past the start')
 assert.deepEqual(Y.toggleFloat(Y.toggleFloat(d,'bold'),'bold').float,d.float,'canonical order is restored')
 assert.deepEqual(Y.toggleFloat(d,'table').float,d.float,'non-inline items cannot float')
 const st=memory()
 Y.saveLayout(Y.moveGroup(d,'insert',-1),st)
 assert.equal(Y.loadLayout(st).order.at(-2),'insert')
 st.setItem(Y.LAYOUT_KEY,'{not json'); assert.deepEqual(Y.loadLayout(st),d)
 assert.deepEqual(Y.loadLayout(null),d)
 const throwing={getItem(){throw Error('blocked')},setItem(){throw Error('full')}}
 assert.deepEqual(Y.loadLayout(throwing),d); assert.deepEqual(Y.saveLayout(d,throwing),d)
 for(const g of Y.GROUPS)assert.ok(M.strings['grp'+g.id[0].toUpperCase()+g.id.slice(1)],g.id)
 for(const id of Y.ALL_ITEMS)assert.ok(M.strings[id],id)
})

test('resize: corners keep ratio, Shift and edges stretch, limits and keyboard steps',()=>{
 const {Resize:R}=M, box={width:200,height:100}
 assert.equal(R.HANDLES.length,8)
 assert.deepEqual(R.resize('se',box,100,0),{width:300,height:150,keep:true})
 assert.deepEqual(R.resize('nw',box,50,0),{width:150,height:75,keep:true},'dragging the left corner inwards shrinks')
 assert.deepEqual(R.resize('ne',box,0,-50),{width:300,height:150,keep:true},'vertical-dominant corner drag')
 assert.deepEqual(R.resize('se',box,100,10,{free:true}),{width:300,height:110,keep:false})
 assert.deepEqual(R.resize('e',box,40,999),{width:240,height:100,keep:false})
 assert.deepEqual(R.resize('w',box,40,0),{width:160,height:100,keep:false})
 assert.deepEqual(R.resize('s',box,999,30),{width:200,height:130,keep:false})
 assert.deepEqual(R.resize('n',box,0,30),{width:200,height:70,keep:false})
 assert.deepEqual(R.resize('se',box,-1000,0),{width:32,height:16,keep:true},'minimum keeps the ratio')
 assert.deepEqual(R.resize('se',box,1000,0,{max:640}),{width:640,height:320,keep:true})
 assert.equal(R.resize('e',box,-1000,0).width,R.MIN_SIZE)
 assert.deepEqual(R.keyDelta('e','ArrowRight',false),[10,0]); assert.deepEqual(R.keyDelta('n','ArrowUp',true),[0,-1])
 assert.equal(R.keyDelta('n','ArrowLeft',false),null)
 assert.equal(R.stripSize('width: 600px; float:left;HEIGHT:2in;max-width:100%'),'float:left')
 assert.equal(R.stripSize('width:1px'),null)
 assert.deepEqual(R.resizeAttrs({width:300,height:150,keep:true},{style:'width:600px;border:0'}),{width:'300',height:null,style:'border:0'})
 assert.deepEqual(R.resizeAttrs({width:300,height:110,keep:false}),{width:'300',height:'110'})
 const view={width:800,height:600}
 assert.deepEqual(R.placeAbove({top:300,bottom:320,left:100,right:200},{width:120,height:36},view),{top:256,left:90})
 assert.equal(R.placeAbove({top:10,bottom:30,left:0,right:10},{width:120,height:36},view).top,38,'flips below near the top')
 assert.equal(R.placeAbove({top:300,bottom:320,left:780,right:800},{width:120,height:36},view).left,676,'clamped to the viewport')
})

const render=async(e,props={})=>{
 const host=document.createElement('div');document.body.appendChild(host)
 const r=M.createRoot(host)
 const view=(p={})=>M.React.createElement(M.EditorToolbar,{editor:e,t:zh,storage:null,...props,...p})
 await M.act(async()=>r.render(view()))
 return {host,rerender:p=>M.act(async()=>r.render(view(p))),done:async()=>{await M.act(async()=>r.unmount());host.remove()}}
}
const focus=e=>M.act(async()=>e.emit('focus',{editor:e,event:new dom.window.FocusEvent('focus'),transaction:e.state.tr}))
const blur=(e,to=null)=>M.act(async()=>e.emit('blur',{editor:e,event:new dom.window.FocusEvent('blur',{relatedTarget:to}),transaction:e.state.tr}))

test('customize panel hides buttons, reorders groups, edits the floating set and persists',async()=>{
 const e=make(), st=memory(), v=await render(e,{storage:st})
 const bold=()=>v.host.querySelector('.etb-g button[aria-label="粗體 (Ctrl+B)"]')
 assert.ok(bold())
 await M.act(async()=>v.host.querySelector('button[aria-label="自訂工具列"]').click())
 const panel=v.host.querySelector('.etb-custom[role=dialog]')
 assert.ok(panel)
 const box=label=>[...panel.querySelectorAll('label')].find(l=>l.textContent===label&&l.closest('.etb-custom-groups'))?.querySelector('input')
 await M.act(async()=>box('粗體').click())
 assert.equal(bold(),null)
 assert.deepEqual(JSON.parse(st.map.get(M.Layout.LAYOUT_KEY)).hidden,['bold'])
 await M.act(async()=>panel.querySelector('button[aria-label="上移 · 插入"]').click())
 assert.deepEqual([...v.host.querySelectorAll('.etb-g')].map(g=>g.dataset.group).slice(-2),['insert','lists'])
 const strike=[...panel.querySelectorAll('fieldset label')].find(l=>l.textContent==='刪除線').querySelector('input')
 await M.act(async()=>strike.click())
 assert.ok(JSON.parse(st.map.get(M.Layout.LAYOUT_KEY)).float.includes('strike'))
 await M.act(async()=>[...panel.querySelectorAll('button')].find(b=>b.textContent==='恢復預設').click())
 assert.ok(bold()); assert.equal(v.host.querySelectorAll('.etb-g')[0].dataset.group,'history')
 // A fresh toolbar reads the saved layout back.
 await M.act(async()=>box('復原').click())
 await v.done()
 const w=await render(e,{storage:st})
 assert.equal(w.host.querySelector('button[aria-label^="復原"]'),null)
 await w.done(); e.destroy()
})

test('floating text toolbar follows a focused text selection and formats it',async()=>{
 const e=make(), v=await render(e)
 const bar=()=>document.querySelector('.etb-float-text')
 e.commands.setTextSelection({from:1,to:6})
 await M.act(async()=>{})
 assert.equal(bar(),null,'hidden until the editor has focus')
 await focus(e)
 assert.ok(bar()); assert.equal(bar().getAttribute('aria-label'),'文字格式')
 // Hidden while the mouse is still dragging out the selection.
 await M.act(async()=>e.view.dom.dispatchEvent(new dom.window.MouseEvent('mousedown',{bubbles:true,button:0})))
 assert.equal(bar(),null)
 await M.act(async()=>document.dispatchEvent(new dom.window.MouseEvent('mouseup',{bubbles:true})))
 e.commands.setTextSelection({from:1,to:6}); await M.act(async()=>{})
 assert.ok(bar())
 assert.deepEqual([...bar().querySelectorAll(':scope > button, :scope > .etb-anchor > button')].map(b=>b.getAttribute('aria-label').split(' (')[0]),
  ['粗體','斜體','底線','連結','文字色彩','醒目提示','清除格式'])
 await M.act(async()=>bar().querySelector('button[aria-label="斜體 (Ctrl+I)"]').click())
 assert.match(e.getHTML(),/<em>Hello<\/em>/)
 // Ctrl+K opens the link form inside the floating bar, not the docked one.
 await M.act(async()=>{e.commands.keyboardShortcut('Mod-k')})
 assert.ok(bar().querySelector('.etb-form')); assert.equal(v.host.querySelector('.etb-form'),null)
 await M.act(async()=>bar().querySelector('.etb-form button[type=button]').click())
 // Collapsed selection or blur to elsewhere hides it; blur into the bar keeps it.
 await blur(e,bar().querySelector('button'))
 assert.ok(bar())
 await blur(e)
 assert.equal(bar(),null)
 await focus(e)
 await M.act(async()=>{e.commands.setTextSelection(3)})
 assert.equal(bar(),null)
 await v.done(); e.destroy()
})

test('floating toolbars can be switched off: picture tools dock back, handles stay',async()=>{
 const e=make(`<p>a</p><img src="data:image/png;base64,iVBORw0KGgo=">`)
 const st=memory(); st.setItem(M.Layout.LAYOUT_KEY,JSON.stringify({floating:false}))
 const v=await render(e,{storage:st})
 let p;e.state.doc.descendants((n,q)=>{if(n.type.name==='image')p=q})
 await M.act(async()=>{e.commands.setNodeSelection(p)})
 assert.equal(document.querySelector('.etb-float-image'),null)
 assert.ok(v.host.querySelector('.etb-ctx[aria-label="圖片"] button[aria-label="編輯圖片"]'))
 assert.equal(document.querySelectorAll('.etb-resize .etb-handle').length,8)
 e.commands.setTextSelection({from:1,to:2}); await focus(e)
 assert.equal(document.querySelector('.etb-float-text'),null)
 await v.done(); e.destroy()
})

test('eight handles resize the picture by drag and keyboard and commit one undoable step',async()=>{
 const e=make(`<p>a</p><img src="data:image/png;base64,iVBORw0KGgo=" style="width:600px;border:0">`)
 const v=await render(e)
 let p;e.state.doc.descendants((n,q)=>{if(n.type.name==='image')p=q})
 await M.act(async()=>{e.commands.setNodeSelection(p)})
 // ProseMirror recreates <img> on attribute changes, so stub the prototype for this test.
 const proto=dom.window.HTMLImageElement.prototype, own=Object.getOwnPropertyDescriptor(proto,'getBoundingClientRect')
 proto.getBoundingClientRect=()=>({top:10,left:10,right:210,bottom:110,width:200,height:100})
 const img=()=>e.view.dom.querySelector('img')
 const handles=[...document.querySelectorAll('.etb-resize .etb-handle')]
 assert.deepEqual(handles.map(h=>h.dataset.handle),M.Resize.HANDLES)
 assert.ok(handles.every(h=>h.getAttribute('aria-label').startsWith('調整圖片大小 · ')))
 const fire=(el,type,x,y,extra={})=>el.dispatchEvent(new dom.window.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,...extra}))
 const se=()=>document.querySelector('.etb-handle[data-handle=se]')
 await M.act(async()=>fire(se(),'pointerdown',210,110))
 await M.act(async()=>fire(se(),'pointermove',310,112))
 assert.equal(img().style.width,'300px'); assert.ok(document.querySelector('.etb-size-badge').textContent.includes('300'))
 await M.act(async()=>fire(se(),'pointerup',310,112))
 let html=e.getHTML()
 assert.match(html,/width="300"/); assert.doesNotMatch(html,/height="/)
 assert.doesNotMatch(html,/width:\s*600px/); assert.equal(img().style.width,'')
 assert.equal(M.selectedImage(e)?.pos,p,'picture stays selected')
 // Free stretch from the right edge stores both dimensions.
 const east=()=>document.querySelector('.etb-handle[data-handle=e]')
 await M.act(async()=>fire(east(),"pointerdown",210,60))
 await M.act(async()=>fire(east(),'pointermove',250,60))
 await M.act(async()=>fire(east(),"pointerup",250,60))
 assert.match(e.getHTML(),/width="240"/); assert.match(e.getHTML(),/height="100"/)
 // A click without movement changes nothing.
 html=e.getHTML()
 await M.act(async()=>{fire(se(),'pointerdown',5,5);fire(se(),'pointerup',5,5)})
 assert.equal(e.getHTML(),html)
 // Keyboard: Shift+ArrowLeft on the right edge narrows by 1px.
 await M.act(async()=>east().dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowLeft',shiftKey:true,bubbles:true})))
 assert.match(e.getHTML(),/width="199"/)
 await M.act(async()=>e.commands.undo()); assert.match(e.getHTML(),/width="240"/)
 // At 110%, viewport deltas and image bounds convert back to document pixels.
 await M.act(async()=>v.host.querySelector('[aria-label="放大編輯器"]').click())
 proto.getBoundingClientRect=()=>({top:10,left:10,right:230,bottom:120,width:220,height:110})
 await M.act(async()=>fire(se(),'pointerdown',230,120))
 await M.act(async()=>fire(se(),'pointermove',340,120))
 await M.act(async()=>fire(se(),'pointerup',340,120))
 assert.match(e.getHTML(),/width="300"/)
 // Read-only editors show no handles.
 await M.act(async()=>{e.setEditable(false)})
 assert.equal(document.querySelector('.etb-resize'),null)
 if(own)Object.defineProperty(proto,'getBoundingClientRect',own);else delete proto.getBoundingClientRect
 await v.done(); e.destroy()
})

test('cleanOfficePaste output parses into the editor as lists, tables and marks',async()=>{
 const html=`<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>
<p class=MsoListParagraphCxSpFirst style='mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>1.<span>&nbsp;</span></span><![endif]>一<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>2.<span>&nbsp;</span></span><![endif]><span style='font-weight:bold'>二</span><o:p></o:p></p>
<table class=MsoTableGrid border=1><tr><td width=100 style='border:solid windowtext 1.0pt'><p class=MsoNormal align=center style='text-align:center'>A<o:p></o:p></p></td><td><p class=MsoNormal>B</p></td></tr></table></body></html>`
 const e=make('<p></p>')
 e.commands.setContent(M.cleanOfficePaste(html))
 const out=e.getHTML()
 assert.match(out,/<ol><li><p>一<\/p><\/li><li><p><strong>二<\/strong><\/p><\/li><\/ol>/)
 assert.match(out,/<table[\s\S]*<p style="text-align: center;?">A<\/p>[\s\S]*B/)
 assert.doesNotMatch(out,/Mso|mso-|o:p/)
 e.destroy()
})

const menu = () => document.querySelector('.olw-editor-context')
const contextual = async target => {
 const event = new window.MouseEvent('contextmenu', {
  bubbles:true,cancelable:true,clientX:50,clientY:50,
 })
 await M.act(async () => target.dispatchEvent(event))
 return !event.defaultPrevented
}
const menuAction = text => [...menu().querySelectorAll('[role=menuitem]')].find(el => el.textContent === text)

test('context menu preserves a selected range and an IME composition bypasses it', async () => {
 const e=make()
 const r=await render(e,{t:en})
 const p=e.view.dom.querySelector('p')
 e.view.posAtCoords=()=>({pos:3})
 try {
  await M.act(async()=>e.commands.setTextSelection({from:1,to:6}))
  const before=e.state.selection
  assert.equal(await contextual(p),false)
  assert.equal(document.activeElement,menuAction('Bold'))
  assert.ok(e.state.selection.eq(before))
  await M.act(async()=>menuAction('Bold').click())
  assert.match(e.getHTML(),/<strong>Hello<\/strong>/)
  await M.act(async()=>e.commands.undo())
  assert.equal(e.getHTML(),'<p>Hello world</p>')
  e.view.input.composing=true
  assert.equal(await contextual(p),true)
  assert.equal(menu(),null)
  e.view.input.composing=false
 } finally {
  await r.done()
  e.destroy()
 }
})

test('context actions target the clicked link, image and table away from the caret', async () => {
 const e=make('<p>Intro</p><p><a href="https://example.test">Example</a></p><img src="fixture.png"><table><tr><td><p>A</p></td></tr></table>')
 const pictures=[]
 const r=await render(e,{t:en,editImage:image=>pictures.push(image)})
 const dom=e.view.dom
 e.view.posAtCoords=()=>null
 try {
  await contextual(dom.querySelector('a'))
  const calls=[]
  window.__TAURI_INTERNALS__={invoke:async(...args)=>calls.push(args)}
  const before=e.state.selection
  try {
   await M.act(async()=>menuAction('Open hyperlink').click())
   assert.deepEqual(calls[0].slice(0,2),['open_hyperlink',{link:'https://example.test/'}])
   assert.ok(before.eq(e.state.selection))
  } finally { delete window.__TAURI_INTERNALS__ }
  await contextual(dom.querySelector('a'))
  await M.act(async()=>menuAction('Edit link').click())
  const form=r.host.querySelector('.etb-form') || document.querySelector('.etb-form')
  assert.equal(form.querySelector('input').value,'https://example.test')
  await M.act(async()=>form.querySelector('button[type=button]:not(:first-child)').click())
  await contextual(dom.querySelector('img'))
  await M.act(async()=>menuAction('Edit picture').click())
  assert.equal(pictures[0].src,'fixture.png')
  assert.equal(e.state.doc.nodeAt(pictures[0].pos).type.name,'image')
  await contextual(dom.querySelector('td p'))
  await M.act(async()=>menuAction('Insert row below').click())
  assert.equal(dom.querySelectorAll('tr').length,2)
  await M.act(async()=>e.commands.undo())
  assert.equal(dom.querySelectorAll('tr').length,1)
 } finally {
  await r.done()
  e.destroy()
 }
})

test('editor zoom changes only the visual wrapper and leaves history intact',async()=>{
 const e=make()
 const wrapper=e.view.dom.parentElement
 const r=await render(e,{t:en})
 try {
  const before=e.state
  const zoomIn=r.host.querySelector('[aria-label="Zoom editor in"]')
  await M.act(async()=>zoomIn.click())
  assert.equal(wrapper.style.getPropertyValue('--olw-editor-zoom'),'1.1')
  assert.equal(e.state,before)
  assert.equal(e.can().undo(),false)
  await M.act(async()=>r.host.querySelector('[aria-label^="Reset editor zoom"]').click())
  assert.equal(wrapper.style.getPropertyValue('--olw-editor-zoom'),'1')
 } finally {
  await r.done()
  assert.equal(wrapper.style.getPropertyValue('--olw-editor-zoom'),'')
  e.destroy()
 }
})

test('keyboard context menu supports roving focus and Escape without a selection transaction',async()=>{
 const e=make()
 document.body.append(e.view.dom.parentElement)
 const wrapper=e.view.dom.parentElement
 const r=await render(e,{t:en})
 e.view.coordsAtPos=()=>({left:12,bottom:24})
 const key=(target,key,extra={})=>M.act(async()=>target.dispatchEvent(
  new window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}),
 ))
 try {
  const before=e.state.selection
  await key(e.view.dom,'F10',{shiftKey:true})
  assert.equal(document.activeElement,menuAction('Bold'))
  await key(document.activeElement,'ArrowDown')
  assert.equal(document.activeElement,menuAction('Italic'))
  await key(document.activeElement,'Escape')
  assert.equal(menu(),null)
  assert.equal(document.activeElement,e.view.dom)
  assert.ok(e.state.selection.eq(before))
 } finally {
  await r.done()
  e.destroy()
  wrapper.remove()
 }
})
