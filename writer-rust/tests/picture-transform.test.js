// #3 alpha.24-27: reversible layer transforms (resize, rotate, duplicate, align, snap), magnifier,
// border/shadow presets, white-edge trim and the autoPaste presetId override. Pure helpers only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {normalizeAnnotation,normalizeRotation,hitTest,layerBox,rotatedBox,moveLayer,magnifierLayout,drawAnnotation,pictureRecipe,
 cropToSource,sourceRect,autoPasteSettings,savePreset,saveAutoPaste,saveSiteAutoPaste,BAKED_TYPES,ANNOTATION_TYPES,LIMITS} from '../picture-tools.js'
import {scaleLayer,rotateLayer,canRotate,duplicateLayer,alignLayer,snapTargets,snapMove,drawGuides,drawMagnifier,mirrorLayer,bakeLayers,bakedLayers,
 FRAME_PRESETS,applyFrame,frameOf,trimBounds,cropFromSource,trimCrop} from '../picture-transform.js'
import {createHistory,recordHistory,undoHistory,redoHistory} from '../picture-history.js'

const storage=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}}
const recorder=()=>{const calls=[];return {calls,ctx:new Proxy({},{get(t,k){if(k in t)return t[k];return (...a)=>{calls.push([k,...a])}},set(t,k,v){t[k]=v;calls.push(['='+k,v]);return true}})}}
const near=(a,b,eps=1e-3)=>assert.ok(Math.abs(a-b)<=eps,`${a} ≈ ${b}`)
const rect=(o={})=>normalizeAnnotation({type:'rect',x1:.2,y1:.2,x2:.4,y2:.4,id:'r',...o})

test('rotation is normalized, kept only for rotatable layers and absent when zero',()=>{
 assert.deepEqual([normalizeRotation(190),normalizeRotation(-180),normalizeRotation(360),normalizeRotation('x')],[-170,180,0,0])
 assert.equal(rect({rot:30}).rot,30)
 assert.equal('rot' in rect({rot:0}),false,'old recipes stay byte-identical')
 assert.equal('rot' in normalizeAnnotation({type:'mosaic',x1:.1,y1:.1,x2:.3,y2:.3,rot:45}),false)
 assert.equal(canRotate(rect()),true);assert.equal(canRotate({type:'number'}),false)
 const r=rotateLayer(rect(),45);assert.equal(r.rot,45)
 assert.equal(rotateLayer(r,30,{relative:true}).rot,75)
 assert.equal('rot' in rotateLayer(r,0),false)
})

test('rotated layers draw around their centre and hit-test in their own frame',()=>{
 const {calls,ctx}=recorder()
 drawAnnotation(ctx,1000,1000,rect({rot:90}))
 const names=calls.map(c=>c[0])
 assert.ok(names.indexOf('rotate')>-1&&names.indexOf('rotate')<names.indexOf('strokeRect'))
 near(calls.find(c=>c[0]==='rotate')[1],Math.PI/2)
 const tr=calls.find(c=>c[0]==='translate');near(tr[1],300);near(tr[2],300)
 // A thin horizontal bar rotated 90° is hit along the vertical axis only.
 const bar=normalizeAnnotation({type:'highlight',x1:.1,y1:.48,x2:.9,y2:.52,id:'b',rot:90})
 assert.equal(hitTest([bar],.5,.15)?.id,'b');assert.equal(hitTest([bar],.15,.5),null)
 const box=rotatedBox(bar,1000,1000);near(box.w,.04);near(box.h,.8)
})

test('scaleLayer resizes around the centre, stays inside and scales text by size',()=>{
 const big=scaleLayer(rect(),2);near(big.x1,.1);near(big.x2,.5);near(big.y1,.1);near(big.y2,.5)
 const edge=scaleLayer(normalizeAnnotation({type:'rect',x1:.8,y1:.4,x2:.95,y2:.6,id:'e'}),3)
 assert.ok(edge.x2<=1&&edge.x1>=0,'clamped factor keeps it inside');near(edge.x2,1)
 assert.equal(scaleLayer(rect(),.001).x1,.2,'too small leaves the layer unchanged')
 const text=normalizeAnnotation({type:'text',x1:.3,y1:.3,text:'hi',size:4})
 assert.equal(scaleLayer(text,1.5).size,6);assert.equal(scaleLayer(text,1.5).x1,.3)
 const pen=normalizeAnnotation({type:'pen',points:[[.2,.2],[.3,.3],[.4,.2]],id:'p'})
 const p2=scaleLayer(pen,.5);near(p2.points[0][0],.25);near(p2.x2,.35)
})

