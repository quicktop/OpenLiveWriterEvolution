import test from 'node:test'
import assert from 'node:assert/strict'
import {ChangeSet} from '@codemirror/state'
import {normalize,sourceChange,preview} from '../format.js'
import {JSDOM} from 'jsdom'
import purifier from 'dompurify'

test('only selected content changes, including mixed newlines and UTF-16 offsets',()=>{
 const before='<!-- wp:paragraph -->\r\n<P>圖😀</P>\n<!--more-->\r'
 const text=normalize(before)
 const offset=text.indexOf('圖')
 const changes=ChangeSet.of([{from:offset,to:offset+1,insert:'新圖'},{from:text.length,insert:'\n尾'}],text.length)
 assert.equal(sourceChange(before,changes),before.replace('圖','新圖')+'\r\n尾')
})
test('preview omits executable content and link targets',()=>{
 const clean=purifier(new JSDOM('').window)
 const doc=preview('<script>bad()</script><a href="https://example.com">測試</a><iframe></iframe><img onerror="bad()">',clean.sanitize)
 assert.match(doc,/測試/)
 assert.doesNotMatch(doc,/bad\(|href=|iframe/)
 assert.match(doc,/default-src 'none'/)
})

test('preview opens nested web links through the host only',async()=>{
 const {previewLinks,bindPreviewLinks}=await import('../hyperlinks.js')
 const {window}=new JSDOM('')
 globalThis.document=window.document
 globalThis.window=window
 try {
  const calls=[]
  window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>calls.push([cmd,args])}
  const html=previewLinks('<a href="https://example.test/a?b=1&amp;c=2#x"><strong>go</strong></a><a href="javascript:bad()">bad</a><a data-olw-url="https://fake.test">fake</a><a href="file:///C:/test">local</a>')
  const doc=new JSDOM(preview(html,purifier(window).sanitize)).window.document
  assert.equal(doc.querySelectorAll('[data-olw-url]').length,1)
  assert.equal(doc.querySelector('[href]'),null)
  bindPreviewLinks(doc)
  doc.querySelector('strong').click()
  doc.querySelector('a').dispatchEvent(new window.KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
  assert.deepEqual(calls,Array(2).fill(['open_hyperlink',{link:'https://example.test/a?b=1&c=2#x'}]))
 } finally { delete globalThis.document; delete globalThis.window }
})
