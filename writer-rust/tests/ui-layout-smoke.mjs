import assert from 'node:assert/strict'
import {inspectUiLayout, layoutFixtureHtml, scaledViewports} from './fixtures/ui-layout.mjs'

// Call with a CDP client connected to a disposable Writer WebView2 page with
// the release CSS loaded. send(method, params) resolves to the CDP result field.
// The fixture uses the page's CSS, then removes the iframe and clears emulation.
export async function runUiLayoutSmoke(send) {
  const results = []
  try {
    for (const {width, height, scale} of scaledViewports) {
      await send('Emulation.setDeviceMetricsOverride', {
        width, height, deviceScaleFactor: scale, mobile: false
      })
      for (const lang of ['en', 'zh-Hant']) {
        for (const theme of ['light', 'dark']) {
          const expression = `(async () => {
            const html = ${layoutFixtureHtml.toString()};
            const inspect = ${inspectUiLayout.toString()};
            const css = Array.from(document.styleSheets).flatMap(sheet =>
              Array.from(sheet.cssRules, rule => rule.cssText)).join('\\n');
            if (!css.includes('--dialog-surface')) throw Error('Load the built Writer UI before running this fixture');
            const frame = document.createElement('iframe');
            // Percentage sizes can round up a CSS pixel under fractional WebView2 scaling.
            frame.style.cssText = 'position:fixed;top:0;left:0;width:${width}px;height:${height}px;border:0;margin:0;z-index:2147483647';
            const loaded = new Promise(resolve => frame.onload = resolve);
            frame.srcdoc = html(css, ${JSON.stringify(lang)}, ${JSON.stringify(theme)});
            try {
              document.body.append(frame);
              await loaded;
              return inspect(frame.contentDocument);
            } finally {
              frame.remove();
            }
          })()`
          const reply = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true})
          const label = `${lang} ${theme} @ ${scale * 100}%`
          assert.ok(!reply.exceptionDetails, `${label}: ${reply.exceptionDetails?.exception?.description}`)
          const result = reply.result.value
          assert.deepEqual(result.viewport, [width, height], `${label}: CSS viewport`)
          assert.ok(Math.abs(result.deviceScale - scale) < .01, `${label}: devicePixelRatio ${result.deviceScale}`)
          assert.deepEqual(result.failures, [], label)
          results.push({lang, theme, scale, ...result})
        }
      }
    }
    return results
  } finally {
    await send('Emulation.clearDeviceMetricsOverride', {})
  }
}
