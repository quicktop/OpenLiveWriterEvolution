import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {previewVersion,publishPreview} from '../publish-preview.mjs'

const workflow=readFileSync(new URL('../../.github/workflows/rust-release.yml',import.meta.url),'utf8')
const version='9.8.7-alpha.6',tag='writer-rust-v'+version,repo='example/writer'
const sha='a'.repeat(40),other='b'.repeat(40),base=`WriterRust-${version}-win-x64`
const downloads=[base+'-setup.exe',base+'.zip',base+'-portable.zip']
const digest=data=>createHash('sha256').update(data).digest('hex')

// Runs the publisher against temporary files and an in-memory GitHub. No network or gh process is used.
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'writer-release-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const source=mkdtempSync(join(root,'source-')),dir=mkdtempSync(join(root,'assets-'))
 writeFileSync(join(source,'package.json'),JSON.stringify({version}))
 writeFileSync(join(source,'CHANGELOG.md'),`# 紀錄\r\n\r\n## ${version}\r\n\r\n### 錯誤修正\r\n\r\n- 中文項目\r\n\r\n## 9.8.7-alpha.5\r\n\r\n- 舊項目\r\n`)
 writeFileSync(join(source,'CHANGELOG.en.md'),`# Changelog\n\n## ${version}\n\n### Fixed\n\n- English item\n\n## 9.8.7-alpha.5\n\n- Old item\n`)
 for(const name of downloads)writeFileSync(join(dir,name),'content of '+name)
 writeFileSync(join(dir,'SHA256SUMS.txt'),downloads.map(n=>`${digest('content of '+n)}  ${n}\n`).join(''))
 const state={tagSha:sha,release:null,viewError:'release not found\n',calls:[],created:null}
 const gh=(args,input)=>{
  state.calls.push(args)
  if(args[0]==='api')return state.tagSha+'\n'
  if(args[1]==='view'){
   if(!state.release)throw Object.assign(new Error('gh failed'),{stderr:state.viewError})
   return JSON.stringify(state.release)
  }
  assert.equal(args[1],'create','only create may change GitHub')
  state.created={args,notes:input}
  state.release=remote(args.slice(args.indexOf('-')+1))
  return ''
 }
 const remote=files=>({tagName:tag,isDraft:false,isPrerelease:true,targetCommitish:'master',
  assets:files.map(file=>({name:file.split(/[\\/]/).at(-1),state:'uploaded',digest:'sha256:'+digest(readFileSync(file))}))})
 const existing=()=>remote([...downloads,'SHA256SUMS.txt'].map(n=>join(dir,n)))
 return {state,dir,source,existing,run:()=>publishPreview({tag,sha,repo,dir,source,gh})}
}

test('preview tag filters and canonical version guard',()=>{
 const tags=workflow.match(/^\s*tags: \[(.+)\]/m)[1].split(',').map(s=>s.trim())
 assert.deepEqual(tags,["'writer-rust-v*-alpha.*'","'writer-rust-v*-beta.*'","'writer-rust-v*-rc.*'"])
 for(const name of ['0.4.0-alpha.77','0.4.0-beta.4','0.4.0-rc.1','10.20.30-rc.0']){
  assert.equal(previewVersion('writer-rust-v'+name),name)
 }
 for(const name of ['0.4.0','0.4.0-RC.1','0.4.0-preview.1','0.4.0-beta','0.4.0-beta.01',
  '0.04.0-alpha.1','0.4.0-rc.1+build','0x4x0-rc.1','0.4.0-rcx1','0.4.0-beta.1-extra']){
  assert.throws(()=>previewVersion('writer-rust-v'+name),name)
 }
 assert.throws(()=>previewVersion('v0.4.0-beta.1'))
})

