import test from 'node:test'
import assert from 'node:assert/strict'
import {drawAnnotation,drawRedaction,hitTest,magnifierLayout,nextNumber,normalizeAnnotation,pictureRecipe,reorderLayer} from '../picture-tools.js'
import {alignLayers,groupLayers,layerSelection,moveLayers,pictureRect,snapTargets} from '../picture-transform.js'
import {createHistory,recordHistory,redoHistory,undoHistory} from '../picture-history.js'

const layer=(id,type,x1,y1,x2,y2,extra={})=>normalizeAnnotation({id,type,x1,y1,x2,y2,...extra})
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} ≈ ${b}`)

function canvasRecorder(){
 const ops=[]
 const ctx=new Proxy({}, {
  get(state,key){return state[key]??((...args)=>ops.push([key,...args]))},
  set(state,key,value){state[key]=value;ops.push(['set',key,value]);return true}
 })
 return {ctx,ops}
}

test('Persistent groups select, snap, move and align as a unit with one undo step',()=>{
 const original=[layer('a','rect',.1,.2,.3,.4),layer('b','magnify',.5,.3,.7,.5,{tx:.82,ty:.35}),layer('c','rect',.35,.55,.5,.8)]
 const grouped=groupLayers(original,['a','b'])
 assert.ok(grouped[0].group)
 assert.equal(grouped[0].group,grouped[1].group)
 assert.equal(grouped[2],original[2])
 assert.deepEqual(layerSelection(grouped,[],'b'),['a','b'])
 assert.deepEqual(layerSelection(grouped,['c','a','b'],'a',true),['c'])
 const moved=moveLayers(grouped,['a','b'],.5,.2)
 near(moved[1].tx,1)
 near(moved[1].x1-moved[0].x1,original[1].x1-original[0].x1)
 near(moved[0].y1,.4)
 assert.equal(moved[2],original[2])
 const dims={w:800,h:600},beforeLens=magnifierLayout(grouped[1],dims.w,dims.h)
 const bounded=moveLayers(grouped,['a','b'],.5,0,dims),afterLens=magnifierLayout(bounded[1],dims.w,dims.h)
 near(afterLens.x+afterLens.r,dims.w)
 near((afterLens.x-beforeLens.x)/dims.w,bounded[0].x1-grouped[0].x1)
 const aligned=alignLayers(moved,['a','b'],'left',800,600)
 near(aligned[0].x1,0)
 near(aligned[1].x1,.4)
 assert.deepEqual(snapTargets(aligned,['a','b']).x,[0,.5,1,.35,.425,.5])
 const before=createHistory({marks:grouped}),after=recordHistory(before,{marks:moved})
 assert.deepEqual(undoHistory(after).present.marks,grouped)
 assert.deepEqual(redoHistory(undoHistory(after)).present.marks,moved)
 assert.deepEqual(groupLayers(grouped,['a','b'],{ungroup:true}),original)
})

test('Magnification keeps the requested zoom even when a large lens reaches the image boundary',()=>{
 const lens=layer('lens','magnify',.1,.1,.8,.8,{tx:.6,ty:.5,zoom:5})
 const geometry=magnifierLayout(lens,800,600)
 assert.equal(geometry.r,300)
 assert.equal(geometry.side,120)
 near(geometry.sx+geometry.side/2,360)
 near(geometry.sy+geometry.side/2,270)
})

test('Fine rotation expands the cropped photo and round-trips in an otherwise legacy recipe',()=>{
 const r=pictureRect(800,400,{x:.25,y:.25,w:.5,h:.5},1,30)
 assert.deepEqual([r.sx,r.sy,r.sw,r.sh,r.baseW,r.baseH,r.width,r.height],[200,100,400,200,200,400,374,447])
 near(r.radians,Math.PI/6)
 const quarter=pictureRect(800,400,100,1,90)
 assert.deepEqual([quarter.width,quarter.height],[800,400])
 const annotations=groupLayers([layer('a','spotlight',.1,.2,.3,.4),layer('b','numberedArrow',.2,.2,.4,.5,{n:7})],['a','b'])
 const recipe=pictureRecipe({}, {angle:1,rotation:21.26,annotations})
 assert.deepEqual([recipe.angle,recipe.rotation,recipe.annotations],[1,21.3,annotations])
 assert.equal('rotation' in pictureRecipe({},{}),false)
})

test('Spotlight, numbered arrows and opaque redaction share normalized annotation geometry',()=>{
 const spotlight=layer('spot','spotlight',.1,.2,.6,.5,{opacity:120})
 const arrow=layer('arrow','numberedArrow',.22,.26,.5,.6,{n:6})
 const redact=layer('redact','redact',.19,.24,.37,.41,{color:'#aaaaaa00',opacity:2,rot:50})
 assert.equal(spotlight.opacity,90)
 assert.deepEqual([redact.color,redact.opacity,redact.rot],['#000000',undefined,undefined])
 const picture=canvasRecorder()
 drawAnnotation(picture.ctx,100,100,spotlight)
 drawAnnotation(picture.ctx,100,100,arrow)
 drawRedaction(picture.ctx,100,100,redact,{flipX:true})
 assert.ok(picture.ops.some(op=>op[0]==='fill'&&op[1]==='evenodd'))
 assert.ok(picture.ops.some(op=>op[0]==='fillText'&&op[1]==='6'))
 assert.deepEqual(picture.ops.findLast(op=>op[0]==='fillRect'),['fillRect',63,24,18,17])
 assert.deepEqual(picture.ops.findLast(op=>op[0]==='set'&&op[1]==='globalAlpha'),['set','globalAlpha',1])
 assert.equal(nextNumber([arrow]),7)
 assert.equal(hitTest([arrow],.17,.26,{w:100,h:100})?.id,'arrow')
 assert.equal(hitTest([spotlight],.8,.9),null,'dimming outside the aperture leaves other layers selectable')
 assert.deepEqual(reorderLayer([redact,spotlight,arrow],'redact','back'),[redact,spotlight,arrow])
})
