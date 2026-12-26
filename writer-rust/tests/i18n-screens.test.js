// Dedicated i18n checks for Settings, Article Center and Site Manager.
// Synthetic in-memory data only: no Tauri, network, or real library.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {build} from 'esbuild'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import * as A from '../article-center.js'
import * as S from '../site-manager.js'

const zh = z => z
const en = (_, e) => e
const GMT = '2026-01-02T03:04:05'
const INSTANT = Date.UTC(2026, 0, 2, 3, 4, 5)
const han = /[\u4e00-\u9fff]/

const dom = new JSDOM('<!doctype html><div id="root"></div>', {pretendToBeVisual: true, url: 'http://localhost/'})
const g = globalThis
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element', 'MutationObserver',
  'getComputedStyle', 'Event', 'KeyboardEvent', 'MouseEvent', 'InputEvent', 'localStorage']) {
  if (!(k in g) || k === 'navigator') Object.defineProperty(g, k, {configurable: true, writable: true, value: dom.window[k]})
}
g.IS_REACT_ACT_ENVIRONMENT = true
const channels = [], NativeChannel = g.MessageChannel
g.MessageChannel = class {constructor() {const c = new NativeChannel(); channels.push(c); return c}}
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
dom.window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = mkdtempSync(join(tmpdir(), 'olw-i18n-screens-'))
await build({
  stdin: {contents: `
    export {Preferences} from './Preferences.jsx'
    export {ArticleCenter} from './ArticleCenter.jsx'
    export {SiteManager} from './SiteManager.jsx'
    export {preferencesKey} from './preferences.js'
    export {default as React, act} from 'react'
    export {createRoot} from 'react-dom/client'
  `, resolveDir: root, loader: 'jsx'},
  bundle: true, format: 'esm', platform: 'browser', outfile: join(out, 'bundle.mjs'), jsx: 'automatic',
  loader: {'.css': 'empty', '.md': 'text'},
  define: {'process.env.NODE_ENV': '"development"'}, logLevel: 'silent',
  plugins: [{name: 'mock-tauri', setup(b) {
    b.onResolve({filter: /^@tauri-apps\/api\/(core|window)$/}, args => ({path: args.path, namespace: 'mock'}))
    b.onLoad({filter: /.*/, namespace: 'mock'}, args => ({
      contents: args.path.includes('window')
        ? 'export const getCurrentWindow=()=>({destroy:async()=>{}})'
        : 'export const invoke=(cmd,args)=>globalThis.__invoke(cmd,args)',
      loader: 'js'
    }))
  }}]
})
const M = await import(pathToFileURL(join(out, 'bundle.mjs')).href)
test.after(() => {
  rmSync(out, {recursive: true, force: true})
  dom.window.close()
  for (const c of channels) { c.port1.close(); c.port2.close() }
})

const sleep = ms => new Promise(r => setTimeout(r, ms))
const settle = async (ms = 20) => { for (let i = 0; i < 4; i++) await M.act(() => sleep(ms)) }
const $ = (host, s) => host.querySelector(s)
const $$ = (host, s) => [...host.querySelectorAll(s)]
const button = (host, label) => $$(host, 'button').find(b => b.textContent.includes(label))
async function click(el) {
  assert.ok(el, 'element exists')
  await M.act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', {bubbles: true})) })
  await settle()
}
async function choose(el, value) {
  const set = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set
  await M.act(async () => { set.call(el, value); el.dispatchEvent(new dom.window.Event('change', {bubbles: true})) })
  await settle()
}
function chrome(host) {
  const clone = host.cloneNode(true)
  clone.querySelectorAll('script,style,svg,code').forEach(n => n.remove())
  return clone.textContent.replace(/\s+/g, ' ').trim()
}

