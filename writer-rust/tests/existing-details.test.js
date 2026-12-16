// alpha.36 #1: lossless caption / link / alt patches, responsive replacement with consent,
// and one-step undo through applySource. Fixtures only; no DOM, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import {blockPictures,patchDetails,pictureDetails,replaceResponsive,patchEdited,responsiveAlternatives,safeHref,captionHtmlProblem,applySource,patchPicture} from '../existing-images.js'

const file='attachments/'+'b'.repeat(64)+'.png'
const url='https://example.org/a.jpg'
const wpImage=`<!-- wp:image {"id":12,"sizeSlug":"large","linkDestination":"none"} -->\n<figure class="wp-block-image size-large"><img src="${url}" alt="舊" class="wp-image-12"/><figcaption class="wp-element-caption">說明 &amp; 註</figcaption></figure>\n<!-- /wp:image -->`
const linked=`<!-- wp:image {"id":3,"linkDestination":"custom"} -->\r\n<figure class="wp-block-image"><a href="https://x.test/full" rel="noopener"><IMG SRC='${url}' ALT=Old></a></figure>\r\n<!-- /wp:image -->`

// Only the expected byte ranges may differ.
function onlyChanged(before,after,...pairs){
 let expected=before
 for(const [a,b] of pairs){assert.ok(expected.includes(a),a);expected=expected.replace(a,b)}
 assert.equal(after,expected)
}

test('details describe Gutenberg figure, caption, link and block',()=>{
 const d=pictureDetails(wpImage,0)
 assert.equal(d.alt,'舊')
 assert.deepEqual(d.caption,{text:'說明 & 註',html:'說明 &amp; 註',plain:true})
 assert.equal(d.captionEditable,true)
 assert.equal(d.link,null)
 assert.equal(d.linkEditable,true)
 assert.equal(d.block,'image')
 const l=pictureDetails(linked,0)
 assert.deepEqual(l.link,{href:'https://x.test/full',removable:true})
 assert.equal(l.caption,null)
})

test('caption edit replaces only the figcaption text, escaped',()=>{
 const out=patchDetails(wpImage,0,url,{caption:'新 <說明> & "q"'})
 onlyChanged(wpImage,out,['說明 &amp; 註','新 &lt;說明&gt; &amp; "q"'])
 assert.equal(pictureDetails(out,0).caption.text,'新 <說明> & "q"')
})

test('empty caption removes the figcaption; adding one restores wp-element-caption',()=>{
 const removed=patchDetails(wpImage,0,url,{caption:''})
 onlyChanged(wpImage,removed,['<figcaption class="wp-element-caption">說明 &amp; 註</figcaption>',''])
 const added=patchDetails(removed,0,url,{caption:'說明 &amp; 註'.replace('&amp;','&')})
 assert.equal(added,wpImage)
 const classic='<figure><img src="'+url+'"></figure>'
 assert.equal(patchDetails(classic,0,url,{caption:'c'}),'<figure><img src="'+url+'"><figcaption>c</figcaption></figure>')
})

test('caption cannot be added outside a figure, and markup captions need HTML mode',()=>{
 assert.throws(()=>patchDetails('<p><img src="'+url+'"></p>',0,url,{caption:'x'}),/caption/)
 assert.equal(patchDetails('<p><img src="'+url+'"></p>',0,url,{caption:''}),'<p><img src="'+url+'"></p>')
 const rich='<figure><img src="'+url+'"><figcaption>由 <a href="https://p.test">作者</a> 拍攝</figcaption></figure>'
 const d=pictureDetails(rich,0)
 assert.equal(d.caption.plain,false)
 assert.throws(()=>patchDetails(rich,0,url,{caption:'flattened'}),/caption-markup/)
 // unchanged plain text of a rich caption is a no-op
 assert.equal(patchDetails(rich,0,url,{caption:d.caption.text}),rich)
 const out=patchDetails(rich,0,url,{captionHtml:'由 <a href="https://p.test">作者</a> <em>拍攝</em>'})
 onlyChanged(rich,out,['拍攝</figcaption>','<em>拍攝</em></figcaption>'])
 for(const bad of ['<div>x</div>','<em>x','x</figcaption><script>1</script>','<a href="javascript:alert(1)">x</a>','<span onclick="x">y</span>','<!-- c -->','a</em>b'])
  assert.throws(()=>patchDetails(rich,0,url,{captionHtml:bad}),/caption-html/,bad)
 assert.equal(captionHtmlProblem('a<br>b <strong class="x">c</strong>'),null)
})

