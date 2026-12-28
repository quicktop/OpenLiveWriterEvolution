// 長文的外框保護：結果不受其他區塊數量影響，工作量隨區塊數線性成長。
// 計算次數而不計時，所以不受機器快慢影響。
import test from 'node:test'
import assert from 'node:assert/strict'
import {Node as PMNode} from '@tiptap/pm/model'
import {load,KINDS} from './fixtures/foreign-scan.mjs'

const {open}=await load()
const KEYS={
 'Enter in the middle':p=>{p.caret(6,3);p.press('Enter',13)},
 'Enter at the start':p=>{p.caret(6,0);p.press('Enter',13)},
 'Enter at the end':p=>{p.caret(6,8);p.press('Enter',13)},
 'Backspace at the start':p=>{p.caret(6,0);p.press('Backspace',8)},
 'Delete at the end':p=>{p.caret(6,8);p.press('Delete',46)},
 'list':p=>{p.caret(6,3);p.editor.commands.toggleBulletList()}
}

for(const kind of KINDS)for(const [name,act] of Object.entries(KEYS))
 test(`${kind}, ${name}: a long article gives the same blocks as a short one, and undo and redo work`,t=>{
  const run=size=>{
   const page=open(kind,size)
   t.after(()=>page.editor.destroy())
   let refused=0
   page.editor.on('olwProtected',()=>refused++)
   const source=page.blocks()
   act(page)
   const result=page.blocks()
   assert.deepEqual(result.slice(0,5),source.slice(0,5))
   assert.deepEqual(result.slice(-(size-9)),source.slice(9))
   const owners=result.map(b=>b[1]).filter(k=>k?.startsWith('foreign:'))
   assert.deepEqual(owners,source.map(b=>b[1]).filter(k=>k.startsWith('foreign:')))
   if(refused)assert.deepEqual(result,source)
   else{
    assert.notDeepEqual(result,source)
    page.editor.commands.undo();assert.deepEqual(page.blocks(),source)
    page.editor.commands.redo();assert.deepEqual(page.blocks(),result)
   }
   return {refused,near:result.slice(0,result.length-(size-9))}
  }
  assert.deepEqual(run(300),run(12))
 })

// 量外框保護本身：讀取節點大小與陣列掃描（some／filter／includes）看過的元素數。
function work(kind,size){
 const {editor,caret,press}=open(kind,size)
 const {spec}=editor.state.plugins.find(p=>p.spec.filterTransaction&&p.spec.appendTransaction)
 let on=false,total=0
 const restore=[]
 const nodeSize=Object.getOwnPropertyDescriptor(PMNode.prototype,'nodeSize')
 Object.defineProperty(PMNode.prototype,'nodeSize',{...nodeSize,get(){if(on)total++;return nodeSize.get.call(this)}})
 restore.push(()=>Object.defineProperty(PMNode.prototype,'nodeSize',nodeSize))
 for(const name of ['some','filter','includes']){
  const own=Array.prototype[name]
  Array.prototype[name]=function(...args){if(on)total+=1+(name==='filter'?this.length:0);return own.apply(this,args)}
  restore.push(()=>{Array.prototype[name]=own})
 }
 for(const name of ['filterTransaction','appendTransaction']){
  const run=spec[name]
  spec[name]=function(...args){on=true;try{return run.apply(this,args)}finally{on=false}}
  restore.push(()=>{spec[name]=run})
 }
 try{
  caret(size>>1,3)
  press('Enter',13)
  assert.equal(editor.state.doc.childCount,size+1)
  return total
 }finally{
  for(const undo of restore)undo()
  editor.destroy()
 }
}
for(const kind of KINDS)test(`${kind}: the work for one Enter grows with the article, not with its square`,()=>{
 const small=work(kind,200),large=work(kind,800)
 // 四倍長度：線性約 4 倍，平方約 16 倍。
 assert.ok(large<=small*6+100,`${small} -> ${large}`)
})
