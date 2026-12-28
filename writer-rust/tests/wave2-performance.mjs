// Windows, Node 22+. See wave2-performance.md for methodology and limitations.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {copyFileSync, existsSync, mkdtempSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {removeSandbox, withCleanup} from './fixtures/sandbox.mjs'

const exe = process.argv[2] || 'target/x86_64-pc-windows-msvc/release/writer-rust.exe'
assert.ok(existsSync(exe), 'Pass the path to a release WriterRust.exe')

// Discover only the port Chromium allocated inside this run's fresh profile.
async function connect(profile, app) {
  const file = join(profile, 'EBWebView', 'DevToolsActivePort')
  for (let i = 0; i < 150; i++) {
    await wait(200)
    assert.equal(app.exitCode, null, 'Writer exited during startup')
    if (!existsSync(file)) continue
    const port = Number(readFileSync(file, 'utf8').split('\n')[0])
    if (!port) continue
    const host = '127.0.0.1:' + port
    const pages = await (await fetch('http://' + host + '/json/list', {
      redirect: 'error', signal: AbortSignal.timeout(3000)
    })).json()
    const page = pages.find(p => p.type === 'page' && p.url.startsWith('http://tauri.localhost/'))
    if (!page) continue
    const url = new URL(page.webSocketDebuggerUrl)
    assert.equal(url.origin, 'ws://' + host)
    const socket = new WebSocket(url)
    await once(socket, 'open', {signal: AbortSignal.timeout(5000)})
    return socket
  }
  throw Error('No Writer WebView in temporary profile')
}

function client(socket) {
  let id = 0
  async function send(method, params = {}) {
    socket.send(JSON.stringify({id: ++id, method, params}))
    const signal = AbortSignal.timeout(30000)
    for (;;) {
      const [event] = await once(socket, 'message', {signal})
      const message = JSON.parse(event.data)
      if (message.id !== id) continue
      if (message.error) throw Error(message.error.message)
      return message.result
    }
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true})
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || expression.slice(0, 80))
    return result.result.value
  }
  return {evaluate, collect: () => send('HeapProfiler.collectGarbage'), heap: async () => (await send('Runtime.getHeapUsage')).usedSize}
}

