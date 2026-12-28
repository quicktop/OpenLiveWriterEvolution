// Settings window readiness against a mock CDP endpoint on 127.0.0.1. No desktop, WebView or profile.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import {connect, evaluate, openReady} from './fixtures/cdp.mjs'

const PROBE = "!!document.querySelector('#paste-format')"
const value = v => ({result: {result: {value: v}}})

// Just enough of RFC 6455 for unfragmented text frames below 64 KiB.
function frame(text) {
  const body = Buffer.from(text)
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
  return Buffer.concat([head, body])
}
function reader(receive, close) {
  let data = Buffer.alloc(0)
  return chunk => {
    data = Buffer.concat([data, chunk])
    while (data.length >= 6) {
      const long = (data[1] & 127) === 126
      if (long && data.length < 8) return
      const size = long ? data.readUInt16BE(2) : data[1] & 127, at = long ? 4 : 2
      if (data.length < at + 4 + size) return
      const mask = data.subarray(at, at + 4)
      const body = Buffer.from(data.subarray(at + 4, at + 4 + size)).map((b, i) => b ^ mask[i % 4])
      const opcode = data[0] & 15
      data = data.subarray(at + 4 + size)
      if (opcode === 8) close()
      if (opcode === 1) receive(JSON.parse(body))
    }
  }
}

