import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {removeSandbox, webviewHolders, withCleanup} from './fixtures/sandbox.mjs'

const make = () => mkdtemp(join(tmpdir(), 'olw-cleanup-'))

test('waits for holders to leave before removing the sandbox', async () => {
  const dir = await make()
  let polls = 0
  await removeSandbox(dir, {intervalMs: 1, holders: async () => {
    assert.ok(existsSync(dir))
    return ++polls < 3 ? [1234] : []
  }})
  assert.equal(polls, 3)
  assert.ok(!existsSync(dir))
})

test('a holder that stays is reported and the directory is kept', async () => {
  const dir = await make()
  try {
    await assert.rejects(removeSandbox(dir, {timeoutMs: 20, intervalMs: 5, holders: async () => [42]}), /PID 42/)
    assert.ok(existsSync(dir))
    await assert.rejects(removeSandbox(dir, {holders: async () => { throw Error('query failed') }}), /query failed/)
  } finally {
    await rm(dir, {recursive: true, force: true})
  }
})

test('cleanup errors never replace the test failure', async () => {
  const fail = message => async () => { throw Error(message) }
  await assert.rejects(withCleanup(fail('body'), fail('cleanup')),
    error => error instanceof AggregateError && error.errors.map(e => e.message).join() === 'body,cleanup')
  await assert.rejects(withCleanup(fail('body'), async () => {}), /body/)
  await assert.rejects(withCleanup(async () => {}, fail('cleanup')), /cleanup/)
  assert.equal(await withCleanup(async () => 7, async () => {}), 7)
})

test('retries while a file is briefly locked', {skip: process.platform !== 'win32'}, async () => {
  const dir = await make()
  await writeFile(join(dir, 'held'), '')
  // Our own helper holds the file without delete sharing, then exits by itself.
  const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$f=[IO.File]::Open($env:OLW_HELD,'Open','Read','None'); 'ready'; Start-Sleep 2; $f.Close()"],
  {env: {...process.env, OLW_HELD: join(dir, 'held')}, windowsHide: true})
  const exit = once(helper, 'exit')
  await once(helper.stdout, 'data')
  await removeSandbox(dir, {holders: async () => []})
  assert.ok(!existsSync(dir))
  await exit
})

test('the process query only accepts smoke sandboxes and finds none for a new one',
  {skip: process.platform !== 'win32'}, async () => {
    await assert.rejects(webviewHolders(tmpdir()), /Not a smoke sandbox/)
    const dir = await make()
    try { assert.deepEqual(await webviewHolders(dir), []) }
    finally { await rm(dir, {recursive: true, force: true}) }
  })
