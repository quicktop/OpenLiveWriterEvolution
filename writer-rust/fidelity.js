import {Node as TiptapNode,Extension,getSchema,generateJSON,getHTMLFromFragment} from '@tiptap/react'
import {tidyLayoutHtml} from './layout-blocks.js'
import {stripLegacyMarkers} from './legacy-tables.js'
import {patchText} from './source-text.js'
import {parseFragment} from 'parse5'

// HTML fidelity for the visual editor.
// The original HTML is split into contiguous source segments. Blocks that Tiptap can
// represent without losing anything stay editable; everything else (comments, Gutenberg
// wrappers with nested markup, styles, scripts, unknown tags, malformed markup) becomes an
// atomic "protected" node that keeps its exact source. Serializing writes untouched blocks
// and all whitespace between blocks back byte for byte and regenerates only edited blocks.

const BLOCK_TAGS=new Set('address article aside blockquote details dialog dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p pre section table ul style script template iframe object embed video audio canvas noscript link meta base svg math'.split(' '))
const VOID_TAGS=new Set('area base br col embed hr img input link meta source track wbr'.split(' '))
const ALIASES={b:'strong',i:'em'}
const PRESERVED='class style id dir lang'.split(' ')

let counter=0
const nextKey=()=>'k'+(++counter).toString(36)

// Keeps a hidden identity on top-level nodes. It is never rendered or parsed, so pasted
// HTML cannot forge it, and it is dropped on split so the new half counts as new content.
const BlockKey=Extension.create({
 name:'olwBlockKey',
 addGlobalAttributes:()=>[{types:'*',attributes:{olwKey:{default:null,keepOnSplit:false,rendered:false,parseHTML:()=>null}}}]
})

// Keeps attributes WordPress themes and Gutenberg rely on (class, style, id ...) on common blocks.
const PreserveAttributes=Extension.create({
 name:'olwPreserveAttributes',
 addGlobalAttributes:()=>[{
  types:['paragraph','heading','blockquote','bulletList','orderedList','listItem','codeBlock','horizontalRule','image'],
  attributes:Object.fromEntries(PRESERVED.map(name=>[name,{default:null,parseHTML:e=>e.getAttribute(name),renderHTML:a=>{
   let v=a[name]
   // TextAlign (when configured for this node) owns text-align; drop the stale copy.
   if(name==='style'&&v&&'textAlign' in a)v=v.split(';').filter(d=>d.trim()&&!/^\s*text-align\s*:/i.test(d)).join(';').trim()||null
   return v==null?{}:{[name]:v}
  }}]))
 }]
})

// Protected blocks that are only pictures (Gutenberg image/gallery, linked figures, <picture>)
// get a media label so the user knows caption, link and alt can be edited without source mode.
const MEDIA_TAGS=new Set('figure figcaption a picture source img br ul ol li div'.split(' '))
const mediaCache=new Map()
export function rawMedia(source){
 source=source||''
 if(mediaCache.has(source))return mediaCache.get(source)
 let images=0,caption=false,ok=/<img/i.test(source)
 const walk=(nodes,inCaption)=>{
  for(const n of nodes){
   if(!ok)return
   if(n.nodeName==='#comment')continue
   if(n.nodeName==='#text'){if(!inCaption&&n.value.trim())ok=false;continue}
   if(!inCaption&&!MEDIA_TAGS.has(n.tagName)){ok=false;return}
   if(n.tagName==='img')images++
   if(n.tagName==='figcaption')caption=true
   walk(n.childNodes||[],inCaption||n.tagName==='figcaption')
  }
 }
 if(ok)walk(parseFragment(source).childNodes,false)
 const result=ok&&images?{kind:images>1?'gallery':'image',images,caption}:null
 if(mediaCache.size>256)mediaCache.delete(mediaCache.keys().next().value)
 mediaCache.set(source,result)
 return result
}

function rawLabel(source,t){
 const s=source.trim()
 const media=rawMedia(s)
 if(media)return (media.kind==='gallery'?t('圖庫','Gallery')+'（'+media.images+'）':t('圖片','Image'))+'：'+t('可編輯圖片、說明文字、連結與替代文字','edit picture, caption, link and alt text')
 const gutenberg=s.match(/^<!--\s*wp:([a-z0-9/-]+)/i)
 if(gutenberg)return t('Gutenberg 區塊','Gutenberg block')+'：'+gutenberg[1]
 if(s.startsWith('<!--'))return t('HTML 註解','HTML comment')
 const tag=s.match(/^<([a-z][a-z0-9-]*)/i)
 if(tag)return t('保留的 HTML','Preserved HTML')+'：<'+tag[1].toLowerCase()+'>'
 return t('保留的原始內容','Preserved source')
}

