import {Node as TiptapNode,Extension} from '@tiptap/react'

// Editable layout containers for legacy WordPress markup: nested <div>s carrying inline
// CSS grid / flex / card styles, holding headings, paragraphs, lists and plain inline text.
// 可編輯的版面容器：保留 WordPress 舊文章中以 inline CSS 排版的 grid、flex、卡片等巢狀 <div>。
//
// Contract / 介面契約
//  - layoutExtensions: add before fidelityExtensions(t) in the editor extensions.
//  - Node 'olwDiv' (group block, content block+) with attrs style, class, id.
//  - Divs with bare inline text are parsed into <p data-olw-implicit=""> children;
//    tidyLayoutHtml(html) turns them back into plain text when serializing.
//  - Unsafe style declarations and unknown attributes are dropped on parse, so fidelity's
//    markup comparison keeps such divs as protected source instead of rewriting them.
//  - Editor UI divs (protected blocks, node view wrappers, table wrappers ...) never match.

export const LAYOUT_NODE='olwDiv'
export const IMPLICIT_ATTR='data-olw-implicit'

// ---- style sanitizer ---------------------------------------------------------------------
const SAFE_PROPS=new Set(`
display box-sizing width min-width max-width height min-height max-height aspect-ratio
margin margin-top margin-right margin-bottom margin-left margin-block margin-block-start margin-block-end margin-inline margin-inline-start margin-inline-end
padding padding-top padding-right padding-bottom padding-left padding-block padding-block-start padding-block-end padding-inline padding-inline-start padding-inline-end
border border-top border-right border-bottom border-left border-width border-style border-color
border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style
border-top-color border-right-color border-bottom-color border-left-color
border-radius border-top-left-radius border-top-right-radius border-bottom-left-radius border-bottom-right-radius border-collapse border-spacing
outline outline-width outline-style outline-color box-shadow
background background-color color opacity
grid grid-template grid-template-columns grid-template-rows grid-template-areas grid-auto-columns grid-auto-rows grid-auto-flow
grid-column grid-column-start grid-column-end grid-row grid-row-start grid-row-end grid-area
gap row-gap column-gap grid-gap grid-row-gap grid-column-gap
flex flex-direction flex-wrap flex-flow flex-grow flex-shrink flex-basis order
justify-content justify-items justify-self align-content align-items align-self place-content place-items place-self
float clear overflow overflow-x overflow-y overflow-wrap word-break word-wrap white-space hyphens
text-align text-indent text-decoration text-decoration-line text-decoration-color text-decoration-style text-transform text-shadow
font font-family font-size font-weight font-style font-variant line-height letter-spacing word-spacing vertical-align
list-style list-style-type list-style-position columns column-count column-width column-rule
direction writing-mode unicode-bidi
`.trim().split(/\s+/))
const SAFE_FUNCS=new Set('var calc min max clamp minmax repeat fit-content rgb rgba hsl hsla hwb lab lch oklab oklch color-mix linear-gradient radial-gradient repeating-linear-gradient repeating-radial-gradient'.split(' '))
// Hides or detaches content from the editing surface.
const UNSAFE_VALUE={display:/^none$/i}

function splitDeclarations(style){
 const out=[]
 let cur='',quote=null,depth=0
 for(const ch of style){
  if(quote){cur+=ch;if(ch===quote)quote=null;continue}
  if(ch==='"'||ch==="'"){quote=ch;cur+=ch;continue}
  if(ch==='(')depth++
  if(ch===')')depth=Math.max(0,depth-1)
  if(ch===';'&&!depth){out.push(cur);cur='';continue}
  cur+=ch
 }
 if(quote||depth)return null // unbalanced: reject the whole style
 out.push(cur)
 return out.map(d=>d.trim()).filter(Boolean)
}

