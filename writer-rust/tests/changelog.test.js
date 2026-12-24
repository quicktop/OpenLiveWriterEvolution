import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {releases,matchesRelease} from '../changelog.js'

const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8')
const {version}=JSON.parse(read('package.json'))
const zh=releases(read('CHANGELOG.md')),en=releases(read('CHANGELOG.en.md'))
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
 assert.deepEqual(versions,[...new Set(versions)].sort((a,b)=>b.localeCompare(a,'en',{numeric:true})))
 for(let i=1;i<=51;i++)assert.ok(versions.includes('0.4.0-alpha.'+i))
})
test('release search handles short and full versions, Chinese and English',()=>{
 const beta={name:'0.4.0-beta.4',groups:[]}
 for(const query of ['β4','beta.4','4','0.4.0-beta.4'])assert.ok(matchesRelease(beta,query),query)
 for(const query of ['α4','alpha.4','β5','14'])assert.ok(!matchesRelease(beta,query),query)
 for(const query of ['α4','alpha.4','4','0.4.0-alpha.4'])assert.deepEqual(zh.filter(r=>matchesRelease(r,query)).map(r=>r.name),['0.4.0-alpha.4'])
 assert.ok(zh.some(r=>matchesRelease(r,'表格')))
 assert.ok(en.some(r=>matchesRelease(r,'TABLE')))
})