// Read-only placeholder that carries exact source. parseHTML matches nothing, so external
// paste can never create one; in-editor drag and drop moves the node itself.
function rawBlock(t,preview){
 return TiptapNode.create({
  name:'olwRaw',group:'block',atom:true,selectable:true,draggable:true,
  addAttributes:()=>({source:{default:'',rendered:false},label:{default:'',rendered:false}}),
  parseHTML:()=>[],
  renderHTML:({node})=>{
   const src=node.attrs.source.trim(),media=rawMedia(src)
   const title=media?t('圖片區塊已保留原文；請用下方按鈕編輯圖片、說明文字、連結與替代文字，其他標記不會被改動。','The image block source is kept. Use the buttons below to edit the picture, caption, link and alt text; other markup stays untouched.')
    :t('雙擊編輯此區塊的 HTML。','Double-click to edit this block’s HTML.')
   const frame=!media&&preview&&/^<(?:div|table|figure|section|aside|article|details|!--\s*wp:)/i.test(src)&&preview(src)
   return ['div',{class:'olw-raw','data-olw-raw':'',...(media?{'data-olw-media':media.kind}:{}),contenteditable:'false',title},
    ['span',{class:'olw-raw-label'},node.attrs.label||rawLabel(src,t)],
    frame?['iframe',{class:'olw-block-preview',tabindex:'-1',loading:'lazy',title:t('區塊預覽','Block preview'),sandbox:'',srcdoc:frame}]:['code',{class:'olw-raw-source'},src.length>160?src.slice(0,160)+'…':src]]
  }
 })
}

// Add to the editor extensions alongside StarterKit, Image and the toolbar extensions.
export function fidelityExtensions(t=(zh)=>zh,preview){ return [BlockKey,PreserveAttributes,rawBlock(t,preview)] }

// Recommended StarterKit options: links must not gain target/rel on edit.
export const starterKitOptions={link:{openOnClick:false,autolink:false,HTMLAttributes:{target:null,rel:null,class:null}}}

const schemas=new WeakMap()
function schemaOf(extensions){
 let s=schemas.get(extensions)
 if(!s){s=getSchema(extensions);schemas.set(extensions,s)}
 return s
}

// Browsers rewrite style text (e.g. #c00 -> rgb(204, 0, 0)); compare the parsed declarations.
function cssText(value){
 if(typeof document==='undefined')return value.trim().replace(/;\s*$/,'')
 const el=document.createElement('div')
 el.setAttribute('style',value)
 return el.style.cssText
}
// Declarations the browser ignores (mso-* and other unknown ones) vanish from cssText. The start
// tag of the block itself is reused from the source, but on inner elements they would be lost.
function unknownStyle(value){
 if(typeof document==='undefined')return ''
 return value.split(/;(?![^(]*\))/).map(d=>d.trim()).filter(d=>d&&!cssText(d)).sort().join(';')
}
const FORMATTING=new Set('a b big code em font i nobr s small strike strong tt u'.split(' '))
// <p><b>x</p>: the open tag also formats what follows, so regenerating the block would change it.
function unclosedFormatting(source){
 const walk=nodes=>nodes.some(n=>n.tagName&&((FORMATTING.has(n.tagName)&&!n.sourceCodeLocation?.endTag)||walk((n.content||n).childNodes)))
 return walk(parseFragment(source,{sourceCodeLocationInfo:true}).childNodes)
}
// ---- comparison ---------------------------------------------------------------------------
function canonicalTree(html,pre=false){
 const out=[]
 const walk=(nodes,inPre,into,inner)=>{
  for(const n of nodes){
   if(n.nodeName==='#text')into.push({text:n.value})
   else if(n.nodeName==='#comment')into.push({comment:n.data})
   else if(n.tagName){
    const tag=ALIASES[n.tagName]||n.tagName
    const attrs=n.attrs.filter(a=>!(a.name==='class'&&!a.value.trim())).map(a=>a.name+'='+(a.name==='class'?a.value.trim().split(/\s+/).sort().join(' '):a.name==='style'?cssText(a.value)+(inner&&unknownStyle(a.value)):a.value)).sort()
    const el={tag,attrs,children:[]}
    walk(n.content?n.content.childNodes:n.childNodes,inPre||tag==='pre',el.children,true)
    into.push(el)
   }
  }
 }
 walk(parseFragment(html).childNodes,pre,out,'')
 return tidy(out,false)
}
function tidy(nodes,inPre){
 // merge texts, collapse insignificant whitespace, unwrap <li><p>x</p></li>
 const merged=[]
 for(const n of nodes){
  if(n.text!=null&&merged.at(-1)?.text!=null)merged.at(-1).text+=n.text
  else merged.push(n.text!=null?{text:n.text}:n)
 }
 const result=[]
 for(const n of merged){
  if(n.text!=null){
   const text=inPre?n.text:n.text.replace(/[ \t\n\r\f]+/g,' ')
   if(text)result.push({text})
  }else if(n.tag){
   let children=tidy(n.children,inPre||n.tag==='pre')
   if(n.tag==='li'){
    const real=children.filter(c=>!(c.text!=null&&!c.text.trim()))
    if(real.length===1&&real[0].tag==='p'&&!real[0].attrs.length)children=real[0].children
   }
   result.push({...n,children})
  }else result.push(n)
 }
 if(!inPre){
  // whitespace next to block boundaries is not rendered
  const isBlock=n=>n?.tag&&(BLOCK_TAGS.has(n.tag)||n.tag==='img'||n.tag==='br')
  for(let i=0;i<result.length;i++){
   const n=result[i]
   if(n.text==null)continue
   if(i===0||isBlock(result[i-1]))n.text=n.text.replace(/^ /,'')
   if(i===result.length-1||isBlock(result[i+1]))n.text=n.text.replace(/ $/,'')
  }
  return result.filter(n=>n.text==null||n.text)
 }
 return result
}
const sameMarkup=(a,b)=>JSON.stringify(canonicalTree(a))===JSON.stringify(canonicalTree(b))

