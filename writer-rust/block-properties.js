import {closeHistory} from '@tiptap/pm/history'

export function layoutBlock(editor) {
  const selection = editor?.state?.selection
  if (!selection || editor.isDestroyed) return null

  if (selection.node?.type.name === 'olwDiv') {
    return {pos: selection.from, attrs: selection.node.attrs}
  }

  const {$from, to} = selection
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth)
    if (node.type.name === 'olwDiv' && to <= $from.end(depth)) {
      return {pos: $from.before(depth), attrs: node.attrs}
    }
  }
  return null
}

export const hasLayoutBlock = editor => layoutBlock(editor) !== null

// Keep original declaration text, including whitespace and comments. Semicolons
// inside strings, comments and CSS functions are part of the declaration.
function declarations(style) {
  const chunks = []
  let start = 0
  let quote = ''
  let depth = 0
  for (let i = 0; i < style.length; i++) {
    const char = style[i]
    if (char === '\\') {
      i++
    } else if (quote) {
      if (char === quote) quote = ''
    } else if (char === '/' && style[i + 1] === '*') {
      const end = style.indexOf('*/', i + 2)
      i = end < 0 ? style.length : end + 1
    } else if (char === '"' || char === "'") {
      quote = char
    } else if ('([{'.includes(char)) {
      depth++
    } else if (')]}'.includes(char)) {
      depth = Math.max(0, depth - 1)
    } else if (char === ';' && depth === 0) {
      chunks.push(style.slice(start, i + 1))
      start = i + 1
    }
  }
  if (start < style.length) chunks.push(style.slice(start))
  return chunks.map(raw => {
    const match = /^((?:\s|\/\*[\s\S]*?\*\/)*)((?:--)?[\w-]+)\s*:([\s\S]*)/.exec(raw)
    return {
      raw,
      prefix: match?.[1] ?? '',
      name: match?.[2].toLowerCase(),
      value: match?.[3].replace(/;$/, '').trim() ?? '',
    }
  })
}

export function blockStyleValue(style, name) {
  const matches = declarations(style ?? '').filter(entry => entry.name === name)
  return matches.findLast(entry => /!\s*important$/i.test(entry.value))?.value
    ?? matches.at(-1)?.value ?? ''
}

const editableProperty = /^(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left))?(?:-(?:color|style|width))?|border-radius|box-shadow|box-sizing|opacity|(?:min-|max-)?(?:width|height)|(?:padding|margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|text-align|vertical-align|display|(?:row-|column-)?gap|grid-template-(?:columns|rows)|grid-auto-(?:flow|columns|rows)|flex(?:-(?:direction|wrap|flow|grow|shrink|basis))?|(?:align|justify)-(?:items|content|self)|place-(?:items|content|self)|font(?:-(?:size|weight|style|family))?|line-height|letter-spacing|white-space|overflow-wrap)$/
const forbiddenValue = /[\\<>{};\x00-\x1f\x7f]|\/\*|(?:url|src|image(?:-set)?|cross-fade|paint|expression|var|attr|env)\s*\(/i
const displayValues = /^(?:block|inline|inline-block|grid|inline-grid|flex|inline-flex)(?:\s*!\s*important)?$/i

function safeDeclaration(name, value, supports) {
  if (!editableProperty.test(name) || !value || forbiddenValue.test(value)) return false
  if (name === 'display' && !displayValues.test(value)) return false
  return typeof supports !== 'function' || supports(name, value.replace(/\s*!\s*important$/i, ''))
}

export function parseCustomBlockCss(input, supports) {
  const changes = new Map()
  for (const entry of declarations(input)) {
    if (!entry.raw.replace(/;$/, '').trim()) continue
    if (entry.prefix.trim() || !safeDeclaration(entry.name ?? '', entry.value, supports)) return null
    changes.set(entry.name, entry.value)
  }
  return changes
}

function mergeDeclarations(style, changes) {
  if (!changes.size) return style
  const parts = declarations(style)
  // Append edits so they take precedence over earlier shorthands and longhands.
  let result = parts.map(entry => changes.has(entry.name) ? entry.prefix : entry.raw).join('')
  for (const [name, value] of changes) {
    if (!value) continue
    if (result.trim() && !result.trimEnd().endsWith(';')) result += ';'
    if (result && !/\s$/.test(result)) result += ' '
    result += name + ': ' + value + ';'
  }
  return result.trim() ? result : ''
}

export function editBlockStyle(style, name, value, supports) {
  const trimmed = value.trim()
  if (!editableProperty.test(name) || (trimmed && !safeDeclaration(name, trimmed, supports))) return null
  return mergeDeclarations(style ?? '', new Map([[name, trimmed]]))
}

export function applyCustomBlockCss(style, input, supports) {
  const changes = parseCustomBlockCss(input, supports)
  return changes ? mergeDeclarations(style ?? '', changes) : null
}

export function cleanBlockIdentifier(name, value) {
  const trimmed = value.trim()
  if (!trimmed) return ''
  const tokens = name === 'class' ? trimmed.split(/\s+/u) : [trimmed]
  return tokens.every(token => /^[-_\p{L}\p{N}][-_\p{L}\p{N}\p{M}]*$/u.test(token))
    ? tokens.join(' ') : null
}

export function updateLayoutBlock(editor, expected, patch) {
  if (!editor?.isEditable || editor.isDestroyed || editor.view.composing) return false
  const current = layoutBlock(editor)
  if (!current || current.pos !== expected.pos || current.attrs !== expected.attrs) return false

  const tr = editor.state.tr
  for (const [name, value] of Object.entries(patch)) {
    if (value !== current.attrs[name]) tr.setNodeAttribute(current.pos, name, value)
  }
  if (tr.docChanged) editor.view.dispatch(closeHistory(tr))
  return true
}
