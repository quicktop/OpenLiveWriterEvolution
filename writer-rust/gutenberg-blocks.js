import {parseFragment} from 'parse5'

// Official WordPress block markup for what the visual editor writes.
// toBlock(html) turns one element into the markup the WordPress editor itself would save, with its
// <!-- wp:... --> delimiters, or returns null when that block type cannot hold the content.
// fromBlock(source) goes the other way: plain HTML the visual editor can open.
// Callers must check that toBlock() gives the source back before they rely on fromBlock().

const LIST={ul:'bullet',ol:'ordered'}
const BLOCKS=new Set('address article aside blockquote center details dialog dir div dl fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr iframe main menu nav object ol p pre script section style table ul video audio canvas embed svg math noscript template'.split(' '))
const SIZE=/^\d+(?:\.\d+)?(?:px|%)?$/

const parse=html=>parseFragment(html,{sourceCodeLocationInfo:true}).childNodes
const attrsOf=el=>Object.fromEntries(el.attrs.map(a=>[a.name,a.value]))
const only=(attrs,...names)=>Object.keys(attrs).every(name=>names.includes(name))
const quote=value=>value.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/\u00a0/g,'&nbsp;')
const blank=n=>n.nodeName==='#text'&&!/[^ \t\r\n\f]/.test(n.value)
const wrap=(name,attrs,html)=>`<!-- wp:${name}${Object.keys(attrs).length?' '+JSON.stringify(attrs):''} -->\n${html}\n<!-- /wp:${name} -->`
const has=(node,test)=>(node.childNodes||[]).some(n=>test(n)||has(n,test))
const inline=nodes=>!nodes.some(n=>n.nodeName==='#comment'||BLOCKS.has(n.tagName)||has(n,c=>c.nodeName==='#comment'||BLOCKS.has(c.tagName)))
const outer=(el,html)=>html.slice(el.sourceCodeLocation.startOffset,el.sourceCodeLocation.endOffset)
const inner=(el,html)=>{const {startTag,endTag,endOffset}=el.sourceCodeLocation;return startTag?html.slice(startTag.endOffset,endTag?.startOffset??endOffset):''}
const range=(nodes,html)=>nodes.length?html.slice(nodes[0].sourceCodeLocation.startOffset,nodes.at(-1).sourceCodeLocation.endOffset):''