test('publication waits for verification and uses the verified commit and its artifact',()=>{
 assert.ok(workflow.includes("if: vars.WRITER_RUST_SIGNING == '' || vars.WRITER_RUST_SIGNING == 'unsigned'"))
 assert.match(workflow,/verify:\s+uses: \.\/\.github\/workflows\/rust-ci\.yml/)
 assert.match(workflow,/needs: verify\b/)
 assert.match(workflow,/ref: \$\{\{ github\.sha \}\}/)
 assert.match(workflow,/name: writer-rust-win-x64\s+path: assets/)
 assert.match(workflow,/run: node writer-rust\/publish-preview\.mjs assets/)
 assert.doesNotMatch(workflow,/workflow_dispatch|--clobber|gh release|continue-on-error/)
})

test('a new tag publishes four files with bilingual notes and an unsigned warning',t=>{
 const f=fixture(t)
 assert.equal(f.run(),'created')
 const {args,notes}=f.state.created
 for(const flag of ['--verify-tag','--prerelease','--latest=false'])assert.ok(args.includes(flag),flag)
 assert.deepEqual(f.state.release.assets.map(a=>a.name),[...downloads,'SHA256SUMS.txt'])
 for(const text of ['中文項目','English item','尚未數位簽章','Unsigned public preview',`/blob/${tag}/writer-rust/SIGNING.md`,`/commit/${sha}`])
  assert.ok(notes.includes(text),text)
 assert.doesNotMatch(notes,/舊項目|Old item/)
})

test('a rerun accepts an identical release without changing it',t=>{
 const f=fixture(t)
 for(const target of ['master',sha]){
  f.state.release={...f.existing(),targetCommitish:target}
  assert.equal(f.run(),'existing')
 }
 assert.equal(f.state.created,null)
})

test('an existing release that differs fails and stays untouched',t=>{
 const f=fixture(t)
 const cases=[
  [r=>{r.targetCommitish=other},/release targets b+/],
  [r=>{r.isDraft=true},/is a draft/],
  [r=>{r.isPrerelease=false},/not marked as a prerelease/],
  [r=>{r.assets[0].digest='sha256:'+'0'.repeat(64)},/setup\.exe is sha256:0+/],
  [r=>{r.assets[1].digest=null},/without a digest/],
  [r=>{r.assets[2].state='starter'},/\(starter\)/],
  [r=>{r.assets.pop()},/missing asset SHA256SUMS\.txt/],
  [r=>{r.assets.push({name:'extra.zip',state:'uploaded',digest:'sha256:0'})},/unexpected asset extra\.zip/]
 ]
 for(const [change,message] of cases){
  f.state.release=f.existing()
  change(f.state.release)
  assert.throws(f.run,message)
 }
 assert.equal(f.state.created,null)
})

test('a moved tag or an unclear lookup error never creates a release',t=>{
 const f=fixture(t)
 f.state.tagSha=other
 assert.throws(f.run,/now points to b+/)
 f.state.tagSha=sha
 f.state.viewError='HTTP 503'
 assert.throws(f.run,/gh failed/)
 assert.equal(f.state.created,null)
})

test('invalid build files or versions stop before any GitHub call',t=>{
 const f=fixture(t)
 const sums=join(f.dir,'SHA256SUMS.txt'),valid=readFileSync(sums,'utf8')
 writeFileSync(sums,valid.split('\n').slice(1).join('\n'))
 assert.throws(f.run,/SHA256SUMS\.txt does not match/)
 writeFileSync(sums,valid)
 writeFileSync(join(f.dir,'extra.txt'),'')
 assert.throws(f.run,/Unexpected build files/)
 rmSync(join(f.dir,'extra.txt'))
 writeFileSync(join(f.source,'CHANGELOG.en.md'),'# Changelog\n')
 assert.throws(f.run,/one changelog section/)
 writeFileSync(join(f.source,'package.json'),'{"version":"9.8.7-alpha.7"}')
 assert.throws(f.run,/package version/)
 assert.deepEqual(f.state.calls,[])
})
