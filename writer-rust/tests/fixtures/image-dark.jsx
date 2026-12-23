// Mounts the real picture surfaces (ArticleBatch, PictureBatch, picture toolbar and resize handles)
// with synthetic pictures and an in-memory backend. No Tauri, site or library is touched.
import React,{useState,useEffect} from 'react'
import {createRoot} from 'react-dom/client'
// Same stylesheet order as ui.jsx; component CSS follows from the component imports.
import '../../style.css'
import '../../fidelity.css'
import '../../layout-blocks.css'
import '../../dialog.css'
import '../../workspace-layout.css'
import {useEditor,EditorContent} from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import {ArticleBatch} from '../../ArticleBatch.jsx'
import {Picture} from '../../Picture.jsx'
import {PictureBatch} from '../../PictureBatch.jsx'
import {EditorToolbar} from '../../EditorToolbar.jsx'
import {visualExtensions} from '../../toolbar.js'

const params=new URLSearchParams(location.search)
const en=params.get('lang')==='en',view=params.get('view')||'batch'
localStorage.clear()
localStorage.lang=en?'en':'zh-TW'
document.documentElement.lang=en?'en':'zh-Hant'
document.documentElement.dataset.theme=params.get('theme')||'light'
const t=(zh,english)=>en?english:zh

// Synthetic pictures: a solid fill of the worst case for the picture frame (same teal as the frame).
function picture(color,w=480,h=300,type='image/png'){
 const c=document.createElement('canvas');c.width=w;c.height=h
 const x=c.getContext('2d');x.fillStyle=color;x.fillRect(0,0,w,h)
 return c.toDataURL(type)
}
const big=picture(params.get('picture')||'#259782')
const accounts=[{id:'site-one',name:en?'Example site with a long account name':'名稱很長的範例測試網站帳號'}]
window.__TAURI_INTERNALS__={
 async invoke(command,args){
  if(command==='process_picture')return picture('#888888',8,8)
  if(command==='save_attachment')return 'attachments/'+'d'.repeat(64)+'.png'
  if(command==='read_attachment')return big
  if(command==='accounts')return accounts
  throw 'unsupported '+command
 }
}
window.__closed=0
window.__file=name=>new Promise(done=>{const c=document.createElement('canvas');c.width=320;c.height=200
 const x=c.getContext('2d');x.fillStyle='#c0504d';x.fillRect(0,0,320,200);c.toBlob(b=>done(new File([b],name,{type:'image/png'})))})

function Editor(){
 const editor=useEditor({extensions:[StarterKit,Image.configure({allowBase64:true}),...visualExtensions],
  content:`<p>before</p><img src="${big}" alt="synthetic"><p>after</p>`})
 useEffect(()=>{window.__editor=editor},[editor])
 return <main className="workspace"><div className="writing-area"><article>
  <EditorToolbar editor={editor} t={t} storage={null} compact={false} editImage={()=>{}} insertImage={()=>{}}/>
  <div className="paper"><EditorContent editor={editor}/></div>
 </article></div></main>
}

function Batch(){
 const [open,setOpen]=useState(false)
 const html=`<img src="${big}"><img src="${picture('#336699',200,100)}"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><img src="https://example.invalid/w.jpg">`
 return <main><button id="opener" onClick={()=>setOpen(true)}>open</button><button id="behind">behind</button>
  {open&&<ArticleBatch t={t} draft={{html}} images={{}} apply={()=>{}} close={()=>{window.__closed++;setOpen(false)}}/>}</main>
}

createRoot(document.getElementById('root')).render(
 view==='editor'?<Editor/>:view==='picture-batch'?<PictureBatch t={t} close={()=>window.__closed++} insert={async()=>{}} accounts={accounts}/>:
 view==='picture'?<Picture t={t} target={{src:big,alt:'synthetic'}} close={()=>window.__closed++} apply={async()=>{}}/>:<Batch/>)
