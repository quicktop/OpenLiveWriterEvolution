import {parseFragment, serialize} from 'parse5'

export const TEMPLATE_FILE_LIMIT = 1024 * 1024
const MAX_TEMPLATES = 50
const MAX_HTML = 16000
const STORAGE_KEY = 'writer.articleTemplates'
const PLACEHOLDER = /{{\s*([a-zA-Z][a-zA-Z0-9_]{0,39})\s*}}/g
const ELEMENTS = new Set('article section div span p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote pre code strong b em i u s mark sub sup kbd br hr table caption thead tbody tfoot tr th td'.split(' '))

const STARTERS = [
 ['軟體評測', 'Software review', 'software', [
  ['功能與系統需求', 'Features and requirements'], ['實測與優缺點', 'Testing, pros and cons'], ['結論', 'Verdict'],
 ]],
 ['教學', 'Tutorial', 'topic', [
  ['準備工作', 'Prerequisites'], ['操作步驟', 'Steps'], ['驗證結果', 'Verify the result'],
 ]],
 ['服務介紹', 'Service overview', 'service', [
  ['適用對象', 'Who it is for'], ['功能與方案', 'Features and plans'], ['使用心得', 'Experience'],
 ]],
 ['下載資訊', 'Download', 'software', [
  ['版本與平台', 'Version and platform'], ['下載資訊', 'Download details'], ['安裝方式', 'Installation'],
 ]],
 ['AI 工具評測', 'AI tool review', 'tool', [
  ['使用情境', 'Use cases'], ['提示詞與輸出', 'Prompts and outputs'], ['限制與隱私', 'Limitations and privacy'],
 ]],
 ['開箱', 'Unboxing', 'product', [
  ['包裝與配件', 'Packaging and contents'], ['外觀與規格', 'Design and specifications'], ['初步體驗', 'First impressions'],
 ]],
]

export function starterTemplates(t) {
 return STARTERS.map(([zh, en, subject, sections]) => ({
  name: t(zh, en),
  html: `<h2>{{${subject}}}</h2>\n<p>{{summary}}</p>\n` +
   sections.map(([headingZh, headingEn]) => `<h3>${t(headingZh, headingEn)}</h3>\n<p></p>`).join('\n'),
 }))
}

function readTemplate(template) {
 if (typeof template?.name !== 'string' || !template.name.trim() || template.name.length > 100 ||
     typeof template.html !== 'string' || !template.html.trim() || template.html.length > MAX_HTML) {
  throw new Error('invalid template')
 }
 const fragment = parseFragment(template.html)
 const variables = new Set()
 function inspect(node) {
  if (node.nodeName === '#text') {
   for (const [, name] of node.value.matchAll(PLACEHOLDER)) variables.add(name)
   if (/[{}]{2}/.test(node.value.replace(PLACEHOLDER, ''))) throw new Error('invalid variable')
   return
  }
  if (!ELEMENTS.has(node.tagName) || node.attrs.length || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
   throw new Error('unsupported markup')
  }
  node.childNodes.forEach(inspect)
 }
 if (!fragment.childNodes.length) throw new Error('empty template')
 fragment.childNodes.forEach(inspect)
 if (variables.size > 32) throw new Error('too many variables')
 return {fragment, variables: [...variables]}
}

export function templateVariables(template) {
 return readTemplate(template).variables
}

export function renderTemplate(template, values) {
 const {fragment} = readTemplate(template)
 function replace(node) {
  if (node.nodeName === '#text') {
   node.value = node.value.replace(PLACEHOLDER, (_, name) => {
    const value = Object.hasOwn(values, name) ? values[name] : ''
    return typeof value === 'string' ? value.slice(0, 2000) : ''
   })
  } else {
   node.childNodes.forEach(replace)
  }
 }
 replace(fragment)
 return serialize(fragment)
}

export function exportTemplates(templates) {
 if (!Array.isArray(templates) || templates.length > MAX_TEMPLATES) throw new Error('invalid library')
 const entries = templates.map(template => {
  readTemplate(template)
  return {name: template.name.trim(), html: template.html}
 })
 const json = JSON.stringify({version: 1, templates: entries}, null, 2)
 if (new TextEncoder().encode(json).length > TEMPLATE_FILE_LIMIT) throw new Error('library too large')
 return json
}

export function importTemplates(json) {
 if (typeof json !== 'string' || json.length > TEMPLATE_FILE_LIMIT ||
     new TextEncoder().encode(json).length > TEMPLATE_FILE_LIMIT) throw new Error('library too large')
 const data = JSON.parse(json)
 if (data?.version !== 1) throw new Error('unsupported library version')
 return JSON.parse(exportTemplates(data.templates)).templates
}

export function loadTemplates(storage) {
 const json = storage.getItem(STORAGE_KEY)
 return json === null ? [] : importTemplates(json)
}

export function saveTemplates(storage, templates) {
 const json = exportTemplates(templates)
 storage.setItem(STORAGE_KEY, json)
 return JSON.parse(json).templates
}
