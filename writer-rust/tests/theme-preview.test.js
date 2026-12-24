import test from 'node:test'
import assert from 'node:assert/strict'
import {sheets,themed,imports,scrub,sameOrigin,collectTheme,themeDocument,themeError,DEVICES,MAX_SHEETS,MAX_CSS} from '../theme-preview.js'

test('preserves sheet order, skips print links and confines injected markup',()=>{
 assert.deepEqual(sheets('<style>p{}</style><link rel="stylesheet" href="x"><link rel="stylesheet" media="print" href="y">'),[{css:'p{}',media:''},{href:'x',media:''}])
 const out=themed('<style></style>文字','@import "foo"; p{background:url(x)} </STYLE><img>')
 assert.ok(out.includes('文字')&&!/foo|url\(|<img/i.test(out))
})

test('sheets keeps media, skips alternate, disabled and template content',()=>{
 const html='<head><link rel="alternate stylesheet" href="a.css"><link rel="stylesheet" href="b.css" disabled>'
  +'<link rel="Stylesheet" href="c.css" media="screen and (min-width:600px)"><style media="all">q{}</style>'
  +'<template><link rel="stylesheet" href="t.css"></template></head><body><link rel="stylesheet" href="d.css" media="print"></body>'
 assert.deepEqual(sheets(html),[{href:'c.css',media:'screen and (min-width:600px)'},{css:'q{}',media:''}])
})

test('same-origin HTTPS only',()=>{
 const site='https://blog.test/wp/'
 assert.equal(sameOrigin('style.css?ver=1#x',site,site),'https://blog.test/wp/style.css?ver=1')
 assert.equal(sameOrigin('/wp-content/t.css','https://blog.test/wp-content/themes/a/style.css',site),'https://blog.test/wp-content/t.css')
 for(const h of ['//cdn.test/a.css','http://blog.test/a.css','https://blog.test:8443/a.css','https://u:p@blog.test/a.css','data:text/css,p{}','javascript:x'])
  assert.equal(sameOrigin(h,site,site),null,h)
 assert.equal(sameOrigin('a.css','http://blog.test/','http://blog.test/'),null)
})

test('imports and scrub remove every way to load or escape',()=>{
 assert.deepEqual(imports('/* @import "no.css"; */@import url("a.css") screen;@import \'b.css\';@import url(c.css) layer(base);'),
  [{href:'a.css',media:''},{href:'b.css',media:''},{href:'c.css',media:''}])
 assert.deepEqual(imports('@import "m.css" (max-width:600px);'),[{href:'m.css',media:'(max-width:600px)'}])
 const css=scrub('@charset "utf-8";@import "x.css";a{background:url("http://evil.test/a).png")}b{background:URL(y)}'
  +'c{background-image:image-set("z.png" 1x)}d{width:expression(alert(1))}@font-face{src:url(f.woff2)}</style><script>')
 assert.ok(!/@import|@charset|url\s*\(|image-set|expression\(|evil|<\/style|<script/i.test(css),css)
 assert.match(css,/\\3c \/style>/)
})

test('collectTheme follows one level of same-origin imports within budget',async()=>{
 const site='https://blog.test/',asked=[]
 const files={
  'https://blog.test/wp-content/themes/child/style.css':'@import url("../parent/style.css");.child{color:red}',
  'https://blog.test/wp-content/themes/parent/style.css':'@import "deeper.css";.parent{color:blue}',
  'https://blog.test/print.css':'.print{}',
 }
 const get=async href=>{
  asked.push(href)
  if(href===null)return '<link rel="stylesheet" href="/wp-content/themes/child/style.css"><link rel="stylesheet" href="https://cdn.test/x.css">'
   +'<style id="global-styles-inline-css">body{margin:0}</style><link rel="stylesheet" href="/missing.css" media="(min-width:700px)">'
  if(href in files)return files[href]
  throw 'status'
 }
 const got=await collectTheme(site,get)
 assert.deepEqual(asked,[null,'https://blog.test/wp-content/themes/child/style.css','https://blog.test/wp-content/themes/parent/style.css','https://blog.test/missing.css'])
 assert.ok(got.css.indexOf('.parent')<got.css.indexOf('.child')&&got.css.indexOf('.child')<got.css.indexOf('body{margin:0}'))
 assert.ok(!/@import|cdn\.test/.test(got.css))
 assert.equal(got.sheets,2)
 assert.equal(got.missed,3) // deeper.css (depth), cdn (origin), missing.css (status)

 let n=0
 const many=await collectTheme(site,async href=>href===null?Array.from({length:MAX_SHEETS+3},(_,i)=>`<link rel="stylesheet" href="s${i}.css">`).join(''):(n++,'p{}'))
 assert.equal(n,MAX_SHEETS)
 assert.equal(many.missed,3)
 await assert.rejects(collectTheme(site,async()=>{throw 'redirect'}),e=>e==='redirect')
})

test('themeDocument is inert and escapes the title',()=>{
 const doc=themeDocument({title:'<b>"T"</b>',body:'<p>本文</p>',css:'p{background:url(http://x.test/a.png)}</style><script>',lang:'en'})
 assert.match(doc,/Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'/)
 assert.match(doc,/&#60;b&#62;&#34;T&#34;&#60;\/b&#62;/)
 assert.ok(doc.includes('<div class="entry-content wp-block-post-content is-layout-constrained has-global-padding"><p>本文</p></div>'))
 assert.ok(!/x\.test|<script|<\/style><script/i.test(doc))
 assert.match(doc,/<html lang="en">/)
})

test('devices and bilingual errors',()=>{
 assert.deepEqual(DEVICES.map(d=>d.id),['desktop','tablet','mobile'])
 assert.ok(DEVICES[0].width>DEVICES[1].width&&DEVICES[1].width>DEVICES[2].width)
 const en=(_,e)=>e,zh=z=>z
 assert.match(themeError('redirect',en),/redirect/i)
 assert.match(themeError('redirect',zh),/轉址/)
 assert.match(themeError('weird',en),/reach/)
})

import {splitImages} from '../parts.js'
test('original links and display images both enter the upload queue',()=>{
 const path='attachments/'+'1'.repeat(64)+'.png'
 const html='<img src="'+path+'"><a href="'+path+'">Original</a>'
 const parts=splitImages(html)
 assert.equal(parts.length,5)
 assert.equal(parts.join(''),html)
 assert.equal(parts[3],path)
})

import {readFileSync,readdirSync} from 'node:fs'
test('dialog dark colours follow the app theme, not only the OS',()=>{
 const css=readFileSync(new URL('../ThemePreview.css',import.meta.url),'utf8')
 assert.ok(!/prefers-color-scheme/.test(css))
 for(const c of ['hint','status','stage'])assert.match(css,new RegExp(`:root\\[data-theme=dark\\][^{]*\\.theme-preview-${c}`))
})

test('CSS capacity is UTF-8 bytes, matches Rust and never splits a character',async()=>{
 const rust=readFileSync(new URL('../src/network/theme.rs',import.meta.url),'utf8')
 assert.match(rust,/CACHE_LIMIT: usize = 4 << 20;/)
 assert.equal(MAX_CSS,4<<20)
 const run=css=>collectTheme('https://blog.test/',async()=>'<style>'+css+'</style>')
 // 2, 3 and 4 byte characters at every offset around the limit.
 for(const ch of ['é','中','𠮷'])for(let pad=0;pad<4;pad++){
  const got=await run('a'.repeat(MAX_CSS-8+pad)+ch.repeat(8))
  const bytes=Buffer.byteLength(got.css)
  assert.ok(bytes<=MAX_CSS&&bytes>MAX_CSS-Buffer.byteLength(ch),`${ch} ${pad} ${bytes}`)
  assert.ok(got.css.isWellFormed()&&!got.css.includes('\uFFFD'))
  assert.deepEqual([got.truncated,got.missed],[true,0])
 }
 const exact=await run('中'.repeat((MAX_CSS-1)/3)+'a')
 assert.deepEqual([Buffer.byteLength(exact.css),exact.truncated],[MAX_CSS,false])
})

test('every stylesheet follows the app theme instead of the Windows theme',()=>{
 for(const file of readdirSync(new URL('..',import.meta.url)).filter(name=>name.endsWith('.css')))
  assert.ok(!/prefers-color-scheme/.test(readFileSync(new URL('../'+file,import.meta.url),'utf8')),file)
})
