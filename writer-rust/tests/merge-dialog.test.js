// Merge dialog against a mocked backend; nothing here reaches a site or a library.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const root=fileURLToPath(new URL('..',import.meta.url)).replaceAll('\\','/')
const dom=new JSDOM('<!doctype html><main></main>',{url:'https://app.example.test/'})
Object.assign(globalThis,{window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true})
// React's scheduler ports keep the process alive unless they are closed.
const channels=[],NativeChannel=globalThis.MessageChannel
globalThis.MessageChannel=class{constructor(){const c=new NativeChannel();channels.push(c);return c}}
const out=mkdtempSync(join(tmpdir(),'merge-dialog-'))
test.after(()=>{dom.window.close();for(const c of channels){c.port1.close();c.port2.close()}rmSync(out,{recursive:true,force:true})})
const r=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import React,{act} from 'react';import {Merge} from '${root}Merge.jsx';export {createRoot,React,act,Merge}`,resolveDir:root,loader:'jsx'},
 bundle:true,format:'esm',platform:'node',write:false,logLevel:'silent',banner:{js:"import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"},
 plugins:[{name:'stubs',setup(b){
  b.onResolve({filter:/^\.\/Picture$/},()=>({path:'picture',namespace:'stub'}))
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'tauri',namespace:'stub'}))
  b.onResolve({filter:/\.css$/},()=>({path:'css',namespace:'stub'}))
  b.onLoad({filter:/.*/,namespace:'stub'},a=>({resolveDir:root,loader:'jsx',contents:a.path==='picture'
   ?'import React from "react";export const Modal=({children,close,locked})=>React.createElement("dialog",{open:true},React.createElement("button",{onClick:()=>!locked&&close()},"X"),children)'
   :a.path==='tauri'?'export const invoke=(...a)=>globalThis.mockInvoke(...a)':''}))
 }}]})
writeFileSync(join(out,'m.mjs'),r.outputFiles[0].text)
const {createRoot,React,act,Merge}=await import(pathToFileURL(join(out,'m.mjs')).href)

const draft={id:'d',title:'標題',html:'<p>A</p>\n<p>本機</p>\n',revision:3}
async function mount(remotes,props={}){
 const calls=[],opened=[],seen={closed:0}
 globalThis.mockInvoke=async(name,args)=>{
  calls.push([name,args])
  const next=remotes.shift()
  if(typeof next==='string')throw next
  return next
 }
 const host=document.createElement('div');document.body.append(host)
 const app=createRoot(host)
 const render=extra=>act(async()=>app.render(React.createElement(Merge,{t:zh=>zh,draft,close(){seen.closed++},open:d=>opened.push(d),connection:{settings:{}},block(){},...props,...extra})))
 await render()
 const button=text=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(text))
 const click=async text=>{const b=typeof text==='string'?button(text):text;assert.ok(b,'button '+text);await act(async()=>b.click())}
 const type=async value=>{const el=host.querySelector('textarea');await act(async()=>{
  Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype,'value').set.call(el,value)
  el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))})}
 return {host,calls,opened,seen,render,button,click,type,html:()=>host.querySelector('textarea').value,save:()=>button('儲存合併後的草稿'),
  confirm:()=>host.querySelector('.merge-confirm input'),radio:(n,k)=>host.querySelectorAll('.merge-hunk')[n].querySelectorAll('input')[k],
  end:()=>act(async()=>app.unmount())}
}
const site=(html,expect='v1',title='標題')=>({expect,title,html})

test('unapplied choices and unreviewed site text cannot be saved away',async()=>{
 const m=await mount([site('<p>A</p>\n<p>網站</p>\n'),{id:'d'}])
 await m.click('讀取網站版本')
 assert.equal(m.save().disabled,true,'site text would be dropped silently')
 await m.click(m.radio(0,2))
 assert.equal(m.save().disabled,true,'a picked choice is not applied yet')
 assert.match(m.host.textContent,/1 項段落選擇尚未套用/)
 await m.click('套用段落選擇')
 assert.equal(m.html(),'<p>A</p>\n<p>本機</p>\n<p>網站</p>\n')
 assert.equal(m.confirm(),null,'both versions are kept')
 await m.click(m.save())
 assert.deepEqual(m.calls.map(c=>c[0]),['merge_remote','merge_remote'],'saving never publishes')
 assert.deepEqual(m.calls[1][1].edit,{expect:'v1',title:'標題',html:'<p>A</p>\n<p>本機</p>\n<p>網站</p>\n'})
 assert.equal(m.opened.length,1)
 await m.end()
})

test('keeping local text is possible after confirming, and any edit asks again',async()=>{
 const m=await mount([site('<p>A</p>\n<p>網站</p>\n','v1','網站標題')])
 await m.click('讀取網站版本')
 assert.match(m.host.querySelector('.merge-confirm').textContent,/2 處/)
 await m.click(m.confirm())
 assert.equal(m.save().disabled,false)
 await m.type('<p>A</p>\n<p>本機改</p>\n')
 assert.equal(m.save().disabled,true)
 await m.end()
})

test('a site change found while saving keeps the merged text and needs a new review',async()=>{
 const m=await mount([site('<p>A</p>\n<p>網站</p>\n'),'conflict',site('<p>A</p>\n<p>網站</p>\n<p>又新增</p>\n','v2')])
 await m.click('讀取網站版本')
 await m.click('全部兩者都保留');await m.click('套用段落選擇')
 const merged=m.html()
 await m.click(m.save())
 assert.equal(m.opened.length,0)
 assert.match(m.host.textContent,/網站內容再次變更/)
 assert.equal(m.html(),merged)
 assert.equal(m.save().disabled,true)
 await m.click('讀取網站版本')
 assert.equal(m.save().disabled,true,'the new site paragraph has to be decided')
 assert.match(m.host.querySelector('.merge-hunks').textContent,/又新增/)
 await m.end()
})

test('a newer draft passed to an open dialog is never overwritten with its revision',async()=>{
 const m=await mount([site('<p>A</p>\n'),'stale'])
 await m.click('讀取網站版本')
 await m.render({draft:{...draft,html:'<p>較新</p>',revision:4}})
 await m.click(m.save())
 assert.equal(m.calls[1][1].revision,3)
 assert.match(m.host.textContent,/本機草稿已變更/)
 assert.equal(m.html(),draft.html)
 await m.end()
})

test('choices survive typing elsewhere, and closing asks before discarding',async()=>{
 const m=await mount([site('<p>A</p>\n<p>網站</p>\n')])
 await m.click('X')
 assert.equal(m.seen.closed,1,'nothing to lose yet')
 await m.click('讀取網站版本')
 await m.click(m.radio(0,1))
 await m.type('<p>前言</p>\n'+draft.html)
 assert.equal(m.radio(1,1).checked,true)
 assert.equal(m.radio(0,0).checked,true)
 await m.click('X')
 assert.equal(m.seen.closed,1)
 await m.click('繼續合併')
 assert.match(m.html(),/前言/)
 await m.click('關閉');await m.click('捨棄並關閉')
 assert.equal(m.seen.closed,2)
 await m.end()
})

test('differences beyond the first page stay reachable',async()=>{
 const many=f=>Array.from({length:201},(_,i)=>`<p>共同${i}</p>\n<p>${f(i)}</p>\n`).join('')
 const m=await mount([site(many(i=>'網站'+i))],{draft:{...draft,html:many(i=>'mine '+i)}})
 await m.click('讀取網站版本')
 assert.equal(m.host.querySelectorAll('.merge-hunk').length,200)
 await m.click('顯示更多')
 assert.equal(m.host.querySelectorAll('.merge-hunk').length,201)
 await m.end()
})
