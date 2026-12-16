// Source tools (#03) pure helpers: tokenizer, syntax checks, safe formatter, bounded regex
// worker, Markdown helpers. Real marked/turndown are exercised only when installed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {Worker} from 'node:worker_threads'
import {tokenize,checkHtml,formatHtml,regexJob,runBounded,buildRegex,htmlToMarkdown,markdownToHtml,conversionLoss,previewDocument,position} from '../source-tools.js'

const codes=html=>checkHtml(html).map(i=>i.code)

test('srctools tokenizer is lossless, including raw text and broken input',()=>{
 for(const s of ['<p class="a>b">x &lt; y</p>','<script>if(a<b)x("</p>")</script><p>z','a < b <3 <!-- c','<img src="x" alt=\'y\'/><br>','<p title="a>b','中文 <b>粗體</b>\r\n'])
  assert.equal(tokenize(s).map(t=>t.raw).join(''),s)
 const toks=tokenize('<script>if(a<b)"</p>"</script>')
 assert.deepEqual(toks.map(t=>t.type),['open','raw','close'])
 assert.equal(position('a\nbc\nd',4).line,2)
 assert.deepEqual(position('a\nbc\nd',4),{line:2,col:3})
})

test('srctools checkHtml reports errors with positions and ignores optional end tags',()=>{
 assert.deepEqual(checkHtml('<ul><li>a<li>b</ul><p>x<p>y<table><tr><td>1<td>2</table>'),[])
 const r=checkHtml('<div>\n <span>a</div>')
 assert.equal(r.length,1)
 assert.deepEqual([r[0].code,r[0].line,r[0].col,r[0].severity],['misnested',2,2,'error'])
 assert.deepEqual(codes('</em><p>x'),['stray-close'])
 assert.deepEqual(codes('<div>'),['unclosed'])
 assert.deepEqual(codes('<p id="a" class=x class=y></p><i id="a"></i>'),['duplicate-attr','duplicate-id'])
 assert.deepEqual(codes('<img src="a.png"><img alt="">'),['img-alt','img-src'])
 assert.deepEqual(codes('<a href="javascript:alert(1)" onclick="x()">x</a>').sort(),['event-handler','javascript-url'])
 assert.deepEqual(codes('<br></br><div/>'),['void-close','self-closing','unclosed'])
 assert.deepEqual(codes('<svg><path d="M0"/></svg>'),[])
 assert.deepEqual(codes('<a href=1><a href=2>x</a></a>'),['nested-link'])
 assert.deepEqual(codes('<p>x<!-- open'),['unterminated-comment'])
 assert.deepEqual(codes('<p class="x"'),['unterminated-tag'])
 assert.deepEqual(codes('<script>x'),['script','unclosed-raw'])
 const msg=checkHtml('<div>')[0].message
 assert.equal(msg.length,2);assert.match(msg[0],/沒有關閉/);assert.match(msg[1],/never closed/)
})

test('srctools formatHtml indents blocks, keeps inline runs and whitespace-sensitive content',()=>{
 const src='<!doctype html><div class="a"><p>Hello <b>w</b> <i>x</i></p><ul><li>x</li><li><p>y</p></li></ul>  <pre>  keep\n   me</pre><textarea>  t\n</textarea><div style="white-space:pre"><span>a</span>  <span>b</span></div></div>'
 const r=formatHtml(src)
 assert.ok(r.ok&&r.changed)
 assert.equal(r.html,`<!doctype html>
<div class="a">
  <p>Hello <b>w</b> <i>x</i></p>
  <ul>
    <li>x</li>
    <li>
      <p>y</p>
    </li>
  </ul>
  <pre>  keep
   me</pre>
  <textarea>  t
</textarea>
  <div style="white-space:pre"><span>a</span>  <span>b</span></div>
</div>`)
 assert.equal(r.html.replace(/\s+/g,''),src.replace(/\s+/g,''))
 const again=formatHtml(r.html)
 assert.equal(again.html,r.html);assert.equal(again.changed,false)
 assert.equal(formatHtml('<div><p>a</p></div>',{indent:'tab'}).html,'<div>\n\t<p>a</p>\n</div>')
 assert.equal(formatHtml('<div><p>a</p></div>',{indent:'4'}).html,'<div>\n    <p>a</p>\n</div>')
 // Inline-only content and text adjacent to tags is never touched.
 for(const s of ['<b>a</b> <i>b</i>','text only','<span>a</span><span>b</span>'])assert.equal(formatHtml(s).html,s)
 // Broken markup is still formatted without losing anything.
 const broken='<div><p>a</span></div></div><p>tail'
 assert.equal(formatHtml(broken).html.replace(/\s+/g,''),broken.replace(/\s+/g,''))
 assert.match(formatHtml('<pre><div>  x</div></pre>').html,/^<pre><div>  x<\/div><\/pre>$/)
})

