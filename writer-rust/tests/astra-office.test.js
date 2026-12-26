import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import createDOMPurify from 'dompurify'
import {cleanOfficePaste,preparePaste} from '../office-paste.js'

const {window}=new JSDOM()
globalThis.DOMParser=window.DOMParser
test.after(()=>{delete globalThis.DOMParser;window.close()})
const purifier=createDOMPurify(window)
function paste(html){
 const result=preparePaste({html},'clean',(source,config)=>purifier.sanitize(source,config))
 assert.equal(result.type,'html')
 return new DOMParser().parseFromString(result.html,'text/html').body
}

test('Word outline numbers start each nested list at its last decimal component',()=>{
 const item=(level,marker,text)=>`<p class=MsoListParagraph style="mso-list:l0 level${level} lfo1"><![if !supportLists]><span style="mso-list:Ignore">${marker}<span>&nbsp; </span></span><![endif]>${text}</p>`
 const body=paste(item(1,'3.','章')+item(2,'3.4.','節')+item(3,'3.4.2','項')+
  item(2,'3.5.','下一節')+item(1,'4.','下一章'))
 assert.deepEqual([...body.querySelectorAll('ol')].map(list=>list.start),[3,4,2])
 assert.equal(body.querySelector('ol > li > ol > li > ol > li')?.textContent,'項')
 assert.deepEqual([...body.querySelectorAll('p')].map(p=>p.textContent),['章','節','項','下一節','下一章'])
})

test('Word titles and list paragraphs keep alignment and emphasis after conversion',()=>{
 const body=paste(`<p class=MsoTitle style="text-align:center;font-style:italic;font-size:24pt">標題</p>
 <p class=MsoListParagraph style="mso-list:l0 level1 lfo1;font-weight:700;text-align:right;margin:2cm"><span style="mso-list:Ignore">1. </span>重點</p>`)
 assert.equal(body.querySelector('h1')?.style.textAlign,'center')
 assert.equal(body.querySelector('h1 em')?.textContent,'標題')
 assert.equal(body.querySelector('li p')?.style.textAlign,'right')
 assert.equal(body.querySelector('li strong')?.textContent,'重點')
 assert.doesNotMatch(body.innerHTML,/font-size|margin|mso-|class=/i)
})

test('Word keeps Traditional Chinese punctuation, explicit spaces and footnote text without bookmarks',()=>{
 const body=paste(`<p class=MsoNormal>「繁體，\r\n  中文！」　甲&nbsp;乙 English\r\nwords<a name="_ftnref1" href="#_ftn1"><span style="vertical-align:super">[1]</span></a></p>
 <div style="mso-element:footnote"><p class=MsoFootnoteText><a href="#_ftnref1">[1]</a> <a href="https://example.invalid/a?x=1&amp;y=2" title="來源" onclick="bad()"><span style="font-style:italic;color:#123456">參考</span></a>、<a href="file:///x">附件</a></p></div>`)
 assert.equal(body.querySelector('p').textContent,'「繁體，中文！」　甲\u00a0乙 English words[1]')
 assert.equal(body.querySelector('sup')?.textContent,'[1]')
 assert.equal(body.querySelectorAll('p')[1].textContent,'[1] 參考、附件')
 assert.equal(body.querySelectorAll('a').length,1)
 assert.equal(body.querySelector('a[title="來源"]')?.getAttribute('href'),'https://example.invalid/a?x=1&y=2')
 assert.equal(body.querySelector('a span em')?.textContent,'參考')
 assert.doesNotMatch(body.innerHTML,/_ftn|file:|onclick/i)
})

test('Word preformatted text keeps blank lines and indentation',()=>{
 const body=paste('<pre class="MsoPlainText">甲\r\n\r\n  乙\r\n\t丙</pre>')
 assert.equal(body.querySelector('pre')?.textContent,'甲\n\n  乙\n\t丙')
})

test('web fragments retain nested lists, spaces and local note links through sanitization',()=>{
 const html='<ol start="5"><li>甲&nbsp;乙<ol><li><a href="#note"><sup>1</sup></a></li></ol></li></ol><p id="note"><em>註：</em>「原文」<br><a href="javascript:bad()">文字</a></p><script>bad()</script>'
 assert.equal(cleanOfficePaste(html),html)
 const body=paste(html)
 assert.equal(body.querySelector('ol').start,5)
 assert.equal(body.querySelector('ol ol a[href="#note"] sup')?.textContent,'1')
 assert.equal(body.querySelector('#note em')?.textContent,'註：')
 assert.equal(body.textContent,'甲\u00a0乙1註：「原文」文字')
 assert.doesNotMatch(body.innerHTML,/javascript:|script/i)
})
