import {parseStyle, setStyle, styleString} from './article-tools.js'

export const pictureMarginSides=['top','right','bottom','left']
export const pictureMarginLimit=1000

export function readPictureLayout(style,document){
 const css=document.createElement('span').style
 css.cssText=style??''
 const {display,float}=css
 const margins={}
 const important=new Set()
 for(const [property,value] of parseStyle(style)){
  const sides=property==='margin'?pictureMarginSides:pictureMarginSides.filter(side=>property==='margin-'+side)
  if(!sides.length)continue
  css.cssText=property+': '+value
  const priority=css.getPropertyPriority(property)==='important'
  for(const side of sides){
   const margin=css.getPropertyValue('margin-'+side)
   if(margin&&(priority||!important.has(side)))margins[side]=margin
   if(priority)important.add(side)
  }
 }
 if(float==='left'||float==='right')return {align:float,wrap:true,margins,important}
 let align=''
 if(display==='block'){
  const left=margins.left==='auto',right=margins.right==='auto'
  align=left&&right?'center':left?'right':right?'left':''
 }
 return {align,wrap:false,margins,important}
}

const textGap=(align,side)=>align!==side?'1em':'0'

// Append longhands after the imported shorthand so CSS applies the edited value.
function replaceMargins(style,values){
 const entries=parseStyle(style).filter(([property])=>!Object.hasOwn(values,property))
 for(const [property,value] of Object.entries(values)){
  if(value!=null)entries.push([property,value])
 }
 return styleString(entries)||null
}
const withPriority=(value,layout,side)=>value!=null&&layout.important.has(side)?value+' !important':value

export function positionPicture(style,layout,align,wrap){
 const floating=wrap&&(align==='left'||align==='right')
 const position=setStyle(style,{
  display:align?(floating?'inline':'block'):null,
  float:align?(floating?align:'none'):null
 })
 const horizontal=side=>{
  const current=layout.margins[side]
  if(!align)return null
  if(!floating)return align===side?'0':'auto'
  const inherited=current&&current!=='auto'&&(!layout.align||
   (layout.wrap&&current!==textGap(layout.align,side)&&!(current==='0px'&&layout.align===side)))
  return inherited?current:textGap(align,side)
 }
 return replaceMargins(position,{
  'margin-left':withPriority(horizontal('left'),layout,'left'),
  'margin-right':withPriority(horizontal('right'),layout,'right')
 })
}

export function changePictureMargin(style,layout,side,input){
 if(!pictureMarginSides.includes(side))return style
 const horizontal=side==='left'||side==='right'
 if(horizontal&&!layout.wrap)return style
 const text=String(input).trim()
 const size=Number(text)
 if(text&&(!Number.isInteger(size)||size<0||size>pictureMarginLimit))return style
 const value=text?size+'px':horizontal?textGap(layout.align,side):null
 return replaceMargins(style,{['margin-'+side]:withPriority(value,layout,side)})
}
