import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
import {splitBlocks,diffBlocks,composeBlocks,pendingChoices,changes,preview} from '../merge-blocks.js'

const root=join(dirname(fileURLToPath(import.meta.url)),'..')

const gutenberg=[
 '<!-- wp:heading -->\n<h2>標題</h2>\n<!-- /wp:heading -->\n\n',
 '<!-- wp:paragraph -->\n<p>第一段 <strong>粗體</strong></p>\n<!-- /wp:paragraph -->\n\n',
 '<!-- wp:spacer {"height":"20px"} /-->\n',
 '<!-- wp:group --><div class="wp-block-group"><!-- wp:paragraph --><p>巢狀</p><!-- /wp:paragraph --></div><!-- /wp:group -->\n',
 '<!-- wp:image {"id":5} -->\n<figure><img src="attachments/abc.png" alt="a > b"/></figure>\n<!-- /wp:image -->'
]

test('splitBlocks is lossless and splits Gutenberg, block elements and classic paragraphs',()=>{
 assert.deepEqual(splitBlocks(gutenberg.join('')),gutenberg)
 const classic='First line\nstill first.\n\nSecond <em>para</em>.\n \nThird'
 assert.deepEqual(splitBlocks(classic),['First line\nstill first.\n\n','Second <em>para</em>.\n \n','Third'])
 const html='  <p>a</p><p>b<br>c</p><hr><ul><li>x</li><li>y</li></ul><script>if(a<b)"</p>"</script><pre>x\n\ny</pre>tail'
 const parts=splitBlocks(html)
 assert.equal(parts.join(''),html)
 assert.deepEqual(parts,['  <p>a</p>','<p>b<br>c</p>','<hr>','<ul><li>x</li><li>y</li></ul>','<script>if(a<b)"</p>"</script>','<pre>x\n\ny</pre>','tail'])
 for(const odd of ['','   ','<p>unclosed','<!-- never closed','a < b and <3','<p title="x>y">q</p>\n\n<div><p>n</p></div>'])
  assert.equal(splitBlocks(odd).join(''),odd,JSON.stringify(odd))
})

test('diffBlocks aligns paragraphs and ignores whitespace-only differences',()=>{
 const local='<p>A</p>\n<p>B local</p>\n<p>C</p>\n<p>Only local</p>\n'
 const remote='<p>A</p>\n\n<p>B site</p>\n<p>New</p>\n<p>C</p>\n'
 const h=diffBlocks(local,remote)
 const c=changes(h)
 assert.equal(c.length,2)
 assert.equal(c[0][0].kind,'changed')
 assert.deepEqual(c[0][0].remote,['<p>B site</p>\n','<p>New</p>\n'])
 assert.equal(c[1][0].kind,'local-only')
 assert.equal(changes(diffBlocks('<p>x</p>\n\n<p>y</p>','<p>x</p>\n<p>y</p>\n')).length,0)
 assert.equal(changes(diffBlocks('','<p>n</p>'))[0][0].kind,'remote-only')
})

test('composeBlocks keeps local by default, never loses content and marks pending choices',()=>{
 const local='<p>A</p><p>B local</p><p>C</p>'
 const remote='<p>A</p>\n<p>B site</p>\n<p>C</p>\n<p>D</p>'
 const h=diffBlocks(local,remote)
 assert.equal(composeBlocks(h),local,'default is byte-identical to the local HTML')
 assert.equal(composeBlocks(h,{}),local)
 const idx=changes(h).map(([,i])=>i)
 assert.equal(idx.length,2)
 assert.equal(pendingChoices(h,{}),0)
 const both=composeBlocks(h,{[idx[0]]:'both',[idx[1]]:'remote'})
 assert.equal(pendingChoices(h,{[idx[0]]:'both',[idx[1]]:'remote'}),2)
 for(const s of ['<p>A</p>','<p>B local</p>','<p>B site</p>','<p>C</p>','<p>D</p>'])assert.ok(both.includes(s),s)
 assert.ok(both.indexOf('B local')<both.indexOf('B site'),'local first when keeping both')
 const remoteOnly=composeBlocks(h,{[idx[0]]:'remote',[idx[1]]:'remote'})
 assert.ok(!remoteOnly.includes('B local'))
 // Re-diffing the "use remote everywhere" result against the site shows no difference.
 assert.equal(changes(diffBlocks(remoteOnly,remote)).length,0)
 // Classic paragraphs taken from the site stay separate paragraphs.
 const ch=diffBlocks('one\n\ntwo','one\n\nthree')
 const out=composeBlocks(ch,{[changes(ch)[0][1]]:'both'})
 assert.equal(out,'one\n\ntwo\n\nthree')
})

