import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

// Bundles Accounts.jsx with Picture/CSS stubbed (React and Tauri stay external) so the
// exported helpers and the first render can be checked without a browser or backend.
const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const out=mkdtempSync(join(tmpdir(),'accounts-sftp-'))
const file=join(out,'accounts.mjs')
const r=await build({entryPoints:[join(root,'Accounts.jsx')],bundle:true,format:'esm',platform:'node',write:false,jsx:'transform',
 external:['react','react-dom','@tauri-apps/api/core'],logLevel:'silent',
 plugins:[{name:'stubs',setup(b){
  b.onResolve({filter:/^\.\/Picture$/},()=>({path:'picture',namespace:'stub'}))
  b.onResolve({filter:/\.css$/},()=>({path:'css',namespace:'stub'}))
  b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:a.path==='picture'?'import React from "react";export const Modal=({children})=>React.createElement("dialog",null,children)':'',loader:'jsx'}))
 }}]})
writeFileSync(file,r.outputFiles[0].text.replace(/from "react"/g,`from ${JSON.stringify(pathToFileURL(join(root,'node_modules/react/index.js')).href)}`).replace(/from "@tauri-apps\/api\/core"/g,`from ${JSON.stringify(pathToFileURL(join(root,'node_modules/@tauri-apps/api/core.js')).href)}`))
const m=await import(pathToFileURL(file).href)
test.after(()=>rmSync(out,{recursive:true,force:true}))

const base={site:'https://blog.example.org/',user:'alice',password:'typed',route:'wp',host:'',port:21,folder:'',public:'',login:'',secret:'s',fingerprint:'',verify:false}
const key=c=>'SHA256:'+c.repeat(43)

test('pins are normalised like the backend',()=>{
 assert.equal(m.normalizePin(' sha256:'+'A'.repeat(43)+'= '),key('A'))
 assert.equal(m.normalizePin('A'.repeat(43)),key('A'))
 for(const bad of ['','SHA256:','SHA256:short','MD5:aa:bb','SHA256:'+'*'.repeat(43),null,undefined])assert.equal(m.normalizePin(bad),'')
})

test('route switch moves default ports and drops pin, secret and verify where they do not apply',()=>{
 let r=m.edit(base,'route','sftp')
 assert.equal(r.settings.port,22)
 assert.equal(r.settings.secret,'')
 r=m.edit({...r.settings,fingerprint:key('A'),verify:true,secret:'x'},'route','ftps')
 assert.deepEqual([r.settings.port,r.settings.fingerprint,r.settings.secret,r.settings.verify],[21,'','',true])
 r=m.edit({...base,route:'ftps',port:990},'route','sftp')
 assert.equal(r.settings.port,990,'custom ports are kept')
 r=m.edit({...base,route:'sftp',port:22,verify:true},'route','wp')
 assert.equal(r.settings.verify,false)
})

test('a new pin keeps the typed password but no longer offers the remembered one',()=>{
 const r=m.edit({...base,route:'sftp',secret:'typed-sftp'},'fingerprint',key('B'))
 assert.equal(r.settings.secret,'typed-sftp')
 assert.equal(r.forget,true)
 for(const k of ['host','port','login'])assert.equal(m.edit({...base,route:'sftp'},k,'x').settings.secret,'')
 assert.equal(m.edit(base,'site','https://other.example/').settings.password,'')
})

test('payload sends pin only for SFTP and verify only for file routes',()=>{
 assert.deepEqual(m.payload({...base,route:'sftp',port:'2222',fingerprint:' '+key('A')+' ',verify:true}),{...base,route:'sftp',port:2222,fingerprint:key('A'),verify:true})
 assert.deepEqual(m.payload({...base,route:'ftps',port:'990',fingerprint:key('A'),verify:1}),{...base,route:'ftps',port:990,fingerprint:'',verify:true})
 assert.deepEqual(m.payload({...base,port:'2121',fingerprint:key('A'),verify:true}),{...base,port:21,fingerprint:'',verify:false})
})

test('every transfer error code has zh-TW and English text',()=>{
 for(const k of ['sftp','tls','hostkey','fingerprint','upload','verify','image','ftp','url','settings','account']){
  assert.equal(m.messages[k].length,2,k)
  assert.ok(m.messages[k].every(s=>typeof s==='string'&&s.length>5),k)
 }
 assert.match(m.messages.fingerprint[0],/未送出密碼/)
})

test('dialog renders with the SFTP route offered',async()=>{
 const React=(await import(pathToFileURL(join(root,'node_modules/react/index.js')).href)).default
 const {renderToStaticMarkup}=await import(pathToFileURL(join(root,'node_modules/react-dom/server.node.js')).href)
 const html=renderToStaticMarkup(React.createElement(m.Accounts,{t:(z,e)=>z+'|'+e,close(){}}))
 assert.match(html,/<option value="sftp">/)
 assert.match(html,/<option value="ftps">/)
 assert.doesNotMatch(html,/伺服器指紋/,'pin UI only for SFTP')
})
