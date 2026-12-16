import test from 'node:test'
import assert from 'node:assert/strict'
import {clipboardOptions,exportClipboardCopy,imagePreferences,preferences,preferencesKey} from '../preferences.js'

const storage=value=>({getItem:key=>{
 assert.equal(key,preferencesKey)
 return JSON.stringify(value)
}})

test('legacy keys and editor settings retain their existing shape',()=>{
 assert.deepEqual(preferences(storage({format:'jpeg',quality:75,wrap:false,size:24})),
   {format:'jpeg',quality:75,wrap:false,size:24})
 assert.deepEqual(preferences({getItem:()=>'{'}),{format:'png',quality:90,wrap:true,size:17})
})

test('site overrides inherit current defaults and preserve explicit off values',async()=>{
 const saved=storage({
   format:'webp',quality:71,width:1600,stripExif:true,linkOriginal:true,
   exportDirectory:'D:\\Images',exportName:'剪貼簿',
   sites:{siteA:{format:'avif',width:null,stripExif:false,exportDirectory:''},
     siteB:{format:'bad',quality:103,width:-5,linkOriginal:false}}
 })
 assert.deepEqual(await clipboardOptions('siteA',saved),{
   format:'avif',quality:71,width:null,stripExif:false,linkOriginal:true,
   exportDirectory:'',exportName:'剪貼簿'
 })
 assert.equal((await clipboardOptions('siteB',saved)).linkOriginal,false)
 assert.equal((await clipboardOptions('siteB',saved)).width,1600)
 assert.equal((await clipboardOptions('missing',saved)).format,'webp')
 assert.deepEqual(Object.keys(imagePreferences(saved).sites),['siteA','siteB'])
})

test('profiles do not use inherited object properties',async()=>{
 const saved=storage({format:'jpeg',sites:JSON.parse('{"__proto__":{"format":"avif"}}')})
 assert.equal((await clipboardOptions('constructor',saved)).format,'jpeg')
 assert.equal((await clipboardOptions('__proto__',saved)).format,'avif')
 assert.equal({}.format,undefined)
})

test('export is optional and passes the canonical attachment path to Rust',async()=>{
 const src='attachments/'+'a'.repeat(64)+'.png'
 const calls=[]
 const invoke=(...args)=>{calls.push(args);return 'D:\\Images\\clipboard.png'}
 assert.equal(await exportClipboardCopy(invoke,src,{}),null)
 assert.equal(await exportClipboardCopy(invoke,src,{exportDirectory:'D:\\Images',exportName:'clipboard'}),
   'D:\\Images\\clipboard.png')
 assert.deepEqual(calls,[['export_named_attachment',{src,directory:'D:\\Images',name:'clipboard'}]])
 await assert.rejects(exportClipboardCopy(async()=>{throw Error('disk')},src,{exportDirectory:'D:\\Images'}),/disk/)
})
