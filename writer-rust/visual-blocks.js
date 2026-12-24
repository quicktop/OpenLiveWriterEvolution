import {closeHistory} from '@tiptap/pm/history'
import {Fragment} from '@tiptap/pm/model'
import {prepare,serialize} from './fidelity.js'
import {toBlocks} from './gutenberg-blocks.js'

// Keep the original session alive for undo. New keys are unique across sessions.
export function blockAt(editor,session,pos){
 if(editor.isDestroyed||!Number.isInteger(pos)||pos<0||pos>=editor.state.doc.content.size)return null
 const doc=editor.state.doc,node=doc.nodeAt(pos)
 if(!node||!['olwDiv','olwRaw','table'].includes(node.type.name))return null
 const entry=session.entries.get(node.attrs.olwKey)
 const html=serialize({...session,tail:''},doc.copy(Fragment.from(node))).slice(entry?.lead.length||0)
 return {pos,node,html}
}

function parse(editor,session,extensions,html){
 const next=prepare(html,extensions,session.adapters)
 const fragment=editor.schema.nodeFromJSON(next.content).content
 return {next,fragment}
}
export function replaceBlock(editor,session,extensions,target,html){
 if(editor.isDestroyed||!editor.isEditable||editor.view.composing)return false
 const {pos,node}=target,{doc,tr}=editor.state
 if(pos>=doc.content.size||doc.nodeAt(pos)!==node)return false
 if(html===target.html)return true
 if(!html.trim()){
  // Delete only the confirmed node. ProseMirror supplies a paragraph if required.
  const deletion=closeHistory(tr).delete(pos,pos+node.nodeSize)
  if(!deletion.docChanged)return false
  editor.view.dispatch(deletion)
  editor.view.dispatch(closeHistory(editor.state.tr))
  return true
 }
 const {next,fragment}=parse(editor,session,extensions,html)
 const $pos=doc.resolve(pos)
 if(!$pos.parent.canReplace($pos.index(),$pos.index()+1,fragment))return false
 const old=session.entries.get(node.attrs.olwKey)
 const first=next.entries.get(fragment.firstChild.attrs.olwKey)
 if(!first)return false
 first.lead=(old?.lead??(pos?session.separator:''))+first.lead
 // Padding outside the last tag belongs to the edited block.
 const last=next.entries.get(fragment.lastChild.attrs.olwKey)
 if(last)last.trailing=next.tail
 for(const [key,value] of next.entries)session.entries.set(key,value)
 editor.view.dispatch(closeHistory(tr).replaceWith(pos,pos+node.nodeSize,fragment))
 editor.view.dispatch(closeHistory(editor.state.tr))
 return true
}

export function insertBlock(editor,session,extensions,html){
 if(editor.isDestroyed||!editor.isEditable||editor.view.composing||!html.trim())return false
 if(session.gutenberg&&!/<!--\s*\/?wp:/.test(html))html=toBlocks(html)
 const {next,fragment}=parse(editor,session,extensions,html)
 const first=next.entries.get(fragment.firstChild.attrs.olwKey)
 if(!first)return false
 if(editor.state.selection.from>1&&!first.lead)first.lead=session.separator
 for(const [key,value] of next.entries)session.entries.set(key,value)
 return editor.chain().focus().insertContent(next.content.content).run()
}
