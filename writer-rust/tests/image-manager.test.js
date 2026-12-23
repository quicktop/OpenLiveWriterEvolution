import test from 'node:test'
import assert from 'node:assert/strict'
import {arrangeImages, attachmentReferences, canGroupImages, editImages, scanImages, storeWatermarks} from '../image-manager.js'

const local = `attachments/${'a'.repeat(64)}.png`

test('edits only targeted attributes and caption text, preserving source around them', ()=>{
  const html = `<!-- wp:image {"id":1} -->
<figure class='wp-block-image'><IMG sRc='${local}' TiTlE=old alt data-extra='ok' /><figcaption class="custom"><em>Before</em></figcaption></figure>
<!-- /wp:image -->
<script>"<img src='fake'>"</script><template><img src="template"></template>`
  const rows = scanImages(html)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].captionText, 'Before')
  assert.equal(editImages(html, rows, new Map()), html)
  const edited = editImages(html, rows, new Map([[rows[0].id,{alt:'a & b',title:'a "quote"',caption:'<new>'}]]))
  assert.equal(edited, html.replace('TiTlE=old alt', 'TiTlE="a &quot;quote&quot;" alt="a &amp; b"').replace('<em>Before</em>', '&lt;new&gt;'))
})

test('adds attributes and caption to standalone images without rewriting the existing tag', ()=>{
  const html = '<IMG src=first.png />'
  const rows = scanImages(html)
  assert.equal(editImages(html, rows, new Map([[0,{title:'',alt:'new',caption:'A & B'}]])),
    '<figure><IMG alt="new" title="" src=first.png /><figcaption>A &amp; B</figcaption></figure>')
  const inline = scanImages('<p>Before <img src=x> after</p>')
  assert.equal(inline[0].canCaption,false)
})

test('reorders whole image blocks and groups contiguous siblings without dropping whitespace or links', ()=>{
  const a = '<figure><img src=x><figcaption>Alpha</figcaption></figure>'
  const b = '<p><a href="b"><img src=b></a></p>'
  const html = `<p>intro</p>${a}\n\t${b}\n<p>end</p>`
  const rows = scanImages(html)
  assert.equal(canGroupImages(html, rows),true)
  assert.equal(arrangeImages(html, rows.toReversed()),`<p>intro</p>${b}\n\t${a}\n<p>end</p>`)
  assert.match(arrangeImages(html,rows,true),/olw-image-gallery[^>]*><figure>/)
  const blocks = `${a}<!-- wp:image -->${b}`
  assert.equal(arrangeImages(blocks,scanImages(blocks).toReversed()),blocks)
})

test('keeps attachment references in links and rejects responsive images for watermarking', ()=>{
  const html = `<p><a href="${local}">Link</a><picture><img src="${local}"></picture><img src="${local}" srcset="x 2x"></p>`
  const rows = scanImages(html)
  assert.deepEqual(attachmentReferences(html,rows), [local])
  assert.ok(rows.every(row=>!row.canWatermark))
})

test('watermark changes only successfully saved images to canonical attachment paths', async ()=>{
  const rows = scanImages('<img src=x><img src=y><img src=z>')
  const result = await storeWatermarks(rows, async images=>{
    assert.deepEqual(images.map(i=>i.src),['x','y','z'])
    return [{src:'bitmap'}, {src:'y',error:'decode'}, {src:'other bitmap'}]
  }, async src=>src === 'bitmap' ? local : 'bad')
  assert.equal(result.failed,2)
  assert.equal(editImages('<img src=x><img src=y><img src=z>',rows,result.patches), `<img src="${local}"><img src=y><img src=z>`)
})

test('never rewrites a caption that holds another picture', ()=>{
  const html = '<figure><img src=a><figcaption>see <img src=b> end</figcaption></figure>'
  const rows = scanImages(html)
  assert.deepEqual(rows.map(row=>row.canCaption), [false,false])
  assert.equal(rows[0].captionImage, true)
  assert.equal(editImages(html, rows, new Map([[rows[0].id,{caption:'new'}],[rows[1].id,{alt:'B'}]])),
    '<figure><img src=a><figcaption>see <img alt="B" src=b> end</figcaption></figure>')
})

test('adds attributes after the tag name as written', ()=>{
  const html = '<image src=x><IMG\r\nsrc=y>'
  const rows = scanImages(html)
  assert.equal(editImages(html, rows, new Map(rows.map(row=>[row.id,{alt:'n'}]))),
    '<image alt="n" src=x><IMG alt="n"\r\nsrc=y>')
})

test('batch edits leave unselected duplicates, links and captions byte for byte', ()=>{
  const first = '<figure><a href="/one"><img src=same alt=one></a><figcaption>See <a href="/more">more</a></figcaption></figure>'
  const second = '<p><a href="/two"><img src=same alt=two></a></p>'
  const rows = scanImages(first+second)
  assert.equal(rows[0].richCaption, true)
  assert.equal(editImages(first+second, rows, new Map([[rows[1].id,{alt:'new',title:'T',src:local}]])),
    first+`<p><a href="/two"><img title="T" src="${local}" alt="new"></a></p>`)
})