function flow(el,html){
 const attrs=attrsOf(el),heading=el.tagName!=='p'
 if(!only(attrs,'style','class')||!inline(el.childNodes))return null
 const align=attrs.style?.match(/^\s*text-align:\s*(left|center|right|justify);?\s*$/)?.[1]
 if(attrs.style&&!align)return null
 const own=(attrs.class||'').split(/\s+/).filter(c=>c&&c!=='wp-block-heading'),drop=!heading&&own.includes('has-drop-cap')
 if(own.some(c=>c!=='has-drop-cap'))return null
 const level=Number(el.tagName[1]),names=[...(heading?['wp-block-heading']:[]),...(drop?['has-drop-cap']:[]),...(align?['has-text-align-'+align]:[])]
 const data={...(heading&&align?{textAlign:align}:{}),...(heading&&level!==2?{level}:{}),...(!heading&&align?{align}:{}),...(drop?{dropCap:true}:{})}
 return wrap(heading?'heading':'paragraph',data,`<${el.tagName}${names.length?` class="${names.join(' ')}"`:''}>${inner(el,html)}</${el.tagName}>`)
}
// The text of an item or cell: one plain paragraph stands for its content.
const emptyLines=nodes=>nodes.every(n=>n.tagName==='p'&&!n.childNodes.length)
const text=(nodes,html)=>emptyLines(nodes)?'':nodes.length===1&&nodes[0].tagName==='p'&&nodes[0].attrs.every(a=>a.name==='class'&&a.value==='has-drop-cap')?inner(nodes[0],html):range(nodes,html)
function item(li,html){
 if(li.attrs.length)return null
 const nodes=li.childNodes.filter(n=>!blank(n)||n===li.childNodes[0]),at=nodes.findIndex(n=>LIST[n.tagName])
 const own=at<0?li.childNodes:li.childNodes.slice(0,li.childNodes.indexOf(nodes[at])),lists=at<0?[]:nodes.slice(at)
 const real=own.filter(n=>!blank(n))
 const paragraphs=real.length>0&&real.every(n=>n.tagName==='p'&&inline(n.childNodes))
 if(!paragraphs&&!inline(own)||lists.some(n=>!LIST[n.tagName]))return null
 const nested=lists.map(n=>list(n,html))
 if(nested.includes(null))return null
 return `<!-- wp:list-item -->\n<li>${paragraphs?text(real,html):range(own,html).trimEnd()}${nested.join('\n\n')}</li>\n<!-- /wp:list-item -->`
}
function list(el,html){
 const attrs=attrsOf(el),ordered=el.tagName==='ol',start=attrs.start
 if(!only(attrs,...(ordered?['start']:[]))||(start!=null&&!/^-?\d{1,9}$/.test(start)))return null
 const nodes=el.childNodes.filter(n=>!blank(n))
 if(!nodes.length||nodes.some(n=>n.tagName!=='li'))return null
 const items=nodes.map(n=>item(n,html))
 if(items.includes(null))return null
 const from=start!=null&&Number(start)!==1?Number(start):null
 return wrap('list',{...(ordered?{ordered:true}:{}),...(from==null?{}:{start:from})},
  `<${el.tagName}${from==null?'':` start="${from}"`} class="wp-block-list">${items.join('\n\n')}</${el.tagName}>`)
}
function quoted(el,html){
 const nodes=el.childNodes.filter(n=>!blank(n))
 if(el.attrs.length||!nodes.length)return null
 const blocks=[]
 for(let i=0;i<nodes.length;i++){
  // a protected block in the quote keeps its own delimiters
  const name=nodes[i].nodeName==='#comment'&&nodes[i].data.match(/^ wp:([\w/-]+) (?![\s\S]*\/$)/)?.[1]
  const end=name?nodes.findIndex((n,at)=>at>i&&n.nodeName==='#comment'&&n.data===` /wp:${name} `):-1
  blocks.push(end<0?block(nodes[i],html):range(nodes.slice(i,end+1),html))
  if(end>0)i=end
 }
 return blocks.includes(null)?null:wrap('quote',{},`<blockquote class="wp-block-quote">${blocks.join('\n\n')}</blockquote>`)
}
function code(el,html){
 const attrs=attrsOf(el),child=el.childNodes[0]
 if(!only(attrs,'class')||el.childNodes.length!==1||child.tagName!=='code'||child.attrs.length||has(child,n=>n.nodeName!=='#text'))return null
 // WordPress would run [shortcodes] in the code when the post is shown.
 return wrap('code',{},`<pre class="wp-block-code"><code>${inner(child,html).replaceAll('[','&#91;')}</code></pre>`)
}
function image(el,html){
 const link=el.tagName==='a'?el:null,img=link?link.childNodes[0]:el
 if(link&&(link.childNodes.length!==1||img?.tagName!=='img'||!only(attrsOf(link),'href','target','rel')))return null
 const a=attrsOf(img),size={}
 if(!only(a,'src','alt','title','width','height')||!a.src)return null
 for(const key of ['width','height']){
  if(!a[key])continue
  if(!SIZE.test(a[key]))return null
  size[key]=/\d$/.test(a[key])?a[key]+'px':a[key]
 }
 if(size.height?.endsWith('%'))return null
 if(size.width)size.height??='auto'
 const sized=Object.keys(size).length>0,style=Object.entries(size).map(([k,v])=>k+':'+v).join(';')
 const tag=`<img src="${quote(a.src)}" alt="${quote(a.alt||'')}"${sized?` style="${style}"`:''}${a.title?` title="${quote(a.title)}"`:''}/>`
 const start=link?html.slice(link.sourceCodeLocation.startTag.startOffset,link.sourceCodeLocation.startTag.endOffset):''
 return wrap('image',{...size,...(link?{linkDestination:'custom'}:{})},`<figure class="wp-block-image${sized?' is-resized':''}">${link?start+tag+'</a>':tag}</figure>`)
}
// Content no other block can hold becomes a Custom HTML block. Delimiters inside it would end it early;
// those of blocks that are complete without them go, any other keeps the content as it is.
const STATIC='paragraph|heading|list|list-item|quote|code|preformatted|verse|pullquote|separator|spacer|table|image|html|more|nextpage|buttons|button|columns|column|group|details'
function customHtml(html){
 const plain=html.replace(new RegExp(`<!-- wp:(?:${STATIC})(?: \\{[^>]*\\})? /?-->\\n?|\\n?<!-- /wp:(?:${STATIC}) -->`,'g'),'')
 return /<!--\s*\/?wp:/.test(plain)?null:wrap('html',{},plain)
}
// The WordPress table block has no widths or cell styles, so such a table becomes a Custom HTML block.
function table(el,html){
 const automatic=e=>{const a=attrsOf(e);return only(a,'style')&&(!a.style||/^\s*min-width:\s*[\d.]+px;?\s*$/.test(a.style))}
 const custom=()=>customHtml(outer(el,html))
 const nodes=el.childNodes.filter(n=>!blank(n))
 if(!automatic(el))return custom()
 let out=''
 for(const part of nodes){
  if(part.tagName==='colgroup'){
   if(part.attrs.length||part.childNodes.some(n=>!blank(n)&&!(n.tagName==='col'&&automatic(n))))return custom()
   continue
  }
  if(!['thead','tbody','tfoot'].includes(part.tagName)||part.attrs.length)return custom()
  out+=`<${part.tagName}>`
  for(const row of part.childNodes.filter(n=>!blank(n))){
   if(row.tagName!=='tr'||row.attrs.length)return custom()
   out+='<tr>'
   for(const cell of row.childNodes.filter(n=>!blank(n))){
    const a=attrsOf(cell)
    if(!['td','th'].includes(cell.tagName)||!only(a,'colspan','rowspan')||has(cell,n=>n.nodeName==='#comment'||n.tagName==='table'))return custom()
    const spans=['colspan','rowspan'].filter(k=>a[k]&&a[k]!=='1').map(k=>` ${k}="${quote(a[k])}"`).join('')
    out+=`<${cell.tagName}${spans}>${text(cell.childNodes.filter(n=>!blank(n)),html)}</${cell.tagName}>`
   }
   out+='</tr>'
  }
  out+=`</${part.tagName}>`
 }
 return out?wrap('table',{hasFixedLayout:true},`<figure class="wp-block-table"><table class="has-fixed-layout">${out}</table></figure>`):custom()
}
function block(el,html){
 const tag=el.tagName
 if(!tag||!el.sourceCodeLocation)return null
 if(tag==='p'||/^h[1-6]$/.test(tag))return flow(el,html)
 if(LIST[tag])return list(el,html)
 if(tag==='blockquote')return quoted(el,html)
 if(tag==='pre')return code(el,html)
 if(tag==='img'||tag==='a')return image(el,html)
 if(tag==='table')return table(el,html)
 if(tag==='hr')return only(attrsOf(el),'class')?wrap('separator',{},'<hr class="wp-block-separator has-alpha-channel-opacity"/>'):null
 return null
}
export function toBlock(html){
 const nodes=parse(html).filter(n=>!blank(n))
 if(nodes.length!==1||!nodes[0].tagName)return null
 return block(nodes[0],html)??customHtml(outer(nodes[0],html))
}
/** Gives every plain element of an HTML snippet its delimiters; the rest stays as written. */
export function toBlocks(html){
 let out='',at=0
 for(const n of parse(html)){
  const made=n.sourceCodeLocation&&n.tagName&&n.tagName!=='a'?block(n,html):null
  if(!made)continue
  out+=html.slice(at,n.sourceCodeLocation.startOffset)+made
  at=n.sourceCodeLocation.endOffset
 }
 return out+html.slice(at)
}

