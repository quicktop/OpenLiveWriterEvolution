// Bundles the real Article Center with the real Preview component of ui.jsx (which cannot be
// imported directly: it starts the whole application) into a caller-owned temporary folder.
import {build} from 'esbuild'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('../..',import.meta.url))
const between=(text,from,to)=>{
 const a=text.indexOf(from),b=text.indexOf(to,a)
 if(a<0||b<0)throw Error('Preview was not found in ui.jsx')
 return text.slice(a,b)
}
function previewModule(){
 const ui=readFileSync(join(root,'ui.jsx'),'utf8')
 return `import React,{useState,useEffect} from 'react'
import DOMPurify from 'dompurify'
import {bindPreviewLinks,previewLinks} from './hyperlinks.js'
import {preview,normalize} from './format'
import {usePreviewImages,forDisplay} from './ArticleImages.jsx'
import {annotateReadingPositions} from './reading-position.js'
import {resolveImages} from './parts'
const themed=body=>body,readImage=async src=>src
${between(ui,'const clean=(s,config)','const readImage=')}
${between(ui,'const resolveHtml=','const storeImage=')}
export ${between(ui,'function Preview(','async function fromClipboard')}`
}
export async function bundlePreview(outfile,format='esm'){
 await build({
  stdin:{contents:`export * from './ArticleImages.jsx'
export {ArticleCenter} from './ArticleCenter.jsx'
export {Preview} from 'olw-preview'
export {default as React} from 'react'
export {createRoot} from 'react-dom/client'
export {act} from 'react'`,resolveDir:root,loader:'jsx'},
  bundle:true,format,globalName:'M',platform:'browser',outfile,jsx:'automatic',loader:{'.css':'empty'},
  define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',
  plugins:[{name:'stubs',setup(b){
   b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri',namespace:'stub'}))
   b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const invoke=(...a)=>globalThis.__invoke(...a)',loader:'js'}))
   b.onResolve({filter:/^olw-preview$/},()=>({path:'preview',namespace:'preview'}))
   b.onLoad({filter:/.*/,namespace:'preview'},()=>({contents:previewModule(),resolveDir:root,loader:'jsx'}))
  }}]
 })
}