test('link: change href keeps quoting and attributes; add/remove syncs linkDestination',()=>{
 const changed=patchDetails(linked,0,url,{href:'https://x.test/a?b&c'})
 onlyChanged(linked,changed,['href="https://x.test/full"','href="https://x.test/a?b&amp;c"'])
 const removed=patchDetails(linked,0,url,{href:''})
 onlyChanged(linked,removed,['<a href="https://x.test/full" rel="noopener">',''],['</a>',''],['"linkDestination":"custom"','"linkDestination":"none"'])
 const added=patchDetails(wpImage,0,url,{href:'/about'})
 onlyChanged(wpImage,added,['"linkDestination":"none"','"linkDestination":"custom"'],[`<img src="${url}" alt="舊" class="wp-image-12"/>`,`<a href="/about"><img src="${url}" alt="舊" class="wp-image-12"/></a>`])
 assert.equal(pictureDetails(added,0).link.href,'/about')
})

test('unsafe links are refused and shared links are never unwrapped',()=>{
 for(const bad of ['javascript:alert(1)','data:text/html,x','https://a b','" onmouseover="x','vbscript:x'])assert.equal(safeHref(bad),false,bad)
 for(const good of ['https://a.test/x','/p?q=1#h','#top','mailto:a@b.test','tel:+886','page.html'])assert.equal(safeHref(good),true,good)
 assert.throws(()=>patchDetails(wpImage,0,url,{href:'javascript:alert(1)'}),/href/)
 const shared='<p><a href="https://s.test"><img src="'+url+'"> 與文字</a></p>'
 assert.equal(pictureDetails(shared,0).link.removable,false)
 assert.throws(()=>patchDetails(shared,0,url,{href:''}),/link/)
 assert.equal(patchDetails(shared,0,url,{href:'https://t.test'}),shared.replace('s.test','t.test'))
})

test('alt, caption and link together on one inline image in a gallery, other occurrence untouched',()=>{
 const gallery=`<!-- wp:gallery {"linkTo":"none"} -->\n<figure class="wp-block-gallery"><!-- wp:image {"id":1} -->\n<figure class="wp-block-image"><img src="${url}" alt="a"/></figure>\n<!-- /wp:image -->\n<!-- wp:image {"id":2} -->\n<figure class="wp-block-image"><img src="${url}" alt="b"/></figure>\n<!-- /wp:image --><figcaption>組</figcaption></figure>\n<!-- /wp:gallery -->`
 assert.equal(pictureDetails(gallery,1).block,'image')
 const out=patchDetails(gallery,1,url,{alt:'B2',caption:'第二張',href:'https://l.test'})
 onlyChanged(gallery,out,[`<img src="${url}" alt="b"/></figure>`,`<a href="https://l.test"><img src="${url}" alt="B2"/></a><figcaption class="wp-element-caption">第二張</figcaption></figure>`])
 assert.equal(pictureDetails(out,0).alt,'a')
 assert.equal(pictureDetails(out,2)?.caption,undefined)
})

test('stale references and no-op changes',()=>{
 assert.throws(()=>patchDetails(wpImage,0,'https://other',{alt:'x'}),/image/)
 assert.throws(()=>patchDetails(wpImage,3,url,{alt:'x'}),/image/)
 assert.equal(patchDetails(wpImage,0,url,{}),wpImage)
 assert.equal(patchDetails(wpImage,0,url,{alt:'舊',caption:'說明 & 註',href:''}),wpImage)
})

const picture=`<!-- wp:html -->\n<figure><!-- hero --><a href="/big"><picture>\n <source type="image/avif" srcset="${url}.avif 1x, ${url}.2x.avif 2x">\n <source media="(max-width:600px)" srcset="${url}.s.jpg">\n <img src="${url}" srcset="${url} 1x, ${url}.2x 2x" sizes="100vw" alt="Hero" width="800">\n</picture></a><figcaption>C</figcaption></figure>\n<!-- /wp:html -->`

