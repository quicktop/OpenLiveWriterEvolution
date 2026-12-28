// Clean HTML pasted from Microsoft Word and Excel (and Google Docs' bold wrapper) into
// plain, editor-friendly markup. Non-Office HTML is returned unchanged. Pure string in,
// string out; uses the platform DOMParser (WebView or jsdom) and never touches the network.
// The parent still sanitizes the result (DOMPurify) after this step.

const OFFICE=/urn:schemas-microsoft-com:office|class=["']?Mso|mso-[a-z-]+\s*:|<o:p[\s>]|<meta[^>]+ProgId[^>]+(Word|Excel)|id=["']?docs-internal-guid/i
const EXCEL=/urn:schemas-microsoft-com:office:excel|<meta[^>]+ProgId[^>]+Excel/i
const SHEET=/<(?:table|td)\b[^>]*\b(?:class=["']?xl\d+|x:num\b)/i
const WORD=/ProgId[^>]+Word|<o:p[\s>]|\bMso[a-z]+|mso-list\s*:/i
export const isOfficeHtml=html=>typeof html==='string'&&OFFICE.test(html)
export function pasteSource(html){
 if(!html)return 'text'
 if(EXCEL.test(html)||SHEET.test(html))return 'excel'
 if(WORD.test(html))return 'word'
 return 'web'
}

// The caller retains clipboard HTML/text while displaying the format choices.
export const pasteModes=Object.freeze(['clean','formatted','plain'])
export function preparePaste({html='',text=''}={},mode='clean',sanitize){
 if(!pasteModes.includes(mode))throw new RangeError('Unknown paste mode')
 if(mode==='plain'||!html)return {type:'text',text}
 if(typeof sanitize!=='function')throw new TypeError('Rich paste requires an HTML sanitizer')
 const output=sanitize(mode==='clean'?cleanOfficePaste(html):html,{
  FORBID_TAGS:['style','script','iframe','object','embed','svg','math','form'],
  FORBID_ATTR:['srcset']
 })
 return output?{type:'html',html:output}:{type:'text',text}
}

const CJK='\\u2e80-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef\\u3000-\\u303f'
const CJK_BREAK=new RegExp(`([${CJK}])[ \\t]*\\r?\\n[ \\t]*(?=[${CJK}])`,'g')
const JUNK='style,script,meta,link,title,xml,template,object,embed,iframe,frame,frameset,applet,form,input,button,select,textarea'
const BLOCKS=new Set(['p','h1','h2','h3','h4','h5','h6','li','td','th','div','blockquote'])
const INLINE=new Set(['span','font','a','b','strong','i','em','u','s','strike','sub','sup','mark'])
const STRUCT=new Set(['table','thead','tbody','tfoot','tr','ul','ol','colgroup','col','caption','br','hr','img'])
const KEEP_ATTRS={a:['href','title'],img:['src','alt','width','height'],td:['colspan','rowspan'],th:['colspan','rowspan'],ol:['start'],mark:['data-color','style']}
const SAFE_COLOR=/^(#[0-9a-f]{3,8}|[a-z]{3,20}|rgba?\(\s*[\d.]+%?\s*(,\s*[\d.]+%?\s*){2,3}\))$/i
const DARK=/^(#000(000)?|black|windowtext|auto|inherit|initial|currentcolor|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\))$/i
const PLAIN_BG=/^(#fff(fff)?|white|window|transparent|none|auto|inherit|initial)$/i
const LIST_MARK=/^[\s\u00a0]*([\u00b7\u2022\u25aa\u25a0\u25cf\u25e6\u00a7\uf0b7\uf0a7\uf0d8\uf0fc\-*o]|\(?[0-9a-zA-Z]{1,5}[.)])[\s\u00a0]+/

// "a:b; c:d" -> Map (lowercase keys, raw values without !important).
export function parseStyle(text){
 const m=new Map()
 for(const part of String(text||'').split(';')){
  const i=part.indexOf(':'); if(i<1)continue
  const k=part.slice(0,i).trim().toLowerCase(), v=part.slice(i+1).replace(/!important/i,'').trim()
  if(k&&v)m.set(k,v)
 }
 return m
}

// Simple class rules from Office <style> blocks: ".xl65 {...}" or "td.xl65 {...}".
function classRules(html){
 const rules=new Map()
 for(const block of html.match(/<style[^>]*>[\s\S]*?<\/style>/gi)||[]){
  const css=block.replace(/<\/?style[^>]*>/gi,'').replace(/<!--|-->/g,'').replace(/\/\*[\s\S]*?\*\//g,'')
  for(const [,sel,body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)){
   for(const s of sel.split(',')){
    const c=s.trim().match(/^(?:[a-z0-9]+)?\.([\w-]+)$/i)
    if(c)rules.set(c[1].toLowerCase(),(rules.get(c[1].toLowerCase())||'')+';'+body)
   }
  }
 }
 return rules
}

const children=el=>Array.from(el.childNodes)
function unwrap(el){const p=el.parentNode;if(!p)return;while(el.firstChild)p.insertBefore(el.firstChild,el);p.removeChild(el)}
// Converted blocks still pass through format() and the attribute filter in clean().
function copyBlockFormat(source,target){
 for(const attr of ['style','align'])if(source.hasAttribute(attr))target.setAttribute(attr,source.getAttribute(attr))
}
function rename(el,tag){
 const n=el.ownerDocument.createElement(tag)
 if(BLOCKS.has(tag))copyBlockFormat(el,n)
 while(el.firstChild)n.appendChild(el.firstChild)
 el.parentNode.replaceChild(n,el)
 return n
}
const blockTags=new Set([...BLOCKS,...STRUCT,'pre','section','article','figure','figcaption'])
blockTags.delete('br')
blockTags.delete('img')
const isBlock=node=>node?.nodeType===1&&blockTags.has(name(node))

// Wrap inline runs separately so inherited cell styles never enclose paragraphs.
function wrapChildren(el,tag,attrs){
 let wrapper=null
 for(const child of children(el)){
  if(isBlock(child)){
   wrapper=null
   if(tag!=='p'&&name(child)!=='pre')wrapChildren(child,tag,attrs)
   continue
  }
  if(!wrapper){
   wrapper=el.ownerDocument.createElement(tag)
   for(const [k,v] of Object.entries(attrs||{}))wrapper.setAttribute(k,v)
   el.insertBefore(wrapper,child)
  }
  wrapper.appendChild(child)
 }
}
const name=el=>(el.localName||el.nodeName||'').toLowerCase()
const isBlank=el=>!/[^\s\u00a0]/.test(el.textContent||'')&&!el.querySelector?.('img,br,hr,table')

function listInfo(el){
 const m=/mso-list\s*:\s*(l\d+)\s+level(\d+)(?:\s+(lfo\d+))?/i.exec(el.getAttribute?.('style')||'')
 return m?{id:m[3]||m[1],level:Number(m[2])}:null
}
// Read and remove the bullet / number Word renders as text.
function takeMarker(el){
 let text=''
 for(const s of Array.from(el.querySelectorAll('[style]'))){
  if(/mso-list\s*:\s*ignore/i.test(s.getAttribute('style'))){text+=s.textContent;s.remove()}
 }
 if(!text){
  const walker=el.ownerDocument.createTreeWalker(el,4)
  const first=walker.nextNode()
  const m=first&&LIST_MARK.exec(first.data)
  if(m){text=m[1];first.data=first.data.slice(m[0].length)}
 }
 text=text.replace(/[\s\u00a0]+/g,'')
 // Word outline markers include the ancestor numbers, e.g. "3.4.2.".
 const outline=/^(?:\d+\.)+(\d+)\.?$/.exec(text)
 if(outline)return {ordered:true,start:Number(outline[1])}
 const num=/^\(?([0-9]+|[a-z]{1,3}|[ivxlcdm]+)[.)]$/i.exec(text)
 return {ordered:!!num,start:num&&/^\d+$/.test(num[1])?Number(num[1]):1}
}

function convertLists(doc){
 const parents=new Set()
 for(const el of Array.from(doc.body.querySelectorAll('[style*="mso-list"]')))if(listInfo(el)&&el.parentNode)parents.add(el.parentNode)
 for(const parent of parents){
  let group=[]
  const flush=()=>{if(group.length)buildList(doc,group);group=[]}
  for(const node of children(parent)){
   if(node.nodeType===3&&!/[^\s\u00a0]/.test(node.data)){if(group.length)group.push({skip:node});continue}
   if(node.nodeType===8)continue
   const info=node.nodeType===1&&listInfo(node)
   if(info)group.push({el:node,...info})
   else flush()
  }
  flush()
 }
}
function buildList(doc,group){
 const items=group.filter(g=>g.el), first=items[0].el
 const frag=doc.createDocumentFragment()
 let stack=[], root=null
 for(const it of items){
  const {ordered,start}=takeMarker(it.el)
  if(root&&stack.length&&it.level<=stack[0].level&&it.id!==root)stack=[] // a different Word list starts
  while(stack.length&&stack.at(-1).level>it.level)stack.pop()
  let top=stack.at(-1)
  if(!top||top.level<it.level){
   const list=doc.createElement(ordered?'ol':'ul')
   if(ordered&&start>1)list.setAttribute('start',String(start))
   ;(top?.li||frag).appendChild(list)
   if(!top)root=it.id
   top={level:it.level,list,li:null};stack.push(top)
  }
  const li=doc.createElement('li'), p=doc.createElement('p')
  copyBlockFormat(it.el,p)
  while(it.el.firstChild)p.appendChild(it.el.firstChild)
  li.appendChild(p);top.list.appendChild(li);top.li=li
 }
 first.parentNode.insertBefore(frag,first)
 for(const g of group)(g.el||g.skip).remove()
}

function color(v){
 v=String(v||'').trim()
 return SAFE_COLOR.test(v)?v:''
}

// Apply formatting from inline style (and Excel class rules) as semantic tags; return kept CSS.
function format(el,tag,keepFonts){
 const d=parseStyle(el.getAttribute('style'))
 if(tag==='font'){
  if(el.getAttribute('color'))d.set('color',el.getAttribute('color'))
  if(keepFonts&&el.getAttribute('face'))d.set('font-family',el.getAttribute('face'))
 }
 const kept=[]
 const weight=d.get('font-weight')||''
 if((tag==='b'||tag==='strong')&&/^(normal|[1-4]00)$/i.test(weight))return {unwrap:true}
 if(STRUCT.has(tag)||tag==='li'||tag==='ul'||tag==='ol')return {kept}
 if(/^(bold|bolder|[6-9]00)$/i.test(weight)&&tag!=='b'&&tag!=='strong'&&!/^h\d$/.test(tag))wrapChildren(el,'strong')
 if(/italic|oblique/i.test(d.get('font-style')||'')&&tag!=='i'&&tag!=='em')wrapChildren(el,'em')
 const deco=(d.get('text-decoration')||'')+' '+(d.get('text-decoration-line')||'')
 if(/underline/i.test(deco)&&tag!=='u'&&tag!=='a')wrapChildren(el,'u')
 if(/line-through/i.test(deco)&&tag!=='s'&&tag!=='strike')wrapChildren(el,'s')
 const va=d.get('vertical-align')||''
 if(/^super/i.test(va)&&tag!=='sup')wrapChildren(el,'sup')
 if(/^sub$/i.test(va)&&tag!=='sub')wrapChildren(el,'sub')
 const bg=color(d.get('mso-highlight')||d.get('background-color')||(/^[#a-z0-9(),.\s%]+$/i.test(d.get('background')||'')?d.get('background'):''))
 if(bg&&!PLAIN_BG.test(bg))wrapChildren(el,'mark',{'data-color':bg,style:'background-color: '+bg})
 if(BLOCKS.has(tag)){
  const a=(d.get('text-align')||el.getAttribute('align')||'').toLowerCase()
  if(/^(center|right|justify)$/.test(a))kept.push('text-align: '+a)
 }
 if(INLINE.has(tag)){
  const c=color(d.get('color'))
  if(c&&!DARK.test(c))kept.push('color: '+c)
  if(keepFonts){
   const f=d.get('font-family'), s=d.get('font-size')
   if(f&&/^[\w\s"',.-]+$/.test(f))kept.push('font-family: '+f)
   if(s&&/^[\d.]+(px|pt|em|rem|%)$/i.test(s))kept.push('font-size: '+s)
  }
 }
 return {kept}
}

function clean(el,ctx){
 for(let node of children(el)){
  if(node.nodeType===8||node.nodeType===7){node.remove();continue}
  if(node.nodeType===3){
   if(!node.parentElement?.closest('pre'))node.data=node.data.replace(CJK_BREAK,'$1').replace(/\r?\n/g,' ')
   continue
  }
  if(node.nodeType!==1){node.remove();continue}
  let tag=name(node)
  if(tag.includes(':')){
   if(/^v:/.test(tag)||/^o:(ole|lock|wrapblock)/.test(tag)){node.remove();continue}
   clean(node,ctx);unwrap(node);continue
  }
  if(tag==='img'){
   const src=(node.getAttribute('src')||'').trim()
   if(!/^(https?:|data:image\/)/i.test(src)&&!/^attachments\/[a-f0-9]{64}\.[a-z0-9]+$/i.test(src)){node.remove();continue}
  }
  if(tag==='br'&&/page-break-(before|after)/i.test(node.getAttribute('style')||'')){node.remove();continue}
  if(tag==='col'||tag==='colgroup'){node.remove();continue}
  const cls=(node.getAttribute('class')||'')
  if(ctx.excel&&(tag==='td'||tag==='th')&&cls){
   const css=cls.split(/\s+/).map(c=>ctx.rules.get(c.toLowerCase())||'').join(';')
   if(css)node.setAttribute('style',css+';'+(node.getAttribute('style')||''))
  }
  if(tag==='p'&&/\bMsoTitle\b/.test(cls)){node=rename(node,'h1');tag='h1'}
  else if(tag==='p'&&/\bMsoSubtitle\b/.test(cls)){node=rename(node,'h2');tag='h2'}
  clean(node,ctx)
  const {kept=[],unwrap:drop}=format(node,tag,ctx.keepFonts)
  if(drop){unwrap(node);continue}
  const keep=KEEP_ATTRS[tag]||[]
  for(const a of Array.from(node.attributes)){
   if(!keep.includes(a.name))node.removeAttribute(a.name)
  }
  if(tag==='a'){
   const href=node.getAttribute('href')||''
   if(/^(#_|file:|javascript:|vbscript:)/i.test(href.trim()))node.removeAttribute('href')
   if(!node.getAttribute('href')){unwrap(node);continue}
  }
  if(tag==='img')for(const a of ['width','height'])if(!/^\d+(%)?$/.test(node.getAttribute(a)||''))node.removeAttribute(a)
  if(kept.length)node.setAttribute('style',kept.join('; '))
  if((tag==='td'||tag==='th')&&kept.length){
   // Cell alignment lives on paragraphs in the editor.
   if(!node.firstChild)node.appendChild(node.ownerDocument.createElement('p'))
   else wrapChildren(node,'p')
   for(const b of node.children)if(BLOCKS.has(name(b))&&!/text-align/.test(b.getAttribute('style')||''))b.setAttribute('style',kept.join('; '))
   node.removeAttribute('style')
  }
  if(tag==='font'){if(kept.length){const s=rename(node,'span');s.setAttribute('style',kept.join('; '))}else unwrap(node);continue}
  if((tag==='span'||tag==='div')&&!node.attributes.length){unwrap(node);continue}
  if(INLINE.has(tag)&&!node.textContent&&!node.querySelector('img,br')){node.remove();continue}
  if(tag==='p'&&isBlank(node)&&!node.closest('td,th,li')){node.remove();continue}
 }
 // insertContent preserves every space. After unwrapping Office spans and
 // removing comments, indentation beside a block would become editable text.
 if(!el.closest('pre')&&Array.from(el.children).some(isBlock)){
  for(const n of children(el)){
   if(n.nodeType===3&&/^[ \t\r\n\f]*$/.test(n.data)&&(isBlock(n.previousSibling)||isBlock(n.nextSibling)||!n.previousSibling||!n.nextSibling))n.remove()
  }
 }
}

// Last resort when no DOMParser exists: drop obvious Office noise with regular expressions.
function fallback(html){
 return html
  .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi,'')
  .replace(/<!\[if[\s\S]*?<!\[endif\]>/gi,'')
  .replace(/<!--[\s\S]*?-->/g,'')
  .replace(/<(style|xml|meta|link|title|script)[\s\S]*?(<\/\1>|>)/gi,'')
  .replace(/<\/?[a-z]+:[^>]*>/gi,'')
  .replace(/\s(class|lang|style)=("[^"]*"|'[^']*'|[^\s>]+)/gi,'')
  .replace(/<span>([\s\S]*?)<\/span>/gi,'$1')
  .trim()
}

/**
 * Clean Word/Excel clipboard HTML. Returns the input unchanged for other HTML.
 * options.keepFonts keeps font family and size (off: the blog theme decides typography).
 */
export function cleanOfficePaste(html,options={}){
 if(typeof html!=='string')return ''
 const excel=EXCEL.test(html)||SHEET.test(html)
 if(!isOfficeHtml(html)&&!excel)return html
 const Parser=globalThis.DOMParser
 if(!Parser)return fallback(html)
 const ctx={excel,rules:classRules(html),keepFonts:!!options.keepFonts}
 // Conditional comments carry VML fallbacks and XML data; downlevel-revealed list markers stay.
 const src=html.replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi,'')
 const doc=new Parser().parseFromString(src,'text/html')
 for(const el of Array.from(doc.querySelectorAll(JUNK)))el.remove()
 convertLists(doc)
 clean(doc.body,ctx)
 // clean() already normalizes wrapping outside preformatted text.
 return doc.body.innerHTML.trim()
}
