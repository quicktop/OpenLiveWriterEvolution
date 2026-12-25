// Shared dialogs, left/right sidebars and tool tiles: close/focus, narrow overflow, dark/light.
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {existsSync, mkdtempSync, rmSync, readFileSync} from 'node:fs'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {promisify} from 'node:util'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = file => readFileSync(join(root, file), 'utf8').replace(/^\uFEFF/, '')

const dom = new JSDOM('<!doctype html><div id="root"></div>', {pretendToBeVisual: true, url: 'http://localhost/'})
const g = globalThis
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element', 'MutationObserver',
  'getComputedStyle', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  if (!(k in g) || k === 'navigator' || k === 'localStorage') {
    Object.defineProperty(g, k, {configurable: true, writable: true, value: dom.window[k]})
  }
}
g.IS_REACT_ACT_ENVIRONMENT = true
const channels = [], NativeChannel = g.MessageChannel
g.MessageChannel = class { constructor() { const c = new NativeChannel(); channels.push(c); return c } }
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false }

const out = mkdtempSync(join(tmpdir(), 'olw-dialog-sidebar-a11y-'))
await build({
  stdin: {
    contents: `export {WritingSidebar, Shortcuts} from './WritingSidebar.jsx'
export {DialogClose} from './DialogClose.jsx'
export {Modal} from './Picture.jsx'
export {default as React, act} from 'react'
export {createRoot} from 'react-dom/client'`,
    resolveDir: root, loader: 'jsx'
  },
  bundle: true, format: 'esm', platform: 'browser', outfile: join(out, 'bundle.mjs'), jsx: 'automatic',
  loader: {'.css': 'empty', '.svg': 'empty'},
  define: {'process.env.NODE_ENV': '"development"'}, logLevel: 'silent',
  plugins: [{
    name: 'tauri-stub',
    setup(b) {
      b.onResolve({filter: /^@tauri-apps\/api\/core$/}, () => ({path: 'tauri', namespace: 'stub'}))
      b.onLoad({filter: /.*/, namespace: 'stub'}, () => ({contents: 'export const invoke=async()=>null', loader: 'js'}))
    }
  }]
})
const M = await import(pathToFileURL(join(out, 'bundle.mjs')).href)
test.after(() => {
  rmSync(out, {recursive: true, force: true})
  dom.window.close()
  for (const c of channels) { c.port1.close(); c.port2.close() }
})

const click = el => M.act(async () => el.dispatchEvent(new dom.window.MouseEvent('click', {bubbles: true})))
const key = (el, init) => M.act(async () => el.dispatchEvent(new dom.window.KeyboardEvent('keydown', {bubbles: true, cancelable: true, ...init})))

async function mount(node) {
  document.body.innerHTML = '<div id="root"></div>'
  const host = document.getElementById('root')
  const r = M.createRoot(host)
  await M.act(async () => r.render(node))
  return {host, unmount: () => M.act(async () => r.unmount())}
}

test('DialogClose is labelled, closes on click, and stays put when locked', async () => {
  localStorage.lang = 'en'
  let closed = 0
  const ui = await mount(M.React.createElement(M.DialogClose, {close: () => { closed++ }}))
  const button = ui.host.querySelector('.dialog-corner button')
  assert.equal(button.getAttribute('aria-label'), 'Close')
  assert.equal(button.getAttribute('type'), 'button')
  await click(button)
  assert.equal(closed, 1)
  await ui.unmount()

  localStorage.lang = 'zh'
  const locked = await mount(M.React.createElement(M.DialogClose, {close: () => { closed++ }, locked: true}))
  const lockedButton = locked.host.querySelector('.dialog-corner button')
  assert.equal(lockedButton.getAttribute('aria-label'), '關閉')
  assert.equal(lockedButton.disabled, true)
  await click(lockedButton)
  assert.equal(closed, 1)
  await locked.unmount()
})

