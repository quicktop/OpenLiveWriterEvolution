// HTML preservation regression cases (#08): attachment paths, shortcodes, legacy markup,
// and the data-URL hydration round trip used by the visual editor.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('<!doctype html><body></body>')
for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
 if(!(k in globalThis)||k==='window'||k==='document')Object.defineProperty(globalThis,k,{value:k==='requestAnimationFrame'?(f=>setTimeout(f,0)):k==='cancelAnimationFrame'?clearTimeout:dom.window[k],configurable:true,writable:true})

const {Editor}=await import('@tiptap/react')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')
const {fidelityExtensions,starterKitOptions,prepare,serialize,unchanged,mapImageSources}=await import('../fidelity.js')
let visualExtensions=[]
try{({visualExtensions}=await import('../toolbar.js'))}catch{}

const extensions=[StarterKit.configure(starterKitOptions),Image.configure({allowBase64:true}),...visualExtensions,...fidelityExtensions((zh,en)=>en)]
function open(html){
 const session=prepare(html,extensions)
 const editor=new Editor({extensions,content:session.content})
 return {session,editor,save:()=>serialize(session,editor.state.doc)}
}
const inside=(editor,i)=>{let pos=0;for(let k=0;k<i;k++)pos+=editor.state.doc.child(k).nodeSize;return pos+1}
const textEnd=(editor,i)=>inside(editor,i)+editor.state.doc.child(i).content.size
const findBlock=(editor,text)=>[...Array(editor.state.doc.childCount).keys()].find(i=>editor.state.doc.child(i).textContent===text)
function appendTo(editor,text,extra){
 const i=findBlock(editor,text)
 assert.ok(i!=null,'block '+text)
 editor.chain().setTextSelection(textEnd(editor,i)).insertContent(extra).run()
}

const sha='3b'.repeat(32)
const png=`attachments/${sha}.png`, webp=`attachments/${'c0'.repeat(32)}.webp`
const pixel='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const samples={
 attachments:`<p>前言</p>\n<img src="${png}" alt="圖一">\n<p>後記</p>\n`,
 inlineAttachment:`<p>文字 <img src="${png}" alt="x" width="320" height="200"> 文字</p>\n<p>編輯</p>`,
 gutenbergImage:`<!-- wp:image {"id":12,"sizeSlug":"large","linkDestination":"none"} -->\n<figure class="wp-block-image size-large"><img src="${webp}" alt="" class="wp-image-12"/><figcaption class="wp-element-caption">說明</figcaption></figure>\n<!-- /wp:image -->\n\n<!-- wp:paragraph -->\n<p>編輯</p>\n<!-- /wp:paragraph -->\n`,
 gutenbergGallery:`<!-- wp:gallery {"linkTo":"none"} -->\n<figure class="wp-block-gallery has-nested-images columns-default is-cropped"><!-- wp:image {"id":1} -->\n<figure class="wp-block-image"><img src="${png}" alt="" class="wp-image-1"/></figure>\n<!-- /wp:image --></figure>\n<!-- /wp:gallery -->\n\n<p>編輯</p>`,
 shortcodes:`[caption id="attachment_5" align="aligncenter" width="300"]<img class="size-medium wp-image-5" src="${png}" alt="" width="300" height="200" /> 圖說[/caption]\n\n[gallery ids="1,2,3" columns="2"]\n\n<p>編輯</p>\n\n[embed]https://example.com/v/1[/embed]`,
 xhtml:`<P ALIGN=center>舊式<BR>大寫</P>\r\n<p class='single' data-x=1>單引號<br />換行</p>\r\n<img src='${png}' alt=圖 />\r\n<p>編輯</p>\r\n`,
 entities:`<p>引號&#8217;s &amp; &lt;tag&gt; &hellip; A&nbsp;B &copy;</p>\n<p>編輯</p>\n`,
 moreTags:`<p>摘要</p>\n<!--more-->\n<p>編輯</p>\n<!--nextpage-->\n<p>第二頁</p>`,
 embeds:`<iframe src="https://example.com/embed" width="560" height="315" allowfullscreen></iframe>\n<p>編輯</p>\n<video controls src="attachments/${sha}.mp4"></video>`,
 emptyParagraphs:`<p>&nbsp;</p>\n<p></p>\n<p>編輯</p>\n<p> </p>`,
 nestedLists:`<ol start="3">\n\t<li>一<ul>\n\t\t<li>甲</li>\n\t</ul></li>\n\t<li>二</li>\n</ol>\n<p>編輯</p>`,
 astral:`<p>😀 𠮷野家 👨‍👩‍👧</p>\n<p>編輯</p>`,
 trailingNoNewline:`<p>編輯</p>\n\n\n<p>最後</p>`,
 bom:`﻿<p>編輯</p>\n`,
 whitespaceOnly:` \n\t\n`,
 dataUrl:`<p>編輯</p>\n<img src="${pixel}" alt="內嵌">\n`,
 codeBlocks:`<pre class="wp-block-code"><code>if (a &lt; b) {\n    x();\n}</code></pre>\n<p>編輯</p>`,
 tablesAndStyles:`<style>.x{color:red}</style>\n<table class="t"><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>\n<p>編輯</p>`
}

