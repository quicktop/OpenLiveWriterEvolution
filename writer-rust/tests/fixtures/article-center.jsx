// Mounts the real ArticleCenter with in-memory data. No Tauri backend, site or library is touched.
import React from 'react'
import {createRoot} from 'react-dom/client'
// Same stylesheet order as ui.jsx; ArticleCenter.css follows from the component import.
import '../../style.css'
import '../../fidelity.css'
import '../../layout-blocks.css'
import '../../dialog.css'
import '../../workspace-layout.css'
import {ArticleCenter} from '../../ArticleCenter.jsx'

const params=new URLSearchParams(location.search)
const en=params.get('lang')==='en'
localStorage.clear()
localStorage.lang=en?'en':'zh-TW'
document.documentElement.lang=en?'en':'zh-Hant'
document.documentElement.dataset.theme=params.get('theme')||'light'
const t=(zh,english)=>en?english:zh
const title=i=>(en?'A rather long fixture article title that has to be truncated ':'這是一篇標題相當冗長、用來檢查截斷行為的測試文章 ')+i
const posts=Array.from({length:30},(_,i)=>({id:1000+i,title:title(i),html:'<p>fixture</p>',status:['publish','draft','future','pending','private'][i%5],
 updated:'2026-12-01T10:20:00',modified:'2026-12-01T10:20:00',date:'2026-12-01T10:20:00',slug:'a-very-long-fixture-slug-number-'+i,
 excerpt:title(i),categories:[en?'Software and productivity':'軟體與生產力工具',en?'Notes':'筆記'],tags:['fixture'],categoryIds:[1],tagIds:[2]}))
const drafts=Array.from({length:30},(_,i)=>({id:'d'+i,title:title(i),updated:1796000000000-i*60000,revision:1,excerpt:title(i)}))
const account={id:'a1',name:en?'Example site with a long account name':'名稱很長的範例測試網站帳號',settings:{site:'https://example.invalid',user:'fixture'}}
window.__TAURI_INTERNALS__={
 async invoke(command,args){
  if(command==='accounts')return [account,{id:'a2',name:'Second fixture',settings:account.settings}]
  if(command==='draft_index')return {drafts:drafts.slice(args.offset,args.offset+args.limit),total:drafts.length}
  if(command==='load_draft')return {...drafts.find(d=>d.id===args.id),html:'<p>fixture</p>'}
  if(command==='center_list')return {posts:posts.slice(args.offset,args.offset+args.limit),more:true}
  if(command==='center_search')return {posts:posts.slice(0,3),more:false}
  if(command==='remote')return null
  throw 'unsupported'
 }
}
window.__closed=0
createRoot(document.getElementById('root')).render(
 <ArticleCenter t={t} close={()=>window.__closed++} open={()=>{}} current={null} flush={async()=>({})} downloadImages={async()=>({saved:0,failed:0})}/>)
