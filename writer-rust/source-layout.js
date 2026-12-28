import {StateField,StateEffect,EditorState} from '@codemirror/state'
import {invertedEffects,isolateHistory} from '@codemirror/commands'
import {normalize,sourceChange} from './format.js'
import {formatHtml} from './source-tools.js'

// Track synthetic whitespace and exceptional line endings in CodeMirror's LF
// coordinates. Only editing inside a gap makes its displayed whitespace real.
// CodeMirror maps newer inverse effects through earlier inverse changes when
// joining composition events. Restore only lost gaps, in the joined coordinates.
function mapGap(g,changes){
 if(touched(g,changes))return undefined
 return {...g,from:changes.mapPos(g.from,1),to:changes.mapPos(g.to,-1)}
}
const restore=StateEffect.define({map:mapGap})
function touched(g,changes){
 let hit=false
 changes.iterChangedRanges((a,b)=>{if(a<g.to&&b>g.from)hit=true})
 return hit
}
const gaps=StateField.define({
 create:()=>[],
 update(list,tr){
  const restored=tr.effects.filter(e=>e.is(restore)).map(e=>e.value)
  const kept=tr.docChanged?list.map(g=>mapGap(g,tr.changes)).filter(Boolean):list
  return restored.length?kept.concat(restored).sort((a,b)=>a.from-b.from):kept
 }
})
function crosses(tr){
 return tr.docChanged&&tr.startState.field(gaps).some(g=>touched(g,tr.changes))
}
function translate(list,pos,reverse){
 let shift=0
 for(const g of list){
  const start=reverse?g.from-shift:g.from
  if(pos<start||(!reverse&&pos===start))break
  const length=g.to-g.from, original=g.original==='\r\n'?1:g.original.length
  if(pos<start+(reverse?original:length))return reverse?g.from:start-shift
  shift+=length-original
 }
 return pos+(reverse?shift:-shift)
}
export const toRaw=(state,pos)=>translate(state.field(gaps,false)||[],pos,false)
export const toDisplay=(state,pos)=>translate(state.field(gaps,false)||[],pos,true)

export function sourceLayout(raw,readable=true){
 const text=normalize(raw),list=[]
 const newline=raw.match(/\r\n?|\n/)?.[0]||'\n'
 let display=raw
 if(readable&&text.length>=240&&/<[a-z]/i.test(text)){
  const candidates=[]
  const result=formatHtml(text,{onBreak(a,b,ws){
   if(/^[ \t]*$/.test(text.slice(a,b)))candidates.push({a,b,ws})
  }})
  let delta=0
  let start=0,cursor=0
  // Keep existing line breaks and hand-written indentation. A packed line may
  // coexist with regular lines in the same post (for example, a pasted table).
  if(result.ok)for(const line of text.split('\n')){
   const end=start+line.length, first=cursor
   while(cursor<candidates.length&&candidates[cursor].b<=end)cursor++
   if(line.length>=240&&cursor-first>=2)for(const {a,b,ws} of candidates.slice(first,cursor)){
    const original=text.slice(a,b)
    list.push({from:a+delta,to:a+delta+ws.length,original})
    delta+=ws.length-original.length
   }
   start=end+1
  }
  if(list.length){
   display=sourceChange(raw,{iterChanges(emit){
    let offset=0
    for(const g of list){
     const start=g.from-offset
     emit(start,start+g.original.length,0,0,{sliceString:()=>newline+' '.repeat(g.to-g.from-1)})
     offset+=g.to-g.from-g.original.length
    }
   }})
  }
 }
 // History only retains LF. Keep the default even when the last break is
 // deleted, and restore other endings with the same effects as indentation.
 if(display.includes('\r')){
  const count=list.length
  let extra=0
  for(const match of display.matchAll(/\r\n?|\n/g)){
   const from=match.index-extra,original=match[0]
   if(original!==newline)list.push({from,to:from+1,original})
   extra+=original.length-1
  }
  if(list.length!==count)list.sort((a,b)=>a.from-b.from)
 }
 return {
  doc:normalize(display),
  extensions:[gaps.init(()=>list),
   EditorState.transactionExtender.of(tr=>crosses(tr)&&!tr.isUserEvent('input.type.compose')?{annotations:isolateHistory.of('full')}:null),
   invertedEffects.of(tr=>tr.docChanged?tr.startState.field(gaps)
    .filter(g=>touched(g,tr.changes)).map(g=>restore.of(g)):[])],
  update(u){
   const active=u.state.field(gaps)
   const doc=u.state.doc
   if(!active.length)return doc.sliceString(0,doc.length,newline)
   let out='',cursor=0
   for(const g of active){
    out+=doc.sliceString(cursor,g.from,newline)+g.original
    cursor=g.to
   }
   return out+doc.sliceString(cursor,doc.length,newline)
  }
 }
}
