import test from 'node:test'
import assert from 'node:assert/strict'
import {outputSize,sourceRect,needsCanvas,markLayout,drawMark,buildRequest,isMissingCommand,normalizePreset,loadPresets,savePreset,deletePreset,PRESET_KEY,BUILTIN_PRESETS,acceptFile,altFromName,publishAttrs,memoryBackend,originalStore,digest,LIMITS} from '../picture-tools.js'

const PNG='data:image/png;base64,iVBORw0KGgo='
const storage=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),m}}

test('output size never upscales and respects limits',()=>{
 assert.deepEqual(outputSize(800,600,1200),{width:800,height:600})
 assert.deepEqual(outputSize(4000,3000,1000),{width:1000,height:750})
 assert.deepEqual(outputSize(100,20000,100),{width:40,height:8192})
 const big=outputSize(8192,8192,8192);assert.ok(big.width*big.height<=LIMITS.maxPixels)
 assert.equal(outputSize(0,10,10),null)
 assert.equal(outputSize(500,500,'abc').width,500)
})
test('crop and rotation rectangle',()=>{
 assert.deepEqual(sourceRect(1000,500,50,1),{sx:250,sy:125,sw:500,sh:250,width:250,height:500,turn:1})
 assert.equal(sourceRect(10,10,100,-1).turn,3)
 assert.equal(needsCanvas(100,0),false);assert.equal(needsCanvas(100,4),false);assert.equal(needsCanvas(99,0),true);assert.equal(needsCanvas(100,2),true)
})
test('watermark layout is relative and drawMark draws once with opacity',()=>{
 const l=markLayout(1000,500,{pos:'br',font:10})
 assert.deepEqual([l.x,l.y,l.px,l.align,l.baseline],[980,480,50,'right','bottom'])
 assert.equal(markLayout(200,200,{pos:'c'}).align,'center')
 const calls=[],ctx={save(){},restore(){},fillText:(...a)=>calls.push(a)}
 drawMark(ctx,100,100,{mark:'',pos:'tl'});assert.equal(calls.length,0)
 drawMark(ctx,100,100,{mark:'© 測試',pos:'tl',opacity:40,color:'#123456',font:5})
 assert.deepEqual(calls,[['© 測試',4,4,92]]);assert.equal(ctx.globalAlpha,.4);assert.equal(ctx.fillStyle,'#123456')
})
test('process_picture request follows contract #7',()=>{
 assert.deepEqual(buildRequest({src:PNG,width:'640',format:'webp',quality:80}),{src:PNG,width:640,format:'webp',quality:80})
 assert.equal(buildRequest({src:PNG,width:10,format:'png',quality:100,mask:PNG}).mask,PNG)
 assert.equal('mask' in buildRequest({src:PNG,width:10,format:'png',quality:1,mask:undefined}),false)
 assert.equal(buildRequest({src:PNG,width:99999,format:'png',quality:500}).width,8192)
 for(const bad of [{src:'https://x/a.png',width:1,format:'png',quality:1},{src:PNG,width:1,format:'gif',quality:1},{src:PNG,width:'x',format:'png',quality:1},{src:PNG,width:1,format:'png',quality:1,mask:'data:image/jpeg;base64,AA'}])
  assert.throws(()=>buildRequest(bad),/invalid/)
 assert.equal(isMissingCommand('Command process_picture not found'),true)
 assert.equal(isMissingCommand('invalid width'),false)
})
test('presets / watermark templates persist, normalize and delete',()=>{
 const st=storage()
 assert.deepEqual(loadPresets(st),[])
 st.setItem(PRESET_KEY,'{broken');assert.deepEqual(loadPresets(st),[])
 const p=savePreset(st,{name:' 部落格 ',width:'900',format:'bmp',quality:0,mark:'© me',pos:'zz',color:'red',opacity:200,font:3,original:'data:secret'})
 assert.equal(p.name,'部落格');assert.equal(p.width,900);assert.equal(p.format,'jpeg');assert.equal(p.quality,1);assert.equal(p.pos,'br');assert.equal(p.color,'#ffffff');assert.equal(p.opacity,100)
 assert.doesNotMatch(st.getItem(PRESET_KEY),/secret|original/)
 savePreset(st,{name:'部落格',width:500});assert.equal(loadPresets(st).length,1);assert.equal(loadPresets(st)[0].width,500)
 deletePreset(st,loadPresets(st)[0].id);assert.deepEqual(loadPresets(st),[])
 assert.throws(()=>savePreset(st,{name:'  '}))
 for(const b of BUILTIN_PRESETS)assert.ok(!('mark' in b),'built-in presets must not override watermark')
})
test('file acceptance and alt text',()=>{
 assert.equal(acceptFile({type:'image/webp',size:10}),'')
 assert.equal(acceptFile({type:'image/svg+xml',size:10}),'type')
 assert.equal(acceptFile({type:'image/png',size:LIMITS.fileBytes+1}),'size')
 assert.equal(altFromName('my_trip-photo.JPEG'),'my trip photo')
})
test('published attributes never carry originals or local metadata',()=>{
 const a=publishAttrs({src:PNG,alt:'a',original:'data:image/png;base64,ORIG','data-olw-original':'x',path:'C:/Users/x.png',width:3})
 assert.deepEqual(a,{src:PNG,alt:'a'})
 assert.deepEqual(publishAttrs({src:PNG}),{src:PNG})
})
test('original store is local, keyed by hash, keeps the earliest original and prunes',async()=>{
 assert.equal((await digest('abc')).slice(0,8),'ba7816bf')
 const backend=memoryBackend(),store=originalStore(backend,3)
 await store.remember('data:edit1','data:orig')
 assert.equal(await store.find('data:edit1'),'data:orig')
 await store.remember('data:edit2','data:edit1')
 assert.equal(await store.find('data:edit2'),'data:orig','re-edit keeps first original')
 await store.remember('data:same','data:same');assert.equal(await store.find('data:same'),null)
 const keys=(await backend.all()).map(r=>r.key)
 assert.ok(keys.every(k=>/^[0-9a-f]{64}$/.test(k)),'keys are hashes, not image data')
 for(let i=0;i<5;i++){await store.remember('data:n'+i,'data:o'+i);await new Promise(r=>setTimeout(r,2))}
 assert.equal((await backend.all()).length,3)
 assert.equal(await store.find('data:n4'),'data:o4');assert.equal(await store.find('data:edit1'),null)
 await store.clear();assert.equal((await backend.all()).length,0)
})
