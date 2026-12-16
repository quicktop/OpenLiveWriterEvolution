import test from 'node:test'
import assert from 'node:assert/strict'
import {resolveImages} from '../parts.js'

test('preview resolves 300 images in order, limits concurrent reads and leaves missing files intact', async()=>{
 const paths=Array.from({length:30},(_,i)=>'attachments/'+i.toString(16).padStart(64,'0')+'.png')
 const markup=fn=>Array.from({length:300},(_,i)=>'<img src="'+fn(paths[i%30])+'">').join('')
 let active=0,peak=0,calls=0
 const result=await resolveImages(markup(p=>p),async p=>{
   calls++;peak=Math.max(peak,++active)
   await new Promise(resolve=>setTimeout(resolve,1))
   active--
   if(p===paths[2])throw Error('missing')
   return 'local-'+p
 })
 assert.equal(calls,30)
 assert.equal(peak,4)
 assert.equal(result,markup(p=>p===paths[2]?p:'local-'+p))
})
