import assert from 'node:assert/strict'
import test from 'node:test'
import {sanitizeBlock,blockPreview,blockDocument,scrubCss,tagBalance,blockWarnings,warningText,MAX_BLOCK_CHARS} from '../html-block-preview.js'

const PNG='data:image/png;base64,iVBORw0KGgo='
const body=doc=>doc.slice(doc.indexOf('<body>')+6,doc.lastIndexOf('</body>'))

test('nested tables survive with layout attributes; active content is removed',()=>{
 const src=`<table border="1" cellpadding="4" style="width:100%"><tr><td colspan="2" onclick="x()">A
  <table class="inner"><tbody><tr><th scope="col">B</th></tr><tr><td><a href="javascript:alert(1)" onmouseover="y()">link</a></td></tr></tbody></table>
 </td></tr></table><script>alert(1)</script>`
 const r=sanitizeBlock(src)
 assert.ok(r.visual)
 assert.match(r.html,/<table border="1" cellpadding="4" style="width:100%">/)
 assert.match(r.html,/<td colspan="2">A/)
 assert.match(r.html,/<table class="inner"><tbody><tr><th scope="col">B<\/th>/)
 assert.equal((r.html.match(/<table/g)||[]).length,2)
 assert.doesNotMatch(r.html,/script|onclick|onmouseover|href|javascript/i)
 assert.match(r.html,/<a>link<\/a>/)
 assert.deepEqual(r.removed,['script'])
})

test('no network: remote images, frames and media become placeholders, data images stay',()=>{
 const r=sanitizeBlock(`<p>x</p><img src="https://cdn.test/a.png" alt="Cat" width="120" height="80" srcset="https://cdn.test/b.png 2x">
  <img src="${PNG}" alt="ok" onerror="z()"><iframe src="https://youtube.test/embed/1" width="560" height="315" title="Video"></iframe>
  <video src="https://v.test/a.mp4" poster="https://v.test/p.jpg"></video><object data="https://x.test/a.swf"></object>
  <svg><image href="https://x.test/a.png"/></svg><link rel="stylesheet" href="https://x.test/a.css"><img src="data:image/svg+xml,<svg onload=alert(1)>">`)
 assert.doesNotMatch(r.html,/https?:|\/\/|srcset|poster|onerror|svg\+xml|<iframe|<video|<object|<svg|<link/i)
 assert.match(r.html,/<span class="olw-ph" data-kind="image" style="width:120px;height:80px;">Cat<\/span>/)
 assert.match(r.html,/data-kind="iframe" style="width:560px;height:315px;">Video</)
 assert.match(r.html,new RegExp(`<img src="${PNG.replace(/[+/]/g,'\\$&')}" alt="ok">`))
 for(const k of ['remote-image','iframe','video','object','svg','link'])assert.ok(r.removed.includes(k),k)
})

test('css is scrubbed in style attributes and style elements',()=>{
 assert.equal(scrubCss('a{background:url( "https://x/y.png" ) red}@import "z.css";b{width:expression(alert(1))}'),'a{background:none red}b{width:(alert(1))}')
 assert.doesNotMatch(scrubCss('x{behavior:url(a.htc);-moz-binding:url(b)}</style><script>'),/htc|binding|<|url/)
 assert.equal(scrubCss('a{b:image-set("a.png" 1x)} c{d:u\\rl(x)}'),'a{b:none} c{d:none}')
 assert.match(scrubCss('div{position: fixed}'),/position:absolute/)
 const r=sanitizeBlock('<style>@import url(//x.test/a.css);td{background:url(https://x.test/b.png)}</style><div style="background-image:url(//x.test/c.png);color:red">t</div>')
 assert.doesNotMatch(r.html,/x\.test|@import/)
 assert.match(r.html,/<style>td\{background:none\}<\/style>/)
 assert.match(r.html,/<div style="background-image:none;color:red">t<\/div>/)
})

test('escaping: text and attributes cannot break out',()=>{
 const r=sanitizeBlock('<p title="a&quot;><script>x</script>">&lt;b&gt; &amp; <code>&lt;/body&gt;</code></p>')
 assert.equal(r.html,'<p title="a&quot;&gt;&lt;script&gt;x&lt;/script&gt;">&lt;b&gt; &amp; <code>&lt;/body&gt;</code></p>')
})

