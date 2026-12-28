// New clipboard files while SQLite works and IndexedDB is broken. Synthetic data only: the real
// clipboard functions of ui.jsx run against in-memory stubs of the native commands.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {newToWriter} from '../fresh-paste.js'
import {hybridOriginals,memoryBackend,originalStore,ORIGINAL_UNAVAILABLE} from '../picture-tools.js'

const url=(text,type='png')=>`data:image/${type};base64,${Buffer.from(text).toString('base64')}`
const sha=src=>createHash('sha256').update(Buffer.from(src.split(',')[1],'base64')).digest('hex')
const pathOf=src=>`attachments/${sha(src)}.${src.slice(11,src.indexOf(';')).replace('jpeg','jpg')}`
const unavailable={message:ORIGINAL_UNAVAILABLE}

/** In-memory native side: originals (first entry wins) and the attachment folder. */
function nativeSide(){
 const n={db:new Map(),files:new Set(),writes:[],output:src=>url('processed '+src,'webp'),fail:{}}
 n.invoke=async(cmd,args)=>{
  if(n.fail[cmd])throw n.fail[cmd]
  if(cmd==='get_original')return n.db.get(args.src)??null
  if(cmd==='keep_original'){
   n.writes.push(args)
   if(n.db.has(args.src))return false
   n.db.set(args.src,args.original);return true
  }
  if(cmd==='image_inventory')return {files:Object.fromEntries([...n.files].map(p=>[p,{}])),missing:args.references.filter(p=>!n.files.has(p))}
  if(cmd==='process_picture')return n.output(args.request.src)
  if(cmd==='save_attachment'){n.files.add(pathOf(args.src));return pathOf(args.src)}
  throw Error('Unexpected '+cmd)
 }
 return n
}
const brokenBackend=()=>{const fail=async()=>{throw Error('indexedDB')};return {get:fail,put:fail,del:fail,all:fail}}
const recipe={version:1}

for(const saved of [undefined,recipe])test(`a proven new source is kept in SQLite without IndexedDB (${saved?'with':'without'} recipe)`,async()=>{
 const n=nativeSide(),src=url('new '+!!saved),out=url('out')
 const store=hybridOriginals(n.invoke,originalStore(brokenBackend()))
 await store.remember(out,src,saved,{isNew:newToWriter(n.invoke,src)})
 assert.deepEqual(n.writes,[{src:out,original:src}])
 assert.equal(await store.find(out),src)
})

test('a caller without the check keeps the existing protection',async()=>{
 const n=nativeSide(),store=hybridOriginals(n.invoke,originalStore(brokenBackend()))
 await assert.rejects(store.remember(url('out'),url('plain')),unavailable)
 await assert.rejects(store.remember(url('out'),url('plain'),recipe),unavailable)
 assert.deepEqual(n.writes,[])
})

test('unknown sources write nothing: known attachment, exported name, failed or odd inventory',async()=>{
 const src=url('edited earlier'),hex=sha(src)
 const cases=[
  [n=>n.files.add(pathOf(src))],
  [()=>{},`post-${hex.slice(0,12)}.png`],
  [n=>{n.fail.image_inventory='disk'}],
  [n=>{const invoke=n.invoke;n.invoke=async(cmd,args)=>cmd==='image_inventory'?null:invoke(cmd,args)}],
  [n=>{const invoke=n.invoke;n.invoke=async(cmd,args)=>cmd==='image_inventory'?{files:{},missing:[]}:invoke(cmd,args)}],
 ]
 for(const [setup,name] of cases){
  const n=nativeSide();setup(n)
  const store=hybridOriginals(n.invoke,originalStore(brokenBackend()))
  await assert.rejects(store.remember(url('out'),src,recipe,{isNew:newToWriter(n.invoke,src,name)}),unavailable)
  assert.deepEqual(n.writes,[])
 }
 assert.equal(await newToWriter(nativeSide().invoke,'https://example.test/a.png')(),false)
})

test('a later paste checks the current attachment inventory again',async()=>{
 const n=nativeSide(),src=url('became an attachment')
 assert.equal(await newToWriter(n.invoke,src)(),true)
 n.files.add(pathOf(src))
 assert.equal(await newToWriter(n.invoke,src)(),false)
})

