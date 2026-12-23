// Disposable smoke-test directories. WebView2 helpers (crashpad, GPU) outlive the app and keep
// the profile open, so wait for them to leave. Never terminate them and never ignore an error.
import {execFile} from 'node:child_process'
import {rm} from 'node:fs/promises'
import {basename} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {promisify} from 'node:util'

// Read-only: PIDs of WebView2 processes whose command line names this uniquely named directory.
export async function webviewHolders(dir) {
  if (process.platform !== 'win32') return []
  const name = basename(dir)
  if (!/^(writer-test|olw)-[\w-]{6,}$/.test(name)) throw Error('Not a smoke sandbox: ' + dir)
  const {stdout} = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Property ProcessId,CommandLine -Filter 'Name=''msedgewebview2.exe''' | " +
    'Where-Object {$_.CommandLine -and $_.CommandLine.Contains($env:OLW_SANDBOX)} | ForEach-Object {$_.ProcessId}'
  ], {env: {...process.env, OLW_SANDBOX: name}, windowsHide: true, timeout: 120_000})
  return stdout.split(/\s+/).filter(Boolean).map(Number)
}

export async function waitForRelease(dir, {timeoutMs = 120_000, intervalMs = 250, holders = webviewHolders} = {}) {
  const deadline = Date.now() + timeoutMs
  for (let pids; (pids = await holders(dir)).length; await wait(intervalMs)) {
    if (Date.now() >= deadline) throw Error(`WebView2 still holds ${dir} after ${timeoutMs} ms (PID ${pids.join(', ')})`)
  }
}

export async function removeSandbox(dir, options) {
  await waitForRelease(dir, options)
  // The promise API really waits between retries; rmSync on Node 24 gives up within milliseconds.
  await rm(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 100})
}

// Like try/finally, except a cleanup failure cannot replace the test failure.
export async function withCleanup(body, cleanup) {
  const errors = []
  let result
  try { result = await body() } catch (error) { errors.push(error) }
  try { await cleanup() } catch (error) { errors.push(error) }
  if (errors.length > 1) throw new AggregateError(errors, 'Test and cleanup both failed')
  if (errors.length) throw errors[0]
  return result
}
