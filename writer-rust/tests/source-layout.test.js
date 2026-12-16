import test from 'node:test'
import assert from 'node:assert/strict'
import {EditorState} from '@codemirror/state'
import {history,undo,redo} from '@codemirror/commands'
import {sourceLayout,toRaw,toDisplay} from '../source-layout.js'

const article='<p><meta charset="UTF-8" />&#160; <img alt="封面" src="https://example.invalid/a.png" width="700" /></p>  <p>「老師，<strong>Ctrl+Shift+Esc</strong>」</p>  <hr /><!--more--><div style="padding: 16px"><p>文章目錄</p>  <ol>    <li><a href="#start">安裝</a></li></ol></div> <h2 id="start">軟體</h2><figure><img src="attachments/a.webp"><figcaption>圖說</figcaption></figure><table><tr><td>內容</td></tr></table>'
function editor(raw){
 const layout=sourceLayout(raw)
 const client={state:EditorState.create({doc:layout.doc,extensions:[layout.extensions,history()]}),raw}
 client.dispatch=tr=>{client.state=tr.state;client.raw=layout.update(tr)}
 client.edit=changes=>client.dispatch(client.state.update({changes}))
 return client
}
test('compressed post displays logical blocks, raw toggle and existing lines preserve layout',()=>{
 const c=editor(article)
 assert.ok(c.state.doc.lines>12)
 assert.match(c.state.doc.toString(),/\n<!--more-->\n<div[^>]*>\n  <p>文章目錄<\/p>\n  <ol>\n    <li>/)
 assert.equal(sourceLayout(article,false).doc,article)
 const normal='<div>\n  <p>一</p>\n  <p>二</p>\n</div>'
 assert.equal(sourceLayout(normal).doc,normal)
 assert.equal(sourceLayout('<p>A</p><p>B</p>').doc,'<p>A</p><p>B</p>')
})
test('packed lines in a mixed-newline post preserve original bytes and existing indentation',()=>{
 const raw='<p>前言</p>\r\n  '+article+'\n<p>結尾</p>'
 const c=editor(raw)
 const display=c.state.doc.toString()
 assert.ok(display.startsWith('<p>前言</p>\n  <p>'))
 assert.match(display,/\n    <li>/)
 assert.ok(display.endsWith('\n<p>結尾</p>'))
 const table=display.indexOf('<table>')
 assert.equal(toDisplay(c.state,normalizeOffset(raw,raw.indexOf('<table>'))),table)
 c.edit({from:display.indexOf('結尾'),insert:'新'})
 assert.equal(c.raw,raw.replace('結尾','新結尾'))
 undo(c);assert.equal(c.raw,raw)
})
const normalizeOffset=(raw,offset)=>raw.slice(0,offset).replace(/\r\n?/g,'\n').length

test('touching synthetic indentation during composition still undoes and redoes the whole phrase',()=>{
 const c=editor(article), from=c.state.doc.toString().indexOf('\n    <li>')
 c.dispatch(c.state.update({changes:{from,to:from+5,insert:'中'},userEvent:'input.type.compose.start'}))
 c.dispatch(c.state.update({changes:{from,to:from+1,insert:'中文'},userEvent:'input.type.compose'}))
 const committed=article.replace('    <li>','中文<li>')
 assert.equal(c.raw,committed)
 undo(c);assert.equal(c.raw,article)
 redo(c);assert.equal(c.raw,committed)
})
test('editing across blocks keeps unchanged bytes and maps caret both ways',()=>{
 const c=editor(article)
 const pos=word=>c.state.doc.toString().indexOf(word)
 for(const word of ['老師','目錄','軟體','圖說','內容']){
  assert.equal(toRaw(c.state,pos(word)),article.indexOf(word))
  assert.equal(toDisplay(c.state,article.indexOf(word)),pos(word))
 }
 c.edit(['目錄','圖說'].map(w=>({from:pos(w),to:pos(w)+2,insert:'新'+w})))
 assert.equal(c.raw,article.replace('目錄','新目錄').replace('圖說','新圖說'))
 c.edit({from:pos('內容'),insert:'原本的'})
 assert.equal(c.raw,article.replace('目錄','新目錄').replace('圖說','新圖說').replace('內容','原本的內容'))
})
test('direct indentation edit and history only affect that gap',()=>{
 const c=editor(article)
 const from=c.state.doc.toString().indexOf('\n    <li>')
 c.edit({from,to:from+5,insert:' '})
 assert.equal(c.raw,article.replace('    <li>',' <li>'))
 undo(c);assert.equal(c.raw,article)
 redo(c);assert.equal(c.raw,article.replace('    <li>',' <li>'))
})
test('raw text elements, inline whitespace and original CRLF survive edits',()=>{
 const fragment='<pre><p>   a</p><p>b</p></pre><script>"<div></div>"</script><i>A</i> <b>B</b>'
 const raw=article+fragment+'\r\n'
 const c=editor(raw)
 for(const part of ['<pre><p>   a</p><p>b</p></pre>','<script>"<div></div>"</script>','<i>A</i> <b>B</b>'])assert.ok(c.state.doc.toString().includes(part))
 c.edit({from:c.state.doc.toString().indexOf('圖說'),insert:'新'})
 assert.equal(c.raw,raw.replace('圖說','新圖說'))
})
