// Live layout harness (alpha.56+): launches ONE Writer Rust window in full isolation, like smoke.mjs:
// temporary data sandbox (WRITER_RUST_TEST_ID), temporary WebView2 profile, loopback-only CDP port.
// It keeps the window open until `<evidence>/stop` exists (or 45 minutes pass), then kills only the
// process it started and removes the sandbox and profile. State goes to `<evidence>/state.json`.
// Usage: node tests/live-layout/launch.mjs <WriterRust.exe> <evidenceDir>
import {spawn} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,existsSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {removeSandbox} from '../fixtures/sandbox.mjs'
import {setTimeout as wait} from 'node:timers/promises'

const exe=resolve(process.argv[2])
const evidence=resolve(process.argv[3])
mkdirSync(evidence,{recursive:true})
const server=createServer().listen(0,'127.0.0.1')
await once(server,'listening')
const port=server.address().port
server.close()
const profile=mkdtempSync(join(tmpdir(),'olw-rust-live-'))
const testId=randomUUID()
const sandbox=join(tmpdir(),'writer-test-'+testId)
if(existsSync(sandbox))throw Error('sandbox exists')
const env={...process.env,WRITER_RUST_TEST_ID:testId,WEBVIEW2_USER_DATA_FOLDER:profile,
 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port+' --remote-debugging-address=127.0.0.1'}
if(process.env.LIVE_LANG)env.LANG=process.env.LIVE_LANG
const app=spawn(exe,[],{env,stdio:'ignore'})
const state={pid:app.pid,port,profile,sandbox,testId,exe,started:new Date().toISOString()}
writeFileSync(join(evidence,'state.json'),JSON.stringify(state,null,1))
console.log(JSON.stringify(state))
const stop=join(evidence,'stop')
const deadline=Date.now()+45*60e3
try{
 while(app.exitCode===null&&!existsSync(stop)&&Date.now()<deadline)await wait(500)
}finally{
 if(app.exitCode===null){app.kill();await once(app,'exit')}
 const removed=await Promise.allSettled([sandbox,profile].map(dir=>removeSandbox(dir)))
 writeFileSync(join(evidence,'stopped.json'),JSON.stringify({exit:app.exitCode,at:new Date().toISOString(),sandboxRemoved:!existsSync(sandbox),profileRemoved:!existsSync(profile)}))
 console.log('stopped')
 const failed=removed.filter(x=>x.status==='rejected')
 if(failed.length)throw new AggregateError(failed.map(x=>x.reason),'Sandbox cleanup failed')
}
