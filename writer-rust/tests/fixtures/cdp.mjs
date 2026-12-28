// CDP helpers for the desktop smoke test. evaluate() sends an expression exactly once, because most
// of them click or type. Only openReady() reconnects, and it only repeats the read-only probe.
import {setTimeout as wait} from 'node:timers/promises'

// Above the ids that smoke.mjs assigns to its own raw commands on the same sockets.
let sequence = 1_000_000

class ConnectionError extends Error {}
class ProtocolError extends Error {
  constructor({code, message}, expression) {
    super(`CDP error ${code}: ${message} (${expression.slice(0, 65)})`)
    this.code = code
  }
}

export function evaluate(socket, expression, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const key = ++sequence
    const timer = setTimeout(() => settle(reject, new ConnectionError(`No WebView response in ${timeoutMs} ms: ${expression.slice(0, 65)}`)), timeoutMs)
    function settle(finish, value) {
      clearTimeout(timer)
      socket.removeEventListener('message', message)
      socket.removeEventListener('close', closed)
      finish(value)
    }
    const closed = () => settle(reject, new ConnectionError('WebView connection closed: ' + expression.slice(0, 65)))
    function message(event) {
      const reply = JSON.parse(event.data)
      if (reply.id !== key) return
      if (reply.error) return settle(reject, new ProtocolError(reply.error, expression))
      const {exceptionDetails: thrown, result} = reply.result
      if (thrown) settle(reject, Error(expression.slice(0, 85) + ' ' + (thrown.exception?.description || thrown.text)))
      else settle(resolve, result.value)
    }
    // send() on a closed socket is silently dropped, so it would look like a hung page.
    if (socket.readyState !== WebSocket.OPEN) return closed()
    socket.addEventListener('message', message)
    socket.addEventListener('close', closed)
    socket.send(JSON.stringify({id: key, method: 'Runtime.evaluate', params: {expression, returnByValue: true, awaitPromise: true}}))
  })
}

// events.once() does not reject on the error event of an EventTarget, so a refused socket would hang.
export function connect(url, timeoutMs = 5_000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const fail = reason => {
      clearTimeout(timer)
      // Reject first: closing a connecting socket fires error synchronously and would hide the reason.
      reject(new ConnectionError(reason))
      socket.close()
    }
    const timer = setTimeout(() => fail(`WebSocket did not open in ${timeoutMs} ms`), timeoutMs)
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(socket) }, {once: true})
    socket.addEventListener('error', () => fail('WebSocket failed'), {once: true})
    socket.addEventListener('close', () => fail('WebSocket closed before opening'), {once: true})
  })
}

async function targets(port, timeoutMs) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {signal: AbortSignal.timeout(timeoutMs)})
    if (!response.ok) throw Error('CDP target list returned HTTP ' + response.status)
    return await response.json()
  } catch (error) {
    // fetch wraps network failures in a TypeError that carries a cause. Anything else is a real defect.
    if (error.name === 'TimeoutError' || error instanceof TypeError && error.cause)
      throw new ConnectionError('Target list: ' + (error.cause?.code || error.message))
    throw error
  }
}

// Retry lost connections, silent pages and -32000 (execution context replaced while loading).
// Page exceptions and other protocol errors are failures of the product or the test.
const transient = error => error instanceof ConnectionError || error instanceof ProtocolError && error.code === -32000

/**
 * Wait until a page target matches and its probe is true, then return the open socket.
 * The caller closes that socket; every other socket is closed here.
 * @param probe read-only expression; it may be evaluated many times
 * @param check throws when waiting is pointless, for example because the app exited
 */
export async function openReady({port, match, probe, label, check = () => {}, timeoutMs = 45_000,
  probeMs = 5_000, intervalMs = 100, log = console.warn}) {
  const start = Date.now(), deadline = start + timeoutMs
  const within = ms => Math.max(1, Math.min(ms, deadline - Date.now()))
  const history = [], failures = new Map()
  let seen = [], last, page
  while (Date.now() < deadline) {
    check()
    let socket, target, ready = false
    try {
      seen = await targets(port, within(2_000))
      // A target that failed before may be a window that is still closing; prefer another match.
      target = seen.filter(x => x.type === 'page' && match(x))
        .sort((a, b) => (failures.get(a.id) || 0) - (failures.get(b.id) || 0))[0]
      if (target) {
        socket = await connect(target.webSocketDebuggerUrl, within(probeMs))
        while (Date.now() < deadline) {
          check()
          ready = await evaluate(socket, probe, within(probeMs)) === true
          if (ready) {
            if (history.length) log(`${label} ready after ${Date.now() - start} ms and ${history.length} retries`)
            return socket
          }
          page = await evaluate(socket, "document.readyState+' '+location.href+' '+(document.body?.innerText||'').slice(0,300)", within(probeMs))
          await wait(within(intervalMs))
        }
      }
    } catch (error) {
      if (!transient(error)) throw error
      last = error
      if (target) failures.set(target.id, (failures.get(target.id) || 0) + 1)
      history.push(`${Date.now() - start} ms ${target?.id || '-'}: ${error.message}`)
      log(`Retrying ${label}: ${history.at(-1)}`)
    } finally {
      if (!ready) socket?.close()
    }
    await wait(within(intervalMs))
  }
  check()
  throw Error([
    `${label} not ready after ${timeoutMs} ms: ${probe}`,
    'Targets: ' + (seen.map(x => `${x.type} ${x.id} ${x.url}`).join(', ') || 'none'),
    'Last page state: ' + (page ?? 'no response'),
    'Retries: ' + (history.slice(-10).join('; ') || 'none')
  ].join('\n'), {cause: last})
}
