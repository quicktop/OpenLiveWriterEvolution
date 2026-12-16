import {parseFragment} from 'parse5'
import {closeHistory} from '@tiptap/pm/history'
import {isAttachment} from './parts.js'

// Existing pictures inside protected (source-preserving) blocks.
// Every edit here is a byte-range patch of the original source: untouched markup,
// comments, whitespace and attribute quoting stay exactly as they were.

const RESPONSIVE_ATTRS=['srcset','sizes','data-srcset','data-sizes']
const GUTENBERG=/^wp:([a-z0-9_-]+(?:\/[a-z0-9_-]+)?)(?:\s+(\{[\s\S]*\}))?\s*(\/)?$/i
const meaningful=node=>node.childNodes?.filter(c=>!(c.nodeName==='#text'&&!c.value.trim()))||[]

// Gutenberg comment pairs (<!-- wp:x --> ... <!-- /wp:x -->) with their exact offsets.
function gutenbergBlocks(root){
 const comments=[]
 const walk=n=>{
  if(n.nodeName==='#comment'&&n.sourceCodeLocation)comments.push(n)
  for(const c of n.childNodes||[])walk(c)
 }
 walk(root)
 comments.sort((a,b)=>a.sourceCodeLocation.startOffset-b.sourceCodeLocation.startOffset)
 const stack=[],blocks=[]
 for(const c of comments){
  const data=c.data.trim(),loc=c.sourceCodeLocation
  const open=data.match(GUTENBERG)
  if(open&&!open[3])stack.push({name:open[1],start:loc.startOffset,end:loc.endOffset})
  else if(data.startsWith('/wp:')){
   if(stack.at(-1)?.name===data.slice(4).trim())blocks.push({...stack.pop(),closeEnd:loc.endOffset})
   else stack.length=0
  }
 }
 return blocks
}

function describe(node,ctx,source,blocks){
 const loc=node.sourceCodeLocation
 const info={figure:null,caption:null,link:null,wrap:null,block:null,picture:null}
 const fig=ctx.figure,figLoc=fig?.sourceCodeLocation
 if(figLoc?.endTag){
  const cls=fig.attrs.find(a=>a.name==='class')?.value||''
  let count=0
  const countImages=n=>{if(n.tagName==='img')count++;for(const c of n.childNodes||[])countImages(c)}
  countImages(fig)
  const cap=fig.childNodes.find(c=>c.tagName==='figcaption')
  info.figure={start:figLoc.startOffset,end:figLoc.endOffset,captionAt:figLoc.endTag.startOffset,wp:/\bwp-block-image\b/.test(cls),shared:count>1}
  if(cap){
   const c=cap.sourceCodeLocation
   if(!c?.endTag)info.figure.locked=true
   else{
    const plain=cap.childNodes.every(x=>x.nodeName==='#text')
    info.caption={start:c.startTag.endOffset,end:c.endTag.startOffset,element:[c.startOffset,c.endOffset],plain,
     html:source.slice(c.startTag.endOffset,c.endTag.startOffset),text:plain?cap.childNodes.map(x=>x.value).join(''):textOf(cap)}
   }
  }
 }
 const a=ctx.anchor,aLoc=a?.sourceCodeLocation
 if(aLoc?.endTag&&aLoc.attrs){
  const kids=meaningful(a)
  info.link={href:a.attrs.find(x=>x.name==='href')?.value??'',loc:aLoc,start:aLoc.startTag.startOffset,startEnd:aLoc.startTag.endOffset,endStart:aLoc.endTag.startOffset,end:aLoc.endTag.endOffset,
   only:kids.length===1&&(kids[0]===node||kids[0]===ctx.picture)}
 }else if(!a){
  const p=ctx.picture?.sourceCodeLocation
  if(!ctx.picture)info.wrap={start:loc.startOffset,end:loc.endOffset}
  else if(p?.endTag)info.wrap={start:p.startOffset,end:p.endOffset}
 }
 const pic=ctx.picture,pLoc=pic?.sourceCodeLocation
 if(pic){
  const sources=[]
  const walk=n=>{
   if(n.tagName==='source'&&n.sourceCodeLocation){
    const v=k=>n.attrs.find(x=>x.name===k)?.value||''
    sources.push({start:n.sourceCodeLocation.startOffset,end:n.sourceCodeLocation.endOffset,srcset:v('srcset'),media:v('media'),type:v('type')})
   }
   for(const c of n.childNodes||[])if(c!==node)walk(c)
  }
  walk(pic)
  info.picture={start:pLoc?.startOffset,end:pLoc?.endOffset,startTag:pLoc?.startTag&&[pLoc.startTag.startOffset,pLoc.startTag.endOffset],
   endTag:pLoc?.endTag&&[pLoc.endTag.startOffset,pLoc.endTag.endOffset],sources}
 }
 const around=blocks.filter(b=>b.start<=loc.startOffset&&b.closeEnd>=loc.endOffset).sort((x,y)=>y.start-x.start)[0]
 if(around)info.block={name:around.name,start:around.start,end:around.end}
 return info
}
function textOf(node){
 if(node.nodeName==='#text')return node.value
 return (node.childNodes||[]).map(textOf).join('')
}

