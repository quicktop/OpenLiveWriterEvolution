import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {promisify} from 'node:util'
import {JSDOM} from 'jsdom'
import {inspectUiLayout, layoutFixtureCss, layoutFixtureHtml, scaledViewports} from './fixtures/ui-layout.mjs'

const css = await layoutFixtureCss()

function luminance(color) {
  if (/^#[0-9a-f]{3}$/i.test(color)) color = '#' + [...color.slice(1)].map(char => char.repeat(2)).join('')
  assert.match(color, /^#[0-9a-f]{6}$/i)
  const rgb = color.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255)
  return rgb.map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
}

function contrast(a, b) {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (lighter + .05) / (darker + .05)
}

test('shared dialog palette meets text and control contrast in both themes', () => {
  const dom = new JSDOM(`<style>${css}</style>`)
  try {
    const rules = [...dom.window.document.styleSheets[0].cssRules]
    const palette = theme => {
      const rule = rules.find(rule => rule.selectorText === theme && rule.style.getPropertyValue('--dialog-surface'))
      assert.ok(rule, theme)
      return name => name === 'white' ? '#ffffff' : rule.style.getPropertyValue('--dialog-' + name).trim()
    }
    for (const theme of [':root', ':root[data-theme="dark"]']) {
      const color = palette(theme)
      for (const [a, b, minimum] of [
        ['text', 'field', 4.5], ['muted', 'field', 4.5], ['muted', 'hover', 4.5],
        ['warning', 'warning-bg', 4.5], ['success', 'surface', 4.5], ['danger', 'hover', 4.5],
        ['white', 'accent', 4.5], ['white', 'accent-hover', 4.5],
        ['focus', 'surface', 3], ['focus', 'field', 3], ['control-border', 'field', 3]
      ]) {
        const ratio = contrast(color(a), color(b))
        assert.ok(ratio >= minimum, `${theme} ${a}/${b}: ${ratio.toFixed(2)} < ${minimum}`)
      }
    }
  } finally {
    dom.window.close()
  }
})

test('search panel fixture matches the CodeMirror panel and its base styles', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', {pretendToBeVisual: true})
  const names = ['window', 'document', 'navigator', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']
  const saved = names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  for (const name of names) {
    Object.defineProperty(globalThis, name, {configurable: true, writable: true, value: dom.window[name]})
  }
  let view
  try {
    const {EditorView} = await import('@codemirror/view')
    const {openSearchPanel, search} = await import('@codemirror/search')
    view = new EditorView({parent: dom.window.document.body, extensions: [search()]})
    openSearchPanel(view)
    const shape = panel => [...panel.querySelectorAll('input,button,label,br')]
      .map(element => [element.tagName, element.getAttribute('name'), element.className].join(':'))
    const fixture = new JSDOM(layoutFixtureHtml('', 'en', 'light'))
    try {
      assert.deepEqual(shape(fixture.window.document.querySelector('.cm-search')),
        shape(view.dom.querySelector('.cm-search')))
      const rules = (document, scope) => [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
        .filter(rule => rule.selectorText?.startsWith(scope) && rule.selectorText.includes('.cm-panel.cm-search'))
        .flatMap(rule => rule.selectorText.split(',').map(selector => {
          const keys = Array.from({length: rule.style.length}, (_, index) => rule.style[index])
          const style = Object.fromEntries(keys.map(key => [key, rule.style.getPropertyValue(key)]))
          return [selector.trim().replace(/^\.[^ ]+ /, ''), style]
        }))
      const upstream = rules(view.dom.ownerDocument, '.')
      assert.ok(upstream.length, 'CodeMirror search styles not found')
      assert.deepEqual(Object.fromEntries(rules(fixture.window.document, '.cm-base')), Object.fromEntries(upstream))
    } finally {
      fixture.window.close()
    }
  } finally {
    view?.destroy()
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
    dom.window.close()
  }
})

const edge = process.env.WRITER_UI_LAYOUT_EDGE
test('Chromium layout fits the zoomed viewports with long zh-Hant and English labels',
  {skip: !edge && 'Set WRITER_UI_LAYOUT_EDGE to a local Chromium or Edge executable', timeout: 90_000}, async t => {
    const temp = await mkdtemp(join(tmpdir(), 'olw-ui-layout-'))
    try {
      const cases = scaledViewports.flatMap(viewport => ['en', 'zh-Hant'].flatMap(lang =>
        ['light', 'dark'].map(theme => ({...viewport, lang, theme, html: layoutFixtureHtml(css, lang, theme)}))))
      // Negative control: deliberately broken CSS must be reported by each new check.
      const broken = `.cm-editor .cm-panel.cm-search input[type=checkbox]{width:100%!important}
        .pref-page label{white-space:nowrap!important;overflow:hidden}
        .publish-dialog .advanced .cats label input{position:relative;left:30px}`
      const control = {...scaledViewports[0], lang: 'en', theme: 'light', control: true,
        html: layoutFixtureHtml(css + broken, 'en', 'light')}
      cases.push(control)
      const script = `const run = ${inspectUiLayout.toString()};
        Promise.all(${JSON.stringify(cases).replaceAll('<', '\\u003c')}.map(({html, width, height, ...entry}) =>
          new Promise(resolve => {
            const frame = document.createElement('iframe');
            frame.style.cssText = 'position:absolute;left:0;top:0;margin:0;border:0;opacity:0;pointer-events:none';
            frame.width = width; frame.height = height;
            frame.onload = () => {
              try { resolve({...entry, expected:[width,height], ...run(frame.contentDocument)}); }
              catch (error) { resolve({...entry, failures:[error.message]}); }
              finally { frame.remove(); }
            };
            frame.srcdoc = html;
            document.body.append(frame);
          })
        )).then(result => document.querySelector('pre').textContent = JSON.stringify(result));`
      const file = join(temp, 'fixture.html')
      await writeFile(file, `<!doctype html><meta charset="utf-8"><pre></pre><script>${script}</script>`)
      const {stdout} = await promisify(execFile)(edge, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
        '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND',
        '--user-data-dir=' + join(temp, 'profile'), '--virtual-time-budget=5000',
        '--dump-dom', pathToFileURL(file).href
      ], {timeout: 60_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true})
      const output = new JSDOM(stdout)
      try {
        const results = JSON.parse(output.window.document.querySelector('pre').textContent)
        assert.equal(results.length, cases.length)
        const caught = results.pop().failures.join('\n')
        for (const expected of [/search panel .*checkbox is/, /preferences label .*overflows/, /publish label .*overlaps checkbox/]) {
          assert.match(caught, expected)
        }
        const stacked = results.flatMap(result => result.stacked || [])
        if (stacked.length) t.diagnostic(`${stacked.length} preference checkbox labels wrap under their box`)
        const errors = results.flatMap(({scale, lang, theme, viewport, expected, failures}) => {
          const label = `${lang} ${theme} @ ${scale * 100}%`
          if (String(viewport) !== String(expected)) failures.push(`viewport ${viewport} != ${expected}`)
          return failures.map(failure => `${label}: ${failure}`)
        })
        assert.deepEqual(errors, [])
      } finally {
        output.window.close()
      }
    } finally {
      await rm(temp, {recursive: true, force: true, maxRetries: 8, retryDelay: 100})
    }
  })