function safeDeclaration(decl){
 const i=decl.indexOf(':')
 if(i<1)return null
 const prop=decl.slice(0,i).trim().toLowerCase()
 let value=decl.slice(i+1).trim()
 if(!value)return null
 if(!(SAFE_PROPS.has(prop)||/^--[a-z0-9_-]+$/i.test(prop)))return null
 if(/[\\<>{}@`]|\/\*|javascript:|expression|behavior|binding/i.test(value))return null
 for(const m of value.matchAll(/([a-z-]+)\s*\(/gi))if(!SAFE_FUNCS.has(m[1].toLowerCase()))return null
 const bare=value.replace(/\s*!important\s*$/i,'')
 if(UNSAFE_VALUE[prop]?.test(bare))return null
 return {prop,text:decl.slice(0,i).trim()+':'+decl.slice(i+1).trimStart()}
}

// Returns only the safe declarations (original spelling kept), or null when none remain.
export function sanitizeLayoutStyle(style){
 if(style==null)return null
 const decls=splitDeclarations(String(style))
 if(!decls)return null
 const kept=decls.map(safeDeclaration).filter(Boolean)
 if(!kept.length)return null
 if(kept.length===decls.length)return String(style).trim()
 return kept.map(d=>d.text).join(';')
}
export function isLayoutStyleSafe(style){
 if(style==null||!String(style).trim())return true
 const decls=splitDeclarations(String(style))
 return !!decls&&decls.every(d=>safeDeclaration(d))
}

// ---- class / id ---------------------------------------------------------------------------
const RESERVED_CLASS=/^(ProseMirror|tiptap|olw-|tableWrapper$|column-resize-handle$|existing-|selectedCell$|resize-cursor$)/
const CLASS_TOKEN=/^-?[_a-zA-Z][\w-]*$/
function cleanClass(value){
 if(value==null)return null
 const tokens=String(value).trim().split(/\s+/).filter(t=>t&&CLASS_TOKEN.test(t)&&!RESERVED_CLASS.test(t))
 return tokens.length?tokens.join(' '):null
}
function cleanId(value){
 if(value==null)return null
 const v=String(value).trim()
 return /^[A-Za-z][\w:.-]*$/.test(v)&&!/^olw/i.test(v)?v:null
}

// Divs the editor itself renders (protected blocks, node views, table wrappers, menus).
export function isEditorUiDiv(el){
 if(!el||typeof el.getAttribute!=='function')return false
 for(const a of Array.from(el.attributes||[])){
  const n=a.name.toLowerCase()
  if(n==='contenteditable'||n==='draggable'||/^data-(olw|node-view|pm|drag-handle|tippy)/.test(n))return true
 }
 const cls=(el.getAttribute('class')||'').trim().split(/\s+/).filter(Boolean)
 return cls.some(c=>RESERVED_CLASS.test(c))
}

// ---- parsing helpers ---------------------------------------------------------------------
const BLOCK_TAGS=new Set('address article aside blockquote details dialog dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p pre section table ul style script template iframe object embed video audio canvas noscript svg math'.split(' '))
const isBlockNode=n=>n.nodeType===1&&BLOCK_TAGS.has(n.nodeName.toLowerCase())

// Wraps runs of inline children in implicit paragraphs so ProseMirror keeps them inside
// the div instead of inventing an anonymous <p>. The source element is never mutated.
function layoutContent(el){
 const doc=el.ownerDocument
 const box=doc.createElement('div')
 let run=[]
 const flush=()=>{
  if(run.some(n=>n.nodeType===1||(n.nodeType===3&&n.nodeValue.trim()))){
   const p=doc.createElement('p')
   p.setAttribute(IMPLICIT_ATTR,'')
   for(const n of run)p.appendChild(n.cloneNode(true))
   box.appendChild(p)
  }
  run=[]
 }
 for(const n of Array.from(el.childNodes)){
  if(n.nodeType===8)continue // comments are not representable; fidelity protects them
  if(isBlockNode(n)){flush();box.appendChild(n.cloneNode(true))}
  else run.push(n)
 }
 flush()
 if(!box.childNodes.length){const p=doc.createElement('p');p.setAttribute(IMPLICIT_ATTR,'');box.appendChild(p)}
 return box
}

function renderAttrs(attrs){
 const out={}
 const style=sanitizeLayoutStyle(attrs.style),cls=cleanClass(attrs.class),id=cleanId(attrs.id)
 if(cls)out.class=cls
 if(id)out.id=id
 if(style)out.style=style
 return out
}

// ---- extensions --------------------------------------------------------------------------
export const OlwDiv=TiptapNode.create({
 name:LAYOUT_NODE,
 group:'block',
 content:'block+',
 defining:true,
 addAttributes:()=>({
  style:{default:null,parseHTML:el=>sanitizeLayoutStyle(el.getAttribute('style')),renderHTML:()=>({})},
  class:{default:null,parseHTML:el=>cleanClass(el.getAttribute('class')),renderHTML:()=>({})},
  id:{default:null,parseHTML:el=>cleanId(el.getAttribute('id')),renderHTML:()=>({})}
 }),
 parseHTML:()=>[{tag:'div',getAttrs:el=>isEditorUiDiv(el)?false:null,contentElement:layoutContent}],
 // Attribute order class, id, style. ProseMirror writes style through style.cssText, so an
 // edited block's style is normalized (fidelity compares cssText; untouched blocks stay byte-exact).
 renderHTML:({node,HTMLAttributes})=>['div',{...HTMLAttributes,...renderAttrs(node.attrs)},0],
 addNodeView:()=>({node})=>{
  const dom=document.createElement('div')
  let current=null
  const apply=n=>{
   const next=renderAttrs(n.attrs)
   for(const k of ['style','class','id']){
    if(next[k]!=null)dom.setAttribute(k,next[k])
    else dom.removeAttribute(k)
   }
   current=n
  }
  dom.setAttribute('data-olw-layout','')
  apply(node)
  return {
   dom,contentDOM:dom,
   update:n=>{
    if(n.type!==current.type)return false
    apply(n)
    return true
   },
   // Attribute changes made by apply() must not be re-read as content edits.
   ignoreMutation:m=>m.type==='attributes'&&m.target===dom
  }
 }
})

export const OlwImplicitParagraph=Extension.create({
 name:'olwImplicitParagraph',
 addGlobalAttributes:()=>[{types:['paragraph'],attributes:{olwImplicit:{
  default:false,keepOnSplit:false,
  parseHTML:el=>el.hasAttribute(IMPLICIT_ATTR),
  renderHTML:a=>a.olwImplicit?{[IMPLICIT_ATTR]:''}:{}
 }}}]
})

export const layoutExtensions=[OlwDiv,OlwImplicitParagraph]

// Implicit paragraphs have only inline content, so the first </p> closes them. One with
// extra attributes (e.g. text-align set by the user) stays a real paragraph.
export function tidyLayoutHtml(html){
 if(!html||html.indexOf(IMPLICIT_ATTR)<0)return html
 return html
  .replace(/<p data-olw-implicit="">([\s\S]*?)<\/p>/g,'$1')
  .replace(/(<p\b[^>]*?) data-olw-implicit=""/g,'$1')
}
