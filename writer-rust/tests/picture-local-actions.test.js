import test from 'node:test'
import assert from 'node:assert/strict'
import {canExportImage, exportLocalImage, imageNameFromRule, seoImageStem} from '../image-export.js'
import {BAKED_TYPES, blurRegion, boxOf, mirrorRect, normalizeAnnotation, pictureRecipe} from '../picture-tools.js'
import {createHistory, recordHistory, redoHistory, undoHistory} from '../picture-history.js'

const attachment = `attachments/${'a'.repeat(64)}.png`
const embedded = 'data:image/png;base64,AAAA'

test('SEO names preserve Unicode, normalize separators and guard Windows file names', () => {
 assert.equal(imageNameFromRule('{article}-{alt}-{seq}', {article:'寫作 入門',alt:'Ａ cover.PNG',index:2}), '寫作-入門-a-cover-002')
 assert.equal(imageNameFromRule('{alt}', {title:'Mountain view'}), 'mountain-view')
 assert.equal(seoImageStem('../CON.png'), 'image-con')
 assert.equal(seoImageStem('COM¹'), 'image-com1')
 assert.equal(seoImageStem('b'.repeat(64)), `image-${'b'.repeat(64)}`)
 const unicode='𠮷'.repeat(41)
 assert.equal(seoImageStem(unicode), '𠮷'.repeat(40))
})

test('named exports use immutable attachment paths and stage embedded bytes without encoding', async () => {
 const calls=[]
 const invoke=async (command,args)=>{
  calls.push([command,args])
  return command==='save_attachment'?attachment:'saved'
 }
 const directory='C:\\Pictures'
 assert.equal(await exportLocalImage(invoke,{src:attachment,directory,name:'My PHOTO.png'}),'saved')
 assert.deepEqual(calls.splice(0),[['export_named_attachment',{src:attachment,directory,name:'my-photo'}]])
 await exportLocalImage(invoke,{src:embedded,directory,name:'整潔'})
 assert.deepEqual(calls.splice(0),[
  ['save_attachment',{src:embedded}],
  ['export_named_attachment',{src:attachment,directory,name:'整潔'}],
 ])
 assert.equal(canExportImage('https://example.test/image.png'),false)
 await assert.rejects(exportLocalImage(invoke,{src:'https://example.test/image.png',directory,name:'image'}),/image/)
 await assert.rejects(exportLocalImage(invoke,{src:embedded,directory:' ',name:'image'}),/invalid-directory/)
 assert.deepEqual(calls,[])
})

test('region blur is a baked rectangular layer preserved by recipes and undo/redo', () => {
 const layer=normalizeAnnotation({type:'blur',id:'b1',x1:.125,y1:.25,x2:.5,y2:.75,size:10,rot:25})
 assert.equal(layer.rot,undefined)
 assert.ok(BAKED_TYPES.includes(layer.type))
 assert.equal(normalizeAnnotation({type:'blur',x1:0,x2:0,y1:0,y2:.5}),null)
 assert.deepEqual(pictureRecipe({}, {annotations:[layer]}).annotations,[layer])
 const history=recordHistory(createHistory({marks:[]}), {marks:[layer]})
 assert.deepEqual(undoHistory(history).present.marks,[])
 assert.deepEqual(redoHistory(undoHistory(history)).present.marks,[layer])
 const calls=[],canvas={},tile={getContext:()=>({
  set filter(value){calls.push(['filter',value])},
  drawImage:(...args)=>calls.push(['sample',...args]),
 })}
 const ctx={clearRect:(...args)=>calls.push(['clear',...args]),drawImage:(...args)=>calls.push(['replace',...args])}
 blurRegion(ctx,canvas,80,40,mirrorRect(boxOf(layer),true,false),layer.size,(w,h)=>{
  assert.deepEqual([w,h],[30,20])
  return tile
 })
 assert.deepEqual(calls,[['filter','blur(1px)'],['sample',canvas,-40,-10],['clear',40,10,30,20],['replace',tile,40,10]])
})
