import {Node as TiptapNode,Extension,getSchema,generateJSON,getHTMLFromFragment} from '@tiptap/react'
import {tidyLayoutHtml} from './layout-blocks.js'
import {adoptedTable,restoreCopiedTable,restoreInnerTables} from './legacy-tables.js'
import {patchText,TAG} from './source-text.js'
import {toBlock,fromBlock} from './gutenberg-blocks.js'
import {losesIdentity} from './fidelity-anchors.js'
import {parseFragment} from 'parse5'
import {Plugin} from '@tiptap/pm/state'
import {isHistoryTransaction} from '@tiptap/pm/history'
import {ReplaceAroundStep} from '@tiptap/pm/transform'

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

// Which top-level block owns each foreign wrapper after a structural edit. Returns the attributes
// to set so that every wrapper, its metadata and its anchor stay on exactly one block, or null when
// no single block can own one: two wrappers in one block, or a list taken apart into several.
// Edges are mapped so that insertions just outside a block (e.g. StarterKit's trailing paragraph
// during redo) do not count as part of it.
function foreignChanges(tx){
 // History restores keys itself. A grouped undo can rejoin two halves with the same key.
 if(isHistoryTransaction(tx))return []
 if(!tx.steps.some(step=>step instanceof ReplaceAroundStep||step.structure))return []
 // The filter and the append hook ask about the same transaction. It can still grow in between.
 const known=foreignCache.get(tx)
 if(known?.doc===tx.doc&&known.steps===tx.steps.length)return known.changes
 const changes=findForeignChanges(tx)
 foreignCache.set(tx,{doc:tx.doc,steps:tx.steps.length,changes})
 return changes
}
const foreignCache=new WeakMap()
const isForeign=node=>!!node.attrs.olwKey?.startsWith('foreign:')
function findForeignChanges(tx){
 // Without a wrapper there is nothing to own, however long the article is.
 if(!tx.before.content.content.some(isForeign))return []
 const olds=[],news=[],changes=[],steps=tx.steps.map(step=>({from:step.from,to:step.to,map:step.getMap()}))
 // olds: the old blocks that reach into this new one, so neighbours are found without a full scan.
 tx.doc.forEach((node,pos)=>news.push({node,pos,olds:[]}))
 tx.before.forEach((node,offset)=>{
  const key=node.attrs.olwKey,foreign=isForeign(node)
  let start=offset,end=offset+node.nodeSize
  for(const {from,to,map} of steps){
   start=map.map(start,!foreign||to<=start?1:-1)
   end=map.map(end,!foreign||from>=end?-1:1)
  }
  const old={node,key,foreign,parts:partsBetween(news,start,end)}
  for(const part of old.parts)part.olds.push(old)
  olds.push(old)
 })
 for(const old of olds){
  const {node:before,key,parts}=old
  if(!old.foreign||!parts.length)continue
  const owner=foreignOwner(before,key,parts)
  if(!owner)return null
  for(const other of sharing(parts)){
   if(other===old||sameWrapper(old,other))continue
   if(other.foreign)return null
   // The neighbour lives on in a block of its own, or was new and had nothing to lose.
   if(parts.some(p=>p!==owner&&p.node.attrs.olwKey===other.key)||(!other.key&&!owner.node.isTextblock))continue
   if(!before.isTextblock||!other.node.isTextblock||!owner.node.isTextblock||other.node.attrs.id||other.key?.startsWith('named:'))return null
   if(owner.node.attrs.olwKey!==key&&!(FLOW.has(before.type.name)&&FLOW.has(owner.node.type.name)))return null
  }
  const set=(pos,node,name,value)=>{if(name in node.attrs&&node.attrs[name]!==value)changes.push({pos,name,value})}
  // Text that moved to another block takes the look and the anchor of the wrapped block along.
  if(owner.node.attrs.olwKey!==key&&FLOW.has(before.type.name)&&FLOW.has(owner.node.type.name))
   for(const [name,value] of Object.entries(before.attrs))if(name!=='olwKey')set(owner.pos,owner.node,name,value)
  set(owner.pos,owner.node,'olwKey',key)
  for(const part of parts){
   if(part!==owner){
    if(part.node.attrs.olwKey===key)set(part.pos,part.node,'olwKey',null)
    if(before.attrs.id&&part.node.attrs.id===before.attrs.id)set(part.pos,part.node,'id',null)
   }
   part.node.descendants((child,pos)=>{if(child.attrs.olwKey===key)set(part.pos+1+pos,child,'olwKey',null)})
  }
 }
 return changes
}
// Inserting a rule inside a wrapped paragraph leaves the same key on both halves, so joining them again
// takes nothing from another block. A half that was given an anchor of its own no longer counts.
const sameWrapper=(a,b)=>a.key===b.key&&a.node.isTextblock&&b.node.isTextblock&&a.node.attrs.id===b.node.attrs.id
// New blocks overlapping start..end. They are in document order, so the first one is a binary search.
function partsBetween(news,start,end){
 let low=0,high=news.length
 while(low<high){
  const mid=(low+high)>>1
  if(news[mid].pos+news[mid].node.nodeSize>start)high=mid
  else low=mid+1
 }
 let stop=low
 while(stop<news.length&&news[stop].pos<end)stop++
 return news.slice(low,stop)
}
// Every old block that reaches into one of these new blocks, once each.
function* sharing(parts){
 const seen=new Set()
 for(const part of parts)for(const old of part.olds)if(!seen.has(old)){seen.add(old);yield old}
}
function foreignOwner(before,key,parts){
 if(parts.length===1)return parts[0]
 const holder=parts.find(p=>p.node.attrs.olwKey===key)
 if(before.isTextblock){
  if(parts.some(p=>!p.node.isTextblock))return null
  // Enter at the start leaves an empty block behind; the wrapper stays with the text.
  if(holder===parts[0]&&!holder.node.content.size&&parts[1].node.content.size&&[null,key].includes(parts[1].node.attrs.olwKey))return parts[1]
  return holder||parts.find(p=>!p.node.attrs.olwKey)||null
 }
 // Enter on an empty line leaves a list or quote. What remains of it is the owner; when the line was
 // in the middle that is the first half. Taking content out of the wrapper stays ambiguous. (Redo can
 // replay the exit together with text typed after it, so a filled line alone proves nothing.)
 const same=parts.filter(p=>p.node.type===before.type),size=node=>node.textBetween(0,node.content.size,'','\ufffc').length
 if(!parts.every(p=>same.includes(p)||(p.node.isTextblock&&!p.node.content.size))&&same.reduce((n,p)=>n+size(p.node),0)<size(before))return null
 return same.length===1||(same.length===2&&same[0]===parts[0]&&same[1]===parts.at(-1))?same[0]:null
}

