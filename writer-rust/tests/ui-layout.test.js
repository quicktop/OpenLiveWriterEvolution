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

const edge = process.env.WRITER_UI_LAYOUT_EDGE
test('Chromium layout fits the zoomed viewports with long zh-Hant and English labels',
  {skip: !edge && 'Set WRITER_UI_LAYOUT_EDGE to a local Chromium or Edge executable', timeout: 90_000}, async () => {
    const temp = await mkdtemp(join(tmpdir(), 'olw-ui-layout-'))
    try {
      const cases = scaledViewports.flatMap(viewport => ['en', 'zh-Hant'].flatMap(lang =>
        ['light', 'dark'].map(theme => ({...viewport, lang, theme, html: layoutFixtureHtml(css, lang, theme)}))))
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