// Serialized into the test WebView. Time only mode transitions, excluding IPC and validation.
async function setup(count) {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const query = selector => document.querySelector(selector)
  async function until(check, label) {
    const start = performance.now()
    while (!check()) {
      if (performance.now() - start > 15000) throw Error('Timeout: ' + label)
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    return check()
  }

  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 360
  const ctx = canvas.getContext('2d')
  const paths = []
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = 'hsl(' + i * 13 + ' 65% 45%)'
    ctx.fillRect(0, 0, 640, 360)
    paths.push(await invoke('save_attachment', {src: canvas.toDataURL()}))
  }
  if (new Set(paths).size !== count) throw Error('Duplicate attachments')
  const paragraphs = Array.from({length: 240}, (_, i) => '第' + i + '段。' + '長文章與圖片切換測試。'.repeat(32))
  const html = paragraphs.map((text, i) => '<p>' + text + '</p>' +
    (i % 10 === 0 && count ? '<img src="' + paths[i / 10] + '" alt="photo-' + i / 10 + '">' : '')).join('\r\n')
  const title = 'Wave2-' + count
  const draft = await invoke('save', {draft: {id: '', revision: 0, title, html, updated: 0}})
  query('.center-button').click()
  const row = await until(() => [...document.querySelectorAll('.ac-list li button')]
    .find(b => b.innerText.includes(title)), 'draft')
  row.click()
  const open = await until(() => query('.ac-actions button:nth-child(2):enabled'), 'open')
  open.click()
  const root = mode => mode === 0 ? query('.tiptap') : mode === 1 ? query('.source .cm-content')
    : query('iframe[data-olw-reading-preview]')?.contentDocument?.body
  function ready(mode) {
    const node = root(mode)
    if (!node) return false
    if (mode === 1) return !!node.querySelector('.cm-line')
    return node.querySelectorAll('p').length >= paragraphs.length && node.querySelectorAll('img').length === count
  }
  function validate(mode) {
    let node = root(mode)
    if (mode === 1) {
      // CodeMirror virtualizes the DOM. Inspect the entire editor document.
      const source = node.cmTile.root.view.state.doc.toString()
      node = new DOMParser().parseFromString(source, 'text/html').body
    }
    const texts = [...node.querySelectorAll('p')].map(p => p.textContent).filter(Boolean)
    const images = [...node.querySelectorAll('img')]
    if (texts.length !== paragraphs.length || texts.some((s, i) => s !== paragraphs[i]))
      throw Error('Paragraph mismatch in mode ' + mode)
    if (images.length !== count || images.some((img, i) => img.alt !== 'photo-' + i ||
        (mode === 1 && img.getAttribute('src') !== paths[i])))
      throw Error('Image mismatch in mode ' + mode)
  }
  await until(() => query('.title')?.value === title && ready(0), 'visual article')
  validate(0)
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
  window.measureMode = async mode => {
    const button = document.querySelectorAll('.modes button')[mode]
    const start = performance.now()
    button.click()
    do {
      await frame()
      if (performance.now() - start > 15000) throw Error('Mode timeout ' + mode)
    } while (!ready(mode))
    await frame()
    const elapsed = performance.now() - start
    validate(mode)
    return elapsed
  }
  window.checkDraft = async () => {
    const saved = await invoke('load_draft', {id: draft.id})
    return saved.html === html && saved.revision === draft.revision
  }
  return {webview: navigator.userAgent.match(/Edg\/[\d.]+/)?.[0], characters: paragraphs.join('').length, images: count, viewport: [innerWidth, innerHeight]}
}

async function run(count) {
  const id = randomUUID()
  const sandbox = join(tmpdir(), 'writer-test-' + id)
  assert.ok(!existsSync(sandbox))
  const dir = mkdtempSync(join(tmpdir(), 'olw-wave2-'))
  const profile = join(dir, 'olw-profile-' + id)
  let app, socket
  await withCleanup(async () => {
    const copy = join(dir, 'WriterRust.exe')
    copyFileSync(exe, copy)
    app = spawn(copy, [], {cwd: dir, windowsHide: true, env: {...process.env,
      WRITER_RUST_TEST_ID: id, WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --disable-background-networking'
    }})
    await once(app, 'spawn')
    socket = await connect(profile, app)
    const {evaluate, heap, collect} = client(socket)
    for (let i = 0; !await evaluate("!!document.querySelector('.tiptap')"); i++) {
      if (i >= 100) throw Error("Editor did not initialize")
      await wait(150)
    }
    const fixture = await evaluate('(' + setup + ')(' + count + ')')
    await wait(800)
    await collect()
    const baseline = await heap()
    const rounds = []
    for (let round = 0; round < 4; round++) {
      const ms = {}
      for (const [mode, name] of [[1, 'source'], [2, 'preview'], [0, 'visual']]) {
        ms[name] = Math.round(await evaluate('measureMode(' + mode + ')'))
        await wait(500)
      }
      assert.equal(await evaluate('checkDraft()'), true, 'Stored HTML or revision changed')
      const used = await heap()
      rounds.push({ms, used, deltaBytes: used - baseline})
    }
    await collect()
    const afterGC = await heap()
    console.log(JSON.stringify({fixture, baseline, rounds, afterGC, retainedDeltaBytes: afterGC - baseline, preserved: true}))
  }, async () => {
    socket?.close()
    if (app?.pid && app.exitCode === null) {
      app.kill()
      await once(app, 'exit')
    }
    const results = await Promise.allSettled([sandbox, dir].map(path => removeSandbox(path)))
    for (const result of results) if (result.status === 'rejected') throw result.reason
  })
}

await run(0)
await run(24)