test('duplicateLayer copies above the original with a new id and respects the limit',()=>{
 const list=[rect(),normalizeAnnotation({type:'arrow',x1:.1,y1:.1,x2:.5,y2:.5,id:'a'})]
 const r=duplicateLayer(list,'r')
 assert.equal(r.list.length,3);assert.equal(r.list[1].id,r.id);assert.notEqual(r.id,'r')
 near(r.list[1].x1,.22);assert.equal(r.list[0],list[0],'original untouched')
 const corner=[normalizeAnnotation({type:'rect',x1:.9,y1:.9,x2:1,y2:1,id:'c'})]
 near(duplicateLayer(corner,'c').list[1].x1,.88,1e-6)
 const full=Array.from({length:LIMITS.annotations},(_,i)=>rect({id:'x'+i}))
 assert.equal(duplicateLayer(full,'x0').id,'')
 assert.equal(duplicateLayer(list,'missing').id,'')
})

test('alignLayer lines the drawn bounds up with picture edges and centre',()=>{
 const a=rect()
 near(alignLayer(a,'left').x1,0);near(alignLayer(a,'right').x2,1)
 near(alignLayer(a,'center').x1,.4);near(alignLayer(a,'middle').y1,.4)
 near(alignLayer(a,'bottom').y2,1);near(alignLayer(a,'top').y1,0)
 assert.equal(alignLayer(a,'nope'),a)
})

test('snapMove snaps edges and centres to the picture and other layers within tolerance',()=>{
 const list=[rect(),normalizeAnnotation({type:'rect',x1:.6,y1:.72,x2:.8,y2:.9,id:'o'})]
 const t=snapTargets(list,'r');assert.ok(t.x.includes(.6)&&t.y.includes(.9)&&t.x.includes(.5))
 const box=layerBox(list[0])
 // Centre .3 moved by .195 → .495, snaps to the picture centre .5.
 const s=snapMove(box,.195,.318,t,.012);near(s.dx,.2);assert.deepEqual(s.guides.x,[.5])
 // Bottom edge .4+.318=.718 snaps to the other layer's top .72; y guide shown.
 near(s.dy,.32);assert.deepEqual(s.guides.y,[.72])
 const free=snapMove(box,.13,.13,t,.001);assert.deepEqual([free.dx,free.dy,free.guides],[.13,.13,{x:[],y:[]}])
 const {calls,ctx}=recorder();drawGuides(ctx,100,50,s.guides)
 assert.deepEqual(calls.filter(c=>c[0]==='lineTo').map(c=>c.slice(1)),[[50,50],[100,36]])
})

test('magnifier layers normalize, lay out a lens inside the picture, move and bake under the mask',()=>{
 assert.ok(ANNOTATION_TYPES.includes('magnify')&&BAKED_TYPES.includes('magnify'))
 const m=normalizeAnnotation({type:'magnify',x1:.1,y1:.1,x2:.2,y2:.2,id:'m',zoom:9})
 assert.equal(m.zoom,6);near(m.tx,.35);near(m.ty,.15)
 assert.equal(normalizeAnnotation({type:'magnify',x1:.1,y1:.1,x2:.101,y2:.2}),null)
 const L=magnifierLayout({...m,zoom:3},1000,1000)
 near(L.side,100);near(L.r,150);near(L.y,150)
 assert.equal(hitTest([m],m.tx,m.ty)?.part,'tail','lens drags separately');assert.equal(hitTest([m],.15,.15)?.part,'body')
 const moved=moveLayer(m,.1,0,'tail');near(moved.tx,.45);assert.equal(moved.x1,m.x1)
 const lb=layerBox(m);assert.ok(lb.x<=.1&&lb.x+lb.w>=m.tx)
 // Drawn into the pixels (copy region → lens), never into the transparent mask.
 const {calls,ctx}=recorder();drawAnnotation(ctx,100,100,m);assert.equal(calls.length,0)
 const src={}; const r2=recorder();drawMagnifier(r2.ctx,src,1000,1000,m)
 const img=r2.calls.find(c=>c[0]==='drawImage');assert.equal(img[1],src);img.slice(2,6).forEach(v=>near(v,100))
 assert.ok(r2.calls.some(c=>c[0]==='clip'))
 const mir=mirrorLayer(m,true,false);near(Math.min(mir.x1,mir.x2),.8);near(mir.tx,.65);assert.equal(mir.y1,m.y1)
 const r3=recorder();bakeLayers(r3.ctx,src,1000,1000,[rect(),m],{flipX:true})
 near(r3.calls.find(c=>c[0]==='drawImage')[2],800);assert.deepEqual(bakedLayers([rect(),m]).map(a=>a.id),['m'])
})

