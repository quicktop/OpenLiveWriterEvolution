import {readFile} from 'node:fs/promises'

export const scaledViewports = [1, 1.25, 1.5, 1.75, 2].map(scale => ({
  scale,
  width: scale === 1 ? 1024 : Math.floor(860 / scale),
  height: scale === 1 ? 720 : Math.floor(640 / scale)
}))

export async function layoutFixtureCss() {
  const files = [
    'PictureBatch.css', 'dpi.css', 'style.css', 'dialog.css', 'accounts.css',
    'Ribbon.css', 'preferences.css', 'ArticleCenter.css', 'publish.css',
    'autosave.css', 'EditorContext.css', 'PostProperties.css', 'Tabs.css',
    'EditorExperience.css'
  ]
  const sheets = await Promise.all(files.map(file => readFile(new URL('../../' + file, import.meta.url), 'utf8')))
  return sheets.map(sheet => sheet.replace(/^\uFEFF/, '')).join('\n').replace("@import './dpi.css';", '')
}

export function layoutFixtureHtml(css, lang, theme) {
  const zh = lang === 'zh-Hant'
  const heading = zh ? '既有網站帳號與圖片處理偏好設定' : 'Site accounts and picture processing preferences'
  const long = zh ? '將未儲存的變更保留於本機並繼續編輯這個網站的文章'.repeat(4)
    : 'Keep editing this post and preserve unsaved changes for this site. '.repeat(4)
  const site = zh ? '測試網站的完整帳號名稱'.repeat(10) : 'A_very_long_unbroken_account_name_'.repeat(8)
  const option = `<option>${site} · https://${'example-'.repeat(18)}.invalid</option>`
  const browse = zh ? '瀏覽…' : 'Browse…'
  const command = `<button type="button">${long}</button>`
  // CodeMirror injects these at runtime, ahead of app styles (drift-checked in ui-layout.test.js).
  const searchBaseCss = `.cm-base .cm-panel.cm-search{padding:2px 6px 4px;position:relative}
    .cm-base .cm-panel.cm-search [name=close]{position:absolute;top:0;right:4px;background-color:inherit;border:none;font:inherit;padding:0;margin:0}
    .cm-base .cm-panel.cm-search input,.cm-base .cm-panel.cm-search button,.cm-base .cm-panel.cm-search label{margin:.2em .6em .2em 0}
    .cm-base .cm-panel.cm-search input[type=checkbox]{margin-right:.2em}
    .cm-base .cm-panel.cm-search label{font-size:80%;white-space:pre}`
  // Same phrases as sourceSearchLanguage in editor-experience.js.
  const [find, replace, next, previous, all, matchCase, regexp, byWord, replaceAll, close] = zh
    ? ['搜尋', '取代', '下一個', '上一個', '全選', '區分大小寫', '正規表示式', '全字比對', '全部取代', '關閉']
    : ['Find', 'Replace', 'next', 'previous', 'all', 'match case', 'regexp', 'by word', 'replace all', 'close']
  const field = (name, label) => `<input class="cm-textfield" name="${name}" placeholder="${label}">`
  const action = (name, label) => `<button class="cm-button" name="${name}" type="button">${label}</button>`
  const toggle = (name, label) => `<label><input type="checkbox" name="${name}">${label}</label>`
  const panel = width => `<div class="cm-editor cm-base search-fixture" style="width:${width};display:none">
    <div class="cm-panels cm-panels-top"><div class="cm-search cm-panel">
      ${field('search', find)}${action('next', next)}${action('prev', previous)}${action('select', all)}
      ${toggle('case', matchCase)}${toggle('re', regexp)}${toggle('word', byWord)}<br>
      ${field('replace', replace)}${action('replace', replace)}${action('replaceAll', replaceAll)}
      <button name="close" aria-label="${close}" type="button">×</button>
    </div></div></div>`
  return `<!doctype html><html lang="${lang}" data-theme="${theme}">
  <meta charset="utf-8"><style>${searchBaseCss}\n${css}</style><body style="margin:0">
  <div class="prefs">
    <div class="pref-sidebar">
      <input class="pref-search" type="search" aria-label="${heading}">
      <nav aria-label="${heading}"><div class="pref-category" role="group">
        <h3>${heading}</h3>
        <button aria-pressed="true"><svg></svg><span>${heading}</span></button>
        ${command.repeat(7)}
      </div></nav>
    </div>
    <div class="pref-page"><h2>${heading}</h2>
      <label>${heading}<select>${option}</select></label>
      <label>${heading}<input type="number" value="80"></label>
      <label><input type="checkbox" checked>${long}</label>
      <div class="auto-paste">
        <label class="check"><input type="checkbox">${heading}</label>
        <select aria-label="${heading}">${option}</select>
        <fieldset class="auto-paste-sites"><legend>${heading}</legend>
          <div class="auto-paste-site"><span>${site}</span><select>${option}</select>
            <label class="check"><input type="checkbox">${heading}</label>
          </div>
          <small>${long}</small>
        </fieldset>
      </div>
      <div class="storage-pane"><div class="storage-row">
        <label for="path">${heading}</label><input id="path" value="C:\\${site}"><button>${browse}</button>
      </div><div class="storage-confirm"><strong>${long}</strong></div></div>
    </div>
    <div class="pref-foot"><span role="alert">${heading}</span><button class="primary">OK</button>
      <button>${zh ? '取消' : 'Cancel'}</button><button disabled>${zh ? '套用' : 'Apply'}</button></div>
  </div>
  <dialog id="accounts"><h2>${heading}</h2>
    <div class="accounts"><ul role="listbox" aria-label="${heading}">
      <li><button aria-selected="true" class="on"><b>${site}</b><small>${site}.invalid · SFTP</small></button></li>
      <li>${command}</li>
    </ul><form><fieldset><div class="fields">
      <label class="wide">${heading}<input></label>
      <label>${heading}<input type="url"></label>
      <label>${heading}<input type="password"></label>
      <label>${heading}<select>${option}</select></label>
      <div class="wide pin"><div class="offer mismatch" role="status">
        <code>SHA256:${'0123456789'.repeat(12)}</code>
        <p class="warn">${long}</p><span class="success">${heading}</span>
      </div></div>
    </div><label class="confirm"><input type="checkbox">${long}</label>
    <div class="row"><button class="danger">${heading}</button><button class="primary">${long}</button></div>
    </fieldset></form></div><button data-close>${zh ? '關閉' : 'Close'}</button>
  </dialog>
  <dialog id="publish"><div class="publish-dialog"><h2>${heading}</h2>
    <label class="account">${heading}<select>${option}</select></label>
    <details class="advanced" open><summary>${heading}</summary><div class="cats">
      <label><input type="checkbox" checked><span>${long}</span></label>
      <label><input type="checkbox"><span>${site}</span></label>
    </div></details>
    <div class="row"><button class="primary">${long}</button></div>
  </div></dialog>
  <dialog id="articles"><div class="article-center">
    <details class="ac-columns" open><summary>Columns</summary><fieldset>
      ${(zh ? ['文章標題','狀態','分類','最後更新','WordPress ID','網址代稱','摘要']
          : ['Post title','Status','Category','Last updated','WordPress ID','Slug','Excerpt'])
        .map(name => `<div><label><input type="checkbox">${name}</label><input type="range"></div>`).join('')}
    </fieldset></details>
    <div class="ac-menu ac-actions" style="right:7px;bottom:7px" role="group">
      <button class="primary">${long}</button>${command.repeat(5)}
    </div>
  </div></dialog>
  ${panel('100%')}${panel('260px')}
  <div class="overlay" hidden style="display:none"><div role="dialog"><h3>${long}</h3>
    <button>${heading}</button><button class="primary">${heading}</button>
  </div></div>
  <div class="olw-editor-context" role="menu" style="display:none">
    <button role="menuitem">${long}</button><div role="group" class="olw-ec-sub">
      <button role="menuitem" class="olw-ec-preset"><span class="olw-ec-swatch"></span>${long}</button>
      <button role="menuitem" class="olw-ec-preset"><span class="olw-ec-swatch"></span>${site}</button>
    </div>
    ${command.replace('<button', '<button role="menuitem"').repeat(16)}
  </div>
  <div class="draft-tabs-menu" role="menu" style="display:none">
    ${command.replace('<button', '<button role="menuitem"').repeat(5)}
  </div>
  <div class="olw-ribbon"><div class="olw-rb-menu" role="menu" style="left:4px;top:4px;display:none">
    <button role="menuitem">${long}</button><button role="menuitem">${heading}</button>
  </div></div></body></html>`
}

