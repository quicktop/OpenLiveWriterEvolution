import {Selection} from '@tiptap/pm/state'

// A block picture stays selected after insertion, so the next one would replace it.
export function leavePicture(editor){
 const {selection,doc,tr}=editor?.state??{}
 if(selection?.node?.type.name!=='image')return
 const next=Selection.findFrom(doc.resolve(selection.to),1,true)
 if(next)editor.view.dispatch(tr.setSelection(next))
}

const escapeAttribute=value=>String(value??'').replace(/[&"<>]/g,c=>({
 '&':'&amp;','"':'&quot;','<':'&lt;','>':'&gt;'
})[c])

export function mediaHtml(item){
 let url
 try{url=new URL(item?.url)}catch{return ''}
 if(url.protocol!=='https:'||url.username||url.password||url.hash)return ''
 return `<img src="${escapeAttribute(url.href)}" alt="${escapeAttribute(item.alt)}">`
}

export function cropRect(width,height,ratio,zoom,x,y){
 const w=Math.max(1,Math.floor(Math.min(width,height*ratio)/zoom))
 const h=Math.max(1,Math.floor(Math.min(height,width/ratio)/zoom))
 return {x:Math.round((width-w)*x/100),y:Math.round((height-h)*y/100),w,h}
}
