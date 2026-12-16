import React,{useMemo,useState} from 'react'
import {Modal} from './Picture'
import {headings,buildToc,removeToc,findToc,expandMacros,removeEmptyParagraphs,externalLinksNewTab,insertSnippet,snippetToken,
 builtinValues,BUILTIN_MACROS,loadMacros,saveMacro,deleteMacro,loadSnippets,saveSnippet,deleteSnippet,SNIPPET_LIMIT} from './article-tools.js'
import './ArticleTools.css'

// Article tools dialog: table of contents, macros and snippets.
// Every action hands the complete new HTML to apply(fullHtml); untouched markup is kept byte for byte.
export function ArticleTools({t,html='',apply,close}){
 const [tab,setTab]=useState('toc')
 const [status,setStatus]=useState('')
 const run=(next,message,none)=>{
  if(next===html){setStatus(none);return}
  apply(next);setStatus(message)
 }
 const tabs=[['toc','目錄','Table of contents'],['macros','巨集','Macros'],['snippets','片段','Snippets']]
 return <Modal close={close}><div className="at">
  <h2>{t('文章工具','Article tools')}</h2>
  <div className="at-tabs" role="tablist">{tabs.map(([id,z,e])=><button key={id} role="tab" aria-selected={tab===id} className={tab===id?'selected':''} onClick={()=>{setTab(id);setStatus('')}}>{t(z,e)}</button>)}</div>
  <div className="at-body" role="tabpanel">
   {tab==='toc'&&<TocTab t={t} html={html} run={run}/>}
   {tab==='macros'&&<MacrosTab t={t} html={html} run={run}/>}
   {tab==='snippets'&&<SnippetsTab t={t} html={html} run={run}/>}
  </div>
  <p className="at-status" role="status">{status}</p>
  <div className="row"><button onClick={close}>{t('關閉','Close')}</button></div>
 </div></Modal>
}

