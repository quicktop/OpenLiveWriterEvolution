import {EditorView} from '@codemirror/view'
import {TextSelection} from '@tiptap/pm/state'
import {parseFragment} from 'parse5'
import {createCaretMapper} from './caret.js'
import {normalize} from './format.js'
import {toDisplay,toRaw} from './source-layout.js'

const OFFSET='data-olw-reading-offset'
const BLOCKS='address article aside blockquote dd div dt figcaption figure h1 h2 h3 h4 h5 h6 hr img li p pre section table tr'
const blockSelector=BLOCKS.split(' ').join(',')
const taggedSelector='['+OFFSET+']'
const previewDocument=taggedSelector+', meta[http-equiv="Content-Security-Policy"]'
const taggedNames=new Set(BLOCKS.split(' '))
const framePositions=new WeakMap()
const clamp=(n,max)=>Math.max(0,Math.min(n,max))

// Annotate the preview copy before hydration, using normalized source offsets.
// Strip author-supplied markers so positions always describe this rendering.
export function annotateReadingPositions(html){
 const source=normalize(html), edits=[]
 function walk(node){
  const attr=node.sourceCodeLocation?.attrs?.[OFFSET]
  if(attr)edits.push({from:attr.startOffset,to:attr.endOffset,text:''})
  const tag=node.sourceCodeLocation?.startTag
  if(tag&&taggedNames.has(node.tagName)){
   const at=tag.startOffset+1+node.tagName.length
   edits.push({from:at,to:at,text:` ${OFFSET}="${tag.startOffset}"`})
  }
  node.childNodes?.forEach(walk)
 }
 walk(parseFragment(source,{sourceCodeLocationInfo:true}))
 edits.sort((a,b)=>a.from-b.from)
 let cursor=0,result=''
 for(const {from,to,text} of edits){
  result+=source.slice(cursor,from)+text
  cursor=to
 }
 return result+source.slice(cursor)
}

function surface(mode,root){
 const visual=mode===0||mode==='visual'
 const split=mode===3||mode==='split'
 const preview=mode===2||mode==='preview'
 const editorNode=preview?null:root.querySelector(visual?'.paper .ProseMirror':
  split?'.split-source .cm-editor':'.source .cm-editor')
 const cm=!visual&&!preview&&editorNode?EditorView.findFromDOM(editorNode):null
 const pm=visual?editorNode?.editor?.view:null
 const frame=split?root.querySelector('.split-preview'):preview?root.querySelector('[data-olw-reading-preview]'):null
 return {cm,pm,frame,split,paper:visual?editorNode?.closest('.paper'):null}
}

function frameDocument(frame){
 try{return frame?.contentDocument}catch{return null}
}

const extent=scroller=>Math.max(0,scroller.scrollHeight-scroller.clientHeight)
const ratio=scroller=>clamp(scroller.scrollTop/(extent(scroller)||1),1)

function visibleAnchor(elements,top){
 let chosen=null
 for(const el of elements){
  const rect=el.getBoundingClientRect()
  if(rect.height<=0||rect.bottom<=top)continue
  // A tall block spanning the viewport edge takes precedence over the next
  // block, even when its start is much farther away.
  const contains=rect.top<=top
  const distance=Math.abs(rect.top-top)+(contains?0:rect.height*.1)
  if(!chosen||(contains!==chosen.contains?contains:distance<chosen.distance))chosen={el,distance,rect,contains}
 }
 if(!chosen)return null
 const {el,rect}=chosen
 return {el,fraction:clamp((top-rect.top)/rect.height,1)}
}

function captureFrame(frame,cm){
 const doc=frameDocument(frame), scroller=doc?.scrollingElement
 if(!scroller||!doc.querySelector(previewDocument))return null
 if(cm&&frame.dataset.olwReadingReady!=='true')return null
 const hit=visibleAnchor(doc.querySelectorAll(taggedSelector),0)
 const offset=hit?Number(hit.el.getAttribute(OFFSET)):null
 return {ratio:ratio(scroller),offset:offset!=null&&cm?toRaw(cm.state,offset):offset,fraction:hit?.fraction??0}
}