// Tiptap renders single-paragraph list items as <li><p>..</p></li>; publish the common form.
export function tidyOutput(html){ return html.replace(/<li([^>]*)><p>((?:(?!<\/?p[\s>]|<\/?li[\s>]).)*?)<\/p><\/li>/gs,'<li$1>$2</li>') }

function serializeNode(node,schema){
 return tidyLayoutHtml(tidyOutput(getHTMLFromFragment(schema.topNodeType.create(null,node).content,schema)))
}
function stripKeys(json){
 if(Array.isArray(json))return json.map(stripKeys)
 if(!json||typeof json!=='object')return json
 const out={}
 for(const [k,v] of Object.entries(json))if(k!=='olwKey')out[k]=k==='attrs'?Object.fromEntries(Object.entries(v).filter(([a])=>a!=='olwKey')):stripKeys(v)
 return out
}
const fingerprint=node=>JSON.stringify(stripKeys(node.toJSON()))

// ---- segmentation ------------------------------------------------------------------------
function topLevel(html){
 const nodes=parseFragment(html,{sourceCodeLocationInfo:true}).childNodes
 const parts=[]
 let cursor=0
 for(const n of nodes){
  const loc=n.sourceCodeLocation
  if(!loc)continue // implied node with no source
  if(loc.startOffset>cursor)parts.push({type:'junk',start:cursor,end:loc.startOffset})
  const start=Math.max(loc.startOffset,cursor),end=Math.max(loc.endOffset,start)
  let type=n.nodeName==='#text'?'text':n.nodeName==='#comment'?'comment':'element'
  if(type==='element'&&!VOID_TAGS.has(n.tagName)&&!loc.endTag)type='junk' // implicitly closed
  parts.push({type,start,end,tag:n.tagName,data:n.data})
  cursor=end
 }
 if(cursor<html.length)parts.push({type:'junk',start:cursor,end:html.length})
 return parts
}
const isInline=p=>p.type==='text'||(p.type==='element'&&!BLOCK_TAGS.has(p.tag)&&p.tag!=='img')

function gutenbergPairs(parts){
 const stack=[], pairs=new Map()
 for(let i=0;i<parts.length;i++){
  if(parts[i].type!=='comment')continue
  const data=parts[i].data.trim()
  const open=data.match(/^wp:([a-z0-9_-]+(?:\/[a-z0-9_-]+)?)(?:\s+(\{[\s\S]*\}))?\s*(\/)?$/i)
  if(open&&!open[3])stack.push({index:i,name:open[1]})
  if(!data.startsWith('/wp:'))continue
  if(stack.at(-1)?.name===data.slice(4))pairs.set(stack.pop().index,i)
  else stack.length=0
 }
 return pairs
}