// Keeps a hidden identity on top-level nodes. It is never rendered or parsed, so pasted
// HTML cannot forge it, and it is dropped on split so the new half counts as new content.
// Emits 'olwProtected' when an edit is refused, so the page can say why nothing happened.
const BlockKey=Extension.create({
 name:'olwBlockKey',
 addGlobalAttributes:()=>[{types:'*',attributes:{olwKey:{default:null,keepOnSplit:false,rendered:false,parseHTML:()=>null}}}],
 addProseMirrorPlugins(){
  const {editor}=this
  return [new Plugin({
   filterTransaction(tx){
    const changes=foreignChanges(tx)
    if(changes!==null&&!losesIdentity(tx,changes))return true
    editor.emit('olwProtected',{})
    return false
   },
   appendTransaction(transactions,_oldState,state){
    const tr=state.tr
    transactions.forEach((tx,index)=>{
     for(const {pos,name,value} of foreignChanges(tx)||[]){
      const at=transactions.slice(index+1).reduce((p,later)=>later.mapping.map(p,1),pos)
      const node=tr.doc.nodeAt(at)
      if(node&&name in node.attrs&&node.attrs[name]!==value)tr.setNodeAttribute(at,name,value)
     }
    })
    return tr.docChanged?tr:null
   }
  })]
 }
})