test('shared Modal focuses the close button path and Escape cancels', async () => {
  localStorage.lang = 'en'
  let closed = 0
  const ui = await mount(M.React.createElement(M.Modal, {close: () => { closed++ }},
    M.React.createElement('h2', null, 'More tools'),
    M.React.createElement('button', {type: 'button', id: 'inside'}, 'Inside')))
  const dialog = ui.host.querySelector('dialog')
  const close = dialog.querySelector('.dialog-corner button')
  assert.equal(dialog.open, true)
  assert.equal(dialog.firstElementChild.className, 'dialog-corner')
  close.focus()
  assert.equal(document.activeElement, close)
  await M.act(async () => dialog.dispatchEvent(new dom.window.Event('cancel', {cancelable: true})))
  assert.equal(closed, 1)
  await ui.unmount()
})

test('WritingSidebar outline and commands stay keyboard-reachable', async () => {
  const jumps = []
  const ran = []
  const ui = await mount(M.React.createElement(M.WritingSidebar, {
    t: (_, e) => e,
    draft: {html: '<h1>Title</h1><h6>Deep heading</h6>'},
    actions: {
      jump: index => jumps.push(index),
      preflight: () => ran.push('preflight'),
      site: () => ran.push('site'),
      publish: () => ran.push('publish')
    }
  }))
  const sidebar = ui.host.querySelector('.writing-sidebar')
  assert.equal(sidebar.getAttribute('aria-labelledby') !== null, true)
  const deep = [...sidebar.querySelectorAll('nav button')].find(button => button.textContent.includes('Deep heading'))
  assert.ok(deep)
  assert.equal(deep.style.getPropertyValue('--outline-level'), '6')
  assert.equal(deep.style.paddingInlineStart, '')
  deep.focus()
  assert.equal(document.activeElement, deep)
  await click(deep)
  assert.deepEqual(jumps, [1])
  for (const name of ['Preflight', 'Site manager', 'Publish…']) {
    const button = [...sidebar.querySelectorAll('.sidebar-command')].find(item => item.textContent.includes(name))
    assert.ok(button, name)
    assert.equal(button.disabled, false)
    await click(button)
  }
  assert.deepEqual(ran, ['preflight', 'site', 'publish'])
  await ui.unmount()
})

test('Shortcuts dialog cancels capture with Escape and closes on a second Escape', async () => {
  localStorage.lang = 'en'
  let closed = 0
  const ui = await mount(M.React.createElement(M.Shortcuts, {t: (_, e) => e, close: () => { closed++ }}))
  const dialog = ui.host.querySelector('dialog.writing-shortcuts')
  const close = dialog.querySelector('.dialog-corner button')
  assert.equal(close.getAttribute('aria-label'), 'Close')
  const change = dialog.querySelector('button[aria-label="Change shortcut for New post"]')
  await click(change)
  assert.match(change.textContent, /Press shortcut/)
  await key(change, {key: 'Escape'})
  assert.equal(closed, 0)
  assert.equal(dialog.open, true)
  assert.doesNotMatch(change.textContent, /Press shortcut/)
  await M.act(async () => dialog.dispatchEvent(new dom.window.Event('cancel', {cancelable: true})))
  assert.equal(closed, 1)
  await ui.unmount()
})

function layoutCss() {
  return ['dpi.css', 'style.css', 'dialog.css', 'workspace-layout.css', 'WritingSidebar.css', 'Workspace.css']
    .map(file => read(file).replace("@import './dpi.css';", '')).join('\n')
}

