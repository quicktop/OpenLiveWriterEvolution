import test from 'node:test'
import assert from 'node:assert/strict'
import {changes,composeBlocks,diffBlocks,splitBlocks,missingRemote} from '../merge-blocks.js'

const all=(h,side)=>composeBlocks(h,Object.fromEntries(changes(h).map(([,i])=>[i,side])))
const group='<!-- wp:group --><div><!-- wp:group --><section><p>x</p><p>x</p></section><!-- /wp:group --></div><!-- /wp:group -->'
const spacer='<!-- wp:spacer {"height":"20px"} /-->'

test('compact nested blocks, empty articles and adjacent repeats round-trip without separators',()=>{
 const blocks=[group,spacer,'<p>A</p>','<p>A</p>','<hr>']
 const article=blocks.join('')
 assert.deepEqual(splitBlocks(article),blocks)
 for(const other of ['','<p>A</p>',group+'<p>A</p><p>B</p><hr>',article+spacer]){
  for(const [a,b] of [[article,other],[other,article]]){
   const h=diffBlocks(a,b)
   assert.equal(composeBlocks(h),a)
   assert.equal(all(h,'local'),a)
   assert.equal(all(h,'remote'),b)
  }
 }
})

test('mixed choices keep adjacent edits, inserts, deletions and unchanged local bytes in order',()=>{
 const head='<p>header</p>\r\n',tail='<p>tail</p>'
 const mine='<p>The original article about local parks</p>',site='<p>The original article about city parks</p>'
 const extra='<p>刪除</p>',added='<p>新增</p>'
 const h=diffBlocks(head+extra+mine+group+tail,head.trim()+site+added+group+tail)
 assert.deepEqual(changes(h).map(([x])=>x.kind),['local-only','changed','remote-only'])
 for(const a of ['local','remote','both'])for(const b of ['local','remote','both'])for(const c of ['local','remote','both']){
  const choices=Object.fromEntries(changes(h).map(([,i],n)=>[i,[a,b,c][n]]))
  const expected=head+(a==='remote'?'':extra)+(b==='remote'?'':mine)+(b==='local'?'':site)+(c==='local'?'':added)+group+tail
  assert.equal(composeBlocks(h,choices),expected,[a,b,c].join('/'))
 }
})

test('quoted Gutenberg settings and HTML attributes retain meaningful spaces',()=>{
 for(const local of ['<!-- wp:site/title {"text":"a  b"} /-->','<p title="a  b">same</p>',"<p data-label='a  b'>same</p>"]){
  const remote=local.replace('a  b','a b'),h=diffBlocks(local,remote)
  assert.equal(missingRemote(h),1,local)
  assert.equal(all(h,'remote'),remote)
 }
})

test('replacing the previous block preserves indentation belonging to classic text',()=>{
 for(const space of ['\u3000','\u00a0']){
  const h=diffBlocks('<p>old</p>'+space+'text','<p>new</p>text')
  assert.equal(composeBlocks(h,{0:'remote'}),'<p>new</p>'+space+'text')
 }
})

test('short repeated and reordered paragraphs emit exactly the selected occurrences',()=>{
 const articles=['']
 let level=['']
 for(let n=0;n<3;n++){
  level=level.flatMap(s=>[s+'<p>A</p>',s+'<p>B</p>'])
  articles.push(...level)
 }
 for(const local of articles)for(const remote of articles){
  const h=diffBlocks(local,remote)
  assert.equal(all(h,'local'),local)
  assert.equal(all(h,'remote'),remote)
  // A move can be selected at both locations. Never silently deduplicate it.
  function visit(i,picks,expected){
   if(i===h.length)return assert.equal(composeBlocks(h,picks),expected)
   const x=h[i],left=x.local.join('')
   if(x.same)return visit(i+1,picks,expected+left)
   const right=x.remote.join('')
   visit(i+1,{...picks,[i]:'local'},expected+left)
   visit(i+1,{...picks,[i]:'remote'},expected+right)
   visit(i+1,{...picks,[i]:'both'},expected+left+right)
  }
  visit(0,{},'')
 }
})
