import test from 'node:test'
import assert from 'node:assert/strict'
import {mapCaret} from '../caret.js'

test('source caret follows repeated formatted text across comments and CJK',()=>{
 const html='<p>中文</p>\n<!--more--><p><strong>中文</strong>abc</p>'
 const doc={descendants(visit){for(const [pos,text] of [[1,'中文'],[6,'中文'],[8,'abc']])visit({isText:true,text},pos)}}
 const index=html.lastIndexOf('中文')+1
 assert.equal(mapCaret(html,doc,index,false),7)
 assert.equal(mapCaret(html,doc,7,true),index)
 assert.equal(mapCaret(html,doc,10,true),html.indexOf('abc')+2)
})
test('no editable text has no caret mapping',()=>{
 assert.equal(mapCaret('<!--more-->',{descendants(){}},2,false),null)
})
