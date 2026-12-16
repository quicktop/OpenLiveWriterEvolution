import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import createDOMPurify from 'dompurify'
import {codeHtml,customTagHtml} from '../insert-tools.js'
import {pasteSource,preparePaste} from '../office-paste.js'

const {window}=new JSDOM()
globalThis.DOMParser=window.DOMParser
const purifier=createDOMPurify(window)
const sanitize=(html,config)=>purifier.sanitize(html,config)
const fragment=html=>new window.DOMParser().parseFromString(html,'text/html').body

test('custom tag text is escaped and CSS allows local presentation values',()=>{
 const body=fragment(customTagHtml(' Call-Out ','<b>文字</b>',"color: rgba(0, 0, 1, .5); font-family: 'Arial'"))
 assert.equal(body.firstChild.localName,'call-out')
 assert.equal(body.textContent,'<b>文字</b>')
 assert.match(body.firstChild.getAttribute('style'),/color: rgba/)
 for(const style of ['background: url(https://example.invalid)','color: expression(x)','color: red; behavior: foo','color: red; onclick="x"']){
  assert.equal(customTagHtml('div','x',style),null)
 }
 assert.equal(customTagHtml('script','x'),null)
 assert.equal(customTagHtml('div onclick=alert(1)','x'),null)
})

test('highlighted code preserves the exact source without creating executable markup',()=>{
 const code='const x = "<script>";\n// 備註\nreturn 7'
 const body=fragment(codeHtml(code,'javascript'))
 assert.equal(body.textContent,code)
 assert.equal(body.querySelector('code').className,'language-javascript')
 assert.equal(body.querySelector('span').textContent,'const')
 assert.equal(body.querySelector('script'),null)
 assert.equal(fragment(codeHtml('<img onerror=bad()>','html')).textContent,'<img onerror=bad()>')
 assert.equal(fragment(codeHtml(code,'plain')).querySelector('span'),null)
})

test('paste formats distinguish Word, Excel, web and plain text',()=>{
 const attachment='attachments/'+'a'.repeat(64)+'.png'
 const html='<p class="MsoNormal" onclick="bad()">Hello<img src="'+attachment+'"><script>bad()</script></p>'
 assert.equal(pasteSource(html),'word')
 assert.equal(pasteSource('<table><tr><td class="xl65">1</td></tr></table>'),'excel')
 assert.equal(pasteSource('<p>Web</p>'),'web')
 assert.equal(pasteSource(''),'text')
 const cleaned=preparePaste({html,text:'Hello'},'clean',sanitize)
 assert.equal(cleaned.type,'html')
 assert.match(cleaned.html,new RegExp(attachment))
 assert.doesNotMatch(cleaned.html,/class=|script|onclick/)
 const formatted=preparePaste({html,text:'Hello'},'formatted',sanitize)
 assert.match(formatted.html,/class="MsoNormal"/)
 assert.doesNotMatch(formatted.html,/script|onclick/)
 assert.deepEqual(preparePaste({html,text:'<x>&'},'plain'),{type:'text',text:'<x>&'})
 assert.deepEqual(preparePaste({text:'Only text'},'clean'),{type:'text',text:'Only text'})
 assert.throws(()=>preparePaste({html},'formatted'),/sanitizer/)
})
