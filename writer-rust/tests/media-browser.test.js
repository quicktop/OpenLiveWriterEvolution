import test from 'node:test'
import assert from 'node:assert/strict'
import {mediaHtml,cropRect} from '../media-browser.js'
import {compare} from '../article-center.js'

test('inserts safe remote image markup for click and drag',()=>{
 assert.equal(mediaHtml({url:'https://example.org/img.png?a=1&b=2',alt:'" <b> &'}),'<img src="https://example.org/img.png?a=1&amp;b=2" alt="&quot; &lt;b&gt; &amp;">')
 for(const url of ['javascript:alert(1)','http://example.org','https://user:pass@example.org','https://example.org/#x']){
  assert.equal(mediaHtml({url}),'')
 }
})

test('featured crop fits the source and moves to the image edges',()=>{
 assert.deepEqual(cropRect(1200,800,1,1,50,50),{x:200,y:0,w:800,h:800})
 assert.deepEqual(cropRect(1200,800,1,2,100,100),{x:800,y:400,w:400,h:400})
 assert.deepEqual(cropRect(1,1,16/9,3,100,100),{x:0,y:0,w:1,h:1})
})

test('article comparison reports an entire paragraph with inline markup as one block',()=>{
 const html='<div><p>A <em>before</em>\nsecond line</p><p>Keep</p></div>'
 const result=compare({title:'T',html},{title:'T',html:html.replace('before','after')})
 assert.deepEqual(result.diff.ops.filter(o=>o.op!=='='),[
  {op:'-',text:'<p>A <em>before</em>\nsecond line</p>'},
  {op:'+',text:'<p>A <em>after</em>\nsecond line</p>'}
 ])
})