test('a failed SQLite lookup for the processed result prevents writing',async()=>{
 const n=nativeSide(),out=url('unreadable result')
 const store=hybridOriginals(async(cmd,args)=>{
  if(cmd==='get_original'&&args.src===out)throw Error('disk')
  return n.invoke(cmd,args)
 },originalStore(brokenBackend()))
 await assert.rejects(store.remember(out,url('fresh input'),undefined,{isNew:async()=>true}),unavailable)
 assert.deepEqual(n.writes,[])
})

test('SQLite read failures still stop a new paste before anything else is asked',async()=>{
 for(const error of ['disk','database is locked','missing']){
  const n=nativeSide();n.fail.get_original=error
  const store=hybridOriginals(n.invoke,originalStore(memoryBackend()))
  await assert.rejects(store.remember(url('out'),url('busy'),undefined,{isNew:()=>assert.fail('not consulted')}),unavailable)
  assert.deepEqual(n.writes,[])
 }
})

test('earlier originals win for new pastes, from SQLite or a readable fallback',async()=>{
 const first=url('first'),edit=url('edit'),out=url('out'),never=()=>assert.fail('not consulted')
 const a=nativeSide();a.db.set(edit,first)
 await hybridOriginals(a.invoke,originalStore(brokenBackend())).remember(out,edit,undefined,{isNew:never})
 assert.deepEqual(a.writes,[{src:out,original:first}])
 const b=nativeSide(),local=originalStore(memoryBackend())
 await local.remember(edit,first)
 await hybridOriginals(b.invoke,local).remember(out,edit,undefined,{isNew:never})
 assert.deepEqual(b.writes,[{src:out,original:first}])
})

test('an existing original of the result is never replaced',async()=>{
 const n=nativeSide(),src=url('another source'),out=url('shared output'),first=url('kept first')
 n.db.set(out,first)
 await hybridOriginals(n.invoke,originalStore(brokenBackend())).remember(out,src,undefined,{isNew:newToWriter(n.invoke,src)})
 assert.equal(n.db.get(out),first)
})

test('without the SQLite commands, or when SQLite cannot write, the failure is reported',async()=>{
 const src=url('old build'),yes=async()=>true
 const old=hybridOriginals(async cmd=>{throw Error(`Command ${cmd} not found`)},originalStore(brokenBackend()))
 await assert.rejects(old.remember(url('out'),src,recipe,{isNew:yes}),unavailable)
 const noKeep=hybridOriginals(async cmd=>{if(cmd==='get_original')return null;throw Error(`Command ${cmd} not found`)},originalStore(brokenBackend()))
 await assert.rejects(noKeep.remember(url('out'),src,recipe,{isNew:yes}),/indexedDB/)
 const n=nativeSide();n.fail.keep_original='disk'
 await assert.rejects(hybridOriginals(n.invoke,originalStore(brokenBackend())).remember(url('out'),src,recipe,{isNew:yes}),e=>e==='disk')
})

// ---- ui.jsx clipboard path -----------------------------------------------------------------
const dom=new JSDOM('<!doctype html>',{url:'http://localhost/'}),g=globalThis
for(const k of ['window','document','navigator','localStorage','FileReader','File','Event','HTMLElement','Node','Element'])
 Object.defineProperty(g,k,{configurable:true,writable:true,value:dom.window[k]})
dom.window.HTMLCanvasElement.prototype.getContext=()=>new Proxy({},{get:(t,k)=>t[k]??(k==='getImageData'?()=>({data:[0,0,0,255]}):()=>{}),set:(t,k,v)=>{t[k]=v;return true}})
dom.window.HTMLCanvasElement.prototype.toDataURL=()=>url('canvas png')
g.Image=class{set src(v){this.width=this.naturalWidth=1600;this.height=this.naturalHeight=1200;setTimeout(()=>this.onload?.())}}
g.indexedDB={open(){throw Error('indexedDB')}}
g.__invoke=(...a)=>g.__native.invoke(...a)

