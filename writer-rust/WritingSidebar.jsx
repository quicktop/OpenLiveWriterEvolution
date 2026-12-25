import {DialogClose} from './DialogClose.jsx'
import {ResizeHandle} from './Workspace.jsx'
import React, {useEffect, useId, useMemo, useRef, useState} from 'react'
import {defaultShortcuts, loadShortcuts, saveShortcuts, shortcutActions, shortcutChord, writingStats} from './writing.js'
import {ListChecks,Globe,Send} from 'lucide-react'
import './WritingSidebar.css'

const actionIcons = {preflight:ListChecks,site:Globe,publish:Send}

export {matchShortcut} from './writing.js'

export function WritingSidebar({t, draft, actions = {}}) {
 const stats = useMemo(() => writingStats(draft?.html), [draft?.html])
 const heading = useId()
 const outline = useId()
 const locale = t('zh-TW', 'en')
 const format = new Intl.NumberFormat(locale)
 return <aside className="writing-sidebar" aria-labelledby={heading}><ResizeHandle side="right" t={t}/>
  <h2 id={heading}>{t('寫作', 'Writing')}</h2>
  <dl>
   <dt>{t('詞數', 'Words')}</dt><dd>{format.format(stats.wordCount)}</dd>
   <dt>{t('字元數（不含空白）', 'Characters (excluding spaces)')}</dt><dd>{format.format(stats.characterCount)}</dd>
   <dt>{t('預估閱讀時間', 'Estimated reading time')}</dt>
   <dd>{t(`${format.format(stats.readingMinutes)} 分鐘`, `${format.format(stats.readingMinutes)} min`)}</dd>
  </dl>
  <nav aria-labelledby={outline}>
   <h3 id={outline}>{t('文章大綱', 'Outline')}</h3>
   {stats.outline.length ? <ol>
    {stats.outline.map(({index, level, text}) => <li key={index}>
     <button type="button" style={{paddingInlineStart: `${(level - 1) * 0.6}rem`}}
      onClick={() => actions.jump(index)} disabled={!actions.jump}>
      <span className="writing-level">H{level}</span>
      <span>{text || t('空白標題', 'Empty heading')}</span>
     </button>
    </li>)}
   </ol> : <p>{t('尚無標題', 'No headings yet')}</p>}
  </nav>
  <div className="writing-actions">
   {shortcutActions.filter(([action]) => Object.hasOwn(actionIcons,action)).map(([action, zh, en]) => {
    const Icon = actionIcons[action]
    return <button type="button" key={action} className="sidebar-command" disabled={!actions[action]} onClick={() => actions[action]()}>
     <Icon aria-hidden="true"/>{t(zh, en)}
    </button>
   })}
  </div>
 </aside>
}

export function Shortcuts({t, close}) {
 const dialog = useRef(null)
 const title = useId()
 const [bindings, setBindings] = useState(loadShortcuts)
 const [capturing, setCapturing] = useState('')
 const [status, setStatus] = useState('')
 useEffect(() => {
  const element = dialog.current
  element.showModal()
  return () => element.close()
 }, [])

 function capture(event, action) {
  if (capturing !== action || event.key === 'Tab') return
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'Escape') {
   setCapturing('')
   setStatus('')
   return
  }
  if (event.repeat || ['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) return
  const chord = shortcutChord(event)
  if (!chord) {
   setStatus(t('請使用可用的 Ctrl 或 Meta 組合鍵。', 'Use an available Ctrl or Meta combination.'))
   return
  }
  const conflict = shortcutActions.find(([other]) => other !== action && bindings[other] === chord)
  if (conflict) {
   setStatus(t(`此快速鍵已指派給「${conflict[1]}」。`, `This shortcut is assigned to “${conflict[2]}”.`))
   return
  }
  setBindings({...bindings, [action]: chord})
  setCapturing('')
  setStatus('')
 }

 function save() {
  if (saveShortcuts(bindings)) close()
  else setStatus(t('無法儲存快速鍵設定。', 'Could not save shortcut settings.'))
 }

 return <dialog className="writing-shortcuts" ref={dialog} aria-labelledby={title}
  onCancel={event => {event.preventDefault(); close()}}><DialogClose close={close}/>
  <h2 id={title}>{t('鍵盤快速鍵', 'Keyboard shortcuts')}</h2>
  <p>{t('選取要變更的快速鍵，然後按 Ctrl 或 Meta 加英文字母或數字。可搭配 Shift 或 Alt。',
   'Select a shortcut, then press Ctrl or Meta and a letter or digit. You can add Shift or Alt.')}</p>
  <ul>
   {shortcutActions.map(([action, zh, en]) => {
    const name = t(zh, en)
    const chord = bindings[action]?.replace('Mod', 'Ctrl/Meta')
    return <li key={action}>
     <span>{name}</span>
     <button type="button" onClick={() => {setCapturing(action); setStatus('')}}
      aria-label={t(`變更快速鍵：${name}`, `Change shortcut for ${name}`)}
      onBlur={() => setCapturing('')} onKeyDown={event => capture(event, action)}>
      {capturing === action ? t('按下快速鍵…', 'Press shortcut…') : chord || t('未設定', 'Unassigned')}
     </button>
     <button type="button" disabled={!chord}
      aria-label={t(`清除快速鍵：${name}`, `Clear shortcut for ${name}`)}
      onClick={() => {setBindings({...bindings, [action]: ''}); setStatus('')}}>
      {t('清除', 'Clear')}
     </button>
    </li>
   })}
  </ul>
  <p role="status">{status}</p>
  <div className="writing-actions">
   <button type="button" onClick={() => {setBindings(defaultShortcuts()); setStatus('')}}>
    {t('恢復預設', 'Restore defaults')}
   </button>
   <button type="button" onClick={close}>{t('取消', 'Cancel')}</button>
   <button type="button" className="primary" onClick={save}>{t('儲存', 'Save')}</button>
  </div>
 </dialog>
}
