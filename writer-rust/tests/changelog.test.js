import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {releases,matchesRelease} from '../changelog.js'

const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8')
const {version}=JSON.parse(read('package.json'))
const zh=releases(read('CHANGELOG.md')),en=releases(read('CHANGELOG.en.md'))
function versionKey(name){
 const match=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/.exec(name)
 assert.ok(match,'Invalid release heading: '+name)
 const [,major,minor,patch,channel='stable',serial='0']=match
 return [+major,+minor,+patch,['alpha','beta','rc','stable'].indexOf(channel),+serial]
}
function assertNewestFirst(names){
 const keys=names.map(versionKey)
 for(let i=1;i<keys.length;i++){
  const prior=keys[i-1],current=keys[i]
  const index=prior.findIndex((n,j)=>n!==current[j])
  assert.ok(index>=0&&prior[index]>current[index],names[i-1]+' must be newer than '+names[i])
 }
}
test('release ordering compares core, channel and number and rejects duplicates',()=>{
 const ordered=['0.4.1-alpha.0','0.4.0','0.4.0-rc.1','0.4.0-beta.10','0.4.0-beta.4','0.4.0-alpha.77']
 assertNewestFirst(ordered)
 for(let i=1;i<ordered.length;i++)assert.throws(()=>assertNewestFirst([ordered[i],ordered[i-1]]))
 assert.throws(()=>assertNewestFirst(['0.4.0','0.4.0']))
})
test('both changelogs include this release, with matching ordered versions and categories',()=>{
 assert.equal(JSON.parse(read('tauri.conf.json')).version,version)
 assert.equal(read('Cargo.toml').match(/^version = "(.+)"/m)[1],version)
 assert.equal(zh[0].name,version)
 const keys=['新增功能','功能改善','錯誤修正','效能最佳化','安全性改善','已知問題']
 const labels=['Added','Improved','Fixed','Performance','Security','Known issues']
 function structure(list,names){
  return list.map(({name,groups})=>{
   assert.ok(groups.length)
   return [name,groups.map(g=>{
    assert.ok(names.includes(g.name)&&g.items.length&&g.items.every(s=>s.trim()))
    return [names.indexOf(g.name),g.items.length]
   })]
  })
 }
 assert.deepEqual(structure(zh,keys),structure(en,labels))
 const versions=zh.map(v=>v.name)
 assertNewestFirst(versions)
 for(let i=1;i<=77;i++)assert.ok(versions.includes('0.4.0-alpha.'+i))
})
test('release search handles short and full versions, Chinese and English',()=>{
 const beta={name:'0.4.0-beta.4',groups:[]}
 for(const query of ['β4','beta.4','4','0.4.0-beta.4'])assert.ok(matchesRelease(beta,query),query)
 for(const query of ['α4','alpha.4','β5','14'])assert.ok(!matchesRelease(beta,query),query)
 for(const query of ['α4','alpha.4','0.4.0-alpha.4'])assert.deepEqual(zh.filter(r=>matchesRelease(r,query)).map(r=>r.name),['0.4.0-alpha.4'])
 const mixed=['0.4.0','0.4.0-rc.4','0.4.0-beta.14','0.4.0-beta.4','0.4.0-alpha.4'].map(name=>({name,groups:[]}))
 assert.deepEqual(mixed.filter(r=>matchesRelease(r,'4')).map(r=>r.name),['0.4.0-beta.4','0.4.0-alpha.4'])
 assert.deepEqual(zh.filter(r=>matchesRelease(r,'4')),zh.filter(r=>/-(alpha|beta)\.4$/.test(r.name)))
 assert.ok(zh.some(r=>matchesRelease(r,'表格')))
 assert.ok(en.some(r=>matchesRelease(r,'TABLE')))
})