function captureSource(cm){
 const {state,scrollDOM}=cm
 const height=Math.max(0,scrollDOM.scrollTop-cm.documentPadding.top)
 const block=cm.lineBlockAtHeight(height)
 const wrapFraction=clamp((height-block.top)/(block.height||1),1)
 const box=scrollDOM.getBoundingClientRect()
 const x=Math.max(box.left,cm.contentDOM.getBoundingClientRect().left)+2
 const wrapped=wrapFraction>0&&block.height>cm.defaultLineHeight*1.5
  ?cm.posAtCoords({x,y:box.top+2}):null
 const {anchor,head}=state.selection.main
 return {ratio:ratio(scrollDOM),offset:toRaw(state,wrapped??block.from),
  fraction:wrapped==null?wrapFraction:0,wrapped:wrapped!=null,
  selection:[toRaw(state,anchor),toRaw(state,head)]}
}

function captureVisual(pm,paper,html){
 const hit=visibleAnchor(pm.dom.querySelectorAll(blockSelector),paper.getBoundingClientRect().top)
 const {doc,selection}=pm.state
 const mapper=html==null?null:createCaretMapper(html,doc)
 const map=pos=>mapper?.(pos,true)??null
 const offset=hit?map(pm.posAtDOM(hit.el,0)):null
 const anchor=map(selection.anchor), head=map(selection.head)
 return {ratio:ratio(paper),offset,fraction:hit?.fraction??0,
  selection:anchor!=null&&head!=null?[anchor,head]:null}
}

/** Save the visible location and the editor selection independently, without changing focus. */
export function captureReadingPosition(mode,{root=globalThis.document,html}={}){
 if(!root)return null
 const {cm,pm,frame,split,paper}=surface(mode,root)
 if(pm&&paper)return captureVisual(pm,paper,html==null?null:normalize(html))
 const preview=frame&&captureFrame(frame,cm)
 if(cm){
  const source=captureSource(cm)
  if(split&&preview&&(frame.matches(':focus')||frame.dataset.olwReadingPane==='preview')){
   return {...preview,selection:source.selection}
  }
  return source
 }
 const pending=frame&&framePositions.get(frame)
 return preview?{...preview,selection:pending?.selection??null}:pending??null
}

// Offsets are in source order, which differs from DOM order in malformed table markup.
export function closestReadingOffset(offsets,offset){
 let previous=null,next=null
 for(const value of offsets){
  if(value<=offset&&(previous==null||value>previous))previous=value
  if(value>offset&&(next==null||value<next))next=value
 }
 return previous??next
}

function moveFrame(frame,cm,snapshot){
 const doc=frameDocument(frame), scroller=doc?.scrollingElement
 if(!scroller||!doc.querySelector(previewDocument))return false
 if(cm&&frame.dataset.olwReadingReady!=='true')return false
 const target=cm&&snapshot.offset!=null?toDisplay(cm.state,snapshot.offset):snapshot.offset
 const blocks=[...doc.querySelectorAll(taggedSelector)]
 const offset=target==null?null:closestReadingOffset(blocks.map(el=>Number(el.getAttribute(OFFSET))),target)
 const block=offset==null?null:blocks.find(el=>Number(el.getAttribute(OFFSET))===offset)
 const rect=block?.getBoundingClientRect()
 const FrameEvent=frame.ownerDocument?.defaultView?.Event??Event
 frame.dispatchEvent(new FrameEvent('olw-reading-restore'))
 scroller.scrollTop=rect?scroller.scrollTop+rect.top+rect.height*snapshot.fraction:extent(scroller)*snapshot.ratio
 return true
}

function moveSource(cm,snapshot,select){
 if(cm.composing)return
 const position=offset=>clamp(toDisplay(cm.state,offset),cm.state.doc.length)
 if(select&&snapshot.selection){
  const [anchor,head]=snapshot.selection.map(position)
  cm.dispatch({selection:{anchor,head}})
 }
 const {scrollDOM}=cm
 if(snapshot.offset==null)scrollDOM.scrollTop=extent(scrollDOM)*snapshot.ratio
 else{
  const pos=position(snapshot.offset)
  const block=cm.lineBlockAt(pos)
  if(block.height>cm.defaultLineHeight*1.5&&(snapshot.wrapped||pos>block.from)){
   const rect=cm.coordsAtPos(pos)
   if(rect)scrollDOM.scrollTop+=rect.top-scrollDOM.getBoundingClientRect().top
   else if(select)cm.dispatch({effects:EditorView.scrollIntoView(pos,{y:'start'})})
   return
  }
  scrollDOM.scrollTop=block.top+cm.documentPadding.top+block.height*snapshot.fraction
 }
}