test('picture/srcset: details edits keep every alternative',()=>{
 const d=pictureDetails(picture,0)
 assert.equal(d.responsive,true)
 assert.deepEqual(d.alternatives.map(a=>a.kind),['srcset','sizes','source','source'])
 const out=patchDetails(picture,0,url,{alt:'英雄',caption:'D'})
 onlyChanged(picture,out,['alt="Hero"','alt="英雄"'],['<figcaption>C</figcaption>','<figcaption>D</figcaption>'])
 assert.equal(responsiveAlternatives(out,0).length,4)
})

test('picture/srcset: replacement needs explicit consent and keeps surrounding markup',()=>{
 assert.throws(()=>patchPicture(picture,0,url,{src:file}),/image/)
 assert.throws(()=>patchEdited(picture,0,url,{src:file}),/consent/)
 assert.throws(()=>replaceResponsive(picture,0,url,{src:file},'yes'),/consent/)
 assert.throws(()=>replaceResponsive(picture,0,url,{src:'https://evil.test/x.png'},true),/image/)
 const out=replaceResponsive(picture,0,url,{src:file,alt:'Hero'},true)
 assert.equal(out,`<!-- wp:html -->\n<figure><!-- hero --><a href="/big">\n \n \n <img src="${file}" alt="Hero" width="800">\n</a><figcaption>C</figcaption></figure>\n<!-- /wp:html -->`)
 const d=pictureDetails(out,0)
 assert.equal(d.responsive,false)
 assert.equal(d.link.href,'/big')
 assert.equal(patchEdited(out,0,file,{src:file,alt:'x'}),out.replace('alt="Hero"','alt="x"'))
 const lazy=`<p><img data-src="x" data-srcset="${url} 2x" src='${url}' data-sizes=auto class=a></p>`
 assert.equal(replaceResponsive(lazy,0,url,{src:file},true),`<p><img data-src="x" src='${file}' class=a></p>`)
})

test('blockPictures keeps the original fields used by the parent',()=>{
 const p=blockPictures(wpImage)[0]
 for(const k of ['src','alt','loc','responsive'])assert.ok(k in p,k)
 assert.equal(p.responsive,false)
})

test('applySource is one undo step and refuses stale targets',async()=>{
 const {JSDOM}=await import('jsdom')
 const dom=new JSDOM('<!doctype html><body></body>')
 for(const k of ['window','document','navigator','Node','HTMLElement','Element','getComputedStyle','MutationObserver'])
  if(!(k in globalThis)||k==='window'||k==='document')Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})
 const {getSchema}=await import('@tiptap/react')
 const {default:StarterKit}=await import('@tiptap/starter-kit')
 const {fidelityExtensions}=await import('../fidelity.js')
 const {EditorState}=await import('@tiptap/pm/state')
 const {history,undo,redo,undoDepth}=await import('@tiptap/pm/history')
 const schema=getSchema([StarterKit,...fidelityExtensions()])
 const doc=schema.node('doc',null,[schema.node('paragraph',null,[schema.text('前')]),schema.node('olwRaw',{source:wpImage})])
 const view={state:EditorState.create({schema,doc,plugins:[history()]}),dispatch(tr){this.state=this.state.apply(tr)}}
 const pos=doc.child(0).nodeSize
 // a text edit just before, inside the history merge window
 view.dispatch(view.state.tr.insertText('x',1))
 const target={pos:pos+1,index:0,source:wpImage,src:url}
 const next=patchDetails(wpImage,0,url,{alt:'新'})
 assert.equal(applySource(view,target,next),true)
 assert.equal(view.state.doc.nodeAt(pos+1).attrs.source,next)
 view.dispatch(view.state.tr.insertText('y',1))
 assert.equal(undoDepth(view.state),3)
 undo(view.state,tr=>view.dispatch(tr))
 undo(view.state,tr=>view.dispatch(tr))
 assert.equal(view.state.doc.nodeAt(pos+1).attrs.source,wpImage)
 assert.equal(view.state.doc.child(0).textContent,'x前')
 redo(view.state,tr=>view.dispatch(tr))
 assert.equal(view.state.doc.nodeAt(pos+1).attrs.source,next)
 assert.equal(applySource(view,target,next),false) // source no longer matches target
 assert.equal(applySource(view,{...target,pos:0},next),false)
})
