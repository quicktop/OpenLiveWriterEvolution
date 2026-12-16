import test from 'node:test'
import assert from 'node:assert/strict'
import {splitImages,resolveImages} from '../parts.js'
import {preferences} from '../preferences.js'
test('attachments round trip, preview only and upload',async()=>{
 const path='attachments/'+'e'.repeat(64)+'.webp'
 const html="<!--"+path+"-->\r\n<IMG SRC='"+path+"'><img src="+path+">"
 const parts=splitImages(html)
 assert.equal(parts.join(''),html)
 assert.equal(parts[1],path)
 assert.equal(parts[3],path)
 let reads=0
 const hydrated=await resolveImages(html,async()=>{reads++;return 'data:image/webp;base64,QQ=='})
 assert.equal(reads,1)
 assert.equal(hydrated.split('base64').length,3)
 const published=parts.map((p,i)=>i%2?'https://example.invalid/test.webp':p).join('')
 assert.equal(published.split('https://').length,3)
 for(const bad of ['attachments/../test.png','attachments/abc.jpg',path+'?foo'])assert.throws(()=>splitImages('<img src="'+bad+'">'))
})
test('paste format preferences are validated',()=>{
 const get=v=>preferences({getItem:()=>JSON.stringify(v)})
 for(const format of ['jpeg','png','webp'])assert.equal(get({format}).format,format)
 assert.equal(get({format:'exe'}).format,'png')
 assert.equal(get({quality:101}).quality,90)
})
