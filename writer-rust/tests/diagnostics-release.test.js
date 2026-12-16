import {test} from 'node:test'
import assert from 'node:assert/strict'
import {automaticReleaseState,releasePage,runAutomaticReleaseCheck,setAutomaticReleaseCheck} from '../diagnostics.js'

function storage() {
 const records = new Map()
 return {
  getItem: key => records.get(key),
  setItem: (key,value) => records.set(key,value),
  removeItem: key => records.delete(key)
 }
}

test('startup is default-off and a saved opt-in checks at most once per day',async () => {
 const prefs = storage()
 const calls = []
 const result = {current:'0.4.0-alpha.26',update:'0.4.0-alpha.27'}
 const invoke = async command => { calls.push(command); return result }
 await runAutomaticReleaseCheck(invoke,prefs,0)
 prefs.setItem('writer.releaseCheck','{"enabled":"true"}')
 await runAutomaticReleaseCheck(invoke,prefs,0)
 assert.deepEqual(calls,[])
 setAutomaticReleaseCheck(true,prefs)
 assert.deepEqual(await runAutomaticReleaseCheck(invoke,prefs,0),result)
 await runAutomaticReleaseCheck(invoke,prefs,100)
 await runAutomaticReleaseCheck(invoke,prefs,86_400_000)
 assert.deepEqual(calls,['diagnostics_release_check','diagnostics_release_check'])
 assert.deepEqual(automaticReleaseState(prefs).result,result)
})

test('failures are throttled and opting out drops an in-flight result',async () => {
 const prefs = storage()
 setAutomaticReleaseCheck(true,prefs)
 let attempts = 0
 const fail = async () => { attempts++; throw new Error('fixture') }
 await runAutomaticReleaseCheck(fail,prefs,10)
 await runAutomaticReleaseCheck(fail,prefs,11)
 assert.equal(attempts,1)
 assert.equal(automaticReleaseState(prefs).result,null)
 const check = runAutomaticReleaseCheck(async () => {
  setAutomaticReleaseCheck(false,prefs)
  return {current:'0.4.0',update:'0.4.1'}
 },prefs,86_400_010)
 assert.equal(await check,null)
 assert.equal(automaticReleaseState(prefs).enabled,false)
})

test('release URLs are built from validated versions and a fixed repository',() => {
 assert.match(releasePage('0.4.0-alpha.27'),/^https:\/\/github\.com\/quicktop\/OpenLiveWriterEvolution\/releases\/tag\/writer-rust-v0\.4\.0-alpha\.27$/)
 assert.equal(releasePage('0.4.0\n/../../evil'),null)
 assert.equal(releasePage('0.4.0\n'),null)
 assert.equal(releasePage('0.4.0.1'),null)
 assert.equal(releasePage('https://example.com'),null)
})
