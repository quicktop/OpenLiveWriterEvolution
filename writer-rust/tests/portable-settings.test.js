import {test} from 'node:test'
import assert from 'node:assert/strict'
import {collectSettings,restoreSettings} from '../portable-settings.js'
function storage(init={}){
 const m=new Map(Object.entries(init))
 return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}
}
test('portable settings exclude credentials, recovery and publish state',()=>{
 const s=storage({lang:'en','olw.theme':'dark','writer.preferences':'{"format":"webp","password":"no"}','writer.recovery.a':'private',writerAccount:'id'})
 const data=collectSettings(s)
 assert.deepEqual(Object.keys(data).sort(),['lang','olw.theme','writer.preferences'])
 assert.equal(JSON.stringify(data).includes('password'),false)
 const dest=storage({lang:'zh'})
 restoreSettings(data,dest,true)
 assert.equal(dest.getItem('lang'),'zh')
 assert.equal(dest.getItem('olw.theme'),'dark')
 assert.equal(JSON.parse(dest.getItem('writer.preferences')).format,'webp')
})
test('invalid settings fail before writes, unknown keys cannot overwrite recovery',()=>{
 const s=storage({lang:'zh'})
 assert.throws(()=>restoreSettings({lang:'en','olw.theme':'invalid'},s))
 assert.equal(s.getItem('lang'),'zh')
 restoreSettings({lang:'en','writer.recovery.a':'untrusted'},s)
 assert.equal(s.getItem('writer.recovery.a'),null)
 assert.equal(s.getItem('lang'),'en')
})