test('srctools regexJob finds, replaces, escapes literals and reports bad patterns',()=>{
 const src='Alpha a1\nbeta B22\nalphabet 333'
 const f=regexJob({mode:'find',source:src,find:'alpha'})
 assert.equal(f.count,2);assert.deepEqual(f.matches.map(m=>m.line),[1,3])
 assert.equal(regexJob({mode:'find',source:src,find:'alpha',wholeWord:true}).count,1)
 assert.equal(regexJob({mode:'find',source:src,find:'alpha',caseSensitive:true}).count,1)
 assert.equal(regexJob({mode:'find',source:src,find:'^b',regex:true}).matches[0].line,2)
 assert.deepEqual(regexJob({mode:'replace',source:'a1 b22',find:'([a-z])(\\d+)',regex:true,replace:'$2$1$$'}),{count:2,result:'1a$ 22b$'})
 assert.deepEqual(regexJob({mode:'replace',source:'x.y x.y',find:'x.y',replace:'$&$1'}),{count:2,result:'$&$1 $&$1'})
 assert.deepEqual(regexJob({mode:'replace',source:'2024-05',find:'(?<y>\\d+)-(?<m>\\d+)',regex:true,replace:'$<m>/$<y>'}),{count:1,result:'05/2024'})
 assert.equal(regexJob({mode:'find',source:'abc',find:'x*',regex:true}).count,4) // empty matches terminate
 assert.equal(regexJob({mode:'find',source:'a'.repeat(500),find:'a',limit:10}).matches.length,10)
 assert.equal(regexJob({mode:'find',source:'a',find:'(',regex:true}).error,'pattern')
 assert.equal(regexJob({mode:'find',source:'a',find:''}).error,'pattern')
 assert.throws(()=>buildRegex({find:'['  ,regex:true}),SyntaxError)
})

// Adapts node:worker_threads to the Web Worker interface used by runBounded.
function nodeWorker(){
 const w=new Worker(`const {parentPort}=require('node:worker_threads');
  import(${JSON.stringify(new URL('../source-tools.js',import.meta.url).href)}).then(m=>parentPort.on('message',d=>parentPort.postMessage(m.regexJob(d))))`,{eval:true})
 const api={onmessage:null,onerror:null,postMessage:d=>w.postMessage(d),terminate:()=>w.terminate()}
 w.on('message',data=>api.onmessage?.({data}));w.on('error',e=>api.onerror?.(e))
 return api
}

test('srctools runBounded returns worker results and terminates runaway patterns',async()=>{
 const ok=await runBounded({mode:'replace',source:'a b',find:'b',replace:'c'},{createWorker:nodeWorker,timeout:5000})
 assert.deepEqual(ok,{count:1,result:'a c'})
 const t0=Date.now()
 await assert.rejects(runBounded({mode:'find',source:'a'.repeat(40)+'!',find:'^(a+)+$',regex:true},{createWorker:nodeWorker,timeout:300}),/timeout/)
 assert.ok(Date.now()-t0<3000)
 await assert.rejects(runBounded({},{createWorker:()=>{throw new Error('csp')}}),/worker-unavailable/)
 let terminated=0
 await assert.rejects(runBounded({},{timeout:20,createWorker:()=>({postMessage(){},terminate(){terminated++}})}),/timeout/)
 assert.equal(terminated,1)
})

test('srctools markdown helpers use injected libraries and report conversion loss',()=>{
 class FakeTurndown{constructor(o){this.o=o;this.kept=[]}keep(k){this.kept=k}turndown(h){return `# ${this.o.headingStyle}:${this.kept.includes('table')}:${h}`}}
 assert.equal(htmlToMarkdown('<h1>x</h1>',FakeTurndown),'# atx:true:<h1>x</h1>')
 assert.equal(markdownToHtml('# a',{parse:(s,o)=>`<h1>${s.slice(2)}</h1>${o.gfm}\n`}),'<h1>a</h1>true')
 assert.equal(markdownToHtml('x',s=>`<p>${s}</p>`),'<p>x</p>')
 assert.throws(()=>markdownToHtml('x',{parse:async()=>''}),/marked-async/)
 assert.throws(()=>markdownToHtml('x',{}),/marked-missing/)
 assert.deepEqual(conversionLoss('<p class="a" style="x">1</p><span>2</span><p>3</p>','<p>1</p><p>3</p>'),
  [{name:'@class',before:1,after:0},{name:'@style',before:1,after:0},{name:'span',before:1,after:0}])
 const doc=previewDocument('<img src="https://example.invalid/x.png">')
 assert.match(doc,/Content-Security-Policy" content="default-src 'none'; img-src data:/)
 assert.match(doc,/<body><img src="https:\/\/example\.invalid\/x\.png"><\/body>/)
})

test('srctools markdown round trip with real marked and turndown when installed',async t=>{
 let marked,Turndown
 try{marked=(await import('marked')).marked;Turndown=(await import('turndown')).default}catch{t.skip('marked/turndown not installed yet (parent installs)');return}
 const md=htmlToMarkdown('<h2>標題</h2><p>Hello <strong>world</strong> <a href="https://example.invalid/">link</a></p><ul><li>a</li></ul><table><tr><td>1</td></tr></table>',Turndown)
 assert.match(md,/^## 標題/);assert.match(md,/\*\*world\*\*/);assert.match(md,/-\s+a/);assert.match(md,/<table>/)
 const html=markdownToHtml(md,marked)
 assert.match(html,/<h2>標題<\/h2>/);assert.match(html,/<strong>world<\/strong>/);assert.match(html,/<table>/)
})
