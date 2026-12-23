import test from 'node:test'
import assert from 'node:assert/strict'
import {splitBlocks,diffBlocks,composeBlocks,changes,pendingChoices} from '../merge-blocks.js'
import * as blocks from '../merge-blocks.js'

const kinds=h=>changes(h).map(([x])=>x.kind)
const pick=(h,f)=>Object.fromEntries(changes(h).map(([x,i])=>[i,f(x)]))

test('repeated paragraphs: only the added or removed copy is a difference',()=>{
 const d='<p>重複</p>\n'
 const local='<p>A</p>\n'+d+'<p>B</p>\n'+d+'<p>C</p>\n'
 const removed=diffBlocks(local,'<p>A</p>\n'+d+'<p>B</p>\n<p>C</p>\n')
 assert.deepEqual(kinds(removed),['local-only'])
 assert.equal(composeBlocks(removed,pick(removed,()=>'remote')),'<p>A</p>\n'+d+'<p>B</p>\n<p>C</p>\n')
 const added=diffBlocks(local,local.replace(d,d+d))
 assert.deepEqual(kinds(added),['remote-only'])
 assert.equal(composeBlocks(added,pick(added,()=>'both')).split('重複').length-1,3)
})

test('a moved paragraph is flagged on both sides',()=>{
 const h=diffBlocks('<p>移動</p><p>A</p><p>B</p>','<p>A</p><p>B</p><p>移動</p>')
 assert.deepEqual(changes(h).map(([x])=>[x.kind,!!x.moved]),[['local-only',true],['remote-only',true]])
 assert.ok(!changes(diffBlocks('<p>A</p><p>新增</p>','<p>A</p>'))[0][0].moved)
})

test('a rewrite next to an insertion or deletion is a separate choice',()=>{
 const local='<p>A</p><p>本機在這裡新增的內容</p><p>今天的天氣很好，我們去公園散步。</p><p>Z</p>'
 const remote='<p>A</p><p>今天的天氣很好，我們去河邊散步。</p><p>Z</p>'
 const h=diffBlocks(local,remote)
 assert.deepEqual(kinds(h),['local-only','changed'])
 // Taking the site's rewrite no longer drops the paragraph inserted locally.
 const out=composeBlocks(h,pick(h,x=>x.kind==='changed'?'remote':'local'))
 assert.ok(out.includes('本機在這裡新增的內容')&&out.includes('河邊')&&!out.includes('公園'))
 assert.equal(composeBlocks(h),local)
 assert.equal(changes(diffBlocks(composeBlocks(h,pick(h,()=>'remote')),remote)).length,0)
 // Unrelated text at the same position stays one conflict.
 assert.deepEqual(kinds(diffBlocks('<p>A</p><p>甲乙丙丁</p>','<p>A</p><p>完全無關文字</p>')),['changed'])
})

test('whitespace that changes the article is a difference',()=>{
 const wp=(name,html)=>`<!-- wp:${name} -->\n${html}\n<!-- /wp:${name} -->`
 for(const [a,b] of [
  [wp('code','<pre class="wp-block-code"><code>if x:\n  y</code></pre>'),wp('code','<pre class="wp-block-code"><code>if x:\n    y</code></pre>')],
  ['<pre>a\nb</pre>','<pre>a b</pre>'],
  ['first\nsecond','first second'],
  ['<p>\u3000\u3000縮排</p>','<p> 縮排</p>'],
  ['<p>a\u00a0b</p>','<p>a b</p>']
 ])assert.equal(changes(diffBlocks(a,b)).length,1,JSON.stringify([a,b]))
 for(const [a,b] of [
  [wp('paragraph','<p>a  b</p>'),wp('paragraph','<p>a\nb</p>').replace(/\n/g,'\r\n')],
  ['<ul>\n<li>x</li>\n</ul>','<ul> <li>x</li> </ul>'],
  ['<pre>a\r\nb</pre>','<pre>a\nb</pre>\n']
 ])assert.equal(changes(diffBlocks(a,b)).length,0,JSON.stringify([a,b]))
})

test('malformed or nested markup is never cut inside its container',()=>{
 for(const [html,expected] of [
  ['<div>a</br><p>x</p><p>y</p></div><p>z</p>',2],
  ['<div></p><p>x</p><p>y</p></div><p>z</p>',2],
  ['<div><b>x</div><p>z</p>',2],
  ['<p>one<p>two</p><h2>t</h2>',3],
  ['<!-- wp:html -->\n<div class="a">\n<!-- /wp:html -->\n<!-- wp:paragraph -->\n<p>x</p>\n<!-- /wp:paragraph -->\n<!-- wp:html -->\n</div>\n<!-- /wp:html -->',3],
  ['İİİİİİİİİİ<script>1</script><p>z</p>',2]
 ]){
  const parts=splitBlocks(html)
  assert.equal(parts.length,expected,JSON.stringify(parts))
  assert.equal(parts.join(''),html)
 }
 const nested='<!-- wp:group -->\n<div><!-- wp:group -->\n<div><!-- wp:spacer /--></div>\n<!-- /wp:group --></div>\n<!-- /wp:group -->\n'
 assert.deepEqual(splitBlocks(nested+nested),[nested,nested])
})

test('classic paragraphs added by the site never join their neighbour',()=>{
 const h=diffBlocks('one\n\ntwo\n','one\n\ntwo\n\nthree')
 assert.equal(composeBlocks(h,pick(h,()=>'both')),'one\n\ntwo\n\nthree')
 const inline=diffBlocks('see <em>this</em>\n','see <em>this</em>\n\nnext')
 assert.equal(splitBlocks(composeBlocks(inline,pick(inline,()=>'remote'))).length,2)
})

test('an uploaded picture equals its local attachment',()=>{
 const src='attachments/'+'a'.repeat(64)+'.png',images={[src]:'https://cdn.example/a.png?x=1&y=2'}
 const local=`<p>A</p><p><img src="${src}" alt="圖"></p>`
 const remote='<p>A</p><p><img src="https://cdn.example/a.png?x=1&amp;y=2" alt="圖"></p>'
 assert.equal(changes(diffBlocks(local,remote)).length,1)
 const h=diffBlocks(local,remote,images)
 assert.equal(changes(h).length,0)
 assert.equal(composeBlocks(h),local)
 assert.equal(changes(diffBlocks(local,remote.replace('alt="圖"','alt="新"'),images)).length,1)
})

test('choices follow identical differences only, and no-op choices are not pending',()=>{
 const base='<p>A</p><p>一</p><p>B</p><p>二</p>'
 const before=diffBlocks(base,'<p>A</p><p>壹</p><p>B</p><p>貳</p>')
 const after=diffBlocks(base,'<p>New</p><p>A</p><p>壹</p><p>B</p><p>貳貳</p>')
 const kept=blocks.carryChoices(before,pick(before,()=>'remote'),after)
 assert.deepEqual(changes(after).map(([,i])=>kept[i]),[undefined,'remote',undefined])
 const own=diffBlocks('<p>A</p><p>mine</p>','<p>A</p>')
 assert.equal(pendingChoices(own,pick(own,()=>'both')),0)
 assert.equal(blocks.missingRemote(own),0)
 assert.equal(blocks.missingRemote(after),3)
})