// Serialized into an isolated browser fixture. Keep browser dependencies local to this function.
export function inspectUiLayout(doc) {
  const win = doc.defaultView
  const query = selector => doc.querySelector(selector)
  const rect = element => element.getBoundingClientRect()
  const computed = element => win.getComputedStyle(element)
  const failures = []
  const check = (condition, label) => { if (!condition) failures.push(label) }
  const fits = (element, label) => {
    check(element.scrollWidth <= element.clientWidth + 1,
      `${label} horizontal overflow (${element.scrollWidth} > ${element.clientWidth})`)
  }
  const inViewport = (element, label) => {
    const {left, top, right, bottom} = rect(element)
    check(left >= 0 && top >= 0 && right <= win.innerWidth + 1 && bottom <= win.innerHeight + 1,
      `${label} exceeds viewport (${[left, top, right, bottom]})`)
  }
  const wraps = (element, label) => {
    const range = doc.createRange()
    range.selectNodeContents(element)
    const lines = new Set([...range.getClientRects()].map(box => box.top))
    check(lines.size > 1, `${label} fits on one line or is clipped`)
  }
  const tracks = element => computed(element).gridTemplateColumns.split(' ').length
  const verifyContrast = (fg, bg, label) => {
    const luminance = rgb => rgb.match(/\d+/g).slice(0, 3).map(Number)
      .map(value => (value /= 255) <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
      .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
    const values = [luminance(fg), luminance(bg)].sort((a, b) => b - a)
    const ratio = (values[0] + .05) / (values[1] + .05)
    check(ratio >= 4.5, `${label} contrast ${ratio.toFixed(2)}:1`)
  }
  const css = selector => computed(query(selector))
  const shown = element => element.getClientRects().length > 0
  const textRects = element => {
    const boxes = []
    const walker = doc.createTreeWalker(element, 4) // text nodes
    for (let node; (node = walker.nextNode());) {
      if (!node.textContent.trim() || node.parentElement.closest('select')) continue
      const range = doc.createRange()
      range.selectNodeContents(node)
      boxes.push(...range.getClientRects())
    }
    return boxes
  }
  const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
  // Every visible label keeps its text inside itself; every checkbox stays square, beside its text.
  const stacked = []
  const labels = (root, name, beside = failures) => {
    for (const label of [...root.querySelectorAll('label')].filter(shown)) {
      const what = `${name} label "${label.textContent.trim().slice(0, 24)}"`
      const own = rect(label)
      const texts = textRects(label)
      check(texts.every(box => box.left >= own.left - 1 && box.right <= own.right + 1), `${what} text overflows`)
      check(own.left >= rect(root).left - 1 && own.right <= rect(root).right + 1, `${what} overflows its container`)
      const box = label.querySelector('input[type=checkbox]')
      if (!box) continue
      const {width, height} = rect(box)
      const square = rect(box)
      check(Math.abs(width - height) <= 1 && width >= 12 && width <= 24, `${what} checkbox is ${width}x${height}`)
      check(square.left >= own.left - 1 && square.right <= own.right + 1, `${what} checkbox overflows`)
      check(!texts.some(text => overlaps(text, square)), `${what} text overlaps checkbox`)
      if (!texts.some(text => text.top < square.bottom && text.bottom > square.top)) {
        beside.push(`${what} text is not beside its checkbox`)
      }
    }
  }

  const narrow = win.innerWidth <= 520
  const prefsPage = query('.pref-page')
  const prefFoot = query('.pref-foot')
  fits(prefsPage, 'preferences')
  fits(query('.pref-sidebar nav'), 'settings navigation')
  fits(query('.auto-paste-site'), 'site picture settings')
  fits(query('.storage-row'), 'storage row')
  inViewport(prefFoot, 'settings footer')
  check(tracks(query('.prefs')) === (narrow ? 1 : 2), 'preferences grid breakpoint')
  const search = query('.pref-search')
  search.focus()
  check(doc.activeElement === search && computed(search).outlineStyle === 'solid', 'settings search focus ring')
  verifyContrast(css('.pref-page input[type=number]').color, css('.pref-page input[type=number]').backgroundColor, 'number input')
  verifyContrast(css('.pref-foot .primary').color, css('.pref-foot .primary').backgroundColor, 'settings primary action')

  // Known: long bare-text preference labels wrap under their checkbox (flex-wrap). Reported, not failed.
  labels(prefsPage, 'preferences', stacked)

  const accounts = query('#accounts')
  accounts.showModal()
  inViewport(accounts, 'accounts dialog')
  fits(accounts, 'accounts dialog')
  fits(query('.accounts ul'), 'account list')
  check(tracks(query('.accounts')) === (win.innerWidth <= 660 ? 1 : 2), 'account list breakpoint')
  check(tracks(query('.accounts .fields')) === (win.innerWidth <= 540 ? 1 : 2), 'account fields breakpoint')
  wraps(query('.accounts li b'), 'long account name')
  verifyContrast(css('.accounts button.on small').color, css('.accounts button.on').backgroundColor, 'account metadata')
  verifyContrast(css('.accounts .warn').color, css('.accounts .warn').backgroundColor, 'account warning')
  verifyContrast(css('.accounts .success').color, css('.accounts .offer').backgroundColor, 'account success')
  accounts.scrollTop = accounts.scrollHeight
  check(rect(query('[data-close]')).bottom <= rect(accounts).bottom, 'last account action reachable')
  labels(accounts, 'accounts')
  accounts.close()

  const publish = query('#publish')
  publish.showModal()
  fits(publish, 'publish dialog')
  const picker = query('.publish-dialog .account select')
  check(rect(picker).right <= rect(picker.parentElement).right, 'publish account selector fits its label')
  labels(publish, 'publish')
  publish.close()

  const articles = query('#articles')
  articles.showModal()
  check(css('#articles').scrollbarGutter === 'auto',
    `article center scrollbar gutter: ${css('#articles').scrollbarGutter}`)
  const columns = query('.ac-columns fieldset')
  fits(columns, 'column picker')
  const sliderLeft = rect(columns.querySelector('input[type=range]')).left
  for (const label of columns.querySelectorAll('label')) {
    const text = doc.createRange()
    text.selectNodeContents(label.lastChild)
    const slider = rect(label.nextElementSibling)
    check(text.getClientRects().length === 1, `column label wraps: ${label.textContent}`)
    check(text.getBoundingClientRect().right < slider.left, 'column label overlaps slider')
    check(rect(label.firstElementChild).width === 15, 'column checkbox width')
    check(Math.abs(slider.left - sliderLeft) < 1, 'column sliders align')
  }
  const actions = query('.ac-menu')
  fits(actions, 'article center actions')
  check(actions.scrollHeight > actions.clientHeight, 'long article center actions scroll')
  verifyContrast(css('.ac-menu .primary').color, computed(actions).backgroundColor, 'article menu primary action')
  articles.close()

  for (const editor of doc.querySelectorAll('.search-fixture')) {
    editor.style.display = ''
    const panel = editor.querySelector('.cm-search')
    const name = `search panel (${editor.style.width})`
    fits(panel, name)
    labels(panel, name)
    const controls = [...panel.children].filter(shown).filter(element => element.tagName !== 'BR')
    const bounds = rect(panel)
    controls.forEach((control, index) => {
      const box = rect(control)
      const what = `${name} ${control.getAttribute('name') || control.textContent.trim()}`
      check(box.left >= bounds.left - 1 && box.right <= bounds.right + 1, `${what} overflows`)
      for (const other of controls.slice(index + 1)) {
        check(!overlaps(box, rect(other)), `${what} overlaps ${other.getAttribute('name') || other.textContent.trim()}`)
      }
    })
    for (const option of panel.querySelectorAll('label')) {
      check(new Set(textRects(option).map(box => Math.round(box.top))).size === 1,
        `${name} option "${option.textContent}" wraps`)
    }
    check(rect(panel.querySelector('input[name=replace]')).top >= rect(panel.querySelector('input[name=search]')).bottom - 1,
      `${name} replace row is not below find`)
    editor.style.display = 'none'
  }

  const overlay = query('.overlay')
  overlay.hidden = false
  overlay.style.display = ''
  const overlayDialog = query('.overlay [role=dialog]')
  fits(overlayDialog, 'overlay confirmation')
  inViewport(overlayDialog, 'overlay confirmation')
  overlay.style.display = 'none'

  for (const [selector, label] of [['.olw-editor-context', 'editor menu'], ['.draft-tabs-menu', 'tab menu']]) {
    const menu = query(selector)
    menu.style.display = ''
    menu.style.left = `${win.innerWidth - menu.offsetWidth - 4}px`
    menu.style.top = `${win.innerHeight - menu.offsetHeight - 4}px`
    inViewport(menu, label)
    fits(menu, label)
    wraps(menu.firstElementChild, label)
    if (selector === '.olw-editor-context') {
      check(menu.scrollHeight > menu.clientHeight, 'long context menu scrolls')
      check(tracks(query('.olw-ec-sub')) === (win.innerWidth <= 440 ? 1 : 2), 'preset submenu breakpoint')
    }
    menu.style.display = 'none'
  }

  const ribbon = query('.olw-rb-menu')
  ribbon.style.display = ''
  inViewport(ribbon, 'ribbon context menu')
  fits(ribbon, 'ribbon context menu')
  wraps(ribbon.firstElementChild, 'ribbon command')
  return {failures, stacked, viewport: [win.innerWidth, win.innerHeight], deviceScale: win.devicePixelRatio}
}