function TocTab({t,html,run}){
 const [min,setMin]=useState(2),[max,setMax]=useState(4)
 const [title,setTitle]=useState(()=>t('目錄','Contents'))
 const [ordered,setOrdered]=useState(false),[position,setPosition]=useState('top')
 const list=useMemo(()=>headings(html,{min,max}),[html,min,max])
 const exists=useMemo(()=>!!findToc(html),[html])
 const levels=[1,2,3,4,5,6]
 const insert=()=>{
  const r=buildToc(html,{min,max,title:title.trim()||t('目錄','Contents'),ordered,position})
  run(r.html,t(`已${r.replaced?'更新':'插入'}目錄（${r.count} 個標題，新增 ${r.added} 個錨點）。`,`Table of contents ${r.replaced?'updated':'inserted'} (${r.count} headings, ${r.added} new anchors).`),t('目錄已是最新狀態。','The table of contents is already up to date.'))
 }
 return <>
  <div className="fields">
   <label>{t('最高層級','From level')}<select value={min} onChange={e=>{const v=+e.target.value;setMin(v);if(v>max)setMax(v)}}>{levels.map(l=><option key={l} value={l}>H{l}</option>)}</select></label>
   <label>{t('最低層級','To level')}<select value={max} onChange={e=>{const v=+e.target.value;setMax(v);if(v<min)setMin(v)}}>{levels.map(l=><option key={l} value={l}>H{l}</option>)}</select></label>
   <label>{t('標題文字','Title')}<input value={title} maxLength={80} onChange={e=>setTitle(e.target.value)}/></label>
   <label>{t('清單樣式','List style')}<select value={ordered?'ol':'ul'} onChange={e=>setOrdered(e.target.value==='ol')}><option value="ul">{t('項目符號','Bullets')}</option><option value="ol">{t('編號','Numbers')}</option></select></label>
   <label>{t('位置','Position')}<select value={position} disabled={exists} onChange={e=>setPosition(e.target.value)}><option value="top">{t('文章開頭','Top of post')}</option><option value="more">{t('「閱讀更多」之後','After the “more” tag')}</option></select></label>
  </div>
  <p className="at-hint">{exists?t('已找到目錄，將在原位置更新。','An existing table of contents will be updated in place.'):t('沒有 id 的標題會自動加上錨點；既有的 id 不會變更。','Headings without an id get an anchor; existing ids are never changed.')}</p>
  <p className="at-count">{t(`${list.length} 個標題`,`${list.length} headings`)}</p>
  <ol className="at-outline">{list.map((h,i)=><li key={i} style={{paddingInlineStart:(h.level-min)*16}}>{h.text}{h.hasId&&<code>#{h.id}</code>}</li>)}</ol>
  <div className="row">
   {exists&&<button onClick={()=>run(removeToc(html),t('已移除目錄。','Table of contents removed.'),'')}>{t('移除目錄','Remove table of contents')}</button>}
   <button className="primary" disabled={!list.length} onClick={insert}>{exists?t('更新目錄','Update table of contents'):t('插入目錄','Insert table of contents')}</button>
  </div>
 </>
}

function MacrosTab({t,html,run}){
 const [list,setList]=useState(()=>loadMacros())
 const [name,setName]=useState(''),[value,setValue]=useState(''),[error,setError]=useState('')
 const [host,setHost]=useState('')
 const now=useMemo(()=>builtinValues(new Date()),[])
 const save=()=>{
  const r=saveMacro({name:name.trim(),value})
  if(r.error){setError(r.error==='name'?t('名稱只能包含文字、數字、底線、點或連字號，且不可與內建巨集相同。','Use letters, digits, _ . or - and avoid built-in names.'):r.error==='value'?t('內容太長。','Value is too long.'):t('無法儲存設定。','Could not save settings.'));return}
  setList(r.list);setName('');setValue('');setError('')
 }
 const none=t('沒有可變更的內容。','Nothing to change.')
 return <>
  <p className="at-hint">{t('在文章中輸入 {{名稱}}，按「展開巨集」後會以文字取代；程式碼、註解與屬性內的標記不會變更。','Type {{name}} in the post, then expand: tokens become plain text. Code, comments and attributes are left alone.')}</p>
  <table className="at-list"><tbody>
   {BUILTIN_MACROS.map(([id,z,e])=><tr key={id}><td><code>{`{{${id}}}`}</code></td><td>{t(z,e)} · {now[id]}</td><td/></tr>)}
   {list.map(m=><tr key={m.name}><td><code>{`{{${m.name}}}`}</code></td><td>{m.value}</td><td><button onClick={()=>setList(deleteMacro(m.name))} aria-label={t('刪除','Delete')+' '+m.name}>{t('刪除','Delete')}</button></td></tr>)}
  </tbody></table>
  <div className="fields">
   <label>{t('名稱','Name')}<input name="macro-name" value={name} maxLength={40} onChange={e=>setName(e.target.value)}/></label>
   <label>{t('取代為','Replace with')}<input name="macro-value" value={value} maxLength={5000} onChange={e=>setValue(e.target.value)}/></label>
  </div>
  {error&&<p className="at-error" role="alert">{error}</p>}
  <div className="row"><button disabled={!name.trim()} onClick={save}>{t('儲存巨集','Save macro')}</button>
   <button className="primary" onClick={()=>{const r=expandMacros(html,list);run(r.html,t(`已展開 ${r.count} 個巨集。`,`Expanded ${r.count} macro(s).`),t('文章中沒有可展開的巨集。','No macros found in the post.'))}}>{t('展開巨集','Expand macros')}</button></div>
  <h3>{t('整理動作','Clean-up actions')}</h3>
  <div className="row at-actions">
   <button onClick={()=>{const r=removeEmptyParagraphs(html);run(r.html,t(`已移除 ${r.count} 個空白段落。`,`Removed ${r.count} empty paragraph(s).`),none)}}>{t('移除空白段落','Remove empty paragraphs')}</button>
   <input aria-label={t('自己的網域（選填）','Own domain (optional)')} placeholder={t('自己的網域（選填）','Own domain (optional)')} value={host} onChange={e=>setHost(e.target.value.trim())}/>
   <button onClick={()=>{const r=externalLinksNewTab(html,host);run(r.html,t(`已更新 ${r.count} 個外部連結。`,`Updated ${r.count} external link(s).`),none)}}>{t('外部連結於新分頁開啟','Open external links in a new tab')}</button>
  </div>
 </>
}

function SnippetsTab({t,html,run}){
 const [list,setList]=useState(()=>loadSnippets())
 const [selected,setSelected]=useState(()=>list[0]?.id||'')
 const [where,setWhere]=useState('bottom')
 const [form,setForm]=useState({id:'',name:'',html:''}),[error,setError]=useState('')
 const current=list.find(s=>s.id===selected)
 const save=()=>{
  const r=saveSnippet(form)
  if(r.error){setError(r.error==='name'?t('請輸入名稱（不可包含大括號）。','Enter a name without braces.'):r.error==='html'?t(`請輸入 HTML（上限 ${SNIPPET_LIMIT} 字元）。`,`Enter HTML (up to ${SNIPPET_LIMIT} characters).`):t('無法儲存設定。','Could not save settings.'));return}
  setList(r.list);setSelected(r.id);setForm({id:'',name:'',html:''});setError('')
 }
 const insert=()=>{
  const r=insertSnippet(html,current,where)
  run(r.html,t(`已插入片段「${current.name}」。`,`Inserted snippet “${current.name}”.`),where==='placeholder'?t(`找不到 ${snippetToken(current.name)}。`,`${snippetToken(current.name)} was not found.`):'')
 }
 return <>
  <p className="at-hint">{t('片段會原樣插入（包含相對圖片路徑）；使用 Gutenberg 的文章會包在自訂 HTML 區塊中。','Snippets are inserted exactly as saved, relative image paths included; Gutenberg posts get a Custom HTML block.')}</p>
  {list.length?<div className="fields">
   <label>{t('片段','Snippet')}<select value={selected} onChange={e=>setSelected(e.target.value)}>{list.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
   <label>{t('插入位置','Insert at')}<select value={where} onChange={e=>setWhere(e.target.value)}>
    <option value="bottom">{t('文章結尾','End of post')}</option><option value="top">{t('文章開頭','Top of post')}</option>
    <option value="more">{t('「閱讀更多」之後','After the “more” tag')}</option><option value="placeholder">{t('取代預留位置','Replace placeholder')}</option></select></label>
  </div>:<p>{t('尚未儲存任何片段。','No snippets yet.')}</p>}
  {current&&<><pre className="at-preview">{current.html}</pre>
   <p className="at-hint">{t('預留位置：','Placeholder: ')}<code>{snippetToken(current.name)}</code></p>
   <div className="row">
    <button onClick={()=>{const next=deleteSnippet(current.id);setList(next);setSelected(next[0]?.id||'')}}>{t('刪除','Delete')}</button>
    <button onClick={()=>setForm({...current})}>{t('編輯','Edit')}</button>
    <button className="primary" onClick={insert}>{t('插入','Insert')}</button>
   </div></>}
  <h3>{form.id?t('編輯片段','Edit snippet'):t('新增片段','New snippet')}</h3>
  <label>{t('名稱','Name')}<input name="snippet-name" value={form.name} maxLength={60} onChange={e=>setForm({...form,name:e.target.value})}/></label>
  <label>HTML<textarea name="snippet-html" rows={5} spellCheck={false} value={form.html} onChange={e=>setForm({...form,html:e.target.value})}/></label>
  {error&&<p className="at-error" role="alert">{error}</p>}
  <div className="row">{form.id&&<button onClick={()=>setForm({id:'',name:'',html:''})}>{t('取消','Cancel')}</button>}
   <button disabled={!form.name.trim()||!form.html.trim()} onClick={save}>{t('儲存片段','Save snippet')}</button></div>
 </>
}
