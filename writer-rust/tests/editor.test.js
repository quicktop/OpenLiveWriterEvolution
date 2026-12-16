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
