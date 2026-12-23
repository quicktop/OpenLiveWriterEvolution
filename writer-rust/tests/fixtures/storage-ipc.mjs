// Fake data for the storage UI. Every path is invented; no command reaches Rust or the disk.
const folders=root=>({drafts:root+'\\drafts',images:root+'\\images',backups:root+'\\backups'})
const deep='D:\\'+'Very-Long-Unbroken-Writer-Library-Folder-Name'.repeat(2)+'\\2026 年度部落格寫作資料與備份保存區（請勿刪除）'.repeat(2)
const home='C:\\Users\\example\\AppData\\Local\\tw.example.writer'
const info=extra=>({paths:folders(home),portable:false,base:home,defaults:folders(home),
 mobile:folders('E:\\PortableApps\\Writer\\Data'),pending:null,warning:null,offline:null,configured:null,notices:[],free:5e9,lowSpace:1e9,...extra})
const custom={paths:folders(deep),base:home}
const offline=(reason,extra)=>info({paths:folders(home+'\\offline'),offline:reason,configured:folders(deep),...extra})

export const scenarios={
 custom:{info:info(custom)},
 portable:{info:info({portable:true,base:'E:\\PortableApps\\Writer\\Data',paths:folders('E:\\PortableApps\\Writer\\Data')})},
 missing:{info:offline('missing',{notices:['space:drafts:52428800']})},
 swapped:{info:offline('swapped')},
 readonly:{info:offline('readonly')},
 pending:{info:info({...custom,pending:{mode:'custom',copy:true,paths:folders('F:'+deep.slice(2))}})},
 returning:{info:info({portable:true,paths:folders(deep),base:deep,pending:{mode:'return',copy:false,paths:folders(deep)}})},
 warning:{info:info({...custom,warning:'database'})},
 failed:{errors:{storage_info:'config'}},
 rejected:{info:info(custom),errors:{storage_plan:'occupied'}},
}

// Runs in the page before the app bundle. Keep self-contained.
export function fakeIpc(scenario,lang,theme,label){
 const state=structuredClone(scenario)
 window.__errors=[];addEventListener('error',e=>window.__errors.push(e.message));addEventListener('unhandledrejection',e=>window.__errors.push(String(e.reason?.stack||e.reason)))
 localStorage.clear();localStorage.lang=lang;localStorage['olw.theme']=theme
 window.__TAURI_INTERNALS__={
  metadata:{currentWindow:{label},currentWebview:{label,windowLabel:label}},
  transformCallback:()=>0,unregisterCallback(){},
  async invoke(cmd,args){
   if(state.errors?.[cmd])throw state.errors[cmd]
   if(cmd==='storage_info')return structuredClone(state.info)
   if(cmd==='storage_plan'){state.info.pending=args.plan;return null}
   if(cmd==='accounts')return []
   if(cmd==='settings_file')return {}
   if(cmd==='attachment_folder')return 'C:\\fake\\images'
   return null
  }
 }
}
