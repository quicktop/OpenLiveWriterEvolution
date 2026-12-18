import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('../',import.meta.url)))
const cargo=JSON.parse(execFileSync('cargo',['metadata','--format-version','1','--locked','--offline','--filter-platform','x86_64-pc-windows-msvc'],{maxBuffer:64*1024*1024}))
const npm=JSON.parse(readFileSync('package-lock.json','utf8')).packages
const rows=cargo.packages.filter(p=>p.source).map(p=>['cargo',p.name,p.version,p.license])
const crates=rows.length
for(const [path,p] of Object.entries(npm)) if(path) rows.push(['npm',p.name||path.split('node_modules/').at(-1),p.version,p.license])
const missing=rows.filter(r=>!r[3]?.trim())
mkdirSync('out',{recursive:true})
writeFileSync('out/license-inventory.json',JSON.stringify(rows.sort().map(([ecosystem,name,version,license])=>({ecosystem,name,version,license})),null,2)+'\n')
console.log({crates,npmEntries:rows.length-crates,missing})
if(missing.length) throw Error('Review missing license declarations before signing')
