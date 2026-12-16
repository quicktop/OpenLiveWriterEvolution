import test from 'node:test'
import assert from 'node:assert/strict'
import {annotateReadingPositions,captureReadingPosition,restoreReadingPosition} from '../reading-position.js'

test('preview copies use normalized source offsets for nested blocks, overriding author markers',()=>{
 const html='<p>前言</p>\r\n<section data-olw-reading-offset="999"><p>中文<img src="a"></p></section>'
 const annotated=annotateReadingPositions(html)
 const normalized=html.replace('\r\n','\n')
 for(const tag of ['<p>前言','<section','<p>中文','<img']){
  const name=tag.match(/^<\w+/)[0]
  assert.ok(annotated.includes(name+' data-olw-reading-offset="'+normalized.indexOf(tag)+'"'))
 }
 assert.doesNotMatch(annotated,/"999"/)
})

class Frame extends EventTarget{
 constructor(){super();this.contentDocument=null}
 focus(){assert.fail('restore must leave focus alone')}
}

function fixture(t){
 const root=new EventTarget(), frame=new Frame(), callbacks=new Map()
 root.querySelector=selector=>selector==='[data-olw-reading-preview]'?frame:null
 let id=0
 t.mock.method(globalThis,'setTimeout',()=>0)
 t.mock.method(globalThis,'clearTimeout',()=>{})
 for(const [key,fn] of Object.entries({
  requestAnimationFrame:fn=>{callbacks.set(++id,fn);return id},
  cancelAnimationFrame:id=>callbacks.delete(id),
 })){
  const old=globalThis[key]
  globalThis[key]=fn
  t.after(()=>{if(old)globalThis[key]=old;else delete globalThis[key]})
 }
 const flush=()=>{const batch=[...callbacks.values()];callbacks.clear();for(const run of batch)run()}
 return {root,frame,flush}
}

function preview(positions){
 const doc=new EventTarget()
 const scroller=doc.scrollingElement={scrollTop:0,scrollHeight:1600,clientHeight:400}
 doc.querySelector=()=>true
 doc.querySelectorAll=()=>positions.map(([offset,top,height])=>({
  getAttribute:()=>String(offset),
  getBoundingClientRect:()=>({top:top-scroller.scrollTop,bottom:top+height-scroller.scrollTop,height}),
 }))
 return doc
}

test('delayed preview restores the visible block and intra-block position without focusing',t=>{
 const {root,frame,flush}=fixture(t)
 frame.contentDocument=preview([[0,0,220],[300,250,160],[650,700,200]])
 frame.contentDocument.scrollingElement.scrollTop=290
 const snapshot=captureReadingPosition(2,{root})
 assert.deepEqual(snapshot,{offset:300,fraction:.25,ratio:290/1200,selection:null})
 frame.contentDocument=null
 const cancel=restoreReadingPosition(2,snapshot,{root})
 assert.equal(captureReadingPosition(2,{root}),snapshot)
 flush()
 frame.contentDocument=preview([[0,0,280],[300,600,200],[650,900,200]])
 frame.dispatchEvent(new Event('load'))
 flush()
 assert.equal(frame.contentDocument.scrollingElement.scrollTop,650)
 cancel()
})

test('ratio fallback and user input cancel stale restores',t=>{
 const {root,frame,flush}=fixture(t)
 const snapshot={ratio:.6,offset:400,fraction:0}
 frame.contentDocument=preview([])
 const cancel=restoreReadingPosition(2,snapshot,{root})
 flush()
 assert.equal(frame.contentDocument.scrollingElement.scrollTop,720)
 frame.contentDocument.dispatchEvent(new Event('wheel'))
 frame.contentDocument.scrollingElement.scrollTop=100
 frame.dispatchEvent(new Event('load'))
 flush()
 assert.equal(frame.contentDocument.scrollingElement.scrollTop,100)
 cancel()
})