/** reply(message, {id, connection, drop}) returns a CDP reply, or undefined to stay silent. */
async function mock(t, {list, reply = () => value(true), upgrade = () => true}) {
  const state = {lists: 0, connections: 0, live: 0, sent: [], logs: []}
  const sockets = new Set()
  const server = createServer(async (request, response) => {
    const pages = await list(++state.lists)
    if (!pages) return
    if (typeof pages === 'number') return response.writeHead(pages).end()
    response.end(JSON.stringify(pages.map(p => ({type: 'page', webSocketDebuggerUrl: `ws://127.0.0.1:${state.port}/${p.id}`, ...p}))))
  })
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => {}) })
  server.on('upgrade', (request, socket) => {
    const connection = ++state.connections, id = request.url.slice(1)
    if (!upgrade(connection)) return
    state.live++
    socket.on('close', () => state.live--)
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
      createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n')
    socket.on('data', reader(message => {
      const {expression} = message.params
      state.sent.push(expression)
      const answer = expression === PROBE || !expression.startsWith('document.readyState')
        ? reply(message, {id, connection, drop: () => socket.destroy()}) : value('complete mock page')
      if (answer) socket.write(frame(JSON.stringify({id: message.id, ...answer})))
    }, () => socket.end(Buffer.from([0x88, 0]))))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  state.port = server.address().port
  t.after(() => { for (const s of sockets) s.destroy(); server.close() })
  state.open = options => openReady({port: state.port, match: p => p.url.endsWith('#preferences'), probe: PROBE,
    label: 'Settings', timeoutMs: 20_000, probeMs: 1_000, intervalMs: 5, log: line => state.logs.push(line), ...options})
  state.settled = async live => {
    for (let i = 0; i < 100 && state.live !== live; i++) await wait(10)
    assert.equal(state.live, live, 'open connections')
  }
  return state
}
const main = {id: 'main', url: 'http://tauri.localhost/'}
const draft = {id: 'draft', url: 'http://tauri.localhost/#draft-1'}
const prefs = {id: 'prefs', url: 'http://tauri.localhost/index.html#preferences'}

test('reconnects when the first evaluate never answers and closes the silent socket', async t => {
  const cdp = await mock(t, {list: () => [main, draft, prefs], reply: (m, {connection}) => connection === 1 ? undefined : value(true)})
  const socket = await cdp.open()
  assert.equal(cdp.connections, 2)
  assert.match(cdp.logs[0], /Retrying Settings.*prefs: No WebView response in 1000 ms/)
  assert.match(cdp.logs.at(-1), /ready after \d+ ms and 1 retries/)
  await cdp.settled(1)
  assert.equal(await evaluate(socket, '1'), true)
  socket.close()
  await cdp.settled(0)
})

test('waits for the settings target instead of using another window', async t => {
  const seen = new Set()
  const cdp = await mock(t, {list: n => n < 4 ? [main, draft] : [main, draft, prefs], reply: (m, {id}) => { seen.add(id); return value(true) }})
  ;(await cdp.open()).close()
  assert.deepEqual([...seen], ['prefs'])
  assert.deepEqual(cdp.logs, [])
})

test('a loading page is polled on one connection', async t => {
  let probes = 0
  const cdp = await mock(t, {list: () => [prefs], reply: () => value(++probes > 3)})
  ;(await cdp.open()).close()
  assert.equal(cdp.connections, 1)
})

test('recovers from a dropped socket, a replaced context, a stalled list and a stalled handshake', async t => {
  const cdp = await mock(t, {list: n => n === 1 ? undefined : [prefs], upgrade: n => n !== 1, reply: (m, {connection, drop}) => {
    if (connection === 2) return drop()
    if (connection === 3) return {error: {code: -32000, message: 'Execution context was destroyed.'}}
    return value(true)
  }})
  ;(await cdp.open()).close()
  assert.equal(cdp.connections, 4)
  const logs = cdp.logs.join('\n')
  for (const reason of [/Target list/, /did not open/, /connection closed/, /-32000/]) assert.match(logs, reason)
  await cdp.settled(0)
})

test('prefers a new target over one that is still closing', async t => {
  const cdp = await mock(t, {list: () => [{...prefs, id: 'closing'}, prefs], reply: (m, {id}) => id === 'closing' ? undefined : value(true)})
  ;(await cdp.open()).close()
  assert.equal(cdp.connections, 2)
})

test('page exceptions, protocol errors, HTTP errors and app exit fail at once', async t => {
  for (const [answer, expected] of [
    [{result: {result: {}, exceptionDetails: {text: 'Uncaught', exception: {description: 'TypeError: broken settings'}}}}, /broken settings/],
    [{error: {code: -32601, message: 'Method not found'}}, /CDP error -32601: Method not found/]
  ]) {
    const cdp = await mock(t, {list: () => [prefs], reply: () => answer})
    await assert.rejects(cdp.open(), expected)
    assert.equal(cdp.connections, 1)
    await cdp.settled(0)
  }
  const http = await mock(t, {list: () => 500})
  await assert.rejects(http.open(), /HTTP 500/)
  assert.equal(http.lists, 1)
  const gone = await mock(t, {list: () => [main]})
  await assert.rejects(gone.open({check: () => { if (gone.lists > 1) throw Error('App exited 3') }}), /App exited 3/)
})

test('the total deadline holds and the failure explains itself', async t => {
  const silent = await mock(t, {list: () => [main, prefs], reply: () => {}})
  const start = Date.now()
  await assert.rejects(silent.open({timeoutMs: 500}), error => {
    assert.match(error.message, /Settings not ready after 500 ms/)
    assert.match(error.message, /page prefs http:\/\/tauri\.localhost\/index\.html#preferences/)
    assert.match(error.message, /Last page state: no response/)
    assert.match(error.cause.message, /No WebView response/)
    return true
  })
  assert.ok(Date.now() - start < 3_000)
  await silent.settled(0)
  const empty = await mock(t, {list: () => [prefs], reply: () => value(false)})
  await assert.rejects(empty.open({timeoutMs: 1_000}), /Last page state: complete mock page/)
  assert.equal(empty.connections, 1)
  await empty.settled(0)
})

test('evaluate sends an expression once and rejects on timeout, CDP error and close', async t => {
  const cdp = await mock(t, {list: () => [], reply: ({params: {expression}}, {drop}) => {
    if (expression === 'bad') return {error: {code: -32000, message: 'gone'}}
    if (expression === 'drop') drop()
  }})
  const socket = await connect(`ws://127.0.0.1:${cdp.port}/prefs`)
  await assert.rejects(evaluate(socket, 'click()', 50), /No WebView response in 50 ms: click/)
  await assert.rejects(evaluate(socket, 'bad'), /CDP error -32000: gone/)
  await assert.rejects(evaluate(socket, 'drop'), /connection closed/)
  await assert.rejects(evaluate(socket, 'after'), /connection closed/)
  assert.deepEqual(cdp.sent, ['click()', 'bad', 'drop'])
})
