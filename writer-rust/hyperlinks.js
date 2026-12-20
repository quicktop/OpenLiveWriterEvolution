import {invoke} from '@tauri-apps/api/core'

export function webLink(value) {
 try {
  const url = new URL(value)
  if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href
 } catch {}
 return null
}

export async function openHyperlink(value, t) {
 const link = webLink(value)
 if (!link) return
 try {
  await invoke('open_hyperlink', {link})
 } catch {
  window.alert(t('無法開啟此網址', 'Cannot open this URL'))
 }
}

// Only the host handles navigation. The sandbox receives no native href.
export function previewLinks(html) {
 const template = document.createElement('template')
 template.innerHTML = html
 for (const anchor of template.content.querySelectorAll('a')) {
  anchor.removeAttribute('data-olw-url')
  const link = webLink(anchor.getAttribute('href'))
  if (!link) continue
  anchor.dataset.olwUrl = link
  anchor.tabIndex = 0
  anchor.setAttribute('role', 'link')
  anchor.title = link
 }
 return template.innerHTML
}

export function bindPreviewLinks(doc, t) {
 const activate = event => {
  if (event.type === 'keydown' && (event.key !== 'Enter' || event.repeat)) return
  const anchor = event.target.closest?.('a[data-olw-url]')
  if (!anchor) return
  event.preventDefault()
  openHyperlink(anchor.dataset.olwUrl, t)
 }
 doc.addEventListener('click', activate)
 doc.addEventListener('keydown', activate)
}