// Early and late UTC times cross midnight in Los Angeles and Taipei respectively.
const dates = [
  [GMT, INSTANT],
  ['2026-01-02T19:04:05', Date.UTC(2026, 0, 2, 19, 4, 5)]
]
const articleDate = {year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'}
const siteDate = {dateStyle: 'medium', timeStyle: 'short'}
function expected(epoch, english, options) {
  return new Intl.DateTimeFormat(english ? 'en-US' : 'zh-TW', options).format(epoch)
}

function expectedStamp(epoch, english) {
  return expected(epoch, english, {...articleDate, month: '2-digit', day: '2-digit', hour12: english})
}

test('article-center when treats zoneless WordPress GMT as UTC in both languages', () => {
  for (const [gmt, epoch] of dates) {
    for (const english of [true, false]) {
      const tooltip = expected(epoch, english, articleDate)
      const stamp = expectedStamp(epoch, english)
      for (const value of [gmt, gmt + 'Z', epoch]) {
        assert.equal(A.when(value, english), tooltip)
        assert.equal(A.stamp(value, english), stamp)
      }
    }
  }
  assert.equal(A.when('', true), '')
  assert.equal(A.when(null, false), '')
})

test('site-manager when uses locale dates for the same UTC instant', () => {
  for (const [gmt, epoch] of dates) {
    for (const english of [true, false]) {
      const local = expected(epoch, english, siteDate)
      assert.equal(S.when(gmt, english), local)
      assert.equal(S.when(gmt + 'Z', english), local)
    }
  }
  assert.equal(S.when('', true), '')
  assert.equal(S.when('not-a-date', false), '')
})

function articleBackend({draftTotal = 1} = {}) {
  const posts = [{
    id: 11, slug: 'synthetic-post', date: GMT, modified: GMT, categoryIds: [2], tagIds: [4],
    title: 'Synthetic post', html: '<p>Body</p>', status: 'publish', updated: GMT,
    categories: ['News'], tags: ['hello']
  }]
  g.__invoke = async (cmd, args) => {
    if (cmd === 'accounts') return [{id: 'acc-1', name: 'Synthetic Blog', settings: {site: 'https://example.invalid', user: 'u'}}]
    if (cmd === 'draft_index') return {
      total: draftTotal,
      drafts: [{id: 'd1', title: 'Synthetic draft', updated: INSTANT, revision: 1, excerpt: 'x'}]
    }
    if (cmd === 'load_draft') return {id: 'd1', title: 'Synthetic draft', html: '<p>x</p>', revision: 1, updated: INSTANT}
    if (cmd === 'remote') return {site: '', post: 0, pending: false}
    if (cmd === 'center_list') return {posts, more: false}
    throw Error('unexpected ' + cmd)
  }
  return posts
}

async function mountCenter(t, props = {}) {
  const host = document.createElement('div')
  document.body.append(host)
  const r = M.createRoot(host)
  await M.act(async () => r.render(M.React.createElement(M.ArticleCenter, {t, close() {}, open() {}, current: null, ...props})))
  await settle()
  return {host, unmount: async () => { await M.act(() => r.unmount()); host.remove() }}
}

test('article center list dates follow the UI language and the same instant as the tooltip', async () => {
  for (const [t, lang] of [[zh, 'zh'], [en, 'en']]) {
    localStorage.clear()
    localStorage.articleCenterAccount = 'acc-1'
    articleBackend()
    const v = await mountCenter(t)
    try {
      await click(button(v.host, lang === 'en' ? 'Sync' : '同步'))
      const time = $(v.host, '.ac-list time')
      assert.ok(time, lang + ' date cell')
      const english = lang === 'en'
      assert.equal(time.getAttribute('title'), expected(INSTANT, english, articleDate))
      assert.equal(time.textContent, expectedStamp(INSTANT, english))
      if (english) {
        assert.match($(v.host, '.ac-view .ac-meta').textContent, /Last sync .*(AM|PM)/)
        assert.equal(han.test(chrome(v.host).replace(/Synthetic Blog|Synthetic post|News|hello/g, '')), false)
      } else {
        assert.match($(v.host, '.ac-view .ac-meta').textContent, /上次同步/)
        assert.match(chrome(v.host), /文章中心/)
        assert.doesNotMatch(chrome(v.host), /Article center|Last sync|Offline cache/)
      }
    } finally { await v.unmount() }
  }
})

test('article center formats large draft counts with the active locale', async () => {
  for (const [t, grouped] of [[zh, '1,234'], [en, '1,234']]) {
    localStorage.clear()
    articleBackend({draftTotal: 1234})
    const v = await mountCenter(t)
    try {
      await click($(v.host, '.ac-local'))
      const badge = $(v.host, '.ac-local small')
      assert.equal(badge?.textContent, grouped)
      if (t === zh) assert.match($(v.host, '.ac-pages').textContent, /1,234/)
      else assert.match($(v.host, '.ac-pages').textContent, /1,234/)
    } finally { await v.unmount() }
  }
})

function prefsInvoke() {
  g.__invoke = async name => {
    if (name === 'attachment_folder') return 'C:\\synthetic\\images'
    if (name === 'accounts') return [{id: 'acc-1', name: 'Synthetic Blog', settings: {site: 'https://example.invalid'}}]
    if (name === 'settings_file') return null
    if (name === 'storage_info') return {
      paths: {drafts: 'C:\\synthetic\\drafts', images: 'C:\\synthetic\\images', backups: 'C:\\synthetic\\backups'},
      portable: false, base: 'C:\\synthetic',
      defaults: {drafts: 'C:\\synthetic\\drafts', images: 'C:\\synthetic\\images', backups: 'C:\\synthetic\\backups'},
      mobile: {drafts: 'E:\\Data\\drafts', images: 'E:\\Data\\images', backups: 'E:\\Data\\backups'},
      pending: null, warning: null, offline: null, configured: null, notices: [], free: 5e9, lowSpace: 1e9
    }
    return null
  }
}

async function mountPrefs() {
  const host = document.querySelector('#root')
  host.replaceChildren()
  const r = M.createRoot(host)
  await M.act(() => r.render(M.React.createElement(M.Preferences)))
  await settle()
  return {host, unmount: async () => { await M.act(() => r.unmount()); host.replaceChildren() }}
}

test('settings switch between Traditional Chinese and English without leftover chrome', async () => {
  prefsInvoke()
  localStorage.clear()
  localStorage.lang = 'zh'
  const v = await mountPrefs()
  try {
    const tabs = () => $$(v.host, 'nav button').map(b => b.textContent.trim())
    assert.deepEqual(tabs().slice(0, 3), ['一般', '關於', '外觀'])
    await click($$(v.host, 'nav button').find(b => b.textContent.includes('一般')))
    await choose($(v.host, '.pref-page select'), 'en')
    await click(button(v.host, '套用'))
    assert.equal(document.documentElement.lang, 'en')
    assert.deepEqual(tabs().slice(0, 3), ['General', 'About', 'Appearance'])
    for (const tab of $$(v.host, 'nav button')) {
      await click(tab)
      const page = chrome($(v.host, '.pref-page'))
      const leftover = page.replace(/Synthetic Blog|繁體中文|English|C:\\synthetic[^\s]*/g, '')
      assert.equal(han.test(leftover), false, tab.textContent + ' still has Chinese: ' + leftover)
    }
    await click($$(v.host, 'nav button').find(b => b.textContent.includes('General')))
    await choose($(v.host, '.pref-page select'), 'zh')
    await click(button(v.host, 'Apply'))
    assert.equal(document.documentElement.lang, 'zh-Hant')
    assert.deepEqual(tabs().slice(0, 3), ['一般', '關於', '外觀'])
    await click($$(v.host, 'nav button').find(b => b.textContent.includes('關於')))
    assert.match($(v.host, '.pref-page').textContent, /版本更新紀錄/)
    assert.doesNotMatch($(v.host, '.pref-page').textContent, /Release notes|Current version/)
  } finally {
    await v.unmount()
    localStorage.clear()
  }
})

test('settings empty search and missing match stay in the active language', async () => {
  prefsInvoke()
  localStorage.clear()
  localStorage.lang = 'en'
  const v = await mountPrefs()
  try {
    const search = $(v.host, 'input[type=search]')
    const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    await M.act(() => { set.call(search, 'no-such-setting'); search.dispatchEvent(new dom.window.Event('input', {bubbles: true})) })
    assert.match($(v.host, '[role=status]').textContent, /No settings match/)
    assert.equal(han.test($(v.host, '[role=status]').textContent), false)
  } finally {
    await v.unmount()
    localStorage.clear()
  }
})

function siteBackend() {
  g.__invoke = async cmd => {
    if (cmd === 'accounts') return [{id: 'acc-1', name: 'Synthetic Blog', settings: {site: 'https://example.invalid'}}]
    if (cmd === 'site_types') return {
      site: 'https://example.invalid/',
      types: [{slug: 'post', name: 'Posts', linkable: true}],
      taxonomies: [{slug: 'category', name: 'Categories', hierarchical: true}]
    }
    if (cmd === 'site_items') return {items: [{id: 5, title: 'Synthetic item', status: 'draft', modified: GMT}], page: 1, pages: 1}
    if (cmd === 'site_item') return {id: 5, title: 'Synthetic item', html: '<p>x</p>', status: 'draft', modified: GMT, date: GMT, link: null, terms: {}, acf: null}
    if (cmd === 'site_terms') return {terms: [{id: 3, name: 'News', slug: 'news', parent: 0, count: 1234}], hierarchical: true, page: 1, pages: 1}
    throw Error('unexpected ' + cmd)
  }
}

async function mountSite(t) {
  const host = document.createElement('div')
  document.body.append(host)
  const r = M.createRoot(host)
  await M.act(async () => r.render(M.React.createElement(M.SiteManager, {t, close() {}, open() {}})))
  await settle()
  return {host, unmount: async () => { await M.act(() => r.unmount()); host.remove() }}
}

test('site manager chrome and dates switch cleanly between languages', async () => {
  for (const [t, lang] of [[zh, 'zh'], [en, 'en']]) {
    localStorage.clear()
    siteBackend()
    const v = await mountSite(t)
    try {
      await click(button(v.host, lang === 'en' ? 'Connect' : '連線讀取'))
      await click(button(v.host, lang === 'en' ? 'List' : '列出'))
      await click($(v.host, '.sm-list button'))
      const text = chrome(v.host)
      const local = expected(INSTANT, lang === 'en', siteDate)
      for (const selector of ['.sm-list small', 'p.sm-meta']) {
        assert.ok($(v.host, selector).textContent.endsWith(local), selector + ' should end with ' + local)
      }
      if (lang === 'en') {
        assert.match(text, /Site manager/)
        assert.equal(han.test(text.replace(/Synthetic Blog|Synthetic item|Posts|Categories/g, '')), false)
      } else {
        assert.match(text, /網站管理/)
        assert.doesNotMatch(text, /Site manager|Connect|Taxonomies/)
      }
      await click(button(v.host, lang === 'en' ? 'Taxonomies' : '分類法'))
      await click(button(v.host, lang === 'en' ? 'List' : '列出'))
      assert.match($(v.host, '.sm-term small').textContent, /1,234/)
    } finally { await v.unmount() }
  }
})
