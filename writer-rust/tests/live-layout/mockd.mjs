// SIMULATED site data via CDP Fetch on the Tauri IPC channel (http://ipc.localhost/<cmd>) of the test
// WebView only. Network-bound commands are answered locally or refused, so nothing reaches a site.
// Local commands (drafts, accounts, settings) pass through to the real app.
// Config: <evidence>/mock.json  {"linked":{"<draftId>":1},"slug":"...","total":120}  (re-read on every call)
// Log:    <evidence>/mock-log.txt
// Usage: node mockd.mjs <evidence>   (attaches to every tauri page; re-scans every 2 s for new windows)
import {readFileSync,appendFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
const evidence=process.argv[2]
const state=JSON.parse(readFileSync(join(evidence,'state.json'),'utf8'))
const base='http://127.0.0.1:'+state.port
const SITE='https://example.invalid/'
const cfg=()=>{try{return JSON.parse(readFileSync(join(evidence,'mock.json'),'utf8'))}catch{return {linked:{}}}}
const log=s=>appendFileSync(join(evidence,'mock-log.txt'),new Date().toISOString()+' '+s+'\n')
const cats=[
 {id:4,name:'Demo category',parent:0},{id:5,name:'3C',parent:0},{id:6,name:'AI相關',parent:0},
 {id:61,name:'生成式 AI 工具',parent:6},{id:62,name:'大型語言模型與提示詞工程實務',parent:61},
 {id:7,name:'Android軟體',parent:0},{id:8,name:'APP01',parent:0},{id:9,name:'Featured',parent:0},
 {id:10,name:'VeryLongCategoryName'.repeat(4),parent:0},
 {id:11,name:'非常長的分類名稱用來測試換行與裁切是否正常顯示在發布視窗與屬性列中',parent:5},
 ...Array.from({length:60},(_,i)=>({id:100+i,name:'Topic '+i,parent:i%7===0?0:100+i-(i%7)}))]
const tags=[{id:900,name:'Windows'},{id:901,name:'教學'},{id:902,name:'Rust'},{id:903,name:'WordPress'},
 ...Array.from({length:40},(_,i)=>({id:910+i,name:'標籤'+i}))]
const post=c=>({id:8807,status:c.status||'draft',date:'2026-12-10T08:00:00',slug:c.slug??'a56-layout-check-slug',author:1,categories:[6,61],tags:[900],
 excerpt:'',link:SITE+'?p=8807',featured:0,permalinkTemplate:c.template===undefined?SITE+'%postname%/':c.template})
const rows=(n,off=0)=>Array.from({length:n},(_,k)=>{const i=k+off;const d=new Date(Date.UTC(2026,11,15,9,30)-i*36e5*19);return {
 id:9000-i,title:i%9===3?'這是一篇標題非常非常長的模擬文章，用來檢查文章中心表格欄寬、換行與裁切是否正常 #'+i:(i%11===5?'Supercalifragilisticexpialidocious-UnbrokenEnglishTitleWithoutSpaces-'+i:'模擬文章 '+i),
 html:'<p>模擬內文 '+i+'。'+'這是用來預覽的段落。'.repeat(8)+'</p>',status:['publish','draft','future','private','pending'][i%5],
 categories:['AI相關','3C'].slice(0,1+i%2),tags:['Windows'],categoryIds:[6],tagIds:[900],
 updated:d.toISOString().slice(0,19)+'Z',modified:d.toISOString().slice(0,19),date:d.toISOString().slice(0,19),slug:'mock-post-'+i,link:SITE+'mock-post-'+i+'/',
 excerpt:'',featuredMedia:0}})
function answer(cmd,args){
 const c=cfg()
 switch(cmd){
  case 'remote':return c.linked?.[args?.id]?{ok:{site:SITE,post:8807,pending:false,kind:'post',link:SITE+'?p=8807'}}:null
  case 'publish_options':return {ok:{categories:cats,tags,authors:[{id:1,name:'模擬作者'}],post:args?.id&&c.linked?.[args.id]?post(c):null,permalinkTemplate:SITE+'%postname%/'}}
  case 'cached_terms':return {ok:{categories:cats,tags,post:args?.post?post(c):null}}
  case 'center_list':{const off=args?.offset||0,lim=args?.limit||20,all=c.total??120;return {ok:{posts:rows(Math.max(0,Math.min(lim,all-off)),off),more:off+lim<all}}}
  case 'center_search':return {ok:{posts:rows(5),more:false}}
  case 'sync_posts':return {ok:{posts:rows(c.total??120)}}
  case 'media_library':return {ok:{items:[],pages:1}}
  case 'test_connection':case 'publish':case 'open_publication':case 'browse_site_post':case 'open_site_post':case 'site_import':
  case 'center_update':case 'center_trash':case 'sftp_host_key':case 'match_pending':case 'reconcile_post':return {err:'mock-offline'}
  default:return null
 }
}
const attached=new Set()
async function attach(p){
 attached.add(p.id)
 const ws=new WebSocket(p.webSocketDebuggerUrl)
 await once(ws,'open')
 let id=0
 const send=(method,params={})=>ws.send(JSON.stringify({id:++id,method,params}))
 ws.addEventListener('message',e=>{
  const m=JSON.parse(e.data)
  if(m.method!=='Fetch.requestPaused')return
  const {requestId,request}=m.params
  const cmd=decodeURIComponent(new URL(request.url).pathname.slice(1))
  let args={};try{args=JSON.parse(request.postData||'{}')}catch{}
  const a=request.method==='POST'?answer(cmd,args):null
  if(!a){send('Fetch.continueRequest',{requestId});return}
  log((a.ok!==undefined?'MOCK ':'REFUSED ')+cmd+' '+JSON.stringify(args).slice(0,160))
  const body=Buffer.from(JSON.stringify(a.ok!==undefined?a.ok:a.err)).toString('base64')
  send('Fetch.fulfillRequest',{requestId,responseCode:200,body,responseHeaders:[
   {name:'Content-Type',value:'application/json'},{name:'Tauri-Response',value:a.ok!==undefined?'ok':'error'},
   {name:'Access-Control-Allow-Origin',value:'*'},{name:'Access-Control-Expose-Headers',value:'Tauri-Response'}]})
 })
 ws.addEventListener('close',()=>attached.delete(p.id))
 send('Fetch.enable',{patterns:[{urlPattern:'http://ipc.localhost/*',requestStage:'Request'}]})
 log('attached '+p.url)
}
log('mockd start')
while(!existsSync(join(evidence,'stop'))){
 try{for(const p of (await (await fetch(base+'/json/list')).json()).filter(x=>x.type==='page'&&x.url.startsWith('http://tauri.localhost')&&!attached.has(x.id)))await attach(p)}
 catch(e){if(String(e).includes('ECONNREFUSED'))break}
 await wait(2000)
}
log('mockd stop')
process.exit(0)