function segment(html){
 const parts=topLevel(html), segs=[]
 const pairs=gutenbergPairs(parts)
 let i=0
 while(i<parts.length){
  const p=parts[i]
  if(p.type==='text'&&!html.slice(p.start,p.end).trim()){segs.push({kind:'gap',start:p.start,end:p.end});i++;continue}
  if(isInline(p)){
   // inline run: split classic (wpautop) paragraphs at blank lines
   let j=i
   while(j<parts.length&&isInline(parts[j]))j++
   const start=p.start,end=parts[j-1].end,text=html.slice(start,end)
   const re=/\r?\n[ \t]*\r?\n\s*/g
   let last=0,m
   const pushRun=(a,b)=>{
    const piece=html.slice(start+a,start+b)
    const lead=piece.match(/^\s*/)[0].length,trail=piece.match(/\s*$/)[0].length
    if(lead)segs.push({kind:'gap',start:start+a,end:start+a+lead})
    // wpautop turns a single newline into <br>, which Tiptap would collapse: keep such runs as source
    if(piece.trim())segs.push({kind:/\n/.test(piece.trim())?'raw':'bare',run:true,start:start+a+lead,end:start+b-trail})
    if(trail&&piece.trim())segs.push({kind:'gap',start:start+b-trail,end:start+b})
   }
   while((m=re.exec(text))){pushRun(last,m.index);segs.push({kind:'gap',start:start+m.index,end:start+m.index+m[0].length});last=m.index+m[0].length}
   pushRun(last,text.length)
   i=j;continue
  }
  if(p.type==='comment'){
   const close=pairs.get(i)
   if(close!==undefined){
    // <!-- wp:name --> gap? element gap? <!-- /wp:name --> wraps one editable element
    let k=i+1
    const blank=()=>parts[k]?.type==='text'&&!html.slice(parts[k].start,parts[k].end).trim()
    if(blank())k++
    const el=parts[k]?.type==='element'?k++:-1
    if(blank())k++
    if(el>=0&&k===close){
     const inner=parts[el]
     segs.push({kind:'block',start:inner.start,end:inner.end,wrap:{prefix:html.slice(p.start,inner.start),suffix:html.slice(inner.end,parts[close].end)},outer:[p.start,parts[close].end]})
    }else{
     segs.push({kind:'raw',start:p.start,end:parts[close].end,reason:'unsupported'})
    }
    i=close+1;continue
   }
   segs.push({kind:'raw',start:p.start,end:p.end});i++;continue
  }
  segs.push({kind:p.type==='element'?'block':'raw',start:p.start,end:p.end});i++
 }
 return segs
}

// ---- public API --------------------------------------------------------------------------
// prepare(html, extensions) -> session. Use session.content as the editor content and
// serialize(session, editor.state.doc) instead of editor.getHTML().
export function prepare(html,extensions,adapters={}){
 html=html||''
 const schema=schemaOf(extensions)
 const raw=schema.nodes.olwRaw
 if(!raw)throw Error('fidelityExtensions() missing from editor extensions')
 const entries=new Map(), content=[], warnings=[]
 let lead='', gaps=[], gutenberg=/<!--\s*wp:/.test(html)
 const protect=(source,reason,run)=>{
  const key=nextKey()
  const node=raw.create({source,olwKey:key})
  entries.set(key,{lead,source,run,print:fingerprint(node)})
  content.push(node.toJSON());lead=''
  if(reason)warnings.push(reason)
 }
 for(const seg of segment(html)){
  const source=html.slice(seg.start,seg.end)
  if(seg.kind==='gap'){lead+=source;gaps.push(source);continue}
  if(seg.kind==='raw'){protect(source,seg.reason||(source.trim().startsWith('<!--')?null:'raw'),seg.run);continue}
  const outer=seg.outer?html.slice(seg.outer[0],seg.outer[1]):source
  let nodes,table
  try{
   if(schema.nodes.table&&/<table\b/i.test(source))table=adapters.prepareTable?.(source,{extensions})
   if(adapters.prepareTable&&/<table\b/i.test(source)&&!table)throw Error("unsupported table")
   const markup=table?table.html:seg.kind==='bare'?'<p>'+source+'</p>':source
   nodes=schema.nodeFromJSON(generateJSON(markup,extensions)).content
   const back=nodes.childCount===1?serializeNode(nodes.child(0),schema):null
   const ok=back!=null&&nodes.child(0).type.name!=='olwRaw'&&(table?nodes.child(0).type.name==='table':sameMarkup(markup,back)&&!unclosedFormatting(source))
   if(!ok||(seg.kind==='bare'&&nodes.child(0).type.name!=='paragraph'))nodes=null
  }catch{nodes=null}
  if(!nodes){protect(outer,'unsupported',seg.run);continue}
  const key=nextKey()
  const node=nodes.child(0).type.create({...nodes.child(0).attrs,olwKey:key},nodes.child(0).content,nodes.child(0).marks)
  entries.set(key,{lead,table,original:node,source:outer,print:fingerprint(node),bare:seg.kind==='bare',run:seg.run,wrap:seg.wrap,type:node.type.name,level:node.attrs.level})
  content.push(node.toJSON());lead=''
 }
 const tail=lead
 const count=g=>gaps.filter(x=>x===g).length
 const pool=gaps.filter(g=>(g.match(/\n/g)||[]).length>=(gutenberg?2:1))
 const common=[...pool].sort((a,b)=>count(b)-count(a))[0]
 return {
  html,entries,tail,gutenberg,adapters,separator:common||'\n',
  content:{type:'doc',content:content.length?content:[{type:'paragraph'}]},
  report:{protected:warnings.length,comments:[...entries.values()].filter(e=>!e.type&&e.source.trim().startsWith('<!--')).length,blocks:entries.size}
 }
}

