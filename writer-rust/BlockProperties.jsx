import React, {useState} from 'react'
import {useEditorState} from '@tiptap/react'
import {
  applyCustomBlockCss, blockStyleValue, cleanBlockIdentifier, editBlockStyle,
  layoutBlock, updateLayoutBlock,
} from './block-properties.js'
import './BlockProperties.css'

const groups = [
  ['外觀', 'Appearance', [
    ['color', '文字色彩', 'Text color'],
    ['background-color', '背景色彩', 'Background color'],
    ['border', '框線', 'Border', '1px solid #888'],
    ['border-radius', '圓角', 'Corner radius', '6px'],
  ]],
  ['尺寸與間距', 'Size and spacing', [
    ['width', '寬度', 'Width', '100%'],
    ['min-width', '最小寬度', 'Min width'],
    ['max-width', '最大寬度', 'Max width'],
    ['padding', '內距', 'Padding', '8px 12px'],
    ['margin', '外距', 'Margin', '0 auto'],
    ['text-align', '文字對齊', 'Text alignment', '', [
      ['left', '靠左', 'Left'], ['center', '置中', 'Center'],
      ['right', '靠右', 'Right'], ['justify', '左右對齊', 'Justify'],
    ]],
  ]],
]

const displays = [
  ['block', '區塊', 'Block'], ['inline-block', '行內區塊', 'Inline block'],
  ['grid', '網格', 'Grid'], ['inline-grid', '行內網格', 'Inline grid'],
  ['flex', '彈性排版', 'Flex'], ['inline-flex', '行內彈性排版', 'Inline flex'],
]
const gridFields = [['grid-template-columns', '網格欄', 'Grid columns', 'repeat(2, 1fr)']]
const flexFields = [
  ['flex-direction', '排列方向', 'Flex direction', '', [
    ['row', '水平', 'Row'], ['column', '垂直', 'Column'],
    ['row-reverse', '水平反向', 'Row reverse'], ['column-reverse', '垂直反向', 'Column reverse'],
  ]],
  ['flex-wrap', '換行方式', 'Flex wrap', '', [
    ['nowrap', '不換行', 'No wrap'], ['wrap', '換行', 'Wrap'], ['wrap-reverse', '反向換行', 'Wrap reverse'],
  ]],
  ['justify-content', '主軸對齊', 'Justify content', 'space-between'],
  ['align-items', '交錯軸對齊', 'Align items', 'center'],
]

export function BlockProperties({t, editor}) {
  const block = useEditorState({
    editor,
    selector: ({editor: current}) => current?.isEditable ? layoutBlock(current) : null,
    equalityFn: (a, b) => a?.pos === b?.pos && a?.attrs === b?.attrs,
  })
  if (!block) return null
  return <BlockFields key={block.pos} t={t} editor={editor} block={block} />
}

function BlockFields({t, editor, block}) {
  const [error, setError] = useState('')
  const {attrs} = block
  const css = editor.view.dom.ownerDocument.defaultView?.CSS
  const supports = css?.supports?.bind(css)
  const display = blockStyleValue(attrs.style, 'display').replace(/\s*!\s*important$/i, '')
  const grid = display === 'grid' || display === 'inline-grid'
  const flex = display === 'flex' || display === 'inline-flex'

  function save(name, value) {
    if (value === null) {
      setError(t('無法套用此值，請檢查格式或 CSS 屬性。', 'Could not apply this value. Check its format or CSS property.'))
      return false
    }
    const applied = updateLayoutBlock(editor, block, {[name]: value || null})
    setError(applied ? '' : t('選取的區塊已變更。', 'The selected block has changed.'))
    return applied
  }

  function finishInput(event, value, commit) {
    if (event.currentTarget.value === value) return
    if (!commit(event.currentTarget.value)) event.currentTarget.value = value
  }

  function inputKeys(event, value) {
    if (event.nativeEvent.isComposing) return
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    event.preventDefault()
    if (event.key === 'Escape') {
      event.currentTarget.value = value
      setError('')
    }
    event.currentTarget.blur()
  }

  function styleField([name, zh, en, placeholder, options]) {
    const value = blockStyleValue(attrs.style, name)
    const commit = next => save('style', editBlockStyle(attrs.style, name, next, supports))
    return <label key={name}>{t(zh, en)}
      {options ? <select value={value} onChange={event => commit(event.target.value)}>
        <option value="">{t('預設', 'Default')}</option>
        {value && !options.some(([option]) => option === value) && <option value={value}>{value}</option>}
        {options.map(([option, z, e]) => <option key={option} value={option}>{t(z, e)}</option>)}
      </select> : <input key={value} type="text" defaultValue={value} placeholder={placeholder}
        onBlur={event => finishInput(event, value, commit)} onKeyDown={event => inputKeys(event, value)} />}
    </label>
  }

  function identifierField(name, label) {
    const value = attrs[name] ?? ''
    return <label>{label}
      <input key={value} type="text" defaultValue={value}
        onBlur={event => finishInput(event, value, next => save(name, cleanBlockIdentifier(name, next)))}
        onKeyDown={event => inputKeys(event, value)} />
    </label>
  }

  return <section className="olw-block-properties properties-group">
    <h3>{t('區塊屬性', 'Block properties')}</h3>
    {groups.map(([zh, en, fields]) => <fieldset key={en}>
      <legend>{t(zh, en)}</legend>
      <div className="olw-block-fields">{fields.map(styleField)}</div>
    </fieldset>)}
    <fieldset>
      <legend>{t('版面配置', 'Layout')}</legend>
      <div className="olw-block-fields">
        {styleField(['display', '顯示方式', 'Display', '', displays])}
        {(grid || flex) && styleField(['gap', '項目間距', 'Gap', '8px'])}
        {grid && gridFields.map(styleField)}
        {flex && flexFields.map(styleField)}
      </div>
    </fieldset>
    <details>
      <summary>{t('進階', 'Advanced')}</summary>
      <div className="olw-block-fields">
        {identifierField('class', t('CSS 類別', 'CSS classes'))}
        {identifierField('id', t('區塊 ID', 'Block ID'))}
      </div>
      <form onSubmit={event => {
        event.preventDefault()
        const input = event.currentTarget.elements.namedItem('block-css')
        if (!input.value.trim()) return
        if (save('style', applyCustomBlockCss(attrs.style, input.value, supports))) input.value = ''
      }}>
        <label>{t('新增或更新 CSS 宣告', 'Add or update CSS declarations')}
          <textarea name="block-css" rows={3} placeholder="padding: 12px;" />
        </label>
        <button type="submit">{t('套用 CSS', 'Apply CSS')}</button>
      </form>
    </details>
    {error && <small role="status">{error}</small>}
  </section>
}
