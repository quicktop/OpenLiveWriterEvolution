import test from 'node:test'
import assert from 'node:assert/strict'
import {arrangeImages, canGroupImages, editImages, scanImages} from '../image-manager.js'

function addCaptions(html) {
  const rows = scanImages(html)
  return editImages(html, rows, new Map(rows.map((row, i)=>[row.id, {caption:'cap'+i}])))
}

test('adjacent images reopen as separate figures with their own captions', ()=>{
  const a = '<img src="a.png">'
  const b = '<img src="b.png">'
  const html = addCaptions(a+b)
  assert.deepEqual(scanImages(html).map(row=>row.captionText), ['cap0','cap1'])
  assert.equal(html, `<figure>${a}<figcaption>cap0</figcaption></figure><figure>${b}<figcaption>cap1</figcaption></figure>`)
})

test('captioned paragraphs reopen and move as whole figures', ()=>{
  const a = '<p><img src="a.png"></p>'
  const b = '<p class="pic"> <a href="/b"><img src="b.png"></a> </p>'
  const html = addCaptions(a+'\n'+b)
  const rows = scanImages(html)
  assert.deepEqual(rows.map(row=>row.captionText), ['cap0','cap1'])
  assert.ok(canGroupImages(html, rows))
  const reversed = `<figure>${b}<figcaption>cap1</figcaption></figure>\n<figure>${a}<figcaption>cap0</figcaption></figure>`
  assert.equal(arrangeImages(html, rows.toReversed()), reversed)
  const gallery = arrangeImages(html, rows.toReversed(), true)
  assert.ok(gallery.includes('olw-image-gallery') && gallery.endsWith(reversed+'</div>'))
  assert.ok(canGroupImages(gallery, scanImages(gallery)))
})

test('replacement preserves linked paragraphs, rich captions and surrounding markup', ()=>{
  const rich = '<figure class="wp-block-image"><p><a href="/full"><img src="a"></a></p><figcaption><em>A</em> &amp; <a href="/info">B</a></figcaption></figure>'
  const html = '<!-- wp:image -->'+rich+'<!-- /wp:image --><p>other</p>'
  const rows = scanImages(html)
  assert.ok(rows[0].richCaption)
  const edited = editImages(html, rows, new Map([[rows[0].id, {src:'new?a=1&b=2', caption:'A & B'}]]))
  assert.equal(edited, html.replace('src="a"', 'src="new?a=1&amp;b=2"'))
  assert.equal(scanImages(edited)[0].captionText, 'A & B')
})

test('mixed adjacent blocks survive repeated edits in either selection order', ()=>{
  const html = '<img src=a><p><img src=b></p><a href="/c"><img src=c></a><figure><p><img src=d></p></figure>'
  const rows = scanImages(html)
  const captions = rows.map(row=>row.src+' <&> " \u5716')
  const patches = new Map(rows.map((row,i)=>[row.id,{caption:captions[i]}]))
  const edited = editImages(html, rows.toReversed(), patches)
  assert.equal(edited, editImages(html, rows, patches))
  const reopened = scanImages(edited)
  assert.deepEqual(reopened.map(row=>row.captionText), captions)
  assert.ok(canGroupImages(edited, reopened))
  assert.equal(addCaptions(edited), addCaptions(html))
})

test('ambiguous paragraphs and figures are left untouched', ()=>{
  for (const html of [
    '<figure><p>intro<img src=a></p></figure>',
    '<figure><p><img src=a><img src=b></p></figure>',
    '<figure><p><img src=a></p><p>body</p></figure>',
    '<figure><p><img src=a></p><figcaption>see <img src=b></figcaption></figure>',
    '<figure><p><img src=a></figure>',
  ]) {
    assert.ok(scanImages(html).every(row=>!row.canCaption))
    assert.equal(addCaptions(html), html)
  }
})