// Attributes of the original delimiter that still apply after a paragraph/heading conversion or a
// level change (colours, anchor, className, metadata ...).
function delimiterAttrs(entry,name){
 const m=entry?.wrap?.prefix.match(/^<!--\s*wp:(?:core\/)?(paragraph|heading)\s+(\{[\s\S]*\})\s*-->/)
 if(!m)return {}
 let attrs
 try{attrs=JSON.parse(m[2])}catch{return {}}
 if(m[1]!==name){
  const [from,to]=name==='heading'?['align','textAlign']:['textAlign','align']
  if(attrs[from]!=null)attrs[to]=attrs[from]
  for(const k of [from,'level','levelOptions','dropCap'])delete attrs[k]
 }
 return attrs
}
// Same escaping as WordPress serializeAttributes(): the JSON must not end the HTML comment.
const delimiterJson=attrs=>JSON.stringify(attrs).replace(/--/g,'\\u002d\\u002d').replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026').replace(/\\"/g,'\\u0022')

// Formatting changes regenerate a block. If its own attributes did not change, keep its start tag
// exactly as written (attribute order, quoting, colours, mso-* declarations).
function keepStartTag(html,entry,node){
 if(!entry?.original||entry.table||entry.bare||entry.type!==node.type.name)return html
 const attrs=n=>JSON.stringify({...n.attrs,olwKey:null})
 if(attrs(entry.original)!==attrs(node))return html
 const source=entry.wrap?entry.source.slice(entry.wrap.prefix.length):entry.source
 const root=s=>parseFragment(s,{sourceCodeLocationInfo:true}).childNodes[0]
 const a=root(source),b=root(html),from=a?.sourceCodeLocation?.startTag,to=b?.sourceCodeLocation?.startTag
 if(!from||!to||a.tagName!==b.tagName)return html
 return source.slice(from.startOffset,from.endOffset)+html.slice(to.endOffset)
}

function gutenbergWrap(node,html,entry){
 const type=node.type.name
 const name={paragraph:'paragraph',heading:'heading'}[type]
 const level=node.attrs.level
 if(entry?.wrap){
  if(type===entry.type&&!(type==='heading'&&level!==entry.level))return entry.wrap.prefix+html+entry.wrap.suffix
 }else if(entry&&!entry.bare)return html // an existing classic (freeform) block stays classic when edited
 if(!name)return html
 const kept=delimiterAttrs(entry,name)
 if(type==='heading'){if(level!==2)kept.level=level;else delete kept.level}
 const attrs=Object.keys(kept).length?' '+delimiterJson(kept):''
 return `<!-- wp:${name}${attrs} -->\n${html}\n<!-- /wp:${name} -->`
}

// For trusted, generated insert-tool HTML whose source the visual schema would discard.
export function insertProtectedHtml(editor,html){
 if(!editor?.isEditable||!editor.schema.nodes.olwRaw||!html)return false
 return editor.chain().focus().insertContent({type:'olwRaw',attrs:{source:html}}).run()
}