test('blockPreview returns null when nothing visual is left',()=>{
 for(const src of ['','   \n',null,undefined,'<script>x()</script>','<!-- c -->','<iframe src="https://y.test"></iframe>',
  '<img src="https://x.test/a.png">','<div><span> </span></div>','<style>p{color:red}</style>','<form><input value="a"></form>'])
  assert.equal(blockPreview(src),null,String(src))
 assert.equal(blockPreview('<p>x</p>'.padEnd(MAX_BLOCK_CHARS+1,' ')),null)
 assert.equal(blockPreview('<div>'.repeat(400)+'deep'+'</div>'.repeat(400)),null)
 assert.ok(blockPreview('<hr>'))
 assert.ok(blockPreview('<table><tr><td></td></tr></table>'))
 assert.ok(blockPreview(`<img src="${PNG}">`))
 assert.ok(blockPreview('<iframe src="https://y.test"></iframe><p>caption</p>'))
})

test('blockPreview document carries a no-network CSP and only the sanitized body',()=>{
 const doc=blockPreview('<div class="wp-block"><p onclick="x()">Hi <b>there</b></p></div>',{lang:'en'})
 assert.match(doc,/^<!doctype html><html lang="en">/)
 assert.match(doc,/Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';[^"]*form-action 'none'; base-uri 'none'"/)
 assert.match(doc,/name="referrer" content="no-referrer"/)
 assert.equal(body(doc),'<div class="wp-block"><p>Hi <b>there</b></p></div>')
 assert.doesNotMatch(doc,/<script|https?:/i)
 assert.match(blockDocument('<p>x</p>'),/lang="zh-Hant"/)
})

test('unknown wrappers are unwrapped, shortcode text kept, forms inert',()=>{
 const r=sanitizeBlock('<my-widget data-x="1"><p>[gallery ids="1,2"]</p></my-widget><form action="https://x.test"><label>Name <input name="n"></label><button>Go</button></form>')
 assert.equal(r.html,'<p>[gallery ids="1,2"]</p>Name ')
 assert.ok(r.removed.includes('form')&&r.removed.includes('input')&&r.removed.includes('button'))
})

test('tagBalance reports unclosed and stray tags with lines, ignores optional ends and raw text',()=>{
 assert.deepEqual(tagBalance('<table><tr><td>a<td>b</table><ul><li>x<li>y</ul><p>p<br/><img src=x>'),[])
 assert.deepEqual(tagBalance('<div>\n<table><tr><td>\n<div>x</td></tr></table>\n</span>'),[
  {kind:'unclosed',tag:'div',line:1},{kind:'unclosed',tag:'div',line:3},{kind:'stray',tag:'span',line:4}])
 assert.deepEqual(tagBalance('<script>if(a<b)document.write("</div>")</script><style>a>b{}</style><!-- <div> -->'),[])
 assert.deepEqual(tagBalance('<script>x'),[{kind:'unclosed',tag:'script',line:1}])
 assert.deepEqual(tagBalance('<p title="a>b">x</p></div>'),[{kind:'stray',tag:'div',line:1}])
})

test('blockWarnings classifies findings and warningText is bilingual',()=>{
 assert.deepEqual(blockWarnings(' '),[{code:'empty',level:'error'}])
 const codes=blockWarnings('<div onclick="a()"><script src="https://x.test/a.js"></script><a href="javascript:x">j</a><iframe src="//y.test"></iframe><form></form>').map(w=>w.code)
 assert.deepEqual(codes,['unclosed','script','handler','js-url','frame','form','remote'])
 assert.deepEqual(blockWarnings('<table><tr><td><table><tr><td>x</td></tr></table></td></tr></table>'),[])
 const zh=(z)=>z,en=(_,e)=>e
 for(const w of [...blockWarnings('<b>'),...blockWarnings('</i>'),{code:'empty'},{code:'large'},{code:'script'},{code:'handler'},{code:'js-url'},{code:'frame'},{code:'form'},{code:'remote'}]){
  assert.ok(warningText(w,zh)&&warningText(w,en)&&warningText(w,zh)!==warningText(w,en),w.code)
 }
 assert.equal(warningText({code:'unclosed',tag:'div',line:3},en),'<div> is not closed (line 3).')
})
