// 長文 Enter 的耗時比較，不設時間門檻，也不會被 npm test 執行。
//   node tests/foreign-scan-benchmark.mjs [區塊數=2000] [fidelity 模組路徑=fidelity.js]
// 比較舊版：在 writer-rust 內用 git show <SHA>:./fidelity.js > fidelity-old.js，
// 再把 fidelity-old.js 當第二個參數，用完刪除。
import {performance} from 'node:perf_hooks'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {load,KINDS} from './fixtures/foreign-scan.mjs'

const size=Number(process.argv[2]||2000),file=process.argv[3]||'fidelity.js'
const {open}=await load(pathToFileURL(resolve(file)).href)
const median=list=>+list.sort((a,b)=>a-b)[list.length>>1].toFixed(2)
const rows={}
for(const kind of KINDS){
 const {editor,caret,press}=open(kind,size)
 const hooks=editor.state.plugins.filter(p=>p.spec.filterTransaction&&p.spec.appendTransaction)
 if(hooks.length!==1)throw Error('Expected one protection plugin')
 let guard=0
 for(const name of ['filterTransaction','appendTransaction']){
  const run=hooks[0].spec[name]
  hooks[0].spec[name]=function(...args){const from=performance.now();try{return run.apply(this,args)}finally{guard+=performance.now()-from}}
 }
 const enters=[],guards=[]
 for(let i=0;i<25;i++){
  caret(size>>1,3)
  guard=0
  const from=performance.now(),before=editor.state.doc.childCount
  press('Enter',13)
  const spent=performance.now()-from
  if(editor.state.doc.childCount!==before+1)throw Error('Enter did nothing')
  // 前五次讓 JIT 暖身，不列入。
  if(i>=5){enters.push(spent);guards.push(guard)}
  editor.commands.undo()
 }
 rows[kind]={'Enter 含 jsdom (ms)':median(enters),'其中外框保護 (ms)':median(guards)}
 editor.destroy()
}
console.log(`${file}：${size} 個區塊，20 次中位數`)
console.table(rows)
process.exit(0)
