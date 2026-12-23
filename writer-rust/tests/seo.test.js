import test from 'node:test'
import assert from 'node:assert/strict'
import {width,clip,plainText,slugify,expand,snippet,classifyLink,collectLinks,privateHost,preflight,describeIssue,restrict,isEmpty,linkText,seoMessages,LIMITS} from '../seo.js'

const t=(z,e)=>e
const SHA='0123456789abcdef'.repeat(4)

test('width counts CJK, full-width and emoji as two units',()=>{
 assert.equal(width('abc'),3)
 assert.equal(width('中文'),4)
 assert.equal(width('ＡＢ'),4)
 assert.equal(width('😀a'),3)
})
test('clip respects width limit, prefers word boundary and adds ellipsis',()=>{
 assert.deepEqual(clip('short',10),{text:'short',cut:false})
 const c=clip('The quick brown fox jumps over the lazy dog',20)
 assert.ok(c.cut&&c.text.endsWith('…')&&width(c.text)<=20,c.text)
 assert.equal(c.text,'The quick brown fox…')
 const z=clip('一二三四五六七八九十',10)
 assert.equal(z.text,'一二三四…')
 assert.ok(width(z.text)<=10)
})
test('plain text skips comments, scripts and separates blocks',()=>{
 assert.equal(plainText('<!-- wp:paragraph --><p>A<b>b</b></p><p>C</p><script>x()</script><style>p{}</style>'),'Ab C')
})
test('slugify keeps letters in any script',()=>{
 assert.equal(slugify('Héllo, World!'),'hello-world')
 assert.equal(slugify('  台灣 SEO 指南 2026 '),'台灣-seo-指南-2026')
})
test('expand Yoast and Rank Math variables',()=>{
 assert.equal(expand('%%title%% %%sep%% %%sitename%%',{title:'T',site:'example.org'}),'T - example.org')
 assert.equal(expand('%title% %sep% %sitename%',{title:'T',site:'s'}),'T - s')
})
test('snippet falls back to post title and generated excerpt',()=>{
 const s=snippet({title:'My Post',html:'<p>'+'word '.repeat(80)+'</p>',site:'https://example.org/blog/'})
 assert.equal(s.title,'My Post')
 assert.equal(s.url,'https://example.org/blog/my-post/')
 assert.equal(s.breadcrumb,'example.org › blog › my-post')
 assert.ok(s.generated&&s.descriptionCut)
 assert.ok(width(s.description)<=LIMITS.description)
})
test('snippet uses SEO title, description and canonical',()=>{
 const s=snippet({title:'Post',seo:{title:'%%title%% | %%sitename%%',description:'Desc',canonical:'https://example.org/文章/'},site:'https://example.org/'})
 assert.equal(s.title,'Post | example.org')
 assert.equal(s.description,'Desc')
 assert.equal(s.breadcrumb,'example.org › 文章')
 assert.equal(s.generated,false)
 const long=snippet({title:'標題'.repeat(40)})
 assert.ok(long.titleCut&&width(long.title)<=LIMITS.title)
})
test('local attachments, relative links and anchors are never checked',()=>{
 for(const v of [`attachments/${SHA}.png`,`./attachments/${SHA}.webp`,`/attachments/${SHA}.avif?x=1`,`asset://localhost/C:/data/attachments/${SHA}.png`,`http://asset.localhost/C%3A/data/attachments/${SHA}.jpg`])
  assert.equal(classifyLink(v),'local',v)
 assert.equal(classifyLink('images/a.png'),'relative')
 assert.equal(classifyLink('#top'),'anchor')
 assert.equal(classifyLink(' '),'empty')
 for(const v of ['mailto:a@b.c','tel:123','javascript:alert(1)','data:image/png;base64,AA','file:///C:/a.png','ftp://example.org/a','https://u:p@example.org/','https://example.org:8443/'])
  assert.equal(classifyLink(v),'skip',v)
})
test('private and internal hosts are skipped before the backend',()=>{
 for(const v of ['http://localhost/','http://127.0.0.1/x','http://0x7f.1/','http://10.0.0.5/','http://192.168.1.1/','http://172.20.0.1/','http://169.254.169.254/latest','http://[::1]/','http://[fd00::1]/','http://nas.local/','http://intranet/','http://a.internal/','http://router.home.arpa/'])
  assert.equal(classifyLink(v),'private',v)
 assert.equal(privateHost('172.32.0.1'),false)
 for(const v of ['https://example.org/a','http://example.com:80/','//cdn.example.net/x.js','https://例子.台灣/'])
  assert.equal(classifyLink(v),'check',v)
 assert.equal(classifyLink(`https://example.org/wp-content/attachments/${SHA}.png`),'check')
})
test('collectLinks dedupes, strips fragments, ignores data images and counts the rest',()=>{
 const html=`<a href="https://example.org/a#x">1</a><a href="https://example.org/a">2</a><a href="#t">3</a><a>4</a>
 <img src="data:image/png;base64,AAAA" alt=""><img src="attachments/${SHA}.png" alt="a"><img src="https://img.example.org/p.jpg" alt="b">
 <a href="http://192.168.0.1/">r</a><a href="mailto:x@y.z">m</a><!-- <a href="https://hidden.example.org/"> -->`
 const r=collectLinks(html)
 assert.deepEqual(r.check,['https://example.org/a','https://img.example.org/p.jpg'])
 assert.equal(r.local,1);assert.equal(r.anchor,1);assert.equal(r.private,1);assert.equal(r.skip,1)
 assert.equal(r.over,0)
 const many=Array.from({length:105},(_,i)=>`<a href="https://example.org/${i}">x</a>`).join('')
 const m=collectLinks(many)
 assert.equal(m.check.length,100);assert.equal(m.over,5)
})
test('preflight reports ALT, headings, links, lengths and focus keyphrase',()=>{
 const html=`<h1>Dup</h1><p>Intro without it</p><img src="data:image/png;base64,AAAA"><img src="b.png" alt=""><img src="c.png" alt="IMG_1234.jpg"><img src="d.png" alt="A cat"><a>x</a>`
 const issues=preflight({html,title:'A',seo:{focus:'kitten',description:'Short'}})
 const codes=issues.map(i=>i.code)
 for(const c of ['alt-missing','alt-empty','alt-filename','link-empty','h1-body','title-short','description-short','text-short','focus-title','focus-description','focus-intro'])assert.ok(codes.includes(c),c)
 assert.equal(issues[0].level,'error')
 const missing=issues.find(i=>i.code==='alt-missing')
 assert.equal(missing.count,1);assert.deepEqual(missing.items,['data:…'])
 assert.equal(describeIssue(missing,t),'1 image(s) missing ALT text')
 assert.equal(describeIssue(missing,(z)=>z),'1 張圖片缺少 ALT 替代文字')
})
test('preflight focus checks are case and width insensitive',()=>{
 const html='<p>Learn ＳＥＯ basics today.</p>'
 const codes=preflight({html,title:'SEO Basics',seo:{focus:'seo',description:'All about seo.'}}).map(i=>i.code)
 assert.ok(!codes.some(c=>c.startsWith('focus-')),codes.join())
 const missing=preflight({html:'',title:''}).map(i=>i.code)
 assert.ok(missing.includes('title-missing')&&missing.includes('description-generated'))
})
test('restrict blanks fields the site schema cannot write',()=>{
 const fields={yoast:{title:true,description:false,focus:true,canonical:false,noindex:false}}
 assert.deepEqual(restrict({plugin:'yoast',title:'T',description:'D',canonical:'',noindex:true},fields),{plugin:'yoast',title:'T',description:'',canonical:'',noindex:null})
 const v={plugin:'rankmath',title:'T'}
 assert.equal(restrict(v,fields),v)
 assert.equal(restrict(v,null),v)
})
test('isEmpty matches the Rust no-op rule',()=>{
 assert.ok(isEmpty({}))
 assert.ok(isEmpty({plugin:'none',title:'x'}))
 assert.ok(isEmpty({plugin:'yoast',title:'  ',noindex:null}))
 assert.ok(!isEmpty({plugin:'yoast',noindex:false}))
 assert.ok(!isEmpty({plugin:'rankmath',focus:'k'}))
})
test('link result and error texts are bilingual',()=>{
 assert.equal(linkText({status:'ok',code:200},t),'OK (200)')
 assert.equal(linkText({status:'skipped',reason:'private'},t),'Skipped · Private or internal address, not contacted')
 assert.equal(linkText({status:'redirect',final:'https://e.org/b'},(z)=>z),'已轉址至 https://e.org/b')
 assert.equal(linkText({status:'broken',code:404},t),'Broken (404)')
 for(const k of ['seo','seo_schema','consent','links'])assert.equal(seoMessages[k].length,2)
})
