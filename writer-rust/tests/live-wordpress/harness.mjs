// Drives the real WriterRust.exe against a disposable WordPress site. Local data stays in a
// throw-away sandbox; on the site only items carrying this run's token are ever removed.
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {splitImages} from '../../parts.js'
import {removeSandbox} from '../fixtures/sandbox.mjs'

export {wait, splitImages}
export const run = randomUUID().slice(0, 6)
export const title = name => `[Writer測試] ${name} ${run}`

export function config() {
  const {WRITER_LIVE_SITE: raw, WRITER_LIVE_USER: user, WRITER_LIVE_APP_PASSWORD: password} = process.env
  if (!raw || !user || !password) throw Error('Set WRITER_LIVE_SITE, WRITER_LIVE_USER and WRITER_LIVE_APP_PASSWORD. See tests/live-wordpress/README.md')
  const site = new URL(raw.endsWith('/') ? raw : raw + '/')
  if (site.protocol !== 'https:' || site.username) throw Error('WRITER_LIVE_SITE must be a plain https address')
  return {site: site.href, user, password: password.trim()}
}

export function report() {
  const rows = []
  const check = (name, ok, info = '') => {
    rows.push({name, ok: !!ok, info})
    const text = typeof info === 'string' ? info : JSON.stringify(info)
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text ? '  | ' + text.slice(0, 300) : ''}`)
  }
  return {rows, check}
}

/** WordPress seen from outside Writer, to confirm what really happened. */
export function wordpress({site, user, password}) {
  const authorization = 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64')
  const call = async (route, options = {}) => {
    const reply = await fetch(site + 'wp-json/wp/v2/' + route, {...options, headers: {authorization, 'content-type': 'application/json'}})
    const body = await reply.json()
    if (!reply.ok) throw Error(`${route} ${reply.status} ${JSON.stringify(body).slice(0, 200)}`)
    return {body, total: Number(reply.headers.get('x-wp-total'))}
  }
  const get = async route => (await call(route)).body
  const post = async (route, body) => (await call(route, {method: 'POST', body: JSON.stringify(body)})).body
  const find = async text => (await get('posts?context=edit&status=any&per_page=50&search=' + encodeURIComponent(text)))
    .filter(item => item.title.raw.includes(text))
  const media = async () => (await call('media?per_page=1')).total
  const known = new Set()
  /** Remove this run's posts, pictures and terms only. */
  const clean = async () => {
    let removed = 0
    const drop = async route => { await call(route + '?force=true', {method: 'DELETE'}); removed++ }
    for (const item of await find(run)) await drop('posts/' + item.id)
    for (const kind of ['media', 'categories', 'tags']) {
      for (const item of await get(`${kind}?context=edit&per_page=100&search=${run}`)) {
        const name = kind === 'media' ? item.title.raw + item.source_url : item.name
        if (name.includes(run)) known.add(`${kind}/${item.id}`)
      }
    }
    for (const route of known) await drop(route)
    return removed
  }
  return {get, post, find, media, clean}
}

export async function launch(exe, shots) {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const {port} = server.address()
  server.close()
  const profile = mkdtempSync(join(tmpdir(), 'olw-live-')), id = randomUUID()
  const app = spawn(exe, [], {windowsHide: true, env: {
    ...process.env, WRITER_LIVE_APP_PASSWORD: '', WRITER_RUST_TEST_ID: id, WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
  }})
  let ws
  const close = async () => {
    ws?.close()
    if (app.exitCode === null) { const ended = once(app, 'exit'); app.kill(); await ended }
    for (const dir of [join(tmpdir(), 'writer-test-' + id), profile]) await removeSandbox(dir)
  }
  try {
    let page
    for (let i = 0; i < 120 && !page; i++) {
      await wait(250)
      try { page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page' && x.url.startsWith('http://tauri.localhost')) } catch {}
    }
    if (!page) throw Error('Writer did not open')
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await once(ws, 'open')
    let last = 0
    const cdp = (method, params) => new Promise((resolve, reject) => {
      const key = ++last
      const listen = event => {
        const message = JSON.parse(event.data)
        if (message.id !== key) return
        ws.removeEventListener('message', listen)
        message.error ? reject(Error(message.error.message)) : resolve(message.result)
      }
      ws.addEventListener('message', listen)
      ws.send(JSON.stringify({id: key, method, params}))
    })
    const ev = async expression => {
      const {result, exceptionDetails: bad} = await cdp('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true})
      if (bad) throw Error(bad.exception?.description || bad.exception?.value || bad.text)
      return result.value
    }
    const until = async (expression, seconds = 20) => {
      for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(100)) if (await ev(expression)) return
      throw Error(`Timed out: ${expression}\n${await ev('document.body.innerText.slice(-600)')}`)
    }
    const invoke = (name, args = {}) => ev(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(name)},${JSON.stringify(args)})`)
    const attempt = async (name, args) => { try { return {ok: await invoke(name, args)} } catch (e) { return {err: e.message} } }
    /** An enabled, visible button with exactly this text, below `scope`. */
    const button = (text, scope = 'body') => `[...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(b=>b.offsetParent&&!b.disabled&&b.textContent.trim()===${JSON.stringify(text)})`
    const click = async (expression, seconds) => { await until(`!!(${expression})`, seconds); await ev(`(${expression}).click()`) }
    const fill = (selector, value) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${JSON.stringify(value)});for(const n of ['input','change'])e.dispatchEvent(new Event(n,{bubbles:true}))})()`)
    const type = text => cdp('Input.insertText', {text})
    const shot = async name => { if (shots) writeFileSync(join(shots, name + '.png'), Buffer.from((await cdp('Page.captureScreenshot', {format: 'png'})).data, 'base64')) }
    /** A distinct synthetic picture stored as a local attachment. */
    const picture = (label, width = 800, height = 450, mime = 'image/png') => ev(`(async()=>{const c=document.createElement('canvas');c.width=${width};c.height=${height};const x=c.getContext('2d'),g=x.createLinearGradient(0,0,${width},${height});g.addColorStop(0,'hsl('+Math.random()*360+' 80% 50%)');g.addColorStop(1,'#fff');x.fillStyle=g;x.fillRect(0,0,${width},${height});x.fillStyle='#000';x.font='40px sans-serif';x.fillText(${JSON.stringify(label + ' ' + run)},30,80);return window.__TAURI_INTERNALS__.invoke('save_attachment',{src:c.toDataURL('${mime}',.9)})})()`)
    await until("!!document.querySelector('.tiptap')")
    return {ev, until, invoke, attempt, button, click, fill, type, shot, picture, close}
  } catch (error) {
    await close()
    throw error
  }
}
