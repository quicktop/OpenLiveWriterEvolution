import {bindPreviewLinks,previewLinks} from './hyperlinks.js'
import {EditorState} from '@codemirror/state'
import {sourceExtensions,sourceSearchLanguage} from './editor-experience'
import React,{useEffect,useRef,useState} from 'react'
import {EditorView,basicSetup} from 'codemirror'
import {html as htmlLanguage} from '@codemirror/lang-html'
import DOMPurify from 'dompurify'
import {sourceLayout} from './source-layout'
import {annotateReadingPositions} from './reading-position'
import {usePreviewImages} from './ArticleImages.jsx'
import {renderPreview,createPreviewQueue,previewShell,writePreview,previewAnchors,scrollPoints,lineToPreview,previewToLine,highlightLine,lineOf,rememberImageSize,clampRatio,say} from './split-editor'
import './SplitEditor.css'

const clean=(s,config)=>DOMPurify.sanitize(previewLinks(s),config)
const store={
 get(k){try{return localStorage.getItem(k)}catch{return null}},
 set(k,v){try{localStorage.setItem(k,v)}catch{}}
}
const now=()=>performance.now()
// Direct input on a pane makes it the one the other follows.
const INPUT_EVENTS=['wheel','pointerdown','touchstart','keydown']

// Source (CodeMirror) on the left, live preview on the right, scrolled together.
// change(html) only ever receives the source text as typed; resolveHtml(html) is optional
// and its result (e.g. attachments/<sha256>.png hydrated to data URLs) is used for display only.
export function SplitEditor({web,readable=true,t,value,change,resolveHtml,pasteExtension}){
 const host=useRef(null), frame=useRef(null), grid=useRef(null)
 const [ratio,setRatio]=useState(()=>clampRatio(store.get('olw.split.ratio')??.5))
 const [sync,setSync]=useState(()=>store.get('olw.split.sync')!=='0')
 const [failed,setFailed]=useState(false), [pending,setPending]=useState(true)
 const [shell]=useState(()=>previewShell(t))
 const bindImages=usePreviewImages(web)
 const live=useRef({change,resolveHtml,sync})
 live.current={change,resolveHtml,sync}
 const s=useRef(null)
 if(!s.current)s.current={raw:value,view:null,html:'',line:1,external:false,ignoreEditor:0,ignorePreview:0,frame:0,leader:'source',sizes:new Map()}

 useEffect(()=>{
  const st=s.current
  const doc=()=>frame.current?.contentDocument
  const scroller=d=>d&&(d.scrollingElement||d.documentElement)
  const points=()=>{
   const d=doc(),sc=scroller(d)
   if(!sc||!st.view)return null
   return scrollPoints(previewAnchors(d),st.view.state.doc.lines,Math.max(0,sc.scrollHeight-sc.clientHeight))
  }
  const editorLine=()=>{
   const v=st.view, h=Math.max(0,v.scrollDOM.scrollTop-v.documentPadding.top)
   const block=v.lineBlockAtHeight(h)
   return v.state.doc.lineAt(block.from).number+(block.height?Math.min(1,Math.max(0,(h-block.top)/block.height)):0)
  }
  const fromEditor=()=>{
   const sc=scroller(doc()),p=points()
   if(!sc||!p)return
   st.ignorePreview=now()+150
   sc.scrollTop=lineToPreview(p,editorLine())
  }
  const fromPreview=()=>{
   const v=st.view,sc=scroller(doc()),p=points()
   if(!sc||!p||!v)return
   const line=previewToLine(p,sc.scrollTop), n=Math.min(v.state.doc.lines,Math.max(1,Math.floor(line)))
   const block=v.lineBlockAt(v.state.doc.line(n).from)
   st.ignoreEditor=now()+150
   v.scrollDOM.scrollTop=block.top+(line-n)*block.height+v.documentPadding.top
  }
  // coalesce bursts of scroll events into one sync per frame
  const later=fn=>{cancelAnimationFrame(st.frame);st.frame=requestAnimationFrame(fn)}
  // Pictures arriving (or failing) move everything below them: line the other pane up again
  // with the one in use. A layout shift may also scroll the preview by itself (scroll
  // anchoring, clamping); that must not be taken for the reader scrolling it.
  const resync=()=>{
   if(!live.current.sync)return
   if(st.leader==='source')st.ignorePreview=now()+150
   later(()=>st.leader==='preview'?fromPreview():fromEditor())
  }
  st.paint=()=>{
   const previousIgnore=st.ignorePreview
   st.ignorePreview=now()+150 // replacing the body can move the scroll position
   if(!writePreview(doc(),st.html,st.line,st.sizes)){st.ignorePreview=previousIgnore;return}
   st.leader='source'
   if(live.current.sync)later(fromEditor)
   if(st.ready&&frame.current){
    frame.current.dataset.olwReadingReady='true'
    frame.current.dispatchEvent(new Event('olw-reading-ready'))
   }
  }
  const queue=createPreviewQueue({
   render:v=>renderPreview(annotateReadingPositions(v),{resolveHtml:live.current.resolveHtml,clean}),
   apply:r=>{st.html=r.html;st.ready=true;setFailed(!!r.error);setPending(false);st.paint()}
  })
  st.schedule=(text,options)=>{
   st.ready=false
   if(frame.current)frame.current.dataset.olwReadingReady='false'
   queue.schedule(text,options)
  }
  const layout=st.layout=sourceLayout(st.raw,readable)
  const config=layout=>({doc:layout.doc,extensions:[layout.extensions,basicSetup,sourceSearchLanguage(t),...sourceExtensions,...(pasteExtension?[pasteExtension]:[]),htmlLanguage(),EditorView.lineWrapping,
   EditorView.updateListener.of(u=>{
    if(u.docChanged&&!st.external){
     st.raw=st.layout.update(u)
     live.current.change(st.raw)
     setPending(true);st.schedule(u.state.doc.toString())
    }
    if(u.selectionSet||u.docChanged){
     st.line=u.state.doc.lineAt(u.state.selection.main.head).number
     highlightLine(doc(),st.line)
    }
   })]})
  const view=st.view=new EditorView({parent:host.current,...config(layout)})
  const previewFrame=frame.current
  const onReadingRestore=()=>{st.ignorePreview=now()+150;st.ignoreEditor=now()+150;cancelAnimationFrame(st.frame)}
  previewFrame.addEventListener('olw-reading-restore',onReadingRestore)
  st.reset=next=>view.setState(EditorState.create(config(next)))
  const onEditorScroll=()=>{
   if(now()<=st.ignoreEditor)return
   st.leader='source'
   previewFrame.dataset.olwReadingPane='source'
   if(live.current.sync)later(fromEditor)
  }
  view.scrollDOM.addEventListener('scroll',onEditorScroll,{passive:true})
  const onEditorInput=()=>{st.leader='source';st.ignoreEditor=0}
  for(const type of INPUT_EVENTS)view.dom.addEventListener(type,onEditorInput,{passive:true})
  const detach=[]
  st.fromEditor=fromEditor
  // preview-side listeners are attached on each frame load (see onLoad)
  st.attach=()=>{
   const d=doc()
   if(!d||d.__olwSplit)return
   d.__olwSplit=true
   const on=(type,fn,options)=>{
    d.addEventListener(type,fn,options)
    detach.push(()=>d.removeEventListener(type,fn,options))
   }
   on('scroll',()=>{
    if(now()<=st.ignorePreview)return
    st.leader='preview'
    previewFrame.dataset.olwReadingPane='preview'
    if(live.current.sync)later(fromPreview)
   },{passive:true})
   const onInput=()=>{st.leader='preview';st.ignorePreview=0}
   for(const type of INPUT_EVENTS)on(type,onInput,{passive:true})
   // load/error of a picture do not bubble, so listen in the capture phase
   const onPicture=e=>{
    if(e.target?.tagName!=='IMG')return
    rememberImageSize(e.target,st.sizes)
    resync()
   }
   on('load',onPicture,true);on('error',onPicture,true)
   if(!d.__olwLinks){d.__olwLinks=true;bindPreviewLinks(d,t)}
   on('click',e=>{
    if(e.defaultPrevented)return
    e.preventDefault()
    const line=lineOf(e.target)
    if(line==null||!st.view)return
    const pos=st.view.state.doc.line(Math.min(line,st.view.state.doc.lines)).from
    st.view.dispatch({selection:{anchor:pos},scrollIntoView:true})
    st.view.focus()
   })
   detach.push(()=>{delete d.__olwSplit})
  }
  st.schedule(layout.doc,{immediate:true})
  return ()=>{
   previewFrame.removeEventListener('olw-reading-restore',onReadingRestore)
   view.scrollDOM.removeEventListener('scroll',onEditorScroll)
   for(const type of INPUT_EVENTS)view.dom.removeEventListener(type,onEditorInput)
   for(const off of detach.splice(0))off()
   st.sizes.clear()
   queue.close();cancelAnimationFrame(st.frame);view.destroy();st.view=null
  }
 },[])

 // external replacement of the draft (e.g. a reload) without remounting
 useEffect(()=>{
  const st=s.current
  if(!st.view||value===st.raw)return
  st.raw=value
  st.external=true
  st.line=1 // the new state starts with the caret on the first line
  const layout=st.layout=sourceLayout(value,readable)
  try{st.reset(layout)}finally{st.external=false}
  setPending(true);st.schedule(layout.doc)
 },[value])

 useEffect(()=>{store.set('olw.split.sync',sync?'1':'0');if(sync)s.current.fromEditor?.();else cancelAnimationFrame(s.current.frame)},[sync])

 function drag(e){
  if(e.button!==0)return
  const el=e.currentTarget,box=grid.current.getBoundingClientRect()
  el.setPointerCapture?.(e.pointerId)
  let last=ratio
  const move=ev=>{last=clampRatio((ev.clientX-box.left)/box.width);setRatio(last)}
  const up=()=>{el.removeEventListener('pointermove',move);el.removeEventListener('pointerup',up);el.removeEventListener('pointercancel',up);store.set('olw.split.ratio',String(last))}
  el.addEventListener('pointermove',move);el.addEventListener('pointerup',up);el.addEventListener('pointercancel',up)
 }
 function key(e){
  const step={ArrowLeft:-.05,ArrowRight:.05}[e.key]
  if(step==null&&e.key!=='Home'&&e.key!=='End')return
  e.preventDefault()
  const next=clampRatio(e.key==='Home'?.2:e.key==='End'?.8:ratio+step)
  setRatio(next);store.set('olw.split.ratio',String(next))
 }

 return <div className="split-editor" ref={grid} style={{gridTemplateColumns:`minmax(0,${ratio}fr) 7px minmax(0,${1-ratio}fr)`}}>
  <section className="split-pane split-source-pane" aria-label={say(t,'source')}>
   <div className="split-head"><span>{say(t,'source')}</span>
    <label className="split-sync"><input type="checkbox" checked={sync} onChange={e=>setSync(e.target.checked)}/>{say(t,'sync')}</label></div>
   <div ref={host} className="split-source"/>
  </section>
  <div className="split-divider" role="separator" aria-orientation="vertical" aria-label={say(t,'resize')} title={say(t,'resize')}
   aria-valuemin={20} aria-valuemax={80} aria-valuenow={Math.round(ratio*100)} tabIndex={0} onPointerDown={drag} onKeyDown={key}/>
  <section className="split-pane split-preview-pane" aria-label={say(t,'preview')}>
   <div className="split-head"><span>{say(t,'preview')}</span>{pending&&<small>{say(t,'updating')}</small>}</div>
   {failed&&<div className="split-warn" role="status">{say(t,'resolveFailed')}</div>}
   {/* allow-same-origin (never allow-scripts) lets the editor read layout for scroll sync;
       nothing in the frame can run, and the CSP blocks every network request. */}
   <iframe ref={frame} className="split-preview" title={say(t,'preview')} sandbox="allow-same-origin" srcDoc={shell}
    onLoad={()=>{s.current.attach?.();s.current.paint?.();bindImages(frame.current)}}/>
   <p className="split-note">{say(t,'note')}</p>
  </section>
 </div>
}
