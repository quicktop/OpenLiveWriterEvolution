import React from 'react'
import {invoke} from '@tauri-apps/api/core'
import './PictureEffects.css'

const controls = [
  ['blur', '模糊', 'Blur', 0, 24],
  ['sharpen', '銳化', 'Sharpen', 0, 100],
  ['saturation', '飽和度', 'Saturation', -100, 100],
  ['border', '邊框寬度', 'Border width', 0, 64],
  ['radius', '圓角半徑', 'Corner radius', 0, 128],
  ['shadow', '陰影大小', 'Shadow size', 0, 32],
]

/** Preview the composed request with the same geometry and effects as export. */
export function previewPictureEffects(request) {
  return invoke('process_picture', {request})
}

export function PictureEffects({t, value, onChange}) {
  const effects = value ?? {}
  const update = (key, next) => onChange({...effects, [key]: next})

  return <fieldset className="picture-effects">
    <legend>{t('圖片效果', 'Picture effects')}</legend>
    {controls.map(([key, zh, en, min, max]) => {
      const amount = effects[key] ?? 0
      return <label key={key}>
        <span>{t(zh, en)}</span>
        <input type="range" min={min} max={max} value={amount}
          onChange={event => update(key, event.currentTarget.valueAsNumber)} />
        <output>{amount}</output>
      </label>
    })}
    <label>
      <span>{t('邊框顏色', 'Border color')}</span>
      <input type="color" value={effects.color ?? '#000000'}
        onChange={event => update('color', event.currentTarget.value)} />
    </label>
    <button type="button" onClick={() => onChange({})}>{t('重設效果', 'Reset effects')}</button>
  </fieldset>
}
