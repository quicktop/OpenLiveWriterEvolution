// #05 alpha13 pure helpers: layers, highlighter, freehand, speech bubble, size comparison,
// effects pass-through (#06), collage and bulk watermark settings. No DOM.
import test from 'node:test'
import assert from 'node:assert/strict'
import {ANNOTATION_TYPES,normalizeAnnotation,penPoints,wrapLines,drawAnnotation,drawBubble,HIGHLIGHT_ALPHA,withIds,layerBox,hitTest,moveLayer,
 updateLayer,removeLayer,reorderLayer,layerLabel,LAYER_NAMES,dataUrlBytes,formatBytes,sizeComparison,EFFECT_KEYS,normalizeEffects,buildRequest,
 COLLAGE_LAYOUTS,normalizeCollage,collageLayout,drawCollage,watermarkOnly,hasWatermark,LIMITS} from '../picture-tools.js'

const PNG='data:image/png;base64,iVBORw0KGgo='
const zh=a=>a,en=(_,e)=>e
function recorder(){
 const calls=[]
 return new Proxy({calls},{get(t,k){if(k in t)return t[k];return (...a)=>{calls.push([k,...a])}},set(t,k,v){t[k]=v;t.calls.push(['set',k,v]);return true}})
}

test('layers: new annotation types are normalized and keep an id when given',()=>{
 for(const k of ['highlight','pen','bubble'])assert.ok(ANNOTATION_TYPES.includes(k),k)
 assert.deepEqual(Object.keys(LAYER_NAMES).sort(),[...ANNOTATION_TYPES].sort())
 const hl=normalizeAnnotation({type:'highlight',x1:.1,y1:.1,x2:.5,y2:.2,color:'#FFEB3B',id:7})
 assert.deepEqual(hl,{type:'highlight',x1:.1,y1:.1,x2:.5,y2:.2,color:'#ffeb3b',size:4,id:'7'})
 assert.equal(normalizeAnnotation({type:'highlight',x1:.1,y1:.1,x2:.5,y2:.101}),null,'degenerate highlight')
 assert.equal('id' in normalizeAnnotation({type:'rect',x1:0,y1:0,x2:.5,y2:.5}),false,'no id invented')
 const pen=normalizeAnnotation({type:'pen',points:[[.1,.1],[.1001,.1001],{x:.3,y:.4},[2,-1],['x',1]]})
 assert.deepEqual(pen.points,[[.1,.1],[.3,.4],[1,0]],'near duplicates, invalid points dropped and clamped')
 assert.deepEqual([pen.x1,pen.y1,pen.x2,pen.y2],[.1,0,1,.4],'pen bounds')
 assert.equal(normalizeAnnotation({type:'pen',points:[[.5,.5]]}),null)
 const b=normalizeAnnotation({type:'bubble',x1:.2,y1:.2,x2:.6,y2:.4,text:'哈囉'})
 assert.equal(b.text,'哈囉');assert.ok(Math.abs(b.tx-.28)<1e-9);assert.ok(Math.abs(b.ty-.5)<1e-9)
 assert.equal(normalizeAnnotation({type:'bubble',x1:.2,y1:.2,x2:.6,y2:.4,text:' '}),null,'bubble needs text')
 assert.equal(normalizeAnnotation({type:'bubble',x1:.2,y1:.2,x2:.6,y2:.4,text:'x',tx:3,ty:-2}).tx,1)
})

test('layers: freehand is thinned to the point limit',()=>{
 const many=Array.from({length:3000},(_,i)=>[i/3000,(i%2)*.5])
 const p=penPoints(many)
 assert.equal(p.length,LIMITS.penPoints);assert.deepEqual(p[0],many[0]);assert.deepEqual(p.at(-1),[Math.round(many.at(-1)[0]*1e4)/1e4,.5])
})

test('layers: text wrapping breaks Latin words at spaces and CJK per character',()=>{
 const w=s=>s.length*10
 assert.deepEqual(wrapLines('hello big world',60,w),['hello','big','world'])
 assert.deepEqual(wrapLines('一二三四五',30,w),['一二三','四五'])
 assert.deepEqual(wrapLines('a\nb',100,w),['a','b'])
 assert.deepEqual(wrapLines('abcdefgh',30,w),['abc','def','gh'],'over-long words split')
})