test('large inputs fall back without quadratic blow-up and preview truncates',()=>{
 const many=n=>Array.from({length:n},(_,i)=>`<p>${i}</p>\n`).join('')
 const a=many(2500),b=many(2500).replace('<p>3</p>','<p>three</p>').replace('<p>2400</p>','<p>x</p>')
 const t0=Date.now(),h=diffBlocks(a,b)
 assert.ok(Date.now()-t0<3000)
 assert.equal(composeBlocks(h),a)
 const r=composeBlocks(h,Object.fromEntries(changes(h).map(([,i])=>[i,'remote'])))
 assert.equal(changes(diffBlocks(r,b)).length,0)
 assert.equal(preview(['x'.repeat(500)],10),'x'.repeat(10)+'…')
})

test('ParagraphChoices renders escaped previews and bilingual labels',async()=>{
 const out=mkdtempSync(join(tmpdir(),'merge-blocks-'))
 try{
  const r=await build({entryPoints:[join(root,'Merge.jsx')],bundle:true,format:'esm',platform:'node',write:false,jsx:'transform',
   external:['react','react-dom','@tauri-apps/api/core'],logLevel:'silent',
   plugins:[{name:'stubs',setup(b){
    b.onResolve({filter:/^\.\/Picture$/},()=>({path:'picture',namespace:'stub'}))
    b.onResolve({filter:/\.css$/},()=>({path:'css',namespace:'stub'}))
    b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:a.path==='picture'?'import React from "react";export const Modal=({children})=>React.createElement("dialog",null,children)':'',loader:'jsx'}))
   }}]})
  const file=join(out,'merge.mjs')
  writeFileSync(file,r.outputFiles[0].text
   .replace(/from "react"/g,`from ${JSON.stringify(pathToFileURL(join(root,'node_modules/react/index.js')).href)}`)
   .replace(/from "@tauri-apps\/api\/core"/g,`from ${JSON.stringify(pathToFileURL(join(root,'node_modules/@tauri-apps/api/core.js')).href)}`))
  const m=await import(pathToFileURL(file).href)
  const require=createRequire(join(root,'package.json'))
  const React=require('react'),{renderToStaticMarkup}=require('react-dom/server')
  const t=(zh,en)=>en
  const html=renderToStaticMarkup(React.createElement(m.ParagraphChoices,{t,local:'<p>A</p><p>mine</p>',remote:'<p>A</p><p><img src=x onerror=alert(1)></p>',busy:false,onApply(){}}))
  assert.match(html,/Paragraph differences \(1\)/)
  assert.match(html,/Keep both/)
  assert.ok(!html.includes('<img'),'previews are text, not markup')
  assert.ok(html.includes('&lt;img'))
  const zh=renderToStaticMarkup(React.createElement(m.ParagraphChoices,{t:(z)=>z,local:'<p>A</p>',remote:'<p>A</p>\n',busy:false,onApply(){}}))
  assert.match(zh,/段落相同/)
  const dialog=renderToStaticMarkup(React.createElement(m.Merge,{t,draft:{id:'d',title:'T',html:'<p>x</p>',revision:1},close(){},open(){},connection:{},block(){}}))
  assert.match(dialog,/Load remote version/)
  assert.match(dialog,/Undo last apply/)
 }finally{rmSync(out,{recursive:true,force:true})}
})