const root=join(dirname(fileURLToPath(import.meta.url)),'..'),ui=readFileSync(join(root,'ui.jsx'),'utf8')
const from=ui.indexOf('async function fromClipboard('),to=ui.indexOf('const ArticleImage=')
assert.ok(from>0&&to>from,'clipboard functions found in ui.jsx')
const storeImage=ui.match(/^const storeImage=.*$/m)[0]
const bundle=await build({
 stdin:{contents:`import {invoke} from '@tauri-apps/api/core'
import {optimizeClipboard} from './image-optimizer.js'
import {newToWriter} from './fresh-paste.js'
import {workflowOptions} from './image-workflow.js'
import {imagePreferences,exportStem,clipboardOptions,exportClipboardCopy} from './preferences.js'
import {autoPaste,originalStore,readFile,loadImage} from './Picture.jsx'
import {isAttachment} from './parts.js'
${storeImage}
${ui.slice(from,to)}
export {fromClipboard,persistClipboard,pasteImageError}`,resolveDir:root,loader:'jsx'},
 bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},
 define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
 plugins:[{name:'tauri',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri',namespace:'stub'}))
  b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const invoke=(...a)=>globalThis.__invoke(...a)'}))
 }}]
})
const M=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))
test.after(()=>dom.window.close())

const file=(text,name='image.png',type='image/png')=>new dom.window.File([text],name,{type})
test('clipboard errors distinguish damaged originals, damaged libraries and temporary failures',()=>{
 const en=(_,e)=>e
 assert.match(M.pasteImageError(Error('damaged-original'),en),/source file/)
 assert.match(M.pasteImageError(Error('damaged-library'),en),/Backups and restore/)
 assert.match(M.pasteImageError(Error('original-unavailable'),en),/Try again/)
 assert.equal(M.pasteImageError(Error('decode'),en),'')
})
function start(){localStorage.clear();return g.__native=nativeSide()}
const autoPreset=()=>localStorage.setItem('olw.picture.autopaste',JSON.stringify({enabled:true,preset:'web800'}))

test('pasting a new JPEG converts it, keeps its original, and works again on a second paste',async()=>{
 const n=start(),src=url('jpeg shot','jpeg'),out=n.output(src)
 for(let i=0;i<2;i++){
  const {src:path}=await M.fromClipboard(file('jpeg shot','photo.jpg','image/jpeg'))
  assert.equal(path,pathOf(out))
 }
 assert.equal(n.db.get(out),src)
 assert.ok(n.files.has(pathOf(src)),'the original is an attachment too')
})

test('pasting a new screenshot applies the preset (thumbnail) and keeps the original',async()=>{
 const n=start(),src=url('screenshot');autoPreset()
 const {src:path}=await M.fromClipboard(file('screenshot'))
 assert.equal(path,pathOf(n.output(src)))
 assert.equal(n.db.get(n.output(src)),src)
})

test('after a restart, repeating a recorded paste is recognized through SQLite',async()=>{
 const n=start(),src=url('restart','jpeg')
 n.db.set(n.output(src),src);n.files.add(pathOf(src))
 assert.equal((await M.fromClipboard(file('restart','a.jpg','image/jpeg'))).src,pathOf(n.output(src)))
})

test('an attachment pasted back as a file is not recorded as an original',async()=>{
 const n=start(),known=url('edited picture','jpeg');n.files.add(pathOf(known))
 await assert.rejects(M.fromClipboard(file('edited picture','x.jpg','image/jpeg')),unavailable)
 assert.deepEqual(n.writes,[])
 // The preset path falls back to the unchanged picture, as before.
 const png=url('edited png');n.files.add(pathOf(png));autoPreset()
 assert.equal((await M.fromClipboard(file('edited png'))).src,pathOf(png))
 assert.deepEqual(n.writes,[])
})

test('embedded HTML images stay unknown and keep the existing protection',async()=>{
 const n=start()
 await assert.rejects(M.persistClipboard(url('embedded','jpeg')),unavailable)
 assert.deepEqual(n.writes,[])
})

test('automatic format selection keeps the original of a new paste',async()=>{
 const n=start(),src=url('auto shot','jpeg')
 localStorage.setItem('writer.image-workflows',JSON.stringify({active:'w',sites:{},workflows:[{id:'w',name:'Auto',format:'auto'}]}))
 assert.equal((await M.fromClipboard(file('auto shot','b.jpg','image/jpeg'))).src,pathOf(url('canvas png')))
 assert.equal(n.db.get(url('canvas png')),src)
})
