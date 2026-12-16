import React, {useEffect, useRef, useState} from 'react'
import {useEditorState} from '@tiptap/react'
import DOMPurify from 'dompurify'
import {DEVICES} from './theme-preview.js'
import {responsiveTableState, setResponsiveLayout, setResponsiveSticky, tablePreviewDocument} from './responsive-table.js'
import './ResponsiveTable.css'

const keepSelection = event => event.preventDefault()

function TablePreview({table, t, onClose}) {
 const dialog = useRef(null)
 const [device, setDevice] = useState('mobile')
 const [html] = useState(()=>tablePreviewDocument(table, document, (body, options)=>DOMPurify.sanitize(body, options)))
 const size = DEVICES.find(item=>item.id===device)
 const labels = {desktop:t('桌機','Desktop'), tablet:t('平板','Tablet'), mobile:t('手機','Mobile')}
 const title = t('響應式表格預覽','Responsive table preview')
 useEffect(()=>{
  if (!dialog.current.open) dialog.current.showModal()
 },[])
 return <dialog ref={dialog} className="rt-preview" aria-label={title} onClose={onClose}>
  <div className="rt-preview-controls">
   <div className="rt-buttons" role="group" aria-label={t('預覽裝置','Preview device')}>
    {DEVICES.map(({id,width})=><button key={id} type="button" aria-pressed={id===device} onClick={()=>setDevice(id)}>
     {labels[id]} · {width} px
    </button>)}
   </div>
   <button type="button" onClick={()=>dialog.current.close()}>{t('關閉','Close')}</button>
  </div>
  <div className="rt-preview-stage" tabIndex={0} role="region" aria-label={title}>
   <iframe title={title} sandbox="" srcDoc={html} style={{width:size.width}}/>
  </div>
 </dialog>
}

export function ResponsiveTable({editor, t}) {
 const state = useEditorState({editor, selector:({editor:current})=>responsiveTableState(current),
  equalityFn:(a,b)=>a===b || Boolean(a && b && a.table===b.table)})
 const [preview, setPreview] = useState(null)
 return <>
  {state && <details className="rt-section">
   <summary>{t('響應式表格','Responsive table')}</summary>
   <div className="rt-buttons" role="group" aria-label={t('表格寬度','Table width')}>
    <button type="button" aria-pressed={state.layout==='scroll'} onMouseDown={keepSelection}
     onClick={()=>setResponsiveLayout(editor,'scroll')}>{t('手機橫向捲動','Mobile horizontal scroll')}</button>
    <button type="button" aria-pressed={state.layout==='fit'} onMouseDown={keepSelection}
     onClick={()=>setResponsiveLayout(editor,'fit')}>{t('符合可用寬度','Fit available width')}</button>
   </div>
   <div className="rt-buttons" role="group" aria-label={t('捲動時固定','Keep visible while scrolling')}>
    <button type="button" disabled={!state.canStickColumn} aria-pressed={state.stickyColumn} onMouseDown={keepSelection}
     onClick={()=>setResponsiveSticky(editor,'firstColumn',!state.stickyColumn)}>{t('固定首欄','Sticky first column')}</button>
    <button type="button" aria-pressed={state.stickyHeader} onMouseDown={keepSelection}
     onClick={()=>setResponsiveSticky(editor,'header',!state.stickyHeader)}>{t('固定標題列','Sticky header row')}</button>
   </div>
   <button type="button" onMouseDown={keepSelection} onClick={()=>setPreview(state.table)}>{t('裝置預覽','Device preview')}</button>
  </details>}
  {preview && <TablePreview table={preview} t={t} onClose={()=>setPreview(null)}/>}
 </>
}