// Returns HTML where every untouched block, comment and gap is byte-identical to the input.
export function serialize(session,doc){
 const schema=doc.type.schema, seen=new Set()
 let out='', first=true, afterRun=false
 const empty=doc.childCount===1&&doc.firstChild.type.name==='paragraph'&&!doc.firstChild.content.size&&!doc.firstChild.attrs.olwKey
 if(empty)return session.entries.size?'':session.html
 const last=doc.lastChild
 // StarterKit's trailing node appends an empty paragraph after a final atom or list
 const skip=doc.childCount>1&&last.type.name==='paragraph'&&!last.content.size&&!last.attrs.olwKey?last:null
 doc.forEach(node=>{
  if(node===skip)return
  const key=node.attrs.olwKey
  const entry=key&&!seen.has(key)?session.entries.get(key):null
  if(key)seen.add(key)
  let lead=entry?entry.lead:first?'':session.separator
  // Classic paragraphs are separated only by a blank line. When what stood between two of them was
  // deleted or moved, add one so they do not run together.
  if(afterRun&&entry?.run&&!/\n[ \t]*\r?\n/.test(lead))lead=session.html.includes('\r\n')?'\r\n\r\n':'\n\n'
  afterRun=!!entry?.run
  first=false
  const trailing=entry?.trailing||''
  if(entry&&fingerprint(node)===entry.print){out+=lead+entry.source+trailing;return}
  if(node.type.name==='olwRaw'){out+=lead+node.attrs.source+trailing;return}
  if(entry?.original){
   const patched=patchText(entry.source,entry.original,node)
   if(patched!==null){out+=lead+patched+trailing;return}
  }
  let html=keepStartTag(serializeNode(node,schema),entry,node)
  if(entry?.table&&node.type.name==='table')html=entry.table.restore(html)
  else if(html.includes("data-olw-legacy"))html=stripLegacyMarkers(html)
  if(entry?.bare&&/^<p>(?:(?!<\/?p[\s>]).)*<\/p>$/s.test(html))html=html.slice(3,-4)
  else if(session.gutenberg||entry?.wrap)html=gutenbergWrap(node,html,entry)
  out+=lead+html+trailing
 })
 return out+session.tail
}

// True when serialize() would reproduce the original exactly (nothing edited).
export const unchanged=(session,doc)=>serialize(session,doc)===session.html

export function fidelityMessage(report,t){
 if(!report?.protected)return ''
 return t(`${report.protected} 個區塊保留原始 HTML。雙擊區塊編輯，或按此查看文章原始碼。`,`${report.protected} block(s) retain original HTML. Double-click a block to edit or click here for source mode.`)
}

// ---- image sources -------------------------------------------------------------------------
// Rewrites only the src values of <img> tags and leaves every other byte alone, so a draft
// stored with attachments/<sha256>.png can be hydrated to data URLs for the visual editor and
// dehydrated again without disturbing protected blocks. map(src) returns the new value, or
// null/undefined to keep the tag untouched. Values are decoded on input and encoded on output.
export function mapImageSources(html,map){
 html=html||''
 if(!/<img/i.test(html))return html
 const edits=[]
 const walk=nodes=>{
  for(const n of nodes){
   if(!n.tagName)continue
   if(n.tagName==='img'){
    const at=n.sourceCodeLocation?.attrs?.src, attr=n.attrs.find(a=>a.name==='src')
    if(at&&attr){
     const next=map(attr.value)
     if(next!=null&&next!==attr.value){
      const text=html.slice(at.startOffset,at.endOffset)
      const m=text.match(/^([^\s=]+\s*=\s*)(["']?)/)
      if(m){
       const q=m[2]||(/[\s"'=<>`]|^$/.test(next)?'"':'')
       const value=String(next).replace(/&/g,'&amp;').replace(q==="'"?/'/g:/"/g,q==="'"?'&#39;':'&quot;')
       edits.push({start:at.startOffset,end:at.endOffset,text:m[1]+q+value+q})
      }
     }
    }
   }
   walk((n.content||n).childNodes||[])
  }
 }
 walk(parseFragment(html,{sourceCodeLocationInfo:true}).childNodes)
 let out=html
 for(const e of edits.sort((a,b)=>b.start-a.start))out=out.slice(0,e.start)+e.text+out.slice(e.end)
 return out
}
