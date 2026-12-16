const title = ['title', ['標題', 'Title']]
const body = ['body', ['內文', 'Body'], 'multiline']
const left = ['left', ['左欄', 'Left column'], 'multiline']
const right = ['right', ['右欄', 'Right column'], 'multiline']

export const blockTemplates = [
  { id: 'tip', label: ['提示', 'Tip'], fields: [title, body], defaults: [['提示', 'Tip'], ['在此輸入小提示。', 'Add a helpful tip here.']] },
  { id: 'warning', label: ['警告', 'Warning'], fields: [title, body], defaults: [['警告', 'Warning'], ['在此輸入注意事項。', 'Add a warning here.']] },
  { id: 'pros-cons', label: ['優缺點', 'Pros and cons'], fields: [title, ['left', ['優點', 'Pros'], 'multiline'], ['right', ['缺點', 'Cons'], 'multiline']], defaults: [['優缺點', 'Pros and cons'], ['在此列出優點。', 'Describe the pros here.'], ['在此列出缺點。', 'Describe the cons here.']] },
  { id: 'two-columns', label: ['雙欄', 'Two columns'], fields: [left, right], defaults: [['左欄內容', 'Left column content'], ['右欄內容', 'Right column content']] },
  { id: 'download', label: ['下載', 'Download'], fields: [title, body, ['linkText', ['連結文字', 'Link text']], ['url', ['下載網址', 'Download URL'], 'url']], defaults: [['下載', 'Download'], ['在此說明檔案內容。', 'Describe the file here.'], ['下載檔案', 'Download file'], ['', '']] },
  { id: 'summary', label: ['摘要', 'Summary'], fields: [title, body], defaults: [['摘要', 'Summary'], ['在此輸入文章重點。', 'Summarize the main points here.']] },
]

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => entities[char])
const paragraph = value => `<p style="margin:0 0 0.5em;overflow-wrap:anywhere">${escape(value).replace(/\r\n?|\n/g, '<br>')}</p>`
const heading = value => value ? `<p style="margin:0 0 0.5em;overflow-wrap:anywhere"><strong>${escape(value)}</strong></p>` : ''

function downloadUrl(value) {
  const input = String(value ?? '').trim()
  if (!/^https?:\/\/[^/\\]/i.test(input) || /[\u0000-\u001f\u007f]/.test(input)) return null
  try {
    const url = new URL(input)
    return url.username || url.password ? null : url.href
  } catch {
    return null
  }
}

export function blockTemplateHtml(id, values, { preview = false, headings = [] } = {}) {
  const { title, body, left, right, linkText, url } = values
  const box = (background, border, content) =>
    `<div style="margin:1em 0;padding:0.85em;border-left:4px solid ${border};border-radius:6px;background-color:${background};color:#203c3b">${content}</div>`

  switch (id) {
    case 'tip':
      return box('#edf8f1', '#338453', heading(title) + paragraph(body))
    case 'warning':
      return box('#fff4dc', '#ab650e', heading(title) + paragraph(body))
    case 'summary':
      return box('#edf4ff', '#527bb5', heading(title) + paragraph(body))
    case 'download': {
      const href = downloadUrl(url)
      if (!preview && (!href || !String(linkText ?? '').trim())) return null
      const link = preview
        ? `<span>${escape(linkText)}</span>`
        : `<a href="${escape(href)}">${escape(linkText)}</a>`
      return box('#edf7fb', '#32728d', heading(title) + paragraph(body) + `<p style="margin:0;overflow-wrap:anywhere">${link}</p>`)
    }
    case 'pros-cons':
    case 'two-columns': {
      const column = (label, value, background) =>
        `<div style="min-width:0;padding:0.75em;border-radius:6px;background-color:${background};color:#203c3b">${heading(label)}${paragraph(value)}</div>`
      const prosCons = id === 'pros-cons'
      return `<div style="margin:1em 0">${prosCons ? heading(title) : ''}<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,12em),1fr));gap:0.75em">${column(headings[0], left, prosCons ? '#edf8f1' : '#f1f5f9')}${column(headings[1], right, prosCons ? '#fff4dc' : '#f1f5f9')}</div></div>`
    }
    default:
      return null
  }
}