// Keep the exact attribute ranges. An ordinal identifies a single occurrence,
// even in a gallery with repeated URLs. Never render the surrounding HTML.
export function blockPictures(source){
 const root=parseFragment(source,{sourceCodeLocationInfo:true})
 const blocks=gutenbergBlocks(root)
 const out=[]
 function walk(node,ctx){
  if(node.tagName==='img'){
   const attrs=node.attrs,loc=node.sourceCodeLocation
   const value=key=>attrs.find(a=>a.name===key)?.value||''
   const src=value('src')
   if(loc?.attrs?.src&&(isAttachment(src)||/^https:\/\//i.test(src)||/^data:image\/(png|jpeg|gif|webp|avif);base64,/i.test(src))){
    out.push({src,alt:value('alt'),loc,responsive:!!ctx.picture||!!value('srcset')||!!value('data-srcset'),
     srcset:value('srcset')||value('data-srcset'),sizes:value('sizes')||value('data-sizes'),...describe(node,ctx,source,blocks)})
   }
  }
  const tag=node.tagName
  const next=tag==='figure'?{...ctx,figure:node}:tag==='a'?{...ctx,anchor:node}:tag==='picture'?{...ctx,picture:node}:ctx
  for(const child of node.childNodes||[])walk(child,next)
 }
 walk(root,{})
 return out.sort((a,b)=>a.loc.startOffset-b.loc.startOffset)
}

// ---- byte-range edits --------------------------------------------------------------------
function attrEdit(source,loc,tag,name,value,escapeLt=true){
 const at=loc.attrs?.[name]
 const text=at?source.slice(at.startOffset,at.endOffset):''
 const match=text.match(/^([^\s=]+\s*=\s*)(["']?)/)
 const quote=match?(match[2]||(/[\s"'=<>\x60]|^$/.test(value)?'"':'')):'"'
 let safe=value.replace(/&/g,'&amp;')
 if(escapeLt)safe=safe.replace(/</g,'&lt;')
 safe=safe.replace(quote==="'"?/'/g:/"/g,quote==="'"?'&#39;':'&quot;')
 const end=loc.startOffset+1+tag.length
 return {from:at?.startOffset??end,to:at?.endOffset??end,text:(match?.[1]||(at?'':' ')+name+'=')+quote+safe+quote}
}
function attrRemoval(source,loc,name){
 const at=loc.attrs?.[name]
 if(!at)return null
 let from=at.startOffset
 while(from>0&&/\s/.test(source[from-1]))from--
 return {from,to:at.endOffset,text:''}
}
function applyEdits(source,edits){
 const sorted=edits.map((e,seq)=>({...e,seq})).sort((a,b)=>b.from-a.from||b.seq-a.seq)
 for(let i=1;i<sorted.length;i++)if(sorted[i].to>sorted[i-1].from)throw Error('overlap')
 for(const e of sorted)source=source.slice(0,e.from)+e.text+source.slice(e.to)
 return source
}
const escapeText=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')

export function patchPicture(source,index,reference,{src,alt}){
 const pic=blockPictures(source)[index]
 if(!pic||pic.src!==reference||pic.responsive||(!isAttachment(src)&&src!==reference))throw Error('image')
 const edits=[]
 for(const [name,value] of [['src',src],['alt',alt]]){
  if(value==null||value===pic[name])continue
  edits.push(attrEdit(source,pic.loc,'img',name,value))
 }
 return applyEdits(source,edits)
}

// ---- caption, link and alt ---------------------------------------------------------------
// http(s), mailto, tel or a relative/fragment reference; no whitespace, quotes or control chars.
export function safeHref(value){
 const v=String(value??'').trim()
 if(!v||/[\s<>"'`\\\u0000-\u001f\u007f]/.test(v))return false
 const scheme=v.match(/^([a-z][a-z0-9+.-]*):/i)
 return !scheme||/^(https?|mailto|tel)$/i.test(scheme[1])
}

const INLINE=new Set('a abbr b bdi bdo br cite code del dfn em i ins kbd mark q s samp small span strong sub sup time u var'.split(' '))
const INLINE_ATTRS=new Set('class title lang dir'.split(' '))
// Accepts caption HTML only when it is well-formed inline markup that the parser keeps as written.
export function captionHtmlProblem(html){
 const root=parseFragment(html,{sourceCodeLocationInfo:true})
 let problem=null
 const check=(node,from,to)=>{
  let cursor=from
  for(const c of node.childNodes||[]){
   const l=c.sourceCodeLocation
   if(!l||l.startOffset!==cursor){problem='markup';return}
   if(c.nodeName==='#comment'){problem='markup';return}
   // a dropped stray tag merges into the surrounding text node
   if(c.nodeName==='#text'&&/<[a-z\/!?]/i.test(html.slice(l.startOffset,l.endOffset))){problem='markup';return}
   if(c.tagName){
    if(!INLINE.has(c.tagName)){problem='tag';return}
    for(const a of c.attrs){
     const ok=INLINE_ATTRS.has(a.name)||(c.tagName==='a'&&['href','rel','target','hreflang'].includes(a.name))||(c.tagName==='time'&&a.name==='datetime')
     if(!ok||(a.name==='href'&&!safeHref(a.value))){problem='attribute';return}
    }
    if(c.tagName!=='br'){
     if(!l.endTag){problem='markup';return}
     check(c,l.startTag.endOffset,l.endTag.startOffset)
     if(problem)return
    }
   }
   cursor=l.endOffset
  }
  if(cursor!==to)problem='markup'
 }
 check(root,0,html.length)
 return problem
}

// The editable state of one picture, for ExistingDetails.
export function pictureDetails(source,index){
 const pic=blockPictures(source)[index]
 if(!pic)return null
 return {
  src:pic.src,alt:pic.alt,
  caption:pic.caption?{text:pic.caption.text,html:pic.caption.html,plain:pic.caption.plain}:null,
  captionEditable:!!pic.figure&&!pic.figure.locked,captionShared:!!pic.figure?.shared,
  link:pic.link?{href:pic.link.href,removable:pic.link.only}:null,
  linkEditable:!!(pic.link||pic.wrap),
  responsive:pic.responsive,alternatives:alternativesOf(pic),
  block:pic.block?.name||null
 }
}

function destinationEdit(source,pic,linked){
 if(!pic.block||!/(^|\/)image$/.test(pic.block.name))return null
 const text=source.slice(pic.block.start,pic.block.end)
 const m=text.match(/("linkDestination"\s*:\s*")([^"\\]*)"/)
 if(!m)return null
 const want=linked?(m[2]==='none'?'custom':m[2]):'none'
 if(want===m[2])return null
 const from=pic.block.start+m.index+m[1].length
 return {from,to:from+m[2].length,text:want}
}

// changes: {alt, caption (plain text), captionHtml (inline HTML), href}. null/undefined = keep.
// An empty caption removes the <figcaption>; an empty href unwraps a link around just this image.
export function patchDetails(source,index,reference,changes={}){
 const pic=blockPictures(source)[index]
 if(!pic||pic.src!==reference)throw Error('image')
 const {alt,caption,captionHtml,href}=changes
 const edits=[]
 if(alt!=null&&alt!==pic.alt)edits.push(attrEdit(source,pic.loc,'img','alt',String(alt)))
 if(href!=null){
  const value=String(href).trim()
  if(value&&!safeHref(value))throw Error('href')
  if(pic.link){
   if(!value){
    if(!pic.link.only)throw Error('link')
    edits.push({from:pic.link.start,to:pic.link.startEnd,text:''},{from:pic.link.endStart,to:pic.link.end,text:''})
    const d=destinationEdit(source,pic,false);if(d)edits.push(d)
   }else if(value!==pic.link.href)edits.push(attrEdit(source,pic.link.loc,'a','href',value))
  }else if(value){
   if(!pic.wrap)throw Error('link')
   edits.push({from:pic.wrap.start,to:pic.wrap.start,text:'<a href="'+value.replace(/&/g,'&amp;')+'">'},{from:pic.wrap.end,to:pic.wrap.end,text:'</a>'})
   const d=destinationEdit(source,pic,true);if(d)edits.push(d)
  }
 }
 if(caption!=null||captionHtml!=null){
  const html=captionHtml!=null
  const value=html?String(captionHtml):String(caption)
  const current=pic.caption
  const same=current&&(html?value===current.html:value===current.text)
  if(!same&&(value.trim()||current)){
   if(!pic.figure||pic.figure.locked)throw Error('caption')
   if(html&&captionHtmlProblem(value))throw Error('caption-html')
   if(!html&&current&&!current.plain&&value.trim())throw Error('caption-markup')
   const inner=html?value:escapeText(value)
   if(!value.trim())edits.push({from:current.element[0],to:current.element[1],text:''})
   else if(current)edits.push({from:current.start,to:current.end,text:inner})
   else edits.push({from:pic.figure.captionAt,to:pic.figure.captionAt,text:'<figcaption'+(pic.figure.wp||/(^|\/)image$/.test(pic.block?.name||'')?' class="wp-element-caption"':'')+'>'+inner+'</figcaption>'})
  }
 }
 return applyEdits(source,edits)
}

// ---- responsive groups -------------------------------------------------------------------
function alternativesOf(pic){
 const list=[]
 if(pic.srcset)list.push({kind:'srcset',value:pic.srcset})
 if(pic.sizes)list.push({kind:'sizes',value:pic.sizes})
 for(const s of pic.picture?.sources||[])list.push({kind:'source',value:s.srcset,media:s.media,type:s.type})
 return list
}
export function responsiveAlternatives(source,index){
 const pic=blockPictures(source)[index]
 return pic?alternativesOf(pic):[]
}

// Replaces a whole responsive group (<picture> sources, srcset, sizes) by the single edited
// attachment. Only with explicit consent: the alternatives are listed by responsiveAlternatives.
// Comments and markup around (and inside) the group are kept.
export function replaceResponsive(source,index,reference,{src,alt},consent){
 if(consent!==true)throw Error('consent')
 const pic=blockPictures(source)[index]
 if(!pic||pic.src!==reference||!pic.responsive||!isAttachment(src))throw Error('image')
 const edits=[]
 if(pic.picture){
  if(!pic.picture.startTag||!pic.picture.endTag)throw Error('image')
  edits.push({from:pic.picture.startTag[0],to:pic.picture.startTag[1],text:''},{from:pic.picture.endTag[0],to:pic.picture.endTag[1],text:''})
  for(const s of pic.picture.sources)edits.push({from:s.start,to:s.end,text:''})
 }
 for(const name of RESPONSIVE_ATTRS){const r=attrRemoval(source,pic.loc,name);if(r)edits.push(r)}
 edits.push(attrEdit(source,pic.loc,'img','src',src))
 if(alt!=null&&alt!==pic.alt)edits.push(attrEdit(source,pic.loc,'img','alt',alt))
 return applyEdits(source,edits)
}

// The image editor's apply step: plain pictures go through patchPicture, responsive groups
// only through replaceResponsive with consent.
export function patchEdited(source,index,reference,attrs,consent){
 const pic=blockPictures(source)[index]
 if(pic?.responsive)return replaceResponsive(source,index,reference,attrs,consent)
 return patchPicture(source,index,reference,attrs)
}

// ---- editor integration ------------------------------------------------------------------
export function protectedTarget(view,element){
 const item=element?.closest?.('[data-picture-index]')
 const block=item?.closest('.olw-raw')
 if(!block||!view.dom.contains(block))return null
 const pos=view.posAtDOM(block.parentNode,[...block.parentNode.childNodes].indexOf(block))
 const node=view.state.doc.nodeAt(pos),index=Number(item.dataset.pictureIndex)
 if(node?.type.name!=='olwRaw'||view.nodeDOM(pos)!==block)return null
 const pic=blockPictures(node.attrs.source)[index]
 return pic?{pos,index,source:node.attrs.source,...pic}:null
}

// Writes a patched source back as exactly one undo step. Refuses (false) when the block moved
// or changed since target was taken. view only needs {state, dispatch}.
export function applySource(view,target,next){
 const node=view.state.doc.nodeAt(target.pos)
 if(node?.type.name!=='olwRaw'||node.attrs.source!==target.source||typeof next!=='string')return false
 if(next===target.source)return true
 const tr=closeHistory(view.state.tr.setNodeMarkup(target.pos,undefined,{...node.attrs,source:next}))
 view.dispatch(tr.setMeta('olwSourcePatch',{index:target.index}).setMeta('addToHistory',true))
 view.dispatch(closeHistory(view.state.tr))
 return true
}

export async function editingSource(src,images,invoke,profile,originals,choice){
 if(isAttachment(src))return invoke('read_attachment',{src})
 if(/^data:image\/(png|jpeg|gif|webp|avif);base64,/i.test(src))return src
 if(!/^https:\/\//i.test(src))throw Error('image')
 if(originals?.has(src)&&images?.has(src))return images.get(src)
 if(choice==='original'){
  if(!profile?.urls.includes(src)||!['ftp','ftps','sftp'].includes(profile.route))throw Error('outside')
  return invoke('article_original',{url:src,accountId:profile.accountId,confirm:true})
 }
 if(images?.has(src))return images.get(src)
 if(choice!=='web'&&!profile?.urls.includes(src))throw Error('consent')
 return invoke('article_image',{url:src,consent:true})
}