test('layers: highlighter, freehand and bubble drawing',()=>{
 const ctx=recorder()
 drawAnnotation(ctx,1000,500,{type:'highlight',x1:.1,y1:.2,x2:.3,y2:.4,color:'#ffeb3b',size:4})
 assert.ok(ctx.calls.some(c=>c[0]==='set'&&c[1]==='globalAlpha'&&c[2]===HIGHLIGHT_ALPHA))
 assert.deepEqual(ctx.calls.find(c=>c[0]==='fillRect').slice(1).map(Math.round),[100,100,200,100])
 const p=recorder()
 drawAnnotation(p,100,100,{type:'pen',points:[[0,0],[.5,.5],[1,0]],color:'#000000',size:4,x1:0,y1:0,x2:1,y2:.5})
 assert.deepEqual(p.calls.filter(c=>c[0]==='moveTo'||c[0]==='lineTo').map(c=>c.slice(1)),[[0,0],[50,50],[100,0]])
 const b=recorder()
 drawBubble(b,1000,1000,{type:'bubble',x1:.1,y1:.1,x2:.5,y2:.3,tx:.2,ty:.6,text:'Hi there',color:'#e53935',size:4})
 assert.ok(b.calls.some(c=>c[0]==='roundRect'));assert.ok(b.calls.some(c=>c[0]==='lineTo'&&c[1]===200&&c[2]===600),'tail tip')
 assert.ok(b.calls.some(c=>c[0]==='fillText'&&c[1]==='Hi there'))
})

test('layers: hit testing picks the top layer, outline-only rectangles and bubble tails',()=>{
 const list=withIds([
  {type:'highlight',x1:.1,y1:.1,x2:.6,y2:.6,color:'#ffeb3b',size:4},
  {type:'rect',x1:.2,y1:.2,x2:.8,y2:.8,color:'#ff0000',size:4},
  {type:'arrow',x1:0,y1:.9,x2:.5,y2:.9,color:'#ff0000',size:4},
  {type:'bubble',x1:.6,y1:.05,x2:.9,y2:.15,tx:.95,ty:.4,text:'x',color:'#ff0000',size:4}
 ])
 assert.ok(list.every(a=>a.id))
 assert.equal(hitTest(list,.4,.4).index,0,'inside the rect outline falls through to the highlight')
 assert.equal(hitTest(list,.2,.5).index,1,'rect edge')
 assert.equal(hitTest(list,.25,.905).index,2,'near the arrow line')
 assert.deepEqual(hitTest(list,.95,.4),{id:list[3].id,index:3,part:'tail'})
 assert.equal(hitTest(list,.75,.1).part,'body')
 assert.equal(hitTest(list,.99,.99),null)
 const n=layerBox({type:'number',x1:.5,y1:.5,size:4},1000,1000);assert.ok(n.x<.5&&n.x+n.w>.5)
})

test('layers: moving, editing, reordering and deleting',()=>{
 const r={id:'a',type:'rect',x1:.1,y1:.1,x2:.3,y2:.3,color:'#ff0000',size:4}
 assert.deepEqual(moveLayer(r,.2,.1),{...r,x1:.3,y1:.2,x2:.5,y2:.4})
 assert.deepEqual(moveLayer(r,-1,2),{...r,x1:0,y1:.8,x2:.2,y2:1},'clamped inside the picture')
 const pen={id:'p',type:'pen',x1:.1,y1:.1,x2:.2,y2:.2,points:[[.1,.1],[.2,.2]],color:'#000000',size:2}
 assert.deepEqual(moveLayer(pen,.1,0).points,[[.2,.1],[.3,.2]])
 const bub={id:'b',type:'bubble',x1:.1,y1:.1,x2:.3,y2:.2,tx:.2,ty:.5,text:'x',color:'#000000',size:2}
 assert.deepEqual([moveLayer(bub,.1,.1).tx,moveLayer(bub,.1,.1).ty],[.3,.6])
 const tail=moveLayer(bub,.5,.2,'tail');assert.deepEqual([tail.tx,tail.ty,tail.x1],[.7,.7,.1])
 const list=[r,pen,bub]
 assert.equal(updateLayer(list,'a',{color:'#00FF00',size:30})[0].color,'#00ff00')
 assert.equal(updateLayer(list,'a',{size:30})[0].size,20)
 assert.equal(updateLayer(list,'b',{text:'  '})[2].text,'x','invalid edit ignored')
 assert.equal(updateLayer(list,'b',{type:'rect'})[2].type,'bubble','type cannot change')
 assert.deepEqual(reorderLayer(list,'a',1).map(a=>a.id),['p','a','b'])
 assert.deepEqual(reorderLayer(list,'b',1).map(a=>a.id),['a','p','b'])
 assert.deepEqual(reorderLayer(list,'b','back').map(a=>a.id),['b','a','p'])
 assert.deepEqual(reorderLayer(list,'a','front').map(a=>a.id),['p','b','a'])
 assert.deepEqual(removeLayer(list,'p').map(a=>a.id),['a','b'])
 assert.equal(layerLabel({type:'number',n:3},en),'Number 3')
 assert.equal(layerLabel({type:'bubble',text:'哈囉'},zh),'對話框：哈囉')
})

