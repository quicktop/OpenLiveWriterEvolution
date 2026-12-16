// Article tools (#09): TOC, macros, snippets and table formatting, isolated in jsdom.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const dom=new JSDOM('<!doctype html><div id="root"></div>',{pretendToBeVisual:true,url:'http://localhost/'})
const g=globalThis
for(const k of ['window','document','navigator','HTMLElement','Node','Element','MutationObserver','getComputedStyle','DOMParser','Event','KeyboardEvent','MouseEvent','InputEvent','FocusEvent','ClipboardEvent','Range','Selection','requestAnimationFrame','cancelAnimationFrame','HTMLDialogElement','localStorage']){
 if(!(k in g)||k==='navigator')Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
}
g.IS_REACT_ACT_ENVIRONMENT=true
const channels=[], NativeChannel=g.MessageChannel
g.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
dom.window.document.elementFromPoint=()=>null
dom.window.Range.prototype.getClientRects=()=>[]
dom.window.Range.prototype.getBoundingClientRect=()=>({top:0,left:0,right:0,bottom:0,width:0,height:0})
dom.window.HTMLElement.prototype.getClientRects=function(){return [{}]}
dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')}
dom.window.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open')}

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'olw-article-tools-test-'))
await build({
 stdin:{contents:`export * from './article-tools.js'
export {visualExtensions} from './toolbar.js'
export {fidelityExtensions,prepare,serialize,starterKitOptions} from './fidelity.js'
export {ArticleTools} from './ArticleTools.jsx'
export {TableTools} from './TableTools.jsx'
export {Editor} from '@tiptap/core'
export {default as StarterKit} from '@tiptap/starter-kit'
export {default as Image} from '@tiptap/extension-image'
export {CellSelection} from '@tiptap/pm/tables'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'browser',outfile:join(out,'bundle.mjs'),jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'
})
const M=await import(pathToFileURL(join(out,'bundle.mjs')).href)
test.after(()=>{rmSync(out,{recursive:true,force:true});dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}})

const zh=z=>z, en=(_,e)=>e
const memory=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}}
const extensions=()=>[M.StarterKit.configure(M.starterKitOptions),M.Image.configure({allowBase64:true}),...M.visualExtensions,...M.tableExtensions,...M.fidelityExtensions(en)]
const make=(content='<p>x</p>',editable=true)=>new M.Editor({element:document.createElement('div'),extensions:extensions(),content,editable})

// ---- TOC -----------------------------------------------------------------------------------
const article=`<p>Intro <img src="images/photo one.png" alt="a"> and <img src='../up/b.jpg'></p>
<!--more-->
<h2>Getting  started</h2>
<p>Text with <a href="docs/page.html">relative link</a> &amp; entity.</p>
<h3 class="x">Install <em>it</em></h3>
<h2 id="keep-me">Kept id</h2>
<h3>中文 標題！</h3>
<h2>Getting started</h2>
<pre><code><h2>not a heading</h2></code></pre>
<h5>too deep</h5>`

test('slugify keeps CJK, strips punctuation and never returns empty',()=>{
 assert.equal(M.slugify('Hello, World!'),'hello-world')
 assert.equal(M.slugify('中文 標題！'),'中文-標題')
 assert.equal(M.slugify('  ¿¡ '),'section')
 assert.equal(M.slugify('Ｆｕｌｌ　width'),'full-width')
})

test('buildToc adds missing ids, nests levels and preserves every other byte',()=>{
 const r=M.buildToc(article,{title:'目錄'})
 assert.equal(r.count,5); assert.equal(r.added,4); assert.equal(r.replaced,false)
 const html=r.html
 assert.ok(html.startsWith('<nav class="olw-toc" aria-label="目錄"><p class="olw-toc-title">目錄</p><ul><li><a href="#getting-started">Getting started</a><ul><li><a href="#install-it">Install it</a></li></ul></li><li><a href="#keep-me">Kept id</a><ul><li><a href="#中文-標題">中文 標題！</a></li></ul></li><li><a href="#getting-started-2">Getting started</a></li></ul></nav>\n'))
 // Only id attributes and the TOC were added.
 const stripped=html.slice(html.indexOf('</nav>\n')+7).replace(/ id="(getting-started|getting-started-2|install-it|中文-標題)"/g,'')
 assert.equal(stripped,article)
 assert.match(html,/<img src="images\/photo one.png" alt="a">/)
 assert.match(html,/<img src='..\/up\/b.jpg'>/)
 assert.match(html,/<h3 id="install-it" class="x">/)
 assert.match(html,/<h2 id="keep-me">/)
 assert.doesNotMatch(html,/not-a-heading|too-deep/)
})

test('buildToc is idempotent, refreshes in place and can sit after <!--more-->',()=>{
 const first=M.buildToc(article,{position:'more',ordered:true,title:'Contents'}).html
 assert.match(first,/<!--more-->\n<nav class="olw-toc"[^>]*><p class="olw-toc-title">Contents<\/p><ol>/)
 const again=M.buildToc(first,{position:'more',ordered:true,title:'Contents'})
 assert.equal(again.html,first); assert.equal(again.replaced,true); assert.equal(again.added,0)
 const edited=first.replace('<h2 id="keep-me">Kept id</h2>','<h2 id="keep-me">Renamed</h2>')
 assert.match(M.buildToc(edited,{ordered:true,title:'Contents'}).html,/<a href="#keep-me">Renamed<\/a>/)
 assert.equal(M.removeToc(first),article.replace('<h2>Getting  started','<h2 id="getting-started">Getting  started').replace('<h3 class','<h3 id="install-it" class').replace('<h3>中文','<h3 id="中文-標題">中文').replace(/<h2>Getting started/,'<h2 id="getting-started-2">Getting started'))
})

test('buildToc respects existing ids, fills empty id="" and wraps for Gutenberg',()=>{
 const wp='<!-- wp:heading -->\n<h2 class="wp-block-heading" id="">Alpha</h2>\n<!-- /wp:heading -->\n\n<!-- wp:paragraph -->\n<p>x</p>\n<!-- /wp:paragraph -->'
 const r=M.buildToc(wp,{title:'TOC'})
 assert.ok(r.html.startsWith('<!-- wp:html -->\n<nav class="olw-toc"'))
 assert.match(r.html,/<\/nav>\n<!-- \/wp:html -->\n<!-- wp:heading -->/)
 assert.match(r.html,/<h2 class="wp-block-heading" id="alpha">Alpha<\/h2>/)
 const again=M.buildToc(r.html,{title:'TOC'})
 assert.equal(again.html,r.html)
 assert.equal(M.removeToc(r.html),wp.replace('id=""','id="alpha"'))
 assert.equal(M.buildToc('<p>no headings</p>').html,'<p>no headings</p>')
 assert.equal(M.buildToc(r.html.replace(/<h2[^>]*>Alpha<\/h2>/,'<p>gone</p>')).html.includes('olw-toc'),false)
})

test('heading text and ids are escaped in the TOC',()=>{
 const r=M.buildToc('<h2 id="a&quot;b">x &lt;script&gt; &amp; y</h2>')
 assert.match(r.html,/<a href="#a&quot;b">x &lt;script&gt; &amp; y<\/a>/)
 assert.doesNotMatch(r.html.slice(0,r.html.indexOf('</nav>')),/<script>/)
})

// ---- macros --------------------------------------------------------------------------------
test('expandMacros replaces tokens in visible text only and escapes values',()=>{
 const now=new Date(2026,11,5,9,7)
 const html=`<p title="{{date}}">Today {{ date }} at {{time}}, {{sig}} {{unknown}}</p><pre>{{date}}</pre><code>{{year}}</code><!-- {{date}} --><script>"{{date}}"</script><img src="img/{{year}}.png"><p>{{year}}</p>`
 const r=M.expandMacros(html,[{name:'sig',value:'<b>Me</b> & co'},{name:'bad name',value:'x'}],now)
 assert.equal(r.count,4)
 assert.equal(r.html,`<p title="{{date}}">Today 2026-12-05 at 09:07, &lt;b&gt;Me&lt;/b&gt; &amp; co {{unknown}}</p><pre>{{date}}</pre><code>{{year}}</code><!-- {{date}} --><script>"{{date}}"</script><img src="img/{{year}}.png"><p>2026</p>`)
 assert.equal(M.expandMacros('<p>$&amp; {{x}}</p>',[{name:'x',value:'$&'}]).html,'<p>$&amp; $&amp;</p>')
})

test('removeEmptyParagraphs drops blank paragraphs and their Gutenberg wrapper only',()=>{
 const html='<p>a</p>\n<p> </p>\n<p>&nbsp;<br></p>\n<p class="keep">b <img src="x.png"></p>\n<!-- wp:paragraph -->\n<p></p>\n<!-- /wp:paragraph -->\n<pre><p></p></pre><p><img src="rel/y.png"></p>'
 const r=M.removeEmptyParagraphs(html)
 assert.equal(r.count,3)
 assert.equal(r.html,'<p>a</p>\n<p class="keep">b <img src="x.png"></p>\n<pre><p></p></pre><p><img src="rel/y.png"></p>')
})

test('externalLinksNewTab only touches external links without a target',()=>{
 const html='<a href="https://other.example/x">o</a> <a href="https://www.mine.tw/a">m</a> <a href="/rel">r</a> <a href="http://x.y" target="_self">t</a> <a href="https://z.example" rel="nofollow">z</a>'
 const r=M.externalLinksNewTab(html,'mine.tw')
 assert.equal(r.count,2)
 assert.equal(r.html,'<a href="https://other.example/x" target="_blank" rel="noopener">o</a> <a href="https://www.mine.tw/a">m</a> <a href="/rel">r</a> <a href="http://x.y" target="_self">t</a> <a href="https://z.example" rel="nofollow" target="_blank">z</a>')
})

test('macro storage validates names and survives broken storage',()=>{
 const s=memory()
 assert.deepEqual(M.saveMacro({name:'date',value:'x'},s),{error:'name'})
 assert.deepEqual(M.saveMacro({name:'a b',value:'x'},s),{error:'name'})
 assert.deepEqual(M.saveMacro({name:'簽名',value:'— 作者'},s).list,[{name:'簽名',value:'— 作者'}])
 M.saveMacro({name:'簽名',value:'v2'},s)
 assert.deepEqual(M.loadMacros(s),[{name:'簽名',value:'v2'}])
 assert.deepEqual(M.deleteMacro('簽名',s),[])
 const broken={getItem:()=>'{not json',setItem:()=>{throw Error('quota')}}
 assert.deepEqual(M.loadMacros(broken),[])
 assert.deepEqual(M.saveMacro({name:'x',value:'y'},broken),{error:'storage'})
})

// ---- snippets ------------------------------------------------------------------------------
const snip={name:'Promo',html:'<figure class="promo"><img src="../assets/banner.webp" alt=""><figcaption>$1 Buy</figcaption></figure>'}
test('insertSnippet keeps snippet HTML and relative paths verbatim at every position',()=>{
 const html='<p>Lead</p>\n<!--more-->\n<p>Body <img src="pics/a.png"></p>\n'
 assert.equal(M.insertSnippet(html,snip,'top').html,snip.html+'\n'+html)
 assert.equal(M.insertSnippet(html,snip,'bottom').html,'<p>Lead</p>\n<!--more-->\n<p>Body <img src="pics/a.png"></p>\n'+snip.html+'\n')
 assert.equal(M.insertSnippet(html,snip,'more').html,'<p>Lead</p>\n<!--more-->\n'+snip.html+'\n<p>Body <img src="pics/a.png"></p>\n')
 assert.equal(M.insertSnippet('',snip,'bottom').html,snip.html)
 assert.equal(M.insertSnippet(html,{name:'x',html:'  '},'top').count,0)
})

test('insertSnippet replaces placeholders, unwrapping a paragraph that holds only the token',()=>{
 const html='<p>{{snippet:Promo}}</p>\n<p>See {{snippet:Promo}} and {{snippet:Other}}</p><code>{{snippet:Promo}}</code>'
 const r=M.insertSnippet(html,snip,'placeholder')
 assert.equal(r.count,2)
 assert.equal(r.html,snip.html+'\n<p>See '+snip.html+' and {{snippet:Other}}</p><code>{{snippet:Promo}}</code>')
 const wp='<!-- wp:paragraph -->\n<p>{{snippet:Promo}}</p>\n<!-- /wp:paragraph -->'
 assert.equal(M.insertSnippet(wp,snip,'placeholder').html,'<!-- wp:html -->\n'+snip.html+'\n<!-- /wp:html -->')
 assert.equal(M.insertSnippet(wp,snip,'bottom').html,wp+'\n<!-- wp:html -->\n'+snip.html+'\n<!-- /wp:html -->')
})

test('snippet storage validates and upserts by name',()=>{
 const s=memory()
 assert.deepEqual(M.saveSnippet({name:'',html:'<p>x</p>'},s),{error:'name'})
 assert.deepEqual(M.saveSnippet({name:'a{b}',html:'<p>x</p>'},s),{error:'name'})
 assert.deepEqual(M.saveSnippet({name:'a',html:' '},s),{error:'html'})
 const a=M.saveSnippet({name:'B',html:'<p>1</p>'},s), b=M.saveSnippet({name:'A',html:'<p>2</p>'},s)
 assert.deepEqual(b.list.map(x=>x.name),['A','B'])
 M.saveSnippet({id:a.id,name:'B',html:'<p>3</p>'},s)
 assert.equal(M.loadSnippets(s).find(x=>x.name==='B').html,'<p>3</p>')
 assert.deepEqual(M.deleteSnippet(a.id,s).map(x=>x.name),['A'])
})

// ---- style helpers -------------------------------------------------------------------------
test('style helpers keep unrelated declarations and refuse unsafe colors',()=>{
 assert.deepEqual(M.parseStyle('color: red; background: url("a;b.png"); font-family: "A;B"'),[['color','red'],['background','url("a;b.png")'],['font-family','"A;B"']])
 assert.equal(M.setStyle('color: red; border: 1px solid; border-top: 0',{'border*':null,'background-color':'#fff'}),'color: red; background-color: #fff')
 assert.equal(M.setStyle('color: red',{color:null}),null)
 assert.equal(M.safeColor('#ABCDEF'),'#abcdef')
 assert.equal(M.safeColor('red; background:url(x)'),null)
})

// ---- table formatting ----------------------------------------------------------------------
// Position inside the paragraph of cell (row, col) of the first table.
const cellPos=(e,row,col)=>{
 const rows=[]
 e.state.doc.descendants((n,p)=>{if(n.type.name!=='tableRow')return;const list=[];n.forEach((_,off)=>list.push(p+1+off));rows.push(list);return false})
 return rows[row][col]+2
}
// Node-level view of the first table (jsdom rewrites style text when serializing, browsers do not).
const grid=e=>{
 let t=null
 e.state.doc.descendants(n=>{if(!t&&n.type.name==='table')t=n;return !t})
 const rows=[];t.forEach(r=>{const row=[];r.forEach(c=>row.push({type:c.type.name,style:c.attrs.style,colwidth:c.attrs.colwidth,align:c.attrs.align,text:c.textContent}));rows.push(row)})
 return {style:t.attrs.style,rows,cells:rows.flat()}
}
const table3=()=>{const e=make('<p>x</p>');e.commands.insertTable({rows:3,cols:3,withHeaderRow:true});return e}

test('tableExtensions add no duplicate table nodes and register column resizing',()=>{
 const names=[...M.visualExtensions,...M.tableExtensions].map(x=>x.name)
 assert.equal(new Set(names).size,names.length)
 assert.equal(M.tableExtensions.some(x=>['table','tableRow','tableCell','tableHeader','tableKit'].includes(x.name)),false)
 const e=make()
 assert.ok(e.state.plugins.some(p=>p.key.startsWith('tableColumnResizing')))
 e.destroy()
 const ro=make('<p>x</p>',false)
 assert.equal(ro.state.plugins.some(p=>p.key.startsWith('tableColumnResizing')),false)
 ro.destroy()
})

test('cell background, header background and stripes write inline styles',()=>{
 const e=table3()
 e.commands.setTextSelection(cellPos(e,1,1))
 assert.equal(M.tableInfo(e).col,1)
 assert.ok(M.setCellBackground(e,'#FFEE00'))
 assert.equal(M.tableInfo(e).background,'#ffee00')
 assert.equal(grid(e).rows[1][1].style,'background-color: #ffee00')
 assert.equal(M.setCellBackground(e,'url(x)'),false)
 assert.ok(M.setHeaderBackground(e,'#eeeeee'))
 assert.deepEqual(grid(e).rows[0].map(c=>c.style),Array(3).fill('background-color: #eeeeee'))
 assert.ok(M.setStripes(e,'#f5f5f5'))
 // body rows 0 and 1: only the second body row is striped, the header keeps its fill
 let g=grid(e)
 assert.deepEqual(g.rows[1].map(c=>c.style),[null,null,null])
 assert.deepEqual(g.rows[2].map(c=>c.style),Array(3).fill('background-color: #f5f5f5'))
 assert.equal(g.rows[0][0].style,'background-color: #eeeeee')
 assert.ok(M.setStripes(e,null))
 g=grid(e)
 assert.ok([...g.rows[1],...g.rows[2]].every(c=>c.style===null))
 assert.match(e.getHTML(),/<th style="background-color: (#eeeeee|rgb\(238, 238, 238\));?"/)
 e.destroy()
})

test('border presets, padding, alignment and width round-trip through HTML',()=>{
 const e=table3()
 e.commands.setTextSelection(cellPos(e,1,0))
 assert.ok(M.setBorders(e,{preset:'all',width:2,color:'#333333'}))
 let g=grid(e)
 assert.equal(g.style,'border-collapse: collapse')
 assert.ok(g.cells.every(c=>c.style==='border: 2px solid #333333'))
 assert.equal(M.tableInfo(e).borderWidth,'2')
 assert.equal(M.tableInfo(e).borderColor,'#333333')
 assert.ok(M.setBorders(e,{preset:'horizontal',width:1,color:'#cccccc'}))
 assert.ok(grid(e).cells.every(c=>c.style==='border-bottom: 1px solid #cccccc'))
 assert.ok(M.setBorders(e,{preset:'outer',width:1,color:'#000000'}))
 g=grid(e)
 assert.equal(g.style,'border-collapse: collapse; border: 1px solid #000000')
 assert.ok(g.cells.every(c=>c.style===null))
 assert.equal(M.setBorders(e,{preset:'all',width:99,color:'#000'}),false)
 assert.equal(M.setBorders(e,{preset:'dotted'}),false)
 assert.ok(M.setPadding(e,8)); assert.ok(M.setVerticalAlign(e,'middle')); assert.ok(M.setTableWidth(e,'100%'))
 assert.equal(M.setVerticalAlign(e,'evil'),false); assert.equal(M.setTableWidth(e,'50px'),false)
 g=grid(e)
 assert.equal(g.style,'border-collapse: collapse; border: 1px solid #000000; width: 100%')
 assert.equal(g.rows[1][0].style,'padding: 8px; vertical-align: middle')
 assert.equal(g.rows[2][2].style,'padding: 8px')
 const info=M.tableInfo(e)
 assert.deepEqual([info.width,info.valign,info.padding],['100%','middle','8px'])
 // Reload from HTML: the same document comes back; px widths computed by Tiptap are not frozen into the style.
 const again=make(e.getHTML())
 // (jsdom rewrites colors to rgb() and reorders declarations when serializing, so compare after one reload.)
 const stable=make(again.getHTML())
 assert.deepEqual(stable.getJSON(),again.getJSON())
 assert.deepEqual(grid(again).cells.map(c=>c.style),grid(e).cells.map(c=>c.style))
 assert.deepEqual(M.parseStyle(grid(again).style).map(([p])=>p).sort(),['border','border-collapse','width'])
 stable.destroy()
 const px=make('<table style="min-width: 75px; width: 300px; color: red"><tbody><tr><td><p>a</p></td></tr></tbody></table>')
 assert.equal(grid(px).style,'color: red')
 px.destroy()
 assert.ok(M.setBorders(e,{preset:'none'}))
 assert.doesNotMatch(JSON.stringify(e.getJSON()),/border/)
 e.destroy();again.destroy()
})

test('user cell styles and text alignment are kept when restyling',()=>{
 const e=make('<table><tbody><tr><td style="color: red; text-align: center; font-weight: bold"><p>a</p></td><td><p>b</p></td></tr></tbody></table>')
 e.commands.setTextSelection(4)
 assert.ok(M.setCellBackground(e,'#00ff00'))
 const c=grid(e).rows[0][0]
 assert.equal(c.style,'color: red; font-weight: bold; background-color: #00ff00')
 assert.equal(c.align,'center')
 assert.match(e.getHTML(),/text-align: center/)
 e.destroy()
})

test('column widths: set, distribute, reset and move columns with their widths',()=>{
 const e=table3()
 e.commands.setTextSelection(cellPos(e,1,0))
 assert.ok(M.setColumnWidth(e,180))
 assert.equal(M.tableInfo(e).colwidth,180)
 assert.deepEqual(grid(e).rows.map(r=>r[0].colwidth),[[180],[180],[180]])
 assert.match(e.getHTML(),/<col style="width: 180px;?">/)
 assert.equal(M.setColumnWidth(e,5),false)
 // move right: the 180px column and its text travel together
 e.commands.insertContent('first')
 assert.ok(M.moveColumn(e,1))
 const row=grid(e).rows[1]
 assert.deepEqual(row.map(c=>[c.text,c.colwidth]),[['',null],['first',[180]],['',null]])
 assert.equal(M.tableInfo(e).col,1)
 assert.equal(M.moveColumn(e,5),false)
 assert.ok(M.distributeColumns(e,600))
 assert.ok(grid(e).cells.every(c=>c.colwidth?.[0]===200))
 assert.ok(M.setColumnWidth(e,0))
 assert.equal(M.tableInfo(e).colwidth,0)
 e.destroy()
})

test('column width drag: a border drag stores the new width on every cell of the column',()=>{
 const e=table3()
 document.body.append(e.view.dom.parentNode||e.view.dom)
 const key=e.state.plugins.find(p=>p.key.startsWith('tableColumnResizing')).spec.key
 e.commands.setTextSelection(cellPos(e,1,0))
 assert.ok(M.setColumnWidth(e,100))
 // Hovering a column border makes prosemirror-tables set an active handle (the cell before the border).
 const handle=cellPos(e,0,0)-2
 e.view.dispatch(e.state.tr.setMeta(key,{setHandle:handle}))
 assert.ok(e.view.dom.querySelector('.column-resize-handle'))
 const ev=(type,x)=>new dom.window.MouseEvent(type,{bubbles:true,clientX:x,buttons:1})
 e.view.dom.dispatchEvent(ev('mousedown',100))
 dom.window.dispatchEvent(ev('mousemove',160))
 dom.window.dispatchEvent(ev('mouseup',160))
 assert.deepEqual(grid(e).rows.map(r=>r[0].colwidth),[[160],[160],[160]])
 assert.match(e.getHTML(),/<col style="width: 160px;?">/)
 e.destroy()
})

test('table commands are inert outside tables and in read-only editors',()=>{
 const e=make('<p>plain</p>')
 assert.equal(M.tableInfo(e),null)
 for(const f of [()=>M.setCellBackground(e,'#fff'),()=>M.setBorders(e,{}),()=>M.moveColumn(e,1),()=>M.distributeColumns(e)])assert.equal(f(),false)
 e.destroy()
 const ro=make('<table><tbody><tr><td><p>a</p></td></tr></tbody></table>',false)
 ro.commands.setTextSelection(4)
 assert.equal(M.setCellBackground(ro,'#ffffff'),false)
 ro.destroy()
})

test('fidelity keeps existing user tables as source while tables built here stay editable',()=>{
 const user='<p>a <img src="img/rel.png"></p>\n<table border="1" style="width:500px"><tr><td bgcolor="#eee">1</td></tr></table>'
 const ext=extensions()
 const session=M.prepare(user,ext)
 const e=new M.Editor({element:document.createElement('div'),extensions:ext,content:session.content})
 assert.equal(M.serialize(session,e.state.doc),user)
 e.destroy()
 const built=table3()
 built.commands.setTextSelection(cellPos(built,1,0))
 M.setBorders(built,{preset:'all',width:1,color:'#cccccc'});M.setCellBackground(built,'#ffeeee')
 const html=built.getHTML()
 const s2=M.prepare(html,ext)
 assert.equal(s2.report.protected,0)
 built.destroy()
})

// ---- components ----------------------------------------------------------------------------
async function render(el){
 const host=document.createElement('div');document.body.append(host)
 const r=M.createRoot(host)
 await M.act(async()=>r.render(el))
 return {host,r,done:async()=>{await M.act(async()=>r.unmount());host.remove()}}
}
const click=async el=>M.act(async()=>el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true})))
const setValue=async(el,v)=>M.act(async()=>{
 const proto=el.tagName==='SELECT'?dom.window.HTMLSelectElement.prototype:el.tagName==='TEXTAREA'?dom.window.HTMLTextAreaElement.prototype:dom.window.HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v)
 el.dispatchEvent(new dom.window.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))
})
const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(text))

test('ArticleTools applies a TOC through apply(fullHtml) and is bilingual',async()=>{
 localStorage.clear()
 const applied=[]
 let closed=0
 const v=await render(M.React.createElement(M.ArticleTools,{t:en,html:article,apply:h=>applied.push(h),close:()=>closed++}))
 assert.match(v.host.textContent,/Table of contents/)
 assert.match(v.host.textContent,/5 headings/)
 await click(button(v.host,'Insert table of contents'))
 assert.equal(applied.length,1)
 assert.equal(applied[0],M.buildToc(article,{title:'Contents',min:2,max:4,ordered:false,position:'top'}).html)
 await click(button(v.host,'Close'));assert.equal(closed,1)
 await v.done()
 const z=await render(M.React.createElement(M.ArticleTools,{t:zh,html:'<p>x</p>',apply:()=>{},close:()=>{}}))
 assert.match(z.host.textContent,/目錄/)
 assert.ok(button(z.host,'插入目錄').disabled)
 await z.done()
})

test('ArticleTools saves a snippet and inserts it verbatim',async()=>{
 localStorage.clear()
 const applied=[]
 const v=await render(M.React.createElement(M.ArticleTools,{t:en,html:'<p>Body</p>',apply:h=>applied.push(h),close:()=>{}}))
 await click(button(v.host,'Snippets'))
 await setValue(v.host.querySelector('input[name="snippet-name"]'),'Promo')
 await setValue(v.host.querySelector('textarea[name="snippet-html"]'),snip.html)
 await click(button(v.host,'Save snippet'))
 assert.equal(M.loadSnippets()[0].html,snip.html)
 await click(button(v.host,'Insert'))
 assert.equal(applied.at(-1),'<p>Body</p>\n'+snip.html)
 await click(button(v.host,'Macros'))
 await setValue(v.host.querySelector('input[name="macro-name"]'),'sig')
 await setValue(v.host.querySelector('input[name="macro-value"]'),'Me')
 await click(button(v.host,'Save macro'))
 assert.deepEqual(M.loadMacros(),[{name:'sig',value:'Me'}])
 await v.done()
})

test('TableTools appears only in tables and drives the table commands',async()=>{
 const e=table3()
 const out=make('<p>plain</p>')
 const none=await render(M.React.createElement(M.TableTools,{t:en,editor:out}))
 assert.equal(none.host.querySelector('.tt-bar'),null)
 await none.done();out.destroy()
 e.commands.setTextSelection(cellPos(e,1,0))
 const v=await render(M.React.createElement(M.TableTools,{t:en,editor:e}))
 assert.ok(v.host.querySelector('[role="toolbar"]'))
 assert.match(v.host.textContent,/Drag a column border/)
 const panel=name=>v.host.querySelector('[name="'+name+'"]').closest('.tt-options')
 const activate=async(id,name)=>{
  const button=v.host.querySelector('[name="tt-'+id+'"]')
  await click(button)
  assert.equal(button.getAttribute('aria-pressed'),'true')
  assert.deepEqual([...v.host.querySelectorAll('.tt-options:not([hidden])')],[panel(name)])
 }
 assert.equal(panel('cell-background').hidden,false)
 await activate('table','stripes')
 await activate('borders','borders')
 await setValue(v.host.querySelector('select[name="borders"]'),'all')
 assert.ok(grid(e).cells.every(c=>c.style==='border: 1px solid #cccccc'))
 await activate('cells','cell-background')
 await setValue(v.host.querySelector('input[name="cell-background"]'),'#ffcc00')
 assert.match(grid(e).rows[1][0].style,/background-color: #ffcc00/)
 await activate('column','distribute')
 await click(v.host.querySelector('button[name="distribute"]'))
 assert.ok(grid(e).cells.every(c=>c.colwidth?.[0]>=25))
 await M.act(async()=>{e.commands.setTextSelection(1)})
 await v.done();e.destroy()
})
