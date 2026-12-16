const TAG=/^(?:p|span|div|section|aside|article|blockquote|figure|figcaption|strong|em|mark|small|kbd|samp|var|cite|abbr|time|[a-z][a-z0-9]*-[a-z0-9-]+)$/
const CSS_PROPERTIES=new Set('color background-color font-family font-size font-weight font-style text-align text-decoration line-height letter-spacing margin margin-top margin-bottom padding border border-color border-radius display white-space'.split(' '))
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])

export const symbols=Array.from('©®™°±×÷≠≤≥∞€£¥¢→←↑↓✓★•…—–‘’“”§¶')
export const codeLanguages=['plain','javascript','typescript','json','css','html','python','rust','shell']
const keywords={
 javascript:'async await break case catch class const continue default else export extends false finally for function if import let new null return switch throw true try typeof undefined var while yield',
 typescript:'async await class const else enum export extends false for function if import interface let new null private public readonly return true type undefined while',
 json:'true false null',
 css:'important inherit initial none unset',
 html:'',
 python:'and as assert async await break class def del elif else except False finally for from if import in is lambda None not or pass raise return True try while with yield',
 rust:'as async await break const continue crate else enum false fn for if impl let loop match mod move mut pub ref return self struct super trait true type unsafe use where while',
 shell:'case do done elif else esac export fi for function if in then until while'
}
const colors={comment:'#64748b',string:'#047857',number:'#9a3412',keyword:'#6d28d9',tag:'#1d4ed8'}
const token=(text,kind)=>kind?'<span style="color: '+colors[kind]+'">'+escape(text)+'</span>':escape(text)

export function codeHtml(code,language='plain'){
 if(!codeLanguages.includes(language))language='plain'
 const source=String(code??'')
 const words=new Set((keywords[language]||'').split(' '))
 const comments=['python','shell'].includes(language)?String.raw`#[^\r\n]*`:String.raw`\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)`
 const tokens=new RegExp(String.raw`(?<comment>${comments})|(?<string>"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|(?<number>\b\d+(?:\.\d+)?\b)|(?<word>\b[A-Za-z_$][\w$]*\b)`,'g')
 const markup=/<(?!!--)[^>]+>|<!--[\s\S]*?(?:-->|$)/g
 let highlighted='', cursor=0
 for(const match of language==='plain'?[]:source.matchAll(language==='html'?markup:tokens)){
  const part=match[0], groups=match.groups
  const kind=groups?(groups.comment?'comment':groups.string?'string':groups.number?'number':words.has(part)?'keyword':null):part.startsWith('<!--')?'comment':'tag'
  highlighted+=escape(source.slice(cursor,match.index))+token(part,kind)
  cursor=match.index+part.length
 }
 highlighted+=escape(source.slice(cursor))
 const cls=language==='plain'?'':' class="language-'+language+'"'
 return '<pre><code'+cls+'>'+highlighted+'</code></pre>'
}

export function customTagHtml(tag,text,css=''){
 const name=String(tag??'').trim().toLowerCase()
 if(!TAG.test(name))return null
 const declarations=[]
 for(const part of String(css).split(';')){
  if(!part.trim())continue
  const match=/^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i.exec(part)
  if(!match)return null
  const property=match[1].toLowerCase(), value=match[2]
  const safeValue=/^(?:[\w\s#.%,'"+-]+|(?:rgba?|hsla?)\([\d.,%\s+-]+\))$/i
  if(!CSS_PROPERTIES.has(property)||!safeValue.test(value))return null
  declarations.push(property+': '+value)
 }
 const style=declarations.length?' style="'+escape(declarations.join('; '))+'"':''
 return '<'+name+style+'>'+escape(text)+'</'+name+'>'
}