function layoutPage(css, kind, lang, theme) {
  const close = `<div class="dialog-corner"><button type="button" aria-label="${lang === 'en' ? 'Close' : '關閉'}"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18"></svg></button></div>`
  const tools = (lang === 'en'
    ? ['Site library', 'Image workflows', 'Download article originals', 'Website image cache', 'Import .wpost', 'Backups and restore', 'Transfer encrypted account', 'Diagnostics and updates']
    : ['多站文章庫', '圖片工作流程', '下載本文原圖', '網站圖片快取', '匯入 .wpost', '備份與還原', '加密搬移帳號', '診斷與更新']
  ).map((label, i) => `<button type="button" data-tool="t${i}"><span class="tool-icon" style="background:#1768b3"></span><span>${label}</span></button>`).join('')
  let body = ''
  if (kind === 'tools') {
    body = `<dialog open>${close}<h2>${lang === 'en' ? 'More tools' : '更多工具'}</h2><div class="writer-tool-grid">${tools}</div></dialog>`
  } else if (kind === 'shortcuts') {
    const rows = (lang === 'en'
      ? ['New post', 'Save draft', 'Publish…', 'Article center', 'Keyboard shortcuts']
      : ['新增文章', '儲存草稿', '發布…', '文章中心', '鍵盤快速鍵']
    ).map(name => `<li><span>${name}</span><button type="button">Ctrl/Meta+Shift+S</button><button type="button">${lang === 'en' ? 'Clear' : '清除'}</button></li>`).join('')
    body = `<dialog class="writing-shortcuts" open>${close}<h2>${lang === 'en' ? 'Keyboard shortcuts' : '鍵盤快速鍵'}</h2><ul>${rows}</ul><div class="writing-actions"><button type="button">${lang === 'en' ? 'Cancel' : '取消'}</button><button type="button" class="primary">${lang === 'en' ? 'Save' : '儲存'}</button></div></dialog>`
  } else {
    body = `<main class="workspace"><div class="writing-area">
      <aside>
        <div class="workspace-resize workspace-resize-left" role="separator" tabindex="0"></div>
        <button class="primary">${lang === 'en' ? 'New post' : '新增文章'}</button>
        <button class="sidebar-command">${lang === 'en' ? 'Article center' : '文章中心'}</button>
        <button class="sidebar-command">${lang === 'en' ? 'More tools…' : '更多工具…'}</button>
        <button class="sidebar-command drafts-toggle">${lang === 'en' ? 'Local drafts' : '本機草稿'}<b>3</b></button>
      </aside>
      <article><div class="paper">body</div></article>
      <aside class="writing-sidebar">
        <div class="workspace-resize workspace-resize-right" role="separator" tabindex="0"></div>
        <h2>${lang === 'en' ? 'Writing' : '寫作'}</h2>
        <nav><ol>
          <li><button type="button"><span class="writing-level">H1</span><span>${lang === 'en' ? 'A very long heading that should wrap' : '這是一個很長很長的標題用來測試窄側欄換行'}</span></button></li>
          <li><button type="button" style="--outline-level:6"><span class="writing-level">H6</span><span>${lang === 'en' ? 'Deep heading' : '深層標題'}</span></button></li>
        </ol></nav>
        <div class="writing-actions">
          <button type="button" class="sidebar-command">${lang === 'en' ? 'Preflight' : '發布前檢查'}</button>
          <button type="button" class="sidebar-command">${lang === 'en' ? 'Site manager' : '網站管理'}</button>
        </div>
      </aside>
    </div></main>`
  }
  return `<!doctype html><html lang="${lang}" data-theme="${theme}"><meta charset="utf-8"><style>${css}</style>
    <style>html,body{margin:0;height:100%;overflow:hidden}</style><body>${body}</body></html>`
}