test('size comparison of data URLs',()=>{
 assert.equal(dataUrlBytes('data:image/png;base64,AAAA'),3)
 assert.equal(dataUrlBytes('data:image/png;base64,AAA='),2)
 assert.equal(dataUrlBytes('data:image/png;base64,AA=='),1)
 assert.equal(dataUrlBytes('https://x/a.png'),0);assert.equal(dataUrlBytes(null),0)
 assert.deepEqual([formatBytes(512),formatBytes(2048),formatBytes(20480),formatBytes(3*1048576)],['512 B','2.0 KB','20 KB','3.00 MB'])
 const c=sizeComparison('data:image/png;base64,'+'A'.repeat(400),'data:image/webp;base64,'+'A'.repeat(100))
 assert.deepEqual(c,{before:300,after:75,saved:225,percent:-75})
 assert.equal(sizeComparison('x',PNG).percent,0)
})

test('effects (#06) are trimmed to known keys and forwarded only when on',()=>{
 assert.deepEqual(EFFECT_KEYS,['blur','sharpen','saturation','border','radius','shadow','color'])
 assert.equal(normalizeEffects(undefined),undefined);assert.equal(normalizeEffects([1]),undefined)
 assert.equal(normalizeEffects({blur:0,sharpen:false,saturation:null,color:'#ff0000'}),undefined,'all off or color only')
 assert.deepEqual(normalizeEffects({blur:2,evil:'x',shadow:{x:2,y:3},border:{enabled:false,width:4},color:'#ff0000'}),{blur:2,shadow:{x:2,y:3},color:'#ff0000'})
 const plain=buildRequest({src:PNG,width:10,format:'png',quality:90,effects:{blur:0}})
 assert.equal('effects' in plain,false,'neutral request stays identical')
 assert.deepEqual(buildRequest({src:PNG,width:10,format:'png',quality:90,effects:{saturation:-30,radius:12}}).effects,{saturation:-30,radius:12})
})

test('collage layout: never upscales, keeps order and fits the limits',()=>{
 assert.deepEqual(COLLAGE_LAYOUTS,['horizontal','vertical','grid'])
 assert.deepEqual(normalizeCollage({layout:'x',gap:999,background:'red',columns:9}),{layout:'vertical',gap:LIMITS.collageGap,background:'#ffffff',columns:6})
 const sizes=[{width:400,height:200},{width:200,height:200}]
 const h=collageLayout(sizes,{layout:'horizontal',gap:10})
 assert.deepEqual([h.width,h.height],[610,200])
 assert.deepEqual(h.tiles.map(t=>[t.x,t.width,t.height]),[[0,400,200],[410,200,200]])
 const v=collageLayout(sizes,{layout:'vertical',gap:0})
 assert.deepEqual([v.width,v.height],[200,300]);assert.deepEqual(v.tiles.map(t=>[t.y,t.height]),[[0,100],[100,200]])
 const g=collageLayout([...sizes,{width:300,height:300}],{layout:'grid',gap:4})
 assert.deepEqual([g.width,g.height],[404,338],'2×2 grid, 200×167 cells (mean aspect)')
 for(const t of g.tiles)assert.ok(t.width<=200&&t.height<=167)
 const big=collageLayout([{width:8000,height:100},{width:8000,height:100}],{layout:'horizontal',gap:0},1200)
 assert.equal(big.width,1200);assert.ok(big.scale<1)
 const tall=collageLayout(Array(12).fill({width:1000,height:4000}),{layout:'vertical'})
 assert.ok(tall.height<=LIMITS.maxSide&&tall.width*tall.height<=LIMITS.maxPixels)
 assert.equal(collageLayout([],{}),null)
 assert.equal(collageLayout(Array(20).fill({width:10,height:10}),{layout:'horizontal'}).tiles.length,LIMITS.collage)
 const ctx=recorder();drawCollage(ctx,h,['A','B'])
 assert.deepEqual(ctx.calls.filter(c=>c[0]==='drawImage').map(c=>c.slice(1)),[['A',0,0,400,200],['B',410,0,200,200]])
 assert.deepEqual(ctx.calls.find(c=>c[0]==='fillRect').slice(1),[0,0,610,200])
})

test('bulk watermark keeps width and format',()=>{
 const s={width:800,format:'webp',quality:60,mark:'©'}
 assert.deepEqual(watermarkOnly(s,'data:image/jpeg;base64,AA',2400),{...s,width:2400,format:'jpeg',quality:90})
 assert.equal(watermarkOnly(s,'data:image/avif;base64,AA',100).format,'png')
 assert.equal(watermarkOnly({...s,quality:95},PNG,99999).width,LIMITS.maxSide)
 assert.equal(hasWatermark({mark:''},null),false);assert.equal(hasWatermark({logo:true},{}),true);assert.equal(hasWatermark({mark:'x'}),true)
})
