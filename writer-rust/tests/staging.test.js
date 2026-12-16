import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import {build} from 'esbuild'

const require=createRequire(import.meta.url)
const {outputFiles}=await build({
 entryPoints:[fileURLToPath(new URL('../Staging.jsx',import.meta.url))],
 bundle:true,write:false,platform:'node',format:'cjs',external:['react'],loader:{'.css':'empty'},
})
const staging={exports:{}}
new Function('module','exports','require',outputFiles[0].text)(staging,staging.exports,require)
const {stagingQueue}=staging.exports

test('queues distinct local sources with their original image ordinals',()=>{
 const a='data:image/png;base64,iVBORw0KGgo='
 const b='attachments/'+'b'.repeat(64)+'.jpg'
 const html=`<p>${b}</p><img src="${a}"><img src="${a}">
  <img src="https://example.invalid/a.png"><img src="${b}">`
 assert.deepEqual(stagingQueue({id:'draft',revision:7,html}),{
  id:'draft',revision:7,files:[{source:a,index:1},{source:b,index:3}],
 })
})

test('rejects unsupported local image sources and allows an empty queue',()=>{
 assert.throws(()=>stagingQueue({html:'<img src="blob:local">'}),/image/)
 assert.deepEqual(stagingQueue({html:'<p>Empty</p>'}).files,[])
})
