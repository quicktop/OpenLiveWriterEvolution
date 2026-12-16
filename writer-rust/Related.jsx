import {DialogClose} from './DialogClose.jsx'
import React, {useEffect, useMemo, useRef, useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {sameSite, textOf} from './article-center.js'
import {cachedRelatedPosts, loadSnippets, rankRelated, relatedLinkHtml, rememberRelatedPosts,
 saveSnippets, sitePostUrl, snippetHtml, SNIPPET_LIMIT, SNIPPET_BODY_LIMIT} from './related.js'
import './related.css'

const emptySnippet = {name:'', body:'', format:'text', slot:0}

export function Related({t, draft, close, insert}) {
 const dialog = useRef(null)
 const pending = useRef(false)
 const alive = useRef(false)
 const [panel, setPanel] = useState('posts')
 const [accounts, setAccounts] = useState(null)
 const [accountId, setAccountId] = useState('')
 const [remote, setRemote] = useState(null)
 const [busy, setBusy] = useState(false)
 const [message, setMessage] = useState('')
 const [posts, setPosts] = useState(null)
 const [snippets, setSnippets] = useState(() => {
  try { return loadSnippets(localStorage) } catch { return null }
 })
 const [editing, setEditing] = useState(null)
 const account = accounts?.find(item => item.id === accountId)
 const site = account?.settings?.site
 const currentPost = site && remote?.site && sameSite(site, remote.site) ? remote.post : undefined
 const ranked = useMemo(() => rankRelated(posts ?? [], draft, currentPost), [posts, draft, currentPost])

 useEffect(() => {
  const element = dialog.current
  element.showModal()
  alive.current = true
  return () => { alive.current = false; element.close() }
 }, [])

 useEffect(() => {
  let active = true
  Promise.all([
   invoke('accounts'),
   draft?.id ? invoke('remote', {id:draft.id}).catch(() => null) : null
  ]).then(([all, state]) => {
   if (!active) return
   const sites = (Array.isArray(all) ? all : []).filter(a => a?.id && sitePostUrl(a.settings?.site, 1))
   const preferred = state?.site && sites.find(item => sameSite(item.settings.site, state.site))
   const selected = preferred || sites[0]
   setRemote(state)
   setAccounts(sites)
   setAccountId(selected?.id ?? '')
   setPosts(cachedRelatedPosts(selected) ?? null)
  }, () => {
   if (active) setAccounts([])
   if (active) setMessage(t('無法載入網站帳號。', 'Could not load site accounts.'))
  })
  return () => { active = false }
 }, [draft?.id])

 function choose(value) {
  setAccountId(value)
  setPosts(cachedRelatedPosts(accounts.find(item => item.id === value)) ?? null)
  setMessage('')
 }

 async function sync() {
  if (!account || pending.current) return
  pending.current = true
  setBusy(true)
  setMessage('')
  try {
   const result = await invoke('sync_posts', {accountId:account.id})
   const rows = rememberRelatedPosts(account, result)
   if (alive.current) setPosts(rows)
  } catch {
   if (alive.current) setMessage(t('同步失敗。請確認網站帳號及連線。', 'Sync failed. Check your site account and connection.'))
  } finally {
   pending.current = false
   if (alive.current) setBusy(false)
  }
 }

 async function send(html) {
  if (pending.current) return
  if (!html) {
   setMessage(t('片段沒有可插入的內容。', 'The snippet has no insertable content.'))
   return
  }
  pending.current = true
  setBusy(true)
  setMessage('')
  try {
   const result = await insert(html)
   if (result === false) throw Error('insert')
   if (alive.current) close()
  } catch {
   if (alive.current) setMessage(t('無法插入內容。', 'Could not insert content.'))
  } finally {
   pending.current = false
   if (alive.current) setBusy(false)
  }
 }

 function save(entries) {
  try {
   setSnippets(saveSnippets(localStorage, entries))
   setEditing(null)
   setMessage('')
  } catch {
   setMessage(t('無法儲存片段。請檢查名稱、內容和快捷鍵是否有效。', 'Could not save snippets. Check the name, content and shortcut.'))
  }
 }

 function submit(event) {
  event.preventDefault()
  const next = [...snippets]
  next[editing.index ?? next.length] = editing
  save(next)
 }

 return <dialog className="related-dialog" ref={dialog} aria-labelledby="related-title" onCancel={event => {
  event.preventDefault()
  if (!pending.current) close()
 }}><DialogClose close={()=>{if(!pending.current)close()}} locked={busy}/>
  <h2 id="related-title">{t('相關文章與片段', 'Related posts and snippets')}</h2>
  <div className="related-actions" role="group" aria-label={t('插入類型', 'Insertion type')}>
   <button aria-pressed={panel === 'posts'} onClick={() => {setPanel('posts');setMessage('')}}>{t('相關文章', 'Related posts')}</button>
   <button aria-pressed={panel === 'snippets'} onClick={() => {setPanel('snippets');setMessage('')}}>{t('我的片段', 'My snippets')}</button>
  </div>
  {panel === 'posts' && <>
   <div className="related-actions">
    <label>{t('網站帳號', 'Site account')}
     <select value={accountId} disabled={busy || !accounts?.length} onChange={event => choose(event.target.value)}>
      {!accounts?.length && <option value="">{accounts ? t('沒有網站帳號', 'No site accounts') : t('載入中…', 'Loading…')}</option>}
      {accounts?.map(item => <option key={item.id} value={item.id}>{item.name || item.settings.site}</option>)}
     </select>
    </label>
    <button disabled={busy || !account} onClick={sync}>{busy ? t('處理中…', 'Working…') : t('同步文章', 'Sync posts')}</button>
   </div>
   {account && !posts && <p>{t('請同步網站以取得已發佈文章。', 'Sync the site to find published posts.')}</p>}
   {posts && !ranked.length && <p>{t('沒有可插入的已發佈文章。', 'No published posts available to insert.')}</p>}
   <ul className="related-list">{ranked.map(post => {
    const url = sitePostUrl(site, post.id)
    return <li key={post.id}>
     <div><span>{textOf(post.title) || t('未命名文章', 'Untitled post')}</span><small>{url}</small></div>
     <button disabled={busy || !url} onClick={() => send(relatedLinkHtml(url, post.title))}>{t('插入連結', 'Insert link')}</button>
    </li>
   })}</ul>
  </>}
  {panel === 'snippets' && <>
   {snippets === null && <p>{t('無法讀取已儲存的片段。', 'Could not read saved snippets.')}</p>}
   {snippets?.length === 0 && <p>{t('還沒有儲存的片段。', 'No snippets saved yet.')}</p>}
   {snippets && <button disabled={busy || !!editing || snippets.length >= SNIPPET_LIMIT} onClick={() => setEditing(emptySnippet)}>{t('新增片段', 'New snippet')}</button>}
   {editing && <form className="related-form" onSubmit={submit}>
    <label>{t('名稱', 'Name')}<input autoFocus required maxLength={100} value={editing.name} onChange={event => setEditing({...editing, name:event.target.value})}/></label>
    <label>{t('格式', 'Format')}<select value={editing.format} onChange={event => setEditing({...editing, format:event.target.value})}>
     <option value="text">{t('純文字', 'Plain text')}</option>
     <option value="html">HTML</option>
    </select></label>
    <label>{t('內容', 'Content')}<textarea required rows={5} maxLength={SNIPPET_BODY_LIMIT} value={editing.body} onChange={event => setEditing({...editing, body:event.target.value})}/></label>
    <label>{t('快捷鍵', 'Shortcut')}<select value={editing.slot} onChange={event => setEditing({...editing, slot:Number(event.target.value)})}>
     <option value="0">{t('無', 'None')}</option>
     {Array.from({length:9}, (_, i) => i + 1).map(slot =>
      <option key={slot} value={slot} disabled={snippets.some((item, index) => item.slot === slot && index !== editing.index)}>Ctrl+Alt+{slot}</option>)}
    </select></label>
    <div className="related-actions">
     <button className="primary" disabled={busy} type="submit">{t('儲存', 'Save')}</button>
     <button type="button" onClick={() => setEditing(null)}>{t('取消', 'Cancel')}</button>
    </div>
   </form>}
   <ul className="related-list">{snippets?.map((item, index) => <li key={index}>
    <div><span>{item.name}</span>{item.slot > 0 && <small>Ctrl+Alt+{item.slot}</small>}</div>
    <button disabled={busy || !!editing} onClick={() => send(snippetHtml(item))}>{t('插入', 'Insert')}</button>
    <button disabled={busy || !!editing} onClick={() => setEditing({...item, index})}>{t('編輯', 'Edit')}</button>
    <button disabled={busy || !!editing} onClick={() => {
     if (window.confirm(t('刪除這個片段？', 'Delete this snippet?'))) save(snippets.filter((_, i) => i !== index))
    }}>{t('刪除', 'Delete')}</button>
   </li>)}</ul>
  </>}
  <p role="status">{message}</p>
  <div className="row"><button disabled={busy} onClick={close}>{t('關閉', 'Close')}</button></div>
 </dialog>
}
