import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {JSDOM} from 'jsdom'

test('applying a template requires confirmation and supplies full HTML', async () => {
 const dom = new JSDOM('<main></main>', {url: 'https://localhost/'})
 const {window} = dom
 globalThis.window = window
 globalThis.document = window.document
 globalThis.IS_REACT_ACT_ENVIRONMENT = true
 window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
 window.HTMLDialogElement.prototype.close = function () { this.open = false }

 const {outputFiles} = await build({
  stdin: {
   contents: `export {Templates} from './Templates.jsx'
    export {createElement, act} from 'react'
    export {createRoot} from 'react-dom/client'`,
   resolveDir: fileURLToPath(new URL('../', import.meta.url)),
  },
  bundle: true,
  write: false,
  format: 'esm',
  loader: {'.css': 'empty'},
  plugins: [{
   name: 'native-react',
   setup(builder) {
    builder.onResolve({filter: /^(react|react-dom\/client)$/}, args => ({
     path: import.meta.resolve(args.path),
     external: true,
    }))
   },
  }],
 })
 const {Templates, createElement, act, createRoot} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`
 )
 const root = createRoot(document.querySelector('main'))
 const applied = []
 const confirmations = []
 let closed = 0
 let confirmed = false
 window.confirm = question => {
  confirmations.push(question)
  return confirmed
 }
 try {
  await act(async () => root.render(createElement(Templates, {
   t: (_, en) => en,
   html: '<p>Existing content</p>',
   apply: html => applied.push(html),
   close: () => {closed++},
  })))
  const button = [...document.querySelectorAll('button')].find(item => item.textContent === 'Apply template')
  await act(async () => button.click())
  assert.deepEqual(applied, [])
  assert.equal(closed, 0)
  confirmed = true
  await act(async () => button.click())
  assert.match(confirmations[0], /Replace the entire current article/)
  assert.deepEqual(applied, [document.querySelector('.article-template-preview').innerHTML])
  assert.match(applied[0], /<h3>Features and requirements<\/h3>/)
  assert.equal(closed, 1)
 } finally {
  await act(async () => root.unmount())
  dom.window.close()
 }
})