test('border/shadow presets replace only frame keys and are recognised again',()=>{
 for(const p of FRAME_PRESETS){
  const e=p.effects;assert.ok((e.border??0)<=64&&(e.radius??0)<=128&&(e.shadow??0)<=32,p.id)
  assert.equal(frameOf(applyFrame({blur:2},p.id)),p.id)
 }
 const card=applyFrame({blur:2,border:5,color:'#ff0000'},'card')
 assert.deepEqual(card,{blur:2,border:1,color:'#dddddd',radius:12,shadow:10})
 assert.deepEqual(applyFrame(card,'none'),{blur:2})
 assert.equal(applyFrame(undefined,'none'),undefined,'no effects sent when everything is off')
 assert.equal(frameOf(undefined),'none');assert.equal(frameOf({border:7,color:'#123456'}),'custom')
 assert.equal(applyFrame({blur:1},'bogus').blur,1)
})

test('trimBounds finds content inside white/transparent margins (JS fallback mirrors Rust)',()=>{
 const W=10,H=8,px=new Uint8ClampedArray(W*H*4).fill(255)
 const put=(x,y,c)=>px.set(c,(y*W+x)*4)
 put(2,3,[40,40,40,255]);put(6,5,[40,40,40,255])
 assert.deepEqual(trimBounds(px,W,H),{x:2,y:3,width:5,height:3,imageWidth:10,imageHeight:8})
 put(0,0,[250,248,252,255]);assert.deepEqual(trimBounds(px,W,H).x,2,'near-white is margin')
 assert.equal(trimBounds(px,W,H,{tolerance:0}).x,0)
 assert.equal(trimBounds(new Uint8ClampedArray(16).fill(255),2,2),null)
 assert.equal(trimBounds(new Uint8ClampedArray(4),2,2),null)
})

test('trimCrop maps source bounds to the rotated crop and round-trips through cropToSource',()=>{
 const b={x:20,y:10,width:50,height:30,imageWidth:100,imageHeight:50}
 for(const turn of [0,1,2,3]){
  const c=trimCrop(b,turn),s=cropToSource(c,turn)
  near(s.x,.2);near(s.y,.2);near(s.w,.5);near(s.h,.6)
  const r=sourceRect(100,50,c,turn);assert.deepEqual([r.sx,r.sy,r.sw,r.sh],[20,10,50,30])
 }
 assert.deepEqual(cropFromSource({x:.1,y:.2,w:.3,h:.4},1),{x:.4,y:.1,w:.4,h:.3})
 assert.equal(trimCrop({x:0,y:0,width:100,height:50,imageWidth:100,imageHeight:50}),null,'nothing to trim')
 assert.equal(trimCrop(null),null);assert.equal(trimCrop({x:0,y:0,width:1,height:1,imageWidth:1000,imageHeight:1000}),null)
})

test('transforms are plain snapshots: recipes keep them and history undoes them',()=>{
 const m=normalizeAnnotation({type:'magnify',x1:.1,y1:.1,x2:.2,y2:.2,id:'m',zoom:3})
 const r=rotateLayer(rect(),20)
 const recipe=pictureRecipe({},{crop:trimCrop({x:10,y:0,width:80,height:100,imageWidth:100,imageHeight:100}),angle:0,
  annotations:[r,m],effects:applyFrame(undefined,'shadow')})
 const back=JSON.parse(JSON.stringify(recipe))
 assert.equal(back.annotations[0].rot,20);assert.equal(back.annotations[1].zoom,3);assert.equal(back.annotations[1].tx,m.tx)
 assert.deepEqual(back.effects,{shadow:12});near(back.crop.x,.1)
 let h=createHistory({marks:[rect()]})
 h=recordHistory(h,{marks:[r]},{now:1})
 h=recordHistory(h,{marks:duplicateLayer([r],'r').list},{now:5000})
 h=undoHistory(h);assert.equal(h.present.marks.length,1)
 h=undoHistory(h);assert.equal('rot' in h.present.marks[0],false)
 h=redoHistory(redoHistory(h));assert.equal(h.present.marks.length,2)
})

test('autoPasteSettings: presetId overrides the site choice, "none" skips, absent keeps legacy',()=>{
 const s=storage()
 const shop=savePreset(s,{name:'Shop',width:640,format:'jpeg',quality:70})
 assert.equal(autoPasteSettings(s,'data:image/png;base64,AA','blog'),null,'legacy: disabled')
 assert.equal(autoPasteSettings(s,'data:image/png;base64,AA','blog',shop.id).width,640,'explicit preset applies while off')
 assert.equal(autoPasteSettings(s,'data:image/png;base64,AA','blog','missing'),null,'unknown id falls back to legacy (off)')
 saveAutoPaste(s,{enabled:true,preset:'web800'})
 assert.equal(autoPasteSettings(s,'data:image/png;base64,AA','blog').width,800)
 assert.equal(autoPasteSettings(s,'data:image/png;base64,AA','blog','missing').width,800)
 assert.equal(autoPasteSettings(s,'data:image/png;base64,AA','blog','none'),null)
 saveSiteAutoPaste(s,'blog',{avif:false})
 assert.equal(autoPasteSettings(s,'data:image/png;base64,AA','blog','avif1200').format,'webp','site AVIF support still applies')
})