test('untouched regression samples round-trip byte for byte',()=>{
 for(const [name,html] of Object.entries(samples)){
  const {editor,save,session}=open(html)
  assert.equal(save(),html,name)
  assert.ok(unchanged(session,editor.state.doc),name)
  editor.destroy()
 }
})

test('editing one block keeps every other byte, including attachment paths',()=>{
 for(const [name,html] of Object.entries(samples)){
  if(!html.includes('<p>編輯</p>'))continue
  const {editor,save}=open(html)
  appendTo(editor,'編輯','！')
  const out=save()
  assert.equal(out,html.replace('<p>編輯</p>','<p>編輯！</p>'),name)
  editor.destroy()
 }
})

test('relative attachment images stay relative when edited around and moved',()=>{
 const {editor,save}=open(samples.attachments)
 appendTo(editor,'前言','（更新）')
 const out=save()
 assert.ok(out.includes(`<img src="${png}" alt="圖一">`),out)
 assert.doesNotMatch(out,/data:/)
 editor.destroy()
})

test('visual editor still accepts data URL images and serializes them unchanged',()=>{
 const {editor,save}=open('<p>a</p>')
 editor.chain().setTextSelection(textEnd(editor,0)).setImage({src:pixel,alt:'新圖'}).run()
 const out=save()
 assert.ok(out.includes(`src="${pixel}"`),out)
 assert.ok(out.startsWith('<p>a</p>'),out)
 editor.destroy()
})

test('hydrate -> visual edit -> dehydrate restores the stored attachment paths exactly',()=>{
 const stored=samples.attachments+samples.gutenbergImage+samples.shortcodes+samples.xhtml
 const files=new Map([[png,pixel],[webp,pixel.replace('iVBOR','iVBOr')]])
 const back=new Map([...files].map(([k,v])=>[v,k]))
 const hydrated=mapImageSources(stored,src=>files.get(src))
 assert.ok(!hydrated.includes('attachments/'+sha+'.png'))
 const {editor,save}=open(hydrated)
 assert.equal(save(),hydrated)
 appendTo(editor,'後記','。')
 const dehydrated=mapImageSources(save(),src=>back.get(src))
 assert.equal(dehydrated,stored.replace('<p>後記</p>','<p>後記。</p>'))
 editor.destroy()
})

test('mapImageSources touches only img src values',()=>{
 const html=`<IMG SRC=${png} alt=a><img alt='b' src='${png}'><img data-src="${png}" srcset="${png} 2x" src="https://example.com/x.png?a=1&amp;b=2">`+
  `<template><img src="${png}"></template><!-- <img src="${png}"> --><div class="x"><p><img src = "${png}" /></p></div><img src><script>"<img src=${png}>"</script>`
 const out=mapImageSources(html,src=>src===png?'data:image/png;base64,QQ==':src.startsWith('https:')?src+'&c="3"':null)
 assert.equal(out,html
  .replace(`SRC=${png}`,'SRC="data:image/png;base64,QQ=="') // '=' is not allowed unquoted
  .replace(`src='${png}'`,`src='data:image/png;base64,QQ=='`)
  .replace('src="https://example.com/x.png?a=1&amp;b=2"','src="https://example.com/x.png?a=1&amp;b=2&amp;c=&quot;3&quot;"')
  .replace(`<template><img src="${png}">`,'<template><img src="data:image/png;base64,QQ==">')
  .replace(`src = "${png}"`,'src = "data:image/png;base64,QQ=="'))
 assert.equal(mapImageSources(html,()=>null),html)
 assert.equal(mapImageSources('',()=>'x'),'')
 // unquoted values that need quoting gain double quotes
 assert.equal(mapImageSources('<img src=a.png>',()=>'b c.png'),'<img src="b c.png">')
})