function inspectLayout(doc) {
  const win = doc.defaultView
  const failures = []
  const vw = win.innerWidth, vh = win.innerHeight
  const rect = el => el.getBoundingClientRect()
  const hit = el => {
    const r = rect(el)
    const top = doc.elementFromPoint(r.left + r.width / 2, Math.min(vh - 2, Math.max(2, r.top + r.height / 2)))
    return top && (top === el || el.contains(top))
  }
  const dialog = doc.querySelector('dialog')
  if (dialog) {
    const close = dialog.querySelector('.dialog-corner button')
    const box = rect(dialog), button = rect(close)
    if (box.left < -0.5 || box.right > vw + 0.5 || box.top < -0.5 || box.bottom > vh + 0.5) failures.push('dialog outside viewport')
    if (button.width < 31 || button.height < 31) failures.push('close target too small')
    if (button.right > box.right + 0.5 || button.left < box.left - 0.5) failures.push('close clipped')
    if (!hit(close)) failures.push('close not clickable')
    const title = dialog.querySelector('h2')
    const range = doc.createRange(); range.selectNodeContents(title)
    const text = range.getBoundingClientRect()
    if (text.width && !(button.right <= text.left + 0.5 || button.left >= text.right - 0.5 || button.bottom <= text.top + 0.5 || button.top >= text.bottom - 0.5)) {
      failures.push('close overlaps title')
    }
    if (dialog.scrollWidth > dialog.clientWidth + 1) failures.push('dialog overflow-x')
    for (const tile of dialog.querySelectorAll('.writer-tool-grid button')) {
      tile.scrollIntoView({block: 'nearest'})
      if (tile.scrollWidth > tile.clientWidth + 1) failures.push('tool label overflow ' + tile.textContent.trim())
      if (rect(tile).height < 44) failures.push('tool target short')
      if (!hit(tile)) failures.push('tool not clickable ' + tile.textContent.trim())
    }
    for (const row of dialog.querySelectorAll('.writing-shortcuts li')) {
      if (row.scrollWidth > row.clientWidth + 1) failures.push('shortcut row overflow')
      for (const buttonEl of row.querySelectorAll('button')) {
        buttonEl.scrollIntoView({block: 'nearest'})
        if (!hit(buttonEl)) failures.push('shortcut button not clickable')
      }
    }
    const closeStyle = win.getComputedStyle(close)
    if (closeStyle.color === closeStyle.backgroundColor) failures.push('close colors collide')
  }
  for (const sidebar of doc.querySelectorAll('.writing-area > aside')) {
    if (sidebar.scrollWidth > sidebar.clientWidth + 2) failures.push('sidebar overflow-x')
    for (const button of sidebar.querySelectorAll('button')) {
      button.scrollIntoView({block: 'nearest'})
      if (button.scrollWidth > button.clientWidth + 1) failures.push('sidebar button overflow ' + button.textContent.trim())
      if (!hit(button)) failures.push('sidebar button not clickable ' + button.textContent.trim())
    }
  }
  const article = doc.querySelector('.writing-area > article')
  if (article && rect(article).width < 80) failures.push('article crushed')
  return {vw, vh, failures}
}

function findBrowser() {
  if (process.env.WRITER_UI_LAYOUT_EDGE) return process.env.WRITER_UI_LAYOUT_EDGE
  return [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].find(existsSync)
}

const browser = findBrowser()
test('narrow dialogs, tool tiles and sidebars stay clickable in both themes', {
  skip: !browser && 'No local Chromium or Edge executable',
  timeout: 90_000
}, async () => {
  const css = layoutCss()
  const cases = [320, 360, 720].flatMap(width => ['en', 'zh-Hant'].flatMap(lang =>
    ['light', 'dark'].flatMap(theme => ['tools', 'shortcuts', 'sides'].map(kind => ({
      width, height: width === 720 ? 480 : 640, kind, lang, theme,
      html: layoutPage(css, kind, lang, theme)
    })))))
  const temp = await mkdtemp(join(tmpdir(), 'olw-dialog-sidebar-layout-'))
  try {
    const script = `const inspect = ${inspectLayout.toString()};
      Promise.all(${JSON.stringify(cases).replaceAll('<', '\\u003c')}.map(entry => new Promise(resolve => {
        const frame = document.createElement('iframe');
        frame.style.cssText = 'position:absolute;left:0;top:0;margin:0;border:0';
        frame.width = entry.width; frame.height = entry.height;
        frame.onload = () => {
          try { resolve({...entry, html: undefined, ...inspect(frame.contentDocument)}); }
          catch (error) { resolve({...entry, html: undefined, failures: [error.message]}); }
          finally { frame.remove(); }
        };
        frame.srcdoc = entry.html;
        document.body.append(frame);
      }))).then(result => document.querySelector('pre').textContent = JSON.stringify(result));`
    const file = join(temp, 'fixture.html')
    await writeFile(file, `<!doctype html><meta charset="utf-8"><pre></pre><script>${script}</script>`)
    const {stdout} = await promisify(execFile)(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
      '--user-data-dir=' + join(temp, 'profile'), '--virtual-time-budget=8000',
      '--dump-dom', pathToFileURL(file).href
    ], {timeout: 60_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true})
    const parsed = new JSDOM(stdout)
    try {
      const results = JSON.parse(parsed.window.document.querySelector('pre').textContent)
      assert.equal(results.length, cases.length)
      const errors = results.flatMap(result => result.failures.map(failure =>
        `${result.width} ${result.kind} ${result.lang} ${result.theme}: ${failure}`))
      assert.deepEqual(errors, [])
    } finally {
      parsed.window.close()
    }
  } finally {
    await rm(temp, {recursive: true, force: true, maxRetries: 8, retryDelay: 100})
  }
})
