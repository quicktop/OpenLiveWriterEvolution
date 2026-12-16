import {clipboardDefaults, exportStem} from './preferences.js'
import {compatibleFormat, FORMATS, loadPresets, siteAutoPaste} from './picture-tools.js'

export const workflowKey = 'writer.image-workflows'
export const newWorkflow = Object.freeze({
  name:'', original:false, format:'png', width:null, quality:90,
  presetId:'', linkOriginal:false, exportDirectory:'', exportName:'{title}-{date}-{hash}',
})

function normalizeWorkflow(value) {
  if (!value || typeof value.id !== 'string' || !value.id || typeof value.name !== 'string' || !value.name.trim()) return null
  const {id, name, original, format, width, quality, presetId, linkOriginal, exportDirectory, exportName} = value
  return {
    ...newWorkflow, id:id.slice(0,80), name:name.trim().slice(0,80),
    original:original === true, format:FORMATS.includes(format) ? format : 'png',
    width:Number.isInteger(width) && width >= 1 && width <= 8192 ? width : null,
    quality:Number.isInteger(quality) && quality >= 1 && quality <= 100 ? quality : 90,
    presetId:typeof presetId === 'string' ? presetId.slice(0,80) : '',
    linkOriginal:linkOriginal === true,
    exportDirectory:typeof exportDirectory === 'string' ? exportDirectory.trim().slice(0,1024) : '',
    exportName:typeof exportName === 'string' && exportName.trim() ? exportName.trim().slice(0,80) : newWorkflow.exportName,
  }
}

function normalizeConfig(value) {
  const workflows = (Array.isArray(value?.workflows) ? value.workflows : []).slice(0,50).map(normalizeWorkflow).filter(Boolean)
  const ids = new Set(workflows.map(workflow=>workflow.id))
  const sites = Object.fromEntries(Object.entries(value?.sites ?? {}).filter(([,id])=>id === '' || ids.has(id)))
  return {workflows, active:ids.has(value?.active) ? value.active : '', sites}
}

export function loadWorkflows(storage=globalThis.localStorage) {
  try { return normalizeConfig(JSON.parse(storage.getItem(workflowKey))) }
  catch { return normalizeConfig(null) }
}

export function saveWorkflows(value, storage=globalThis.localStorage) {
  const config = normalizeConfig(value)
  storage.setItem(workflowKey, JSON.stringify(config))
  return config
}

export async function workflowOptions(accountId, options, storage=globalThis.localStorage) {
  const {workflows, active, sites} = loadWorkflows(storage)
  const id = Object.hasOwn(sites, accountId) ? sites[accountId] : active
  const workflow = workflows.find(item=>item.id === id)
  if (!workflow) return options
  const {name, id:workflowId, presetId, ...fields} = workflow
  return {
    ...options, ...fields, workflowId, targetKB:0, stripExif:false,
    presetId:!fields.original && loadPresets(storage).some(preset=>preset.id === presetId) ? presetId : '',
  }
}

export function workflowExample(workflow, accountId, storage=globalThis.localStorage, date=new Date()) {
  const format = compatibleFormat(workflow.format, siteAutoPaste(storage, accountId))
  const extension = workflow.original || format === 'auto' ? 'png' : format === 'jpeg' ? 'jpg' : format
  const source = 'attachments/0123456789abcdef.' + extension
  const stem = exportStem(workflow.exportName || clipboardDefaults.exportName, source, 'Example', date)
  return stem.replaceAll('{seq}','001') + '.' + extension
}
