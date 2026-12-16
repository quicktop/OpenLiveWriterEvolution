import React,{useEffect,useMemo,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {snippet,preflight,describeIssue,collectLinks,restrict,linkText,seoMessages,width,LIMITS} from './seo'
import './SeoPanel.css'

// SEO panel for the publish dialog. `value` becomes `job.seo` (Rust `seo::apply`):
// {plugin:'none'|'yoast'|'rankmath', title, description, focus, canonical, noindex:null|true|false}.
// Network use is explicit only: "Read writable fields" (read-only OPTIONS to the configured
// site) and the opt-in link check. Nothing is sent while typing.
const fieldNames={title:['SEO 標題','SEO title'],description:['中繼描述','Meta description'],focus:['焦點關鍵字','Focus keyphrase'],canonical:['正規網址','Canonical URL'],noindex:['搜尋引擎索引','Search indexing']}
const icons={error:'✕',warn:'!',info:'i'}
function Counter({text,limit}){
 const n=width(text||'')
 return <small className={'seo-count'+(n>limit?' over':'')}>{n}/{limit}</small>
}
export function SeoPanel({t,draft,settings,accountId=null,value={},onChange}){
 const [fields,setFields]=useState(null),[reading,read]=useState(false),[readError,failRead]=useState('')
 const [consent,agree]=useState(false),[checking,check]=useState(false),[results,setResults]=useState(null),[linkError,failLinks]=useState('')
 const [mobile,setMobile]=useState(false)
 const v={plugin:'none',title:'',description:'',focus:'',canonical:'',noindex:null,...value}
 const set=patch=>onChange?.(restrict({...v,...patch},fields))
 const html=draft?.html||'',title=draft?.title||''
 const site=settings?.site||''
 const preview=useMemo(()=>snippet({title,seo:v,html,site}),[title,html,site,v.title,v.description,v.canonical])
 const issues=useMemo(()=>preflight({html,title,seo:v,site}),[title,html,site,v.title,v.description,v.focus])
 const links=useMemo(()=>collectLinks(html),[html])
 // Results belong to the HTML they were made for.
 useEffect(()=>{setResults(null);failLinks('')},[html])
 useEffect(()=>{setFields(null);failRead('')},[site,settings?.user,accountId])
 const writable=f=>!fields||!!fields[v.plugin]?.[f]
 async function readFields(){
  if(reading)return
  read(true);failRead('')
  try{
   const f=await invoke('seo_schema',{settings:{...settings,port:Number(settings?.port)||21},accountId,kind:'posts'})
   setFields(f)
   const plugin=v.plugin==='none'&&f.detected?.length===1?f.detected[0]:v.plugin
   onChange?.(restrict({...v,plugin},f))
  }catch(e){failRead(String(e?.message||e))}finally{read(false)}
 }
 async function checkLinks(){
  if(!consent||checking||!links.check.length)return
  check(true);failLinks('');setResults(null)
  try{setResults(await invoke('seo_check_links',{urls:links.check,consent:true}))}
  catch(e){failLinks(String(e?.message||e))}finally{check(false)}
 }
 const counts=issues.reduce((m,i)=>(m[i.level]++,m),{error:0,warn:0,info:0})
 const broken=results?.filter(r=>r.status==='broken').length||0
 const field=(k,input)=><label className={'seo-field'+(writable(k)?'':' locked')}>{t(...fieldNames[k])}{input}
  {!writable(k)&&<small className="seo-note">{t('此網站未開放寫入此欄位，不會送出','This site does not expose this field as writable; it will not be sent')}</small>}</label>
 const on=v.plugin!=='none'
 return <details className="seo-panel">
  <summary>SEO <span className="seo-badges">
   {counts.error>0&&<span className="seo-badge error">{counts.error} {t('錯誤','errors')}</span>}
   {counts.warn>0&&<span className="seo-badge warn">{counts.warn} {t('建議','warnings')}</span>}
   {broken>0&&<span className="seo-badge error">{broken} {t('失效連結','broken links')}</span>}
   {on&&<span className="seo-badge plugin">{v.plugin==='yoast'?'Yoast SEO':'Rank Math'}</span>}</span></summary>

  <section className="seo-section">
   <div className="seo-head"><h3>{t('搜尋結果預覽','Search result preview')}</h3>
    <div className="seo-toggle" role="group"><button type="button" aria-pressed={!mobile} onClick={()=>setMobile(false)}>{t('桌面','Desktop')}</button><button type="button" aria-pressed={mobile} onClick={()=>setMobile(true)}>{t('行動','Mobile')}</button></div></div>
   <div className={'seo-serp'+(mobile?' mobile':'')} aria-label={t('搜尋結果預覽','Search result preview')}>
    <div className="seo-crumb">{preview.breadcrumb||t('（尚未設定網站網址）','(site URL not set)')}</div>
    <div className="seo-title">{preview.title||t('（無標題）','(untitled)')}</div>
    <div className="seo-desc">{preview.description||t('（無內文）','(no text)')}</div>
   </div>
   <p className="seo-hint">{t('預覽為近似值；實際顯示由搜尋引擎決定。','Approximate preview; search engines decide the final display.')}
    {preview.generated&&' '+t('未填描述時顯示內文摘錄。','Without a description, an excerpt is shown.')}</p>
  </section>

  <section className="seo-section">
   <div className="seo-plugin">
    <label>{t('寫入 SEO 外掛欄位','Write SEO plugin fields')}<select value={v.plugin} onChange={e=>set({plugin:e.target.value})}>
     <option value="none">{t('不寫入（只預覽與檢查）','Do not write (preview and checks only)')}</option>
     <option value="yoast">Yoast SEO</option><option value="rankmath">Rank Math</option></select></label>
    <button type="button" disabled={reading||!site} onClick={readFields}>{reading?t('讀取中…','Reading…'):t('讀取可寫欄位（唯讀）','Read writable fields (read-only)')}</button>
   </div>
   {fields&&<p className="seo-hint">{fields.detected?.length?t('網站 REST 結構偵測到：','Site REST schema exposes: ')+fields.detected.map(p=>p==='yoast'?'Yoast SEO':'Rank Math').join('、'):t('網站 REST 結構未開放任何 Yoast／Rank Math 欄位；需要外掛或程式碼以 register_post_meta 開放 show_in_rest。','The site REST schema exposes no Yoast/Rank Math fields; they must be registered with show_in_rest.')}</p>}
   {readError&&<p className="warn">{t('無法讀取網站欄位','Cannot read site fields')} ({readError})</p>}
   {on&&!fields&&<p className="seo-hint">{t('只會寫入網站 REST 結構明確標示可寫的欄位；發布時若有欄位不可寫將停止發布。','Only fields the site REST schema marks writable are sent; publishing stops if a field is not writable.')}</p>}
   {on&&<div className="seo-fields">
    {field('title',<><input value={v.title} disabled={!writable('title')} placeholder={title} maxLength={300} onChange={e=>set({title:e.target.value})}/><Counter text={preview.fullTitle} limit={LIMITS.title}/></>)}
    {field('focus',<input value={v.focus} disabled={!writable('focus')} maxLength={200} onChange={e=>set({focus:e.target.value})}/>)}
    {field('description',<><textarea rows={3} value={v.description} disabled={!writable('description')} maxLength={1000} onChange={e=>set({description:e.target.value.replace(/[\r\n]+/g,' ')})}/><Counter text={v.description} limit={LIMITS.description}/></>)}
    {field('canonical',<input type="url" value={v.canonical} disabled={!writable('canonical')} placeholder="https://" onChange={e=>set({canonical:e.target.value})}/>)}
    {field('noindex',<select value={v.noindex===null?'':v.noindex?'noindex':'index'} disabled={!writable('noindex')} onChange={e=>set({noindex:e.target.value===''?null:e.target.value==='noindex'})}>
     <option value="">{t('不變更（使用網站預設）','Unchanged (site default)')}</option><option value="index">{t('允許索引','Allow indexing')}</option><option value="noindex">{t('禁止索引（noindex）','Do not index (noindex)')}</option></select>)}
   </div>}
  </section>

  <section className="seo-section">
   <h3>{t('發布前檢查','Preflight')}</h3>
   {issues.length?<ul className="seo-issues">{issues.map(i=><li key={i.code} className={i.level}><b aria-hidden>{icons[i.level]}</b><span>{describeIssue(i,t)}
    {i.items?.length>0&&<small>{i.items.slice(0,5).join(' · ')}{i.items.length>5?' …':''}</small>}</span></li>)}</ul>
   :<p className="success">{t('沒有發現問題','No issues found')}</p>}
  </section>

  <section className="seo-section">
   <h3>{t('失效連結檢查','Broken link check')}</h3>
   <p className="seo-hint">{t(`外部連結 ${links.check.length} 個；本機附件 ${links.local} 個、私有或內部網址 ${links.private} 個、其他 ${links.skip} 個不檢查。`,`${links.check.length} external links; ${links.local} local attachments, ${links.private} private/internal and ${links.skip} other links are not checked.`)}
    {links.over>0&&' '+t(`另有 ${links.over} 個超過上限未檢查。`,`${links.over} more exceed the limit.`)}</p>
   <label className="confirm"><input type="checkbox" checked={consent} onChange={e=>{agree(e.target.checked)}}/>{t('我同意由本機直接連線到上述外部網址（對方會看到我的 IP；不送出 Cookie、帳密或來源頁）。','I agree to contact these external URLs directly from this computer (they will see my IP; no cookies, credentials or referrer are sent).')}</label>
   <button type="button" disabled={!consent||checking||!links.check.length} onClick={checkLinks}>{checking?t('檢查中…','Checking…'):t('檢查連結','Check links')}</button>
   {linkError&&<p className="warn">{t(...(seoMessages[linkError]||[`檢查失敗（${linkError}）`,`Check failed (${linkError})`]))}</p>}
   {results&&<ul className="seo-links">{results.map(r=><li key={r.url} className={r.status}><span className="seo-url" title={r.url}>{r.url}</span><span>{linkText(r,t)}</span></li>)}</ul>}
  </section>
 </details>
}
export default SeoPanel
