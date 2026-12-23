import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {JSDOM} from 'jsdom'

async function load(){
 const {outputFiles}=await build({
  stdin:{contents:`export {ImageManager} from './ImageManager.jsx'
   export {createElement, act} from 'react'
   export {createRoot} from 'react-dom/client'`,resolveDir:fileURLToPath(new URL('../',import.meta.url))},
  bundle:true,write:false,format:'esm',loader:{'.css':'empty'},jsx:'automatic',
  plugins:[{name:'mocks',setup(b){
   b.onResolve({filter:/^(react|react\/jsx-runtime|react-dom\/client)$/},a=>({path:import.meta.resolve(a.path),external:true}))
   b.onResolve({filter:/^@tauri-apps\//},a=>({path:a.path,namespace:'mock'}))
   b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:`export const invoke=(...a)=>globalThis.__invoke(...a)
    export const getCurrentWindow=()=>({label:'main'}), listen=async()=>()=>{}, emit=async()=>{}, convertFileSrc=s=>s`,loader:'js'}))
  }}],
 })
 return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
}

test('image manager: keyboard reorder keeps focus and the typed export name with the picture',async()=>{
 const {window}=new JSDOM('<main></main>',{url:'https://localhost/'})
 globalThis.window=window
 globalThis.document=window.document
 globalThis.localStorage=window.localStorage
 globalThis.IS_REACT_ACT_ENVIRONMENT=true
 window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
 window.HTMLDialogElement.prototype.close=function(){this.open=false}
 globalThis.__invoke=async cmd=>cmd==='image_inventory'?{files:{},missing:[],unused:[],uploaded:{}}:{}
 const {ImageManager,createElement,act,createRoot}=await load()
 const src=`attachments/${'a'.repeat(64)}.png`
 // Equal lengths, so the two pictures trade identical source offsets.
 const html=['one','two','six'].map(alt=>`<p><img src="${src}" alt="${alt}"></p>`).join('')
 let applied
 const root=createRoot(document.querySelector('main'))
 await act(async()=>root.render(createElement(ImageManager,{t:zh=>zh,draft:{id:'d',html,title:''},apply:v=>{applied=v},close(){}})))
 const row=i=>document.querySelectorAll('.image-manager-row')[i]
 const exportInput=i=>row(i).querySelector('.image-manager-export input')
 const type=async(input,value)=>act(async()=>{
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input,value)
  input.dispatchEvent(new window.Event('input',{bubbles:true}))
 })
 const folder=[...document.querySelectorAll('label')].find(l=>l.textContent==='本機資料夾路徑').querySelector('input')
 await type(folder,'C:/synthetic')
 await type(exportInput(0),'mine')
 const down=row(0).querySelector('[data-move=down]')
 assert.equal(down.getAttribute('aria-label'),'下移圖片 1')
 down.focus()
 await act(async()=>down.click())
 assert.equal(exportInput(1).value,'mine')
 assert.equal(exportInput(0).value,'two')
 assert.equal(document.activeElement.getAttribute('aria-label'),'下移圖片 2')
 await act(async()=>document.activeElement.click())
 // At the end of the list the down button is disabled, so focus moves to up.
 assert.equal(document.activeElement.getAttribute('aria-label'),'上移圖片 3')
 assert.equal(exportInput(2).value,'mine')
 await act(async()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='套用至文章').click())
 assert.equal(applied,['two','six','one'].map(alt=>`<p><img src="${src}" alt="${alt}"></p>`).join(''))
 await act(async()=>root.unmount())
})
