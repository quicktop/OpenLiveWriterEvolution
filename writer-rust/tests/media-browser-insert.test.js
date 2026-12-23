import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'
import {leavePicture,mediaHtml} from '../media-browser.js'

const dom=new JSDOM('<div></div>')
for(const k of ['window','document','navigator','Node','HTMLElement','MutationObserver','DOMParser','getSelection'])
 Object.defineProperty(globalThis,k,{value:k==='window'?dom.window:dom.window[k],configurable:true})
const {Editor}=await import('@tiptap/core')
const {default:StarterKit}=await import('@tiptap/starter-kit')
const {default:Image}=await import('@tiptap/extension-image')

test('inserting a second library picture keeps the first one',()=>{
 for(const [content,at] of [['<p></p>',1],['<p>text</p>',5],['<p>ab</p><p>cd</p>',3],['<p></p><img src="https://a.example/0.png">',1]]){
  const editor=new Editor({element:document.querySelector('div'),extensions:[StarterKit,Image],content})
  editor.commands.setTextSelection(at)
  for(const n of [1,2]){
   editor.commands.insertContent(mediaHtml({url:`https://a.example/${n}.png`}))
   leavePicture(editor)
  }
  const html=editor.getHTML()
  assert.ok(html.includes('/1.png')&&html.includes('/2.png'),html)
  assert.ok(html.indexOf('/1.png')<html.indexOf('/2.png'),html)
  editor.destroy()
 }
})