// Keeps attributes WordPress themes and Gutenberg rely on (class, style, id ...) on common blocks.
const PreserveAttributes=Extension.create({
 name:'olwPreserveAttributes',
 addGlobalAttributes:()=>[{
  types:['paragraph','heading','blockquote','bulletList','orderedList','listItem','codeBlock','horizontalRule','image'],
  attributes:Object.fromEntries(PRESERVED.map(name=>[name,{default:null,keepOnSplit:name!=='id',parseHTML:e=>e.getAttribute(name),renderHTML:a=>{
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
 return declarations(value).filter(d=>!cssText(d)).sort().join(';')
}
// Splits a style value at the semicolons outside quotes and parentheses.
const declarations=value=>(value||'').match(/(?:"[^"]*"|'[^']*'|\((?:"[^"]*"|'[^']*'|[^)"'])*\)|[^;])+/g)?.map(d=>d.trim()).filter(Boolean)||[]
// Tags the parser ignores, such as an end tag that was never opened. They are not in the tree, so
// comparing markup cannot notice them.
function droppedTags(source){
 const out=[]
 const add=(from,to)=>out.push(...(source.slice(from,to).match(TAG)||[]))
 const walk=(node,at,end)=>{
  for(const n of node.childNodes){
   const loc=n.sourceCodeLocation
   if(!loc)continue
   add(at,n.nodeName==='#text'?loc.endOffset:loc.startOffset)
   if(loc.startTag)walk(n.content||n,loc.startTag.endOffset,loc.endTag?.startOffset??loc.endOffset)
   at=Math.max(at,loc.endOffset)
  }
  add(at,end)
 }
 walk(parseFragment(source,{sourceCodeLocationInfo:true}),0,source.length)
 return out
}
// A stray </span> or </o:p> has no effect. A stray </div> may close a wrapper of the page.
const harmless=tag=>{const m=tag.match(/^<\/([a-z][^\s>\/]*)/i)?.[1].toLowerCase();return !!m&&!BLOCK_TAGS.has(m)&&!/^(?:html|head|body|t[drh]|tbody|thead|tfoot|caption|col|colgroup)$/.test(m)}
const FORMATTING=new Set('a b big code em font i nobr s small strike strong tt u'.split(' '))
// <p><b>x</p>: the open tag also formats what follows, so regenerating the block would change it.
function unclosedFormatting(source){
 const walk=nodes=>nodes.some(n=>n.tagName&&((FORMATTING.has(n.tagName)&&!n.sourceCodeLocation?.endTag)||walk((n.content||n).childNodes)))
 return walk(parseFragment(source,{sourceCodeLocationInfo:true}).childNodes)
}
// The editor writes text-align before the other declarations; its position has no meaning.
const alignFirst=css=>{const list=declarations(css),at=list.findIndex(d=>/^text-align\s*:/i.test(d));return at<1?css:[...list.splice(at,1),...list].join('; ')+(/;\s*$/.test(css)?';':'')}
// ---- comparison ---------------------------------------------------------------------------
function canonicalTree(html,pre=false){
 const out=[]
 const walk=(nodes,inPre,into,inner)=>{
  for(const n of nodes){
   if(n.nodeName==='#text')into.push({text:n.value})
   else if(n.nodeName==='#comment')into.push({comment:n.data})
   else if(n.tagName){
    const tag=ALIASES[n.tagName]||n.tagName
    const attrs=n.attrs.filter(a=>!(a.name==='class'&&!a.value.trim())).map(a=>a.name+'='+(a.name==='class'?a.value.trim().split(/\s+/).sort().join(' '):a.name==='style'?alignFirst(cssText(a.value))+(inner&&unknownStyle(a.value)):a.value)).sort()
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
   // <p><b> </b>x: the browser never shows a space at the start of a line, and the editor drops it
   if(BLOCK_TAGS.has(n.tag))while(FORMATTING.has(children[0]?.tag)&&!children[0].attrs.length&&!children[0].children.length)children.shift()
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
// Nested protected blocks render as editor previews. Restore their exact source
// only after the table and layout serializers have finished rewriting markup.
function restoreProtectedBlocks(node,html){
 const sources=[]
 node.descendants(child=>{if(child.type.name==='olwRaw')sources.push(child.attrs.source)})
 if(!sources.length)return html
 let out='',offset=0,index=0
 function walk(parent){
  for(const child of parent.childNodes||[]){
   if(child.tagName==='div'&&child.attrs.some(a=>a.name==='data-olw-raw')){
    const {startOffset,endOffset}=child.sourceCodeLocation
    out+=html.slice(offset,startOffset)+sources[index++]
    offset=endOffset
   }else walk(child)
  }
 }
 walk(parseFragment(html,{sourceCodeLocationInfo:true}))
 if(index!==sources.length)throw new Error('Cannot match protected HTML blocks to their previews')
 return out+html.slice(offset)
}
function stripKeys(json){
 if(Array.isArray(json))return json.map(stripKeys)
 if(!json||typeof json!=='object')return json
 const out={}
 for(const [k,v] of Object.entries(json))if(k!=='olwKey')out[k]=k==='attrs'?Object.fromEntries(Object.entries(v).filter(([a])=>a!=='olwKey')):stripKeys(v)
 return out
}
const fingerprint=node=>JSON.stringify(stripKeys(node.toJSON()))

// Blocks whose content is interchangeable, so only their tags differ after a conversion.
const FLOW=new Set(['paragraph','heading'])
const isList=type=>type==='bulletList'||type==='orderedList'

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

// Text edits keep stray inline end tags; everything else the parser dropped must stay protected,
// and so must a run made only of such tags: it would show up as an empty paragraph.
function keepsDropped(source,seg,node){
 const tags=droppedTags(source)
 return tags.every(harmless)&&!(tags.length&&seg.kind==='bare'&&!node.content.size)
}

// Lists, quotes and pictures of the WordPress editor open as plain HTML when writing them again
// gives the same block; any other one stays protected.
function openBlock(source,schema,extensions){
 const markup=fromBlock(source)
 if(markup===null||unclosedFormatting(source)||droppedTags(source).length)return null
 try{
  const nodes=schema.nodeFromJSON(generateJSON(markup,extensions)).content
  const back=nodes.childCount===1?toBlock(serializeNode(nodes.child(0),schema)):null
  return back!==null&&sameMarkup(source,back)?nodes:null
 }catch{return null}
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
  let nodes,table,block=false
  const plain=seg.wrap?openBlock(outer,schema,extensions):null
  try{
   if(plain){nodes=plain;block=true}else{
   if(schema.nodes.table&&/<table\b/i.test(source))table=adapters.prepareTable?.(source,{extensions,wrap:seg.wrap})
   if(adapters.prepareTable&&/<table\b/i.test(source)&&!table)throw Error("unsupported table")
   const markup=table?table.html:seg.kind==='bare'?'<p>'+source+'</p>':source
   nodes=schema.nodeFromJSON(generateJSON(markup,extensions)).content
   const back=nodes.childCount===1?serializeNode(nodes.child(0),schema):null
   const ok=back!=null&&nodes.child(0).type.name!=='olwRaw'&&(table?nodes.child(0).type.name==='table':sameMarkup(markup,back)&&!unclosedFormatting(source)&&keepsDropped(source,seg,nodes.child(0)))
   if(!ok||(seg.kind==='bare'&&nodes.child(0).type.name!=='paragraph'))nodes=null
   }
  }catch{nodes=null}
  if(!nodes){protect(outer,'unsupported',seg.run);continue}
  const key=(seg.wrap&&!block&&foreignWrap(seg.wrap,nodes.child(0).type.name)?'foreign:':/"(?:metadata|anchor)"\s*:/.test(seg.wrap?.prefix||'')||ownsText(seg.wrap,source,nodes.child(0))?'named:':'')+nextKey()
  // Gutenberg aligns with a class. Show it as the alignment so the toolbar can see and change it.
  const align=seg.wrap&&FLOW.has(nodes.child(0).type.name)&&nodes.child(0).attrs.textAlign===null&&nodes.child(0).attrs.class?.match(/(?:^|\s)has-text-align-(left|center|right|justify)(?!\S)/)?.[1]
  const node=nodes.child(0).type.create({...nodes.child(0).attrs,...(align?{textAlign:align}:{}),olwKey:key},nodes.child(0).content,nodes.child(0).marks)
  entries.set(key,{lead,table,original:node,source:outer,print:fingerprint(node),bare:seg.kind==='bare',run:seg.run,wrap:block?undefined:seg.wrap,block,alignClass:!!align,type:node.type.name,level:node.attrs.level})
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
const delimiterJson=attrs=>JSON.stringify(attrs).replace(/\\\\/g,'\\u005c').replace(/--/g,'\\u002d\\u002d').replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026').replace(/\\"/g,'\\u0022')

// Sets, replaces or removes one attribute of a start tag and leaves the rest of it as written.
function setAttribute(tag,name,value){
 const loc=parseFragment(tag,{sourceCodeLocationInfo:true}).childNodes[0]?.sourceCodeLocation?.attrs?.[name]
 if(!value)return loc?tag.slice(0,loc.startOffset).trimEnd()+tag.slice(loc.endOffset):tag
 const q=loc&&/^[^\s=]+\s*=\s*'/.test(tag.slice(loc.startOffset,loc.endOffset))?"'":'"'
 const text=name+'='+q+value.replace(/&/g,'&amp;').replaceAll(q,q==='"'?'&quot;':'&#39;')+q
 if(loc)return tag.slice(0,loc.startOffset)+text+tag.slice(loc.endOffset)
 return tag.replace(/^<[^\s>\/]+/,m=>m+' '+text)
}
const attribute=(tag,name)=>parseFragment(tag).childNodes[0]?.attrs.find(a=>a.name===name)?.value||''
function alignTag(tag,align,byClass){
 const isAlign=d=>/^text-align\s*:/i.test(d)
 const list=declarations(attribute(tag,'style')),at=list.findIndex(isAlign)
 if(at>=0||(align&&!byClass)){
  const rest=list.filter(d=>!isAlign(d))
  if(align&&!byClass)rest.splice(at<0?rest.length:at,0,'text-align: '+align)
  tag=setAttribute(tag,'style',rest.join(';'))
 }
 if(byClass){
  const old=attribute(tag,'class').split(/\s+/).filter(Boolean),name=align&&'has-text-align-'+align
  const next=old.filter(c=>!/^has-text-align-/.test(c)||c===name)
  if(name&&!next.includes(name))next.push(name)
  if(next.join(' ')!==old.join(' '))tag=setAttribute(tag,'class',next.join(' '))
 }
 return tag
}
// Inner source of an entry, without the Gutenberg delimiters.
const ownSource=entry=>entry.bare?'<p>'+entry.source+'</p>':entry.wrap?entry.source.slice(entry.wrap.prefix.length,entry.source.length-entry.wrap.suffix.length):entry.source
const ownAttrs=node=>JSON.stringify(Object.entries({...node.attrs,olwKey:null,textAlign:null,level:null}).filter(([,v])=>v!=null&&v!==false).sort())

// Regenerates an edited block but reuses what the edit did not touch: the start tag as written
// (attribute order, quoting, colours, mso-* declarations) and, for alignment and heading level
// changes, the text as well. from is the entry of the block, or of the
// block it was split from.
function regenerate(node,schema,from,own,wrapped){
 const html=serializeNode(node,schema),type=node.type.name
 const align=node.attrs.textAlign
 const byClass=wrapped&&(!from||from.alignClass||from.original.attrs.textAlign==null)
 const root=s=>parseFragment(s,{sourceCodeLocationInfo:true}).childNodes[0]
 const b=root(html),to=b?.sourceCodeLocation?.startTag
 if(!to)return html
 let tag=html.slice(to.startOffset,to.endOffset),rest=html.slice(to.endOffset)
 const flow=FLOW.has(type)&&FLOW.has(from?.type)
 if(from&&(from.type===type||flow)){
  const source=ownSource(from),a=root(source),start=a?.sourceCodeLocation?.startTag
  if(!start)return html
  const written=source.slice(start.startOffset,start.endOffset)
  if(ownAttrs(from.original)===ownAttrs(node)&&(a.tagName===b.tagName||flow)){
   tag=a.tagName===b.tagName?written:'<'+b.tagName+written.slice(a.tagName.length+1)
   if(align!==from.original.attrs.textAlign)tag=alignTag(tag,align,byClass)
  }else{
   // the browser rewrote the style; put back the declarations it does not know
   const known=declarations(from.original.attrs.style),mine=declarations(node.attrs.style)
   const lost=[...mine,...(from.type===type?declarations(attribute(written,'style')).filter(d=>!known.includes(d)&&!mine.includes(d)):[])].filter(d=>unknownStyle(d))
   if(lost.length)tag=setAttribute(tag,'style',[...declarations(attribute(tag,'style')),...lost].join(';'))
   if(byClass&&(align||from.alignClass))tag=alignTag(tag,align,true)
  }
  const end=a.sourceCodeLocation.endTag
  if(own&&flow&&from.type===type&&end){
   const before=from.original.type.schema===schema?from.original:schema.nodeFromJSON(from.original.toJSON())
   const patched=patchText(source,before,before.type.create(before.attrs,node.content))
   if(patched!==null)rest=patched.slice(start.endOffset,patched.length-(source.length-end.startOffset))+'</'+b.tagName+'>'
  }
 }else if(byClass&&align)tag=alignTag(tag,align,true)
 // A split inherits the source styling, but its anchor still belongs to the first block.
 if(flow&&!own&&attribute(tag,'id'))tag=setAttribute(tag,'id',null)
 return tag+rest
}

// Paragraph/heading delimiters may be rewritten when the block type or alignment changes.
// Any other wrapper (Custom HTML, freeform, more, plugin blocks) stays as written.
const flowWrap=wrap=>/^<!--\s*wp:(?:core\/)?(?:paragraph|heading)(?:\s|-->)/i.test(wrap?.prefix||'')
const foreignWrap=(wrap,type)=>FLOW.has(type)?!flowWrap(wrap):
 type==='blockquote'?!/^<!--\s*wp:(?:core\/)?quote(?:\s|-->)/i.test(wrap.prefix):
 type==='codeBlock'?!/^<!--\s*wp:(?:core\/)?code(?:\s|-->)/i.test(wrap.prefix):
 isList(type)&&!/^<!--\s*wp:(?:core\/)?list(?:\s|-->)/i.test(wrap.prefix)
// Tables and layout blocks have no foreign: key and keep their id only in the source. Mark those in a
// custom wrapper or with an anchor, so that text is not pulled out of them unnoticed.
const ownsText=(wrap,source,node)=>!node.isTextblock&&!node.isAtom&&node.type.name!=='blockquote'&&!isList(node.type.name)&&
 (!!wrap&&!/^<!--\s*wp:(?:core\/)?table(?:\s|-->)/i.test(wrap.prefix)||!!attribute(source,'id'))
// from: see regenerate(). own tells whether it is the block's own entry.
function gutenbergWrap(node,html,from,own){
 const type=node.type.name,wrap=from?.wrap
 const plain=!FLOW.has(type)?toBlock(html):null
 const level=node.attrs.level,align=node.attrs.textAlign??null
 const realign=FLOW.has(type)&&(from?from.alignClass||from.original.attrs.textAlign==null:true)&&align!==(from?.original.attrs.textAlign??null)
 if(own&&wrap&&foreignWrap(wrap,from.type))return wrap.prefix+html+wrap.suffix
 if(own&&wrap&&!realign&&type===from.type&&!(type==='heading'&&level!==from.level))return wrap.prefix+html+wrap.suffix
 if(!FLOW.has(type))return plain??html
 // the look of the code or list block it was converted from
 if(from&&!FLOW.has(from.type))html=html.replace(/^(<\w+) class="wp-block-[^"]*"/,'$1')
 const kept=delimiterAttrs(from,type)
 // half of a split block: same look, but not the same named or bound block
 if(!own){delete kept.metadata;delete kept.anchor}
 if(type==='heading'){if(level!==2)kept.level=level;else delete kept.level}
 if(realign){
  const typography=kept.style?.typography
  const [target,key]=typography?.textAlign!=null?[typography,'textAlign']:[kept,type==='heading'?'textAlign':'align']
  if(align)target[key]=align
  else delete target[key]
 }
 const attrs=Object.keys(kept).length?' '+delimiterJson(kept):''
 const same=own&&wrap&&type===from.type
 const before=same?wrap.prefix.match(/\s*$/)[0]:'\n',after=same?wrap.suffix.match(/^\s*/)[0]:'\n'
 return `<!-- wp:${type}${attrs} -->${before}${html}${after}<!-- /wp:${type} -->`
}

// For trusted, generated insert-tool HTML whose source the visual schema would discard.
export function insertProtectedHtml(editor,html){
 if(!editor?.isEditable||!editor.schema.nodes.olwRaw||!html)return false
 return editor.chain().focus().insertContent({type:'olwRaw',attrs:{source:html}}).run()
}

// Returns HTML where every untouched block, comment and gap is byte-identical to the input.
export function serialize(session,doc){
 const schema=doc.type.schema, seen=new Set()
 let out='', first=true, afterRun=false, origin=null
 // A table keeps the source of the block it came from, wherever it is now and whichever post that was.
 const findTable=prefix=>{
  for(const {table} of session.entries.values()){const found=table?.model?.prefix===prefix?table.model:table?.inner?.get(prefix);if(found)return found}
  return adoptedTable(prefix)
 }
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
  // A new block that looks exactly like the one before it is the other half of a split.
  if(entry)origin=entry.original&&!entry.table&&!entry.block?entry:null
  else if(!origin||origin.type!==node.type.name||!(node.attrs.class||node.attrs.style||node.attrs.id)||ownAttrs(origin.original)!==ownAttrs(node))origin=null
  // With a rule between the halves there is no origin; the anchor still belongs to the first one.
  if(!entry&&!origin&&key&&node.attrs.id&&node.attrs.id===session.entries.get(key)?.original?.attrs.id)node=node.type.create({...node.attrs,id:null},node.content,node.marks)
  let lead=entry?entry.lead:first?'':session.separator
  // The first wrapped block had nothing in front of it until text was moved out above it.
  if(!first&&!lead&&entry?.wrap&&key===session.content.content[0].attrs?.olwKey)lead=session.separator
  // Classic paragraphs are separated only by a blank line. When what stood between two of them was
  // deleted or moved, add one so they do not run together.
  if(afterRun&&entry?.run&&!/\n[ \t]*\r?\n/.test(lead))lead=session.html.includes('\r\n')?'\r\n\r\n':'\n\n'
  afterRun=!!entry?.run
  first=false
  const trailing=entry?.trailing||''
  if(entry&&fingerprint(node)===entry.print){out+=lead+entry.source+trailing;return}
  if(node.type.name==='olwRaw'){
   const own=node.attrs.source
   out+=lead+(!entry&&session.gutenberg&&/^\s*<[a-z]/i.test(own)?'<!-- wp:html -->\n'+own+'\n<!-- /wp:html -->':own)+trailing;return
  }
  if(entry?.original){
   const patched=patchText(entry.source,entry.original,node)
   if(patched!==null){out+=lead+patched+trailing;return}
  }
  // an existing classic (freeform) block stays classic when edited
  const wrapped=!!entry?.wrap||!!entry?.block||(session.gutenberg&&(!entry||!!entry.bare))
  let html=entry?.block?serializeNode(node,schema):regenerate(node,schema,origin,!!entry,wrapped&&FLOW.has(node.type.name))
  if(entry?.table&&node.type.name==='table')html=entry.table.restore(html,findTable).replace(/(<t[dh](?:\s[^<>]*)?>)(?:<p><\/p>){2,}(?=<\/t[dh]>)/g,'$1')
  else if(html.includes("data-olw-legacy"))html=node.type.name==='table'?restoreCopiedTable(html,findTable,session.gutenberg):restoreInnerTables(html,findTable)
  if(html.includes('data-olw-raw'))html=restoreProtectedBlocks(node,html)
  if(entry?.bare&&/^<p>(?:(?!<\/?p[\s>]).)*<\/p>$/s.test(html))html=html.slice(3,-4)
  else if(wrapped&&!/^\s*<!--/.test(html))html=gutenbergWrap(node,html,entry?.block?null:entry||origin,!!entry)
  out+=lead+html+trailing
 })
 return out+session.tail
}

// True when serialize() would reproduce the original exactly (nothing edited).
export const unchanged=(session,doc)=>serialize(session,doc)===session.html

export const protectedMessage=t=>t('這個動作會拆散或合併有專屬設定的區塊，因此沒有執行。可切換到原始碼模式調整。','This would break up or merge a custom block that has its own settings, so nothing was changed. You can do it in source mode.')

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
