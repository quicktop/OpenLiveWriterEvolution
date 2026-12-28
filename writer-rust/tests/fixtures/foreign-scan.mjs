// 長文外框保護的測試與 benchmark 共用。只解析兩個樣本區塊再複製成長文，
// 避免把 prepare() 在 jsdom 的開檔時間算進來。
import {JSDOM} from 'jsdom'

export const KINDS=['paragraphs','mixed','foreign']
const isForeign=(kind,i)=>kind==='foreign'||(kind==='mixed'&&i%2===0)

export async function load(fidelity=new URL('../../fidelity.js',import.meta.url).href){
 const dom=new JSDOM('<!doctype html><body></body>',{pretendToBeVisual:true})
 for(const k of ['window','document','navigator','DOMParser','Node','HTMLElement','Element','getComputedStyle','MutationObserver','requestAnimationFrame','cancelAnimationFrame'])
  Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true,writable:true})
 const {Editor}=await import('@tiptap/react')
 const {default:StarterKit}=await import('@tiptap/starter-kit')
 const {fidelityExtensions,starterKitOptions,prepare}=await import(fidelity)
 const extensions=[StarterKit.configure(starterKitOptions),...fidelityExtensions((zh,en)=>en)]
 const sample=prepare('<!-- wp:acme/card --><p id="x">x</p><!-- /wp:acme/card -->\n\n<!-- wp:paragraph -->\n<p>x</p>\n<!-- /wp:paragraph -->',extensions,{}).content.content
 if(!sample[0].attrs.olwKey.startsWith('foreign:')||sample[1].attrs.olwKey.startsWith('foreign:'))throw Error('Unexpected sample')
 // 每一塊都是「target<編號>.」，key 也以編號結尾，方便比對歸屬。
 function open(kind,size){
  const content=Array.from({length:size},(_,i)=>{
   const own=isForeign(kind,i),from=sample[own?0:1]
   return {...from,attrs:{...from.attrs,olwKey:(own?'foreign:t':'t')+i,...(own?{id:'f'+i}:{})},content:[{type:'text',text:`target${i}.`}]}
  })
  const editor=new Editor({extensions,content:{type:'doc',content}})
  const caret=(i,offset)=>{
   const text=`target${i}.`
   let at=null
   editor.state.doc.forEach((node,pos)=>{const n=at===null?node.textContent.indexOf(text):-1;if(n>=0)at=pos+1+n})
   if(at===null)throw Error('Missing '+text)
   editor.commands.setTextSelection(at+offset)
  }
  const press=(key,keyCode)=>editor.view.dom.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key,keyCode,bubbles:true,cancelable:true}))
  const blocks=()=>editor.state.doc.content.content.map(n=>[n.type.name,n.attrs.olwKey,n.attrs.id,n.textContent])
  return {editor,caret,press,blocks}
 }
 return {open}
}
