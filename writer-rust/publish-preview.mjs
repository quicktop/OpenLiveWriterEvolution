// Publishes the CI-tested preview files, or confirms that the release already contains exactly those files.
// It never edits, replaces or deletes an existing release. See RELEASING.md.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const TAG=/^writer-rust-v((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)-(?:alpha|beta|rc)\.(?:0|[1-9][0-9]*))$/
const FIELDS='tagName,isDraft,isPrerelease,targetCommitish,assets'

export function previewVersion(tag){
 const match=TAG.exec(tag)
 if(!match)throw new Error('Not a preview tag: '+tag)
 return match[1]
}

export function changelogSection(text,version){
 const sections=text.replace(/\r\n/g,'\n').split(/^## /m).slice(1)
  .filter(s=>s.split('\n',1)[0].trim()===version).map(s=>s.slice(s.indexOf('\n')+1).trim())
 if(sections.length!==1||!sections[0])throw new Error('Expected one changelog section for '+version)
 return sections[0]
}

export function releaseNotes({version,tag,repo,sha,zh,en}){
 const blob=`https://github.com/${repo}/blob/${tag}/writer-rust`
 return `## Writer Rust ${version}

${changelogSection(zh,version)}

## What’s new

${changelogSection(en,version)}

## Windows x64 下載 / Downloads

- **-setup.exe** — 安裝至目前使用者帳戶。Install for the current user.
- **-win-x64.zip** — 解壓縮後執行 WriterRust.exe。Extract and run WriterRust.exe.
- **-portable.zip** — 解壓至可寫入的資料夾，保留 portable.flag。Extract to a writable folder and keep portable.flag.
- **SHA256SUMS.txt** — 使用 PowerShell 的 \`Get-FileHash -Algorithm SHA256 <file>\` 核對下載檔。Compare with the matching checksum.

**尚未數位簽章的公開測試版。** 需要 Microsoft Edge WebView2 Runtime。使用前請先備份文庫。由 GitHub Actions 建置與測試。自動測試不含真實 WordPress 站台發布、全新 Windows 帳戶安裝及安裝程式跨版本升級。

**Unsigned public preview.** Requires Microsoft Edge WebView2 Runtime. Back up your library first. Built and tested by GitHub Actions. Automated tests do not cover live WordPress publishing, installation in a fresh Windows account or installer upgrades.

[程式碼簽章政策 / Code signing policy](${blob}/SIGNING.md) · [繁中更新紀錄](${blob}/CHANGELOG.md) · [English changelog](${blob}/CHANGELOG.en.md) · [原始碼 / Source ${sha.slice(0,8)}](https://github.com/${repo}/commit/${sha})
`
}

// Requires exactly the four expected files, with a checksum entry for each of the three downloads.
export function localAssets(dir,version){
 const base=`WriterRust-${version}-win-x64`
 const downloads=[base+'-setup.exe',base+'.zip',base+'-portable.zip']
 const names=[...downloads,'SHA256SUMS.txt']
 const found=readdirSync(dir).sort()
 if(found.join('\n')!==[...names].sort().join('\n'))throw new Error('Unexpected build files: '+found.join(', '))
 const hashes=new Map(names.map(name=>[name,createHash('sha256').update(readFileSync(join(dir,name))).digest('hex')]))
 const listed=readFileSync(join(dir,'SHA256SUMS.txt'),'utf8').trim().split(/\r?\n/).sort()
 const expected=downloads.map(name=>`${hashes.get(name)}  ${name}`).sort()
 if(listed.join('\n')!==expected.join('\n'))throw new Error('SHA256SUMS.txt does not match the build files')
 return hashes
}

export function releaseProblems(release,{tag,sha,assets}){
 const problems=[]
 if(release.tagName!==tag)problems.push(`tag is ${release.tagName}`)
 if(release.isDraft!==false)problems.push('release is a draft')
 if(release.isPrerelease!==true)problems.push('release is not marked as a prerelease')
 // GitHub reports a branch name here when no target was given. The tag check covers that case.
 if(/^[0-9a-f]{40}$/i.test(release.targetCommitish)&&release.targetCommitish.toLowerCase()!==sha)
  problems.push(`release targets ${release.targetCommitish}`)
 const remote=new Map(release.assets.map(a=>[a.name,a]))
 for(const [name,hash] of assets){
  const asset=remote.get(name)
  if(!asset)problems.push('missing asset '+name)
  else if(asset.state!=='uploaded'||asset.digest!=='sha256:'+hash)
   problems.push(`${name} is ${asset.digest||'without a digest'} (${asset.state}), expected sha256:${hash}`)
 }
 for(const name of remote.keys())if(!assets.has(name))problems.push('unexpected asset '+name)
 return problems
}

export function publishPreview({tag,sha,repo,dir,source,gh}){
 const version=previewVersion(tag)
 if(!/^[0-9a-f]{40}$/.test(sha))throw new Error('Missing verified commit SHA')
 const read=name=>readFileSync(join(source,name),'utf8')
 if(JSON.parse(read('package.json')).version!==version)throw new Error('Tag does not match package version')
 const assets=localAssets(dir,version)
 const notes=releaseNotes({version,tag,repo,sha,zh:read('CHANGELOG.md'),en:read('CHANGELOG.en.md')})
 const checkTag=()=>{
  const current=gh(['api',`repos/${repo}/commits/tags/${tag}`,'--jq','.sha']).trim()
  if(current!==sha)throw new Error(`${tag} now points to ${current}, but CI verified ${sha}`)
 }
 const view=()=>JSON.parse(gh(['release','view',tag,'--repo',repo,'--json',FIELDS]))
 const check=release=>{
  checkTag()
  const problems=releaseProblems(release,{tag,sha,assets})
  if(problems.length)throw new Error(`Release ${tag} does not match this run. Nothing was overwritten.\n- ${problems.join('\n- ')}`)
 }
 checkTag()
 let existing
 try{existing=view()}catch(error){
  // Only a definite "not found" allows creation. Authentication and network errors must stop here.
  if(String(error.stderr??'').trim()!=='release not found')throw error
 }
 if(existing){check(existing);return 'existing'}
 gh(['release','create',tag,'--repo',repo,'--verify-tag','--prerelease','--latest=false',
  '--title',`Writer Rust ${version} Public Preview (Windows x64)`,'--notes-file','-',
  ...[...assets.keys()].map(name=>join(dir,name))],notes)
 check(view())
 return 'created'
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const {GITHUB_REF_NAME:tag,GITHUB_SHA:sha,GITHUB_REPOSITORY:repo}=process.env
 const gh=(args,input='')=>execFileSync('gh',args,{input,encoding:'utf8',stdio:['pipe','pipe','pipe']})
 try{
  const result=publishPreview({tag,sha,repo,dir:resolve(process.argv[2]),source:fileURLToPath(new URL('.',import.meta.url)),gh})
  console.log(result==='created'?`Published ${tag} from ${sha}`:`${tag} is already published from ${sha} with identical files. No changes made.`)
 }catch(error){
  console.error('::error::'+[error.message,error.stderr].filter(Boolean).join('\n').trim().replace(/%/g,'%25').replace(/\r/g,'%0D').replace(/\n/g,'%0A'))
  process.exitCode=1
 }
}
