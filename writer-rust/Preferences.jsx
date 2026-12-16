import {Storage} from './Storage.jsx'
import {collectSettings} from './portable-settings.js'
import React,{useState,useEffect} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {getCurrentWindow} from '@tauri-apps/api/window'
import {Settings,Image,FilePenLine,Globe,Palette,CodeXml,Stamp,HardDrive,Keyboard,FolderSync,Send,History,Info} from 'lucide-react'
import {imagePreferences,preferencesKey} from './preferences.js'
import {Accounts} from './Accounts'
import {Shortcuts} from './WritingSidebar.jsx'
import {TransferManager} from './TransferManager.jsx'
import {Backup} from './Backup.jsx'
import {AutoPasteSettings} from './Picture.jsx'
import {useTheme} from './Ribbon.jsx'
import {About} from './About.jsx'
import './preferences.css'

const categories=[
 {label:['應用程式','Application'],tabs:[
  ['general',Settings,'一般','General','介面語言 繁體中文 language english'],
  ['about',Info,'關於','About','版本更新紀錄 更新日誌 變更記錄 release notes changelog version'],
  ['appearance',Palette,'外觀','Appearance','主題 淺色 深色 跟隨系統 theme light dark system']
 ]},
 {label:['寫作','Writing'],tabs:[
  ['editing',FilePenLine,'編輯','Editing','編輯區字級 editor font size'],
  ['source',CodeXml,'HTML 原始碼','HTML source','原始碼自動換行 wrap lines in html mode'],
  ['shortcuts',Keyboard,'快捷鍵','Shortcuts','設定快捷鍵 鍵盤 customize keyboard shortcuts']
 ]},
 {label:['圖片處理','Image processing'],tabs:[
  ['pictures',Image,'圖片','Pictures','從剪貼簿貼上圖片 網站設定檔 儲存格式 品質 目標容量 最大寬度 移除 EXIF 資訊 連結至原始圖片 本機圖片資料夾 另存副本 副本檔名 clipboard paste site profile save as PNG JPG JPEG WebP AVIF quality target KB maximum width strip EXIF metadata link original local picture folder export copies filename stem'],
  ['watermark',Stamp,'浮水印','Watermark','貼上圖片時自動套用範本 貼上範本 automatically apply a preset to pasted images']
 ]},
 {label:['網站與發布','Sites and publishing'],tabs:[
  ['accounts',Globe,'網站帳號','Site accounts','管理網站帳號 WordPress manage site accounts'],
  ['publishing',Send,'發布','Publishing','寫作時使用的圖片設定 picture profile while writing'],
  ['transfer',FolderSync,'檔案傳輸','File transfers','FTP FTPS SFTP']
 ]},
 {label:['資料','Data'],tabs:[
  ['backup',HardDrive,'儲存與備份','Save & backup','停止輸入幾秒後自動儲存 備份與排程 autosave after typing stops seconds backups and schedule'],
  ['history',History,'版本歷史','Version history','目前草稿 歷史版本 還原 current draft revisions restore'],
  ['storage',HardDrive,'資料儲存位置','Data location','草稿與帳號 圖片附件 自訂資料夾 可攜模式 匯出設定 匯入設定 portable storage folders drafts attachments export settings import settings']
 ]}
]

function matchingCategories(query){
 const terms=query.normalize('NFKC').toLowerCase().trim().split(/\s+/)
 return categories.map(({label,tabs})=>({label,tabs:tabs.filter(([, ,z,e,keywords])=>{
  const index=[...label,z,e,keywords].join(' ').normalize('NFKC').toLowerCase()
  return terms.every(term=>index.includes(term))
 })})).filter(group=>group.tabs.length)
}

