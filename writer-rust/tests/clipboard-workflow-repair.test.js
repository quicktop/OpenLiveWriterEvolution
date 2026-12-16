import assert from 'node:assert/strict'
import test from 'node:test'
import {editImages, repairImageSource, scanImages} from '../image-manager.js'
import {loadWorkflows, saveWorkflows, workflowExample, workflowOptions} from '../image-workflow.js'
import {PRESET_KEY} from '../picture-tools.js'
import {createVerifiedAssociations, localImagePreview, referenceCounts} from '../staging-recovery.js'

function storage() {
  const data = new Map()
  return {getItem:key=>data.get(key), setItem:(key,value)=>data.set(key,value)}
}

const local = 'attachments/'+'a'.repeat(64)+'.png'
const remote = 'https://example.invalid/image.png?a=1&b=2'
const remote2 = 'https://example.invalid/alternate.png'

test('site workflows override the default, and a site can opt out', async()=>{
  const memory = storage()
  const options = {format:'png', width:900, stripExif:true, targetKB:80}
  memory.setItem(PRESET_KEY, JSON.stringify([{id:'mark',name:'Watermark',mark:'Copyright'}]))
  saveWorkflows({
    active:'web', sites:{site:'keep',disabled:'',deleted:'missing'},
    workflows:[
      {id:'web',name:' Publish ',width:1200,format:'webp',quality:84,presetId:'mark',
        exportDirectory:'C:/Copies',exportName:'{title}-{date}',linkOriginal:true},
      {id:'keep',name:'Original',original:true,presetId:'mark'},
    ],
  },memory)
  assert.equal(loadWorkflows(memory).workflows[0].name,'Publish')
  assert.equal(loadWorkflows(memory).sites.deleted,undefined)
  assert.strictEqual(await workflowOptions('disabled',options,memory),options)
  const web = await workflowOptions('other',options,memory)
  assert.deepEqual(web,{...options,workflowId:'web',original:false,width:1200,format:'webp',quality:84,
    targetKB:0,stripExif:false,presetId:'mark',exportDirectory:'C:/Copies',exportName:'{title}-{date}',linkOriginal:true})
  const original = await workflowOptions('site',options,memory)
  assert.equal(original.original,true)
  assert.equal(original.presetId,'')
  assert.equal(workflowExample(web,'site',memory,new Date(2026,11,15)), 'Example-20261215.webp')
})

test('repairs require exact draft-scoped verification and spare responsive markup',()=>{
  const proofs = createVerifiedAssociations()
  const html = '<p><img alt="x" src="https://example.invalid/image.png?a=1&amp;b=2"></p>'
  const rows = scanImages(html)
  const inventory = {files:{[local]:{bytes:1}}, missing:[]}
  proofs.record('draft',{source:local,url:remote,status:'cached'})
  assert.equal(repairImageSource(rows[0],inventory,proofs.forDraft('draft')),null)
  proofs.record('draft',{source:local,url:remote,status:'verified'})
  assert.equal(repairImageSource(rows[0],inventory,proofs.forDraft('other')),null)
  const src = repairImageSource(rows[0],inventory,proofs.forDraft('draft'))
  assert.equal(src,local)
  assert.equal(editImages(html,rows,new Map([[rows[0].id,{src}]])), '<p><img alt="x" src="'+local+'"></p>')
  assert.equal(repairImageSource({...rows[0],canReplace:false},inventory,proofs.forDraft('draft')),null)

  const missing = {files:{},missing:[local]}
  const [localRow] = scanImages('<img src="'+local+'">')
  assert.equal(repairImageSource(localRow,missing,proofs.forDraft('draft')),remote)
  proofs.record('draft',{source:local,url:remote2,status:'recovered'})
  assert.equal(repairImageSource(localRow,missing,proofs.forDraft('draft')),null)
  proofs.record('draft',{source:local,url:remote,status:'unverified'})
  assert.equal(repairImageSource(localRow,missing,proofs.forDraft('draft')),remote2)
})

test('exact duplicates are counted and remote URLs never become image preview sources',()=>{
  assert.deepEqual([...referenceCounts([local,remote,local,''])],[[local,2],[remote,1]])
  assert.equal(localImagePreview(local),local)
  assert.equal(localImagePreview(remote),'')
})
