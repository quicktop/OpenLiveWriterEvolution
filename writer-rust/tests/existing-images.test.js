import test from 'node:test'
import assert from 'node:assert/strict'
import {blockPictures,patchPicture,editingSource} from '../existing-images.js'
import {splitImages} from '../parts.js'
const url='https://example.org/one.png?a&b',file='attachments/'+'a'.repeat(64)+'.webp'
const source='<!-- wp:gallery -->\r\n<figure><a href="/full"><IMG ALT="A &amp; B" SRC = \'https://example.org/one.png?a&amp;b\' width="700" title="Keep" /></a><figcaption>圖說</figcaption><img src="'+url+'" alt="two"></figure><!-- /wp:gallery -->'
test('change just one occurrence inside a linked Gutenberg figure',()=>{
 assert.equal(blockPictures(source).length,2)
 const edited=patchPicture(source,0,url,{src:file,alt:'A & B'})
 assert.equal(edited,source.replace('https://example.org/one.png?a&amp;b',file))
 assert.equal(splitImages(edited)[1],file)
 assert.equal(blockPictures(edited)[0].src,file)
 assert.equal(patchPicture(source,1,url,{src:file}),source.replace(url,file))
})
test('alt can be added, escaped or cleared without rewriting markup',()=>{
 const input='<img src=https://example.org/p.jpg>'
 const alt='a "quote" & <b>'
 const changed=patchPicture(input,0,blockPictures(input)[0].src,{src:file,alt})
 assert.equal(blockPictures(changed)[0].alt,alt)
 assert.equal(patchPicture(changed,0,file,{src:file,alt:''}),'<img alt="" src='+file+'>')
})
test('ignore templates and scripts and refuse mismatched or responsive edits',()=>{
 assert.equal(blockPictures('<template>'+source+'</template><script>'+source+'</script>').length,0)
 for(const html of ['<picture>'+source+'</picture>',source.replace('ALT=', 'srcset="foo 1x" ALT=')])assert.throws(()=>patchPicture(html,0,url,{src:file}))
 assert.throws(()=>patchPicture(source,1,'stale',{src:file}))
 assert.throws(()=>patchPicture(source,1,url,{src:'data:evil'}))
})
test('cached WebP, local attachments and explicitly approved HTTPS downloads',async()=>{
 const calls=[],invoke=async (...args)=>{calls.push(args);return 'download'}
 const cache=new Map([[url,'data:image/webp;base64,AAAA']])
 assert.equal(await editingSource(url,cache,invoke),cache.get(url))
 await assert.rejects(editingSource(url,null,invoke),/consent/)
 assert.equal(calls.length,0)
 await editingSource(file,null,invoke)
 await editingSource(url,null,invoke,null,null,'web')
 assert.deepEqual(calls,[['read_attachment',{src:file}],['article_image',{url,consent:true}]])
})
test('only allow a matched account original and never retry failed transfers',async()=>{
 for(const route of ['sftp','ftps','ftp']){
  const profile={route,urls:[url],accountId:'id'},calls=[]
  const invoke=async(...args)=>{calls.push(args);throw Error('auth')}
  await assert.rejects(editingSource(url+'x',null,invoke,profile,null,'original'),/outside/)
  await assert.rejects(editingSource(url,null,invoke,profile,null,'original'),/auth/)
  assert.deepEqual(calls,[['article_original',{url,accountId:'id',confirm:true}]])
 }
})