export function Preferences(){
 const {theme,setTheme}=useTheme()
 const [tool,open]=useState('')
 const [section,select]=useState('pictures'),[en,lang]=useState(localStorage.lang==='en')
 const [query,search]=useState('')
 const t=(z,e)=>en?e:z
 useEffect(()=>{document.documentElement.lang=en?"en":"zh-Hant"},[en])
 const [draft,set]=useState(()=>({...imagePreferences(),en})),[applied,last]=useState(draft)
 const [accounts,show]=useState(false),[dir,path]=useState(''),[failed,error]=useState(false)
 const [sites,setSites]=useState([]),[site,setSite]=useState('')
 useEffect(()=>{invoke('attachment_folder').then(path).catch(()=>error(true))},[])
 useEffect(()=>{
   if(accounts)return
   let active=true
   invoke('accounts').then(list=>{if(active){
     setSites(list)
     setSite(id=>list.some(account=>account.id===id)?id:'')
   }}).catch(()=>{if(active)error(true)})
   return ()=>{active=false}
 },[accounts])
 const patch=p=>set(d=>({...d,...p}))
 const picture=site?{...draft,...draft.sites[site]}:draft
 const picturePatch=p=>set(d=>site?
   {...d,sites:{...d.sites,[site]:{...d.sites[site],...p}}}:{...d,...p})
 function resetProfile(){
   const sites={...draft.sites}
   delete sites[site]
   patch({sites})
 }
 const close=()=>getCurrentWindow().destroy()
 async function save(exit){
   const {en:english,...p}=draft
   try{
     localStorage.setItem(preferencesKey,JSON.stringify(p))
     localStorage.lang=english?'en':'zh'
     await invoke("settings_file",{values:collectSettings()})
     last(draft);lang(english);error(false)
     if(exit)close()
   }catch{error(true)}
 }
 const groups=matchingCategories(query),matches=groups.flatMap(group=>group.tabs)
 const current=matches.find(([id])=>id===section)??matches[0]
 const page=current?.[0]
 return <div className="prefs">
  <div className="pref-sidebar">
   <input className="pref-search" type="search" aria-label={t('搜尋設定','Search settings')}
    placeholder={t('搜尋設定','Search settings')} value={query} onChange={e=>search(e.target.value)}
    onKeyDown={e=>{if(e.key==='Escape'&&query){e.preventDefault();search('')}}}/>
   <nav aria-label={t('設定類別','Settings categories')}>
    {groups.map(({label,tabs})=><div key={label[1]} className="pref-category" role="group" aria-label={t(...label)}>
     <h3>{t(...label)}</h3>
     {tabs.map(([id,Icon,z,e])=><button key={id} type="button" aria-pressed={id===page} onClick={()=>select(id)}>
      <Icon aria-hidden="true"/><span>{t(z,e)}</span>
     </button>)}
    </div>)}
   </nav>
  </div>
  <div className="pref-page">
   {current?<h2>{t(current[2],current[3])}</h2>:<p role="status">{t('找不到符合的設定。','No settings match your search.')}</p>}
   {page==='about'&&<About t={t}/>}
   {page==='pictures'&&<>
    <h3>{t('從剪貼簿貼上圖片','Pictures from the clipboard')}</h3>
    <label>{t('網站設定檔','Site profile')}<select value={site} onChange={e=>setSite(e.target.value)}>
     <option value="">{t('預設值','Defaults')}</option>
     {sites.map(account=><option key={account.id} value={account.id}>{account.name||account.id}</option>)}
    </select></label>
    {site&&<button disabled={!draft.sites[site]} onClick={resetProfile}>{t('還原此網站為預設值','Reset this site to defaults')}</button>}
    <fieldset className="pref-profile">
    <legend>{t('貼上處理','Paste processing')}</legend>
    <label>{t('儲存格式','Save as')}<select id="paste-format" value={picture.format} onChange={e=>picturePatch({format:e.target.value})}><option value="auto">{t('自動選擇','Automatic')}</option><option value="png">PNG</option><option value="jpeg">JPG (JPEG)</option><option value="webp">WebP</option><option value="avif">AVIF</option></select></label>
    <label>{t('JPG / WebP / AVIF 品質','JPG / WebP / AVIF quality')}<input type="range" min="1" max="100" disabled={picture.format==='png'} value={picture.quality} onChange={e=>picturePatch({quality:+e.target.value})}/>{picture.quality}</label>
    <label>{t('目標容量 KB（0 表示不限）','Target KB (0 for no limit)')}<input type="number" min="0" max="12000" value={picture.targetKB??0} onChange={e=>picturePatch({targetKB:Math.min(12000,Math.max(0,Math.round(+e.target.value)))})}/></label>
    <label>{t('最大寬度（像素）','Maximum width (px)')}<input type="number" min="1" max="8192" value={picture.width??''} placeholder={t('不限','Unlimited')} onChange={e=>picturePatch({width:e.target.value?Math.min(8192,Math.max(1,Math.round(+e.target.value))):null})}/></label>
    <label><input type="checkbox" checked={picture.stripExif} onChange={e=>picturePatch({stripExif:e.target.checked})}/>{t('移除 EXIF 資訊','Strip EXIF metadata')}</label>
    <label><input type="checkbox" checked={picture.linkOriginal} onChange={e=>picturePatch({linkOriginal:e.target.checked})}/>{t('連結至原始圖片','Link to original picture')}</label>
    {picture.stripExif&&picture.linkOriginal&&<p>{t('EXIF 移除只套用於處理後的圖片。原始圖片連結可能仍含有 EXIF 資訊。','EXIF stripping applies to the processed picture. The linked original can still contain EXIF metadata.')}</p>}
    </fieldset>
    <p>{t('PNG 保留透明背景，適合螢幕截圖。JPG 會將透明區域填成白色。變更只影響之後貼上的圖片。','PNG keeps transparency and suits screenshots. JPG fills transparency with white. Changes apply to new pastes only.')}</p>
    <h3>{t('本機圖片資料夾','Local picture folder')}</h3><code>{dir}</code>
    <label>{t('另存副本的絕對路徑','Absolute folder path for export copies')}<input type="text" maxLength="1024" value={picture.exportDirectory} placeholder={t('留空以停用','Leave blank to disable')} onChange={e=>picturePatch({exportDirectory:e.target.value})}/></label>
    <label>{t('副本檔名（不含副檔名）','Export filename stem')}<input type="text" maxLength="80" value={picture.exportName} onChange={e=>picturePatch({exportName:e.target.value})}/></label>
    <p>{t('可用 {date}、{title}、{hash}、{seq}（流水號）命名。圖片管理中心可依文章另存整批副本。','Use {date}, {title} {hash} and {seq} (sequence) in names. Image Manager can export all copies by post.')}</p>
    <p>{t('副本資料夾必須存在於本機磁碟。檔名重複時會加上編號。','The export folder must already exist on a local drive. Duplicate names get a numeric suffix.')}</p>
    <p>{t('原始碼只記錄相對路徑。手動備份時請一併複製草稿與圖片資料夾。','HTML stores relative paths. Include both the drafts and image folders in manual backups.')}</p></>}
   {page==='editing'&&<><label>{t('編輯區字級','Editor font size')}<input type="range" min="12" max="28" value={draft.size} onChange={e=>patch({size:+e.target.value})}/>{draft.size}px</label>
    <p style={{fontSize:draft.size}}>{t('文章顯示範例','Sample post text')}</p>
</>}
   {page==='history'&&<>
    <p>{t('查看或還原目前文章已儲存的版本。','View or restore saved versions of the current draft.')}</p>
    <button id="settings-history" className="primary" disabled={JSON.stringify(draft)!==JSON.stringify(applied)} onClick={()=>{
     localStorage.setItem('writer.historyRequest',localStorage.getItem('writer.preferencesOwner')||'main')
     localStorage.removeItem('writer.historyRequest')
     close()
    }}>{t('開啟版本歷史…','Open version history…')}</button>
    {JSON.stringify(draft)!==JSON.stringify(applied)&&<p>{t('請先套用變更。','Apply changes first.')}</p>}
   </>}
   {page==='accounts'&&<><p>{t('設定 WordPress 帳號與圖片上傳方式。帳號變更在帳號視窗中另行儲存。','Configure WordPress and image uploads. Account changes are saved separately in the accounts window.')}</p><button className="primary" onClick={()=>show(true)}>{t('管理網站帳號…','Manage site accounts…')}</button></>}
   {page==='general'&&<label>{t('介面語言','Language')}<select value={draft.en?'en':'zh'} onChange={e=>patch({en:e.target.value==='en'})}><option value="zh">繁體中文</option><option value="en">English</option></select></label>}
   {page==='appearance'&&<label>{t('主題（立即生效）','Theme (applied immediately)')}<select value={theme} onChange={e=>setTheme(e.target.value)}>
    <option value="system">{t('跟隨系統','System')}</option><option value="light">{t('淺色','Light')}</option><option value="dark">{t('深色','Dark')}</option></select></label>}
   {page==='source'&&<>    <label><input type="checkbox" checked={draft.wrap} onChange={e=>patch({wrap:e.target.checked})}/>{t('原始碼自動換行','Wrap lines in HTML mode')}</label></>}
   {page==='watermark'&&<><AutoPasteSettings t={t} accounts={sites}/><p>{t('在批次圖片工具建立浮水印範本。這裡的選擇會立即儲存。','Create watermark presets in Batch Images. Selections here save immediately.')}</p></>}
   {page==='transfer'&&<button onClick={()=>open('transfer')}>FTP / FTPS / SFTP…</button>}
   {page==='publishing'&&<><label>{t('寫作時使用的圖片設定','Picture profile while writing')}<select value={draft.siteId} onChange={e=>patch({siteId:e.target.value})}>
    <option value="">{t('上次發布的帳號或預設值','Last publishing account or defaults')}</option>
    {sites.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
    <p>{t('此選擇只影響圖片處理。發布目標、排程和 SEO 在各篇文章的發布視窗設定。','This choice only affects picture processing. Choose the destination, schedule and SEO in each post’s Publish window.')}</p></>}
   {page==='backup'&&<><label>{t('停止輸入幾秒後自動儲存','Autosave after typing stops (seconds)')}<input type="range" min="500" max="10000" step="500" value={draft.delay} onChange={e=>patch({delay:+e.target.value})}/>{draft.delay/1000}</label>
    <button onClick={()=>open('backup')}>{t('備份與排程…','Backups and schedule…')}</button></>}
   {page==='storage'&&<Storage t={t} reload={()=>{
    const english=localStorage.lang==='en',next={...imagePreferences(),en:english}
    set(next);last(next);lang(english)
   }}/>}
   {page==='shortcuts'&&<button onClick={()=>open('keys')}>{t('設定快捷鍵…','Customize shortcuts…')}</button>}
  </div>
  {tool==='transfer'&&<TransferManager t={t} close={()=>open('')}/>}
  {tool==='keys'&&<Shortcuts t={t} close={()=>open('')}/>}
  {tool==='backup'&&<Backup t={t} close={()=>open('')} draft={{}}/>}
  <div className="pref-foot">{failed&&<span role="alert">{t('設定存取失敗','Settings unavailable')}</span>}<button className="primary" onClick={()=>save(true)}>{t('確定','OK')}</button><button onClick={close}>{t('取消','Cancel')}</button><button disabled={JSON.stringify(draft)===JSON.stringify(applied)} onClick={()=>save(false)}>{t('套用','Apply')}</button></div>
  {accounts&&<Accounts t={t} close={()=>show(false)}/>}
 </div>
}
