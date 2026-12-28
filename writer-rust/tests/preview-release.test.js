import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const workflow=readFileSync(new URL('../../.github/workflows/rust-release.yml',import.meta.url),'utf8')

test('preview tag filters and canonical version guard',()=>{
 const tags=workflow.match(/^\s*tags: \[(.+)\]/m)[1].split(',').map(s=>s.trim())
 assert.deepEqual(tags,["'writer-rust-v*-alpha.*'","'writer-rust-v*-beta.*'","'writer-rust-v*-rc.*'"])
 const guard=new RegExp(workflow.match(/\[\[ "\$tag" =~ (\S+) \]\]/)[1])
 for(const version of ['0.4.0-alpha.77','0.4.0-beta.4','0.4.0-rc.1','10.20.30-rc.0']){
  assert.match('writer-rust-v'+version,guard)
 }
 for(const version of ['0.4.0','0.4.0-RC.1','0.4.0-preview.1','0.4.0-beta','0.4.0-beta.01',
  '0.04.0-alpha.1','0.4.0-rc.1+build','0x4x0-rc.1','0.4.0-rcx1','0.4.0-beta.1-extra']){
  assert.doesNotMatch('writer-rust-v'+version,guard)
 }
 assert.doesNotMatch('v0.4.0-beta.1',guard)
})

test('unsigned prereleases require verification and checksums and never become latest',()=>{
 assert.ok(workflow.includes("if: vars.WRITER_RUST_SIGNING == '' || vars.WRITER_RUST_SIGNING == 'unsigned'"))
 assert.match(workflow,/needs: verify\b/)
 assert.match(workflow,/set -euo pipefail[\s\S]+sha256sum --check "SHA256SUMS.txt"\s+gh release create "\$tag" --repo "\$GITHUB_REPOSITORY" --verify-tag --prerelease --latest=false/)
})