function moveVisual(pm,paper,snapshot,mapper,select){
 if(pm.composing)return
 const {doc}=pm.state
 const map=offset=>offset==null?null:mapper?.(offset,false)??null
 if(select&&snapshot.selection){
  const [anchor,head]=snapshot.selection.map(map)
  if(anchor!=null&&head!=null)pm.dispatch(pm.state.tr.setSelection(TextSelection.between(doc.resolve(anchor),doc.resolve(head))))
 }
 const pos=map(snapshot.offset)
 let block=null
 if(pos!=null){
  const {node}=pm.domAtPos(pos)
  block=(node.nodeType===1?node:node.parentElement)?.closest(blockSelector)
  if(block&&!pm.dom.contains(block))block=null
 }
 if(block){
  const rect=block.getBoundingClientRect()
  paper.scrollTop+=rect.top-paper.getBoundingClientRect().top+rect.height*snapshot.fraction
 }else paper.scrollTop=extent(paper)*snapshot.ratio
}

/**
 * Restore after a React commit. Returns a cleanup function for mode changes or draft replacements.
 * Retry after iframe loads, preview hydration and image/layout changes, until user input takes over.
 */
export function restoreReadingPosition(mode,snapshot,{root=globalThis.document,html}={}){
 if(!root||!snapshot)return ()=>{}
 html=html==null?null:normalize(html)
 let raf,timeout,frame,frameDoc,resize,mountObserver,done=false,selected=null,mappedDoc,mapper
 const inputEvents=['wheel','pointerdown','touchstart','keydown']
 function stop(){
  done=true
  clearTimeout(timeout)
  cancelAnimationFrame(raf)
  resize?.disconnect()
  mountObserver?.disconnect()
  for(const type of inputEvents){
   root.removeEventListener(type,stop,true)
   frameDoc?.removeEventListener(type,stop,true)
  }
  frame?.removeEventListener('load',schedule)
  frame?.removeEventListener('olw-reading-ready',schedule)
 }
 function schedule(){
  if(done)return
  cancelAnimationFrame(raf)
  raf=requestAnimationFrame(apply)
 }
 const watched=new WeakSet()
 function watch(el){
  if(el&&!watched.has(el)){watched.add(el);resize?.observe(el)}
 }
 function attachFrame(next){
  if(frame||!next)return
  frame=next
  framePositions.set(frame,snapshot)
  frame.addEventListener('load',schedule)
  frame.addEventListener('olw-reading-ready',schedule)
 }
 function apply(){
  if(done)return
  const current=surface(mode,root)
  const {cm,pm,paper}=current
  if(cm||pm||current.frame)mountObserver?.disconnect()
  attachFrame(current.frame)
  const doc=frameDocument(frame)
  if(doc!==frameDoc){
   for(const type of inputEvents){
    frameDoc?.removeEventListener(type,stop,true)
    doc?.addEventListener(type,stop,true)
   }
   frameDoc=doc
  }
  if(cm){moveSource(cm,snapshot,selected!==cm);if(!cm.composing)selected=cm;watch(cm.contentDOM)}
  if(pm&&paper){
   if(mappedDoc!==pm.state.doc){
    mappedDoc=pm.state.doc
    mapper=html==null?null:createCaretMapper(html,mappedDoc)
   }
   moveVisual(pm,paper,snapshot,mapper,selected!==pm)
   if(!pm.composing)selected=pm
   watch(pm.dom)
  }
  const frameReady=frame&&moveFrame(frame,cm,snapshot)
  if(frame){watch(doc?.body);watch(frame)}
  // Wait for the first real preview document even if hydration takes a while.
  // Once restored, keep a short window for image/font sizing before releasing listeners.
  if(timeout==null&&(frameReady||(!current.split&&!frame&&(cm||pm)))){
   timeout=setTimeout(stop,2500)
  }
 }
 resize=typeof ResizeObserver==='undefined'?null:new ResizeObserver(schedule)
 if(typeof MutationObserver!=='undefined'){
  mountObserver=new MutationObserver(schedule)
  mountObserver.observe(root,{childList:true,subtree:true})
 }
 for(const type of inputEvents)root.addEventListener(type,stop,true)
 attachFrame(surface(mode,root).frame)
 schedule()
 return stop
}