const PLAIN={ul:/^wp-block-list$/,ol:/^wp-block-list$/,blockquote:/^wp-block-quote$/,pre:/^wp-block-code$/,hr:/^wp-block-separator has-alpha-channel-opacity$/,p:/^has-text-align-(\w+)$/}
for(const level of [1,2,3,4,5,6])PLAIN['h'+level]=/^wp-block-heading(?: has-text-align-(\w+))?$/
/** Plain HTML of a list, quote or picture block as WordPress saves it, or null for other blocks. */
export function fromBlock(source){
 if(!/^<!--\s*wp:(?:list|quote|image)[\s]/.test(source))return null
 return source.replace(/<!-- wp:[^>]*? -->\s?|\s?<!-- \/wp:[a-z/-]+ -->/g,'')
  .replace(/^<figure class="wp-block-image(?: is-resized)?">([\s\S]*)<\/figure>$/,'$1')
  .replace(/<([a-z][a-z1-6]*)((?:\s[^<>]*?)?) class="([^"]*)"/g,(all,tag,before,name)=>{
   const found=PLAIN[tag]?.exec(name)
   return found?'<'+tag+before+(found[1]?` style="text-align: ${found[1]}"`:''):all
  })
  .replace(/(<img [^<>]*?) style="(?:width:([\d.]+(?:px|%)))?;?(?:height:([\d.]+px|auto))?"/g,(all,before,width,height)=>
   before+(width?` width="${width.replace('px','')}"`:'')+(height&&height!=='auto'?` height="${height.replace('px','')}"`:''))
}
