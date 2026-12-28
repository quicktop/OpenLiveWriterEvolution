import {bindPreviewLinks,previewLinks} from './hyperlinks.js'
import {protectedTarget,patchEdited,patchDetails,applySource,editingSource} from './existing-images.js'
import {closeHistory} from '@tiptap/pm/history'
const AccountTransfer=React.lazy(()=>import('./AccountTransfer.jsx').then(m=>({default:m.AccountTransfer})))
import {runAutomaticReleaseCheck} from './diagnostics.js'
import {DOMSerializer} from '@tiptap/pm/model'
const Diagnostics=React.lazy(()=>import('./Diagnostics.jsx').then(m=>({default:m.Diagnostics})))
import {ImageWorkflow} from './ImageWorkflow'
import {workflowOptions} from './image-workflow'
const SiteLibrary=React.lazy(()=>import('./SiteLibrary.jsx').then(m=>({default:m.SiteLibrary})))
import {StorageStatus} from './StorageStatus.jsx'
import {EditingTools,useEditingStatus} from './EditingTools.jsx'
import {editing} from './editing-tools.js'
import {EditorExperience} from './EditorExperience'
import {sourceExtensions,sourceSearchLanguage} from './editor-experience'
import {syncSettings} from './portable-settings.js'
import {ResizeHandle} from './Workspace.jsx'
const ImageManager=React.lazy(()=>import('./ImageManager.jsx').then(m=>({default:m.ImageManager})))
import {optimizeClipboard} from './image-optimizer.js'
import {newToWriter} from './fresh-paste.js'
const Organizer=React.lazy(()=>import('./Organizer.jsx'))
const ExportPost=React.lazy(()=>import('./ExportPost.jsx').then(m=>({default:m.ExportPost})))
const Related=React.lazy(()=>import('./Related.jsx').then(m=>({default:m.Related})))
import {handleSnippetShortcut} from './related.js'
import React,{useState,useEffect,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import {invoke} from '@tauri-apps/api/core'
import {getCurrentWindow} from '@tauri-apps/api/window'
import {EditorContent,useEditor} from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import {EditorView,basicSetup} from 'codemirror'
import {html as htmlLanguage} from '@codemirror/lang-html'
import DOMPurify from 'dompurify'
import cloudIcon from "./writer-cloud.svg"
import {Plus,Search,Save,PenLine,CodeXml,Eye,ImagePlus,FileText} from 'lucide-react'
import {sourceLayout} from './source-layout'
import {preview,normalize} from './format'
import './style.css'
import './fidelity.css'
import {layoutExtensions} from './layout-blocks.js'
import './layout-blocks.css'
import {tableAdvancedExtensions} from './table-advanced.js'
import {prepareTable,legacyTableExtensions} from './legacy-tables.js'
import {HtmlBlockEditor} from './HtmlBlockEditor.jsx'
import {blockPreview} from './html-block-preview.js'
import {BlockTemplates} from './BlockTemplates.jsx'
import {blockAt,replaceBlock,insertBlock} from './visual-blocks.js'
import './dialog.css'
import './workspace-layout.css'
import {Modal,Picture,autoPaste,originalStore,readFile,loadImage} from './Picture.jsx'
import {Settings,Columns2,Files,LayoutGrid,History,Library,Images,ImageDown,Database,FolderPen,ChevronDown,
 FileInput,ArchiveRestore,KeyRound,Activity,Scaling,CloudUpload,SlidersHorizontal} from 'lucide-react'
import {Preferences} from './Preferences.jsx'
import {PictureEffects} from './PictureEffects.jsx'
import {preferences,imagePreferences,exportStem,clipboardOptions,exportClipboardCopy} from './preferences.js'
import {cachePrefs,resolveImage,downloadArticleImages,useArticleImages,usePreviewImages,forDisplay,showWebImages,observeImages} from './ArticleImages.jsx'
import {ArticleCenter} from './ArticleCenter.jsx'
import {SplitEditor} from './SplitEditor.jsx'
import {resolveImages,isAttachment,splitImages} from './parts'
const ArticleTools=React.lazy(()=>import('./ArticleTools.jsx').then(m=>({default:m.ArticleTools})))
import {Properties} from './Properties.jsx'
import {InsertTools} from './InsertTools.jsx'
import {insertProtectedHtml} from './fidelity'
import {preparePaste,pasteSource} from './office-paste'
import {MediaBrowser} from './MediaBrowser.jsx'
import {leavePicture} from './media-browser.js'
import {captureReadingPosition,restoreReadingPosition,annotateReadingPositions} from './reading-position.js'
import {ImageCache,ArticleOriginals} from './ImageCache.jsx'
const ArticleBatch=React.lazy(()=>import('./ArticleBatch.jsx').then(m=>({default:m.ArticleBatch})))
import {ExistingDetails,ResponsiveConsent} from './ExistingDetails.jsx'
import {PublicationLog} from './PublicationLog.jsx'
import {tableExtensions,TABLE_PROPERTIES_EVENT} from './article-tools'
const LegacyImport=React.lazy(()=>import('./LegacyImport.jsx').then(m=>({default:m.LegacyImport})))
import {cleanOfficePaste} from './toolbar'

import {Accounts} from './Accounts.jsx'
import {PictureBatch} from './PictureBatch.jsx'
import {useAutosave,AutosaveStatus,ConflictBar,RecoveryDialog,HistoryPanel} from './Autosave.jsx'
import {EditorToolbar} from './EditorToolbar.jsx'
import {visualExtensions} from './toolbar'
import {prepare,serialize,fidelityExtensions,fidelityMessage,protectedMessage,starterKitOptions} from './fidelity'
import {PostProperties} from './PostProperties.jsx'
import {Publish} from './Publish.jsx'

import {Ribbon} from './Ribbon.jsx'
import {useTabs,DraftTabs} from './Tabs.jsx'
import {WritingSidebar,Shortcuts} from './WritingSidebar.jsx'
import {matchShortcut} from './writing'
const ThemePreview=React.lazy(()=>import('./ThemePreview.jsx').then(m=>({default:m.ThemePreview})))
import {themed} from './theme-preview'
const SourceTools=React.lazy(()=>import('./SourceTools.jsx').then(m=>({default:m.SourceTools})))
const Templates=React.lazy(()=>import('./Templates.jsx').then(m=>({default:m.Templates})))
import {Preflight} from './Preflight.jsx'
import {Staging} from './Staging.jsx'
import {Capture} from './Capture.jsx'
const SiteManager=React.lazy(()=>import('./SiteManager.jsx').then(m=>({default:m.SiteManager})))
const TransferManager=React.lazy(()=>import('./TransferManager.jsx').then(m=>({default:m.TransferManager})))
const Backup=React.lazy(()=>import('./Backup.jsx').then(m=>({default:m.Backup})))
const Maintenance=React.lazy(()=>import('./Maintenance.jsx').then(m=>({default:m.Maintenance})))

const blank=()=>({id:'',revision:0,updated:0,title:'',html:''})
const clean=(s,config)=>DOMPurify.sanitize(s,config)
const readImage=src=>invoke('read_attachment',{src})
const resolveHtml=html=>resolveImages(html,readImage)
const storeImage=src=>isAttachment(src)?src:invoke('save_attachment',{src})
function Preview({html,css,images,t,web,reading=false}){
 const [body,set]=useState('')
 // With `web` (reading preview, Article Center) pictures are updated in place, so loading never
 // reloads the frame. That needs allow-same-origin; scripts stay off and the CSP is unchanged.
 const live=reading||!!web,inline=live?null:images
 const bindImages=usePreviewImages(web)
 useEffect(()=>{
  let current=true
  const source=reading?annotateReadingPositions(normalize(html)):html
  resolveHtml(source).catch(()=>source).then(v=>{if(current)set(preview(reading?previewLinks(v):forDisplay(v,inline),clean))})
  return ()=>{current=false}
 },[html,inline,reading])
 return <iframe title="Preview" onLoad={live?e=>{if(reading)bindPreviewLinks(e.currentTarget.contentDocument,t);bindImages(e.currentTarget)}:undefined} data-olw-reading-preview={reading?'true':undefined} sandbox={live?'allow-same-origin':''} srcDoc={css?themed(body,css):body}/>
}
async function fromClipboard(file){
 if(file.size>12*1024*1024)throw Error('too-large')
 const original=await readFile(file)
 return persistClipboard(original,newToWriter(invoke,original,file.name))
}
import {compatibleFormat,siteAutoPaste,originalError,ORIGINAL_DAMAGED,LIBRARY_DAMAGED} from './picture-tools.js'
function pasteImageError(e,t){
 const code=originalError(e)
 if(code===ORIGINAL_DAMAGED)return t('保留的原圖已損壞。請從原始檔重新插入圖片。','The retained original is damaged. Insert the picture from its source file.')
 if(code===LIBRARY_DAMAGED)return t('文章資料庫已損壞。請開啟「備份與還原」檢查資料完整性。','The article database is damaged. Open “Backups and restore” to check data integrity.')
 if(code)return t('暫時無法讀取保留的原圖，請稍後再試。','Could not read the retained original. Try again shortly.')
 return ''
}
// `isNew` is only passed for clipboard files. Embedded HTML images may be edited pictures copied
// from an article, so their source stays unknown.
async function persistClipboard(original,isNew){
 const site=imagePreferences().siteId||localStorage.writerAccount
 const options=await workflowOptions(site,await clipboardOptions(site))
 options.format=compatibleFormat(options.format,siteAutoPaste(localStorage,site))
 const {format,quality,width,stripExif,linkOriginal}=options
 let src=original
 if(!options.original){
 src=options.presetId===''?original:await autoPaste(original,site,{...(options.presetId===undefined?{}:{presetId:options.presetId}),format:format==='auto'||options.targetKB?'png':format,quality,...(width?{width}:options.workflowId?{width:8192}:{})},isNew)
 if(format==='auto'||options.targetKB){
   if(/^data:image\/(gif|avif);/.test(src)){
     const img=await loadImage(src),canvas=document.createElement('canvas')
     if(img.naturalWidth*img.naturalHeight>20000000)throw Error('too-large')
     canvas.width=img.naturalWidth;canvas.height=img.naturalHeight
     canvas.getContext('2d').drawImage(img,0,0)
     src=canvas.toDataURL()
   }
   src=await optimizeClipboard(src,options)
   if(src!==original)await originalStore().remember(src,original,undefined,{isNew})
 }else if(src===original&&(width||stripExif||!src.startsWith('data:image/png;')||format!=='png')){
   if(/^data:image\/(gif|avif);/.test(src)){
     const img=await loadImage(src),canvas=document.createElement('canvas')
     if(img.naturalWidth*img.naturalHeight>20000000)throw Error('too-large')
     canvas.width=img.naturalWidth;canvas.height=img.naturalHeight
     canvas.getContext('2d').drawImage(img,0,0)
     src=canvas.toDataURL()
   }
   src=await invoke('process_picture',{request:{src,format,quality,width}})
   await originalStore().remember(src,original,undefined,{isNew})
 }
 }
 const path=await storeImage(src)
 const originalPath=original===src?path:await storeImage(original)
 const href=linkOriginal?originalPath:null
 try{await exportClipboardCopy(invoke,path,{...options,exportName:exportStem(options.exportName,path,document.querySelector('.title')?.value)})}catch{window.dispatchEvent(new Event('copy-failed'))}
 return {src:path,href}
}
const ArticleImage=Image.extend({
 // Loading hints belong only to the live view, never the serialized article.
 addNodeView(){return ({node})=>{
   const spec=node.type.spec.toDOM(node)
   const image=spec[0]==='a'?spec[2]:spec
   if(isAttachment(node.attrs.src))image[1]={loading:'lazy',decoding:'async',...image[1]}
   return DOMSerializer.renderSpec(document,spec)
 }},

 addAttributes(){return {...this.parent(),original:{default:null,rendered:false,
   parseHTML:img=>{const href=img.parentElement?.getAttribute('href');return img.parentElement?.tagName==='A'&&isAttachment(href)?href:null}}}},
 renderHTML(props){
   const image=this.parent(props),href=props.node.attrs.original
   return href&&isAttachment(href)?['a',{href},image]:image
 }
})
const linkedImage=(src,href)=>{const img='<img src="'+src+'" alt="">';return href?'<a href="'+href+'">'+img+'</a>':img}
const originalLink=href=>href?'<a href="'+href+'">Original</a>':''
const imagePaste=onError=>EditorView.domEventHandlers({paste(e,view){
       const f=e.clipboardData?.files[0]
       if(!f?.type.startsWith('image/')||e.clipboardData.getData('text/plain'))return false
       e.preventDefault()
       fromClipboard(f).then(({src,href})=>{if(!view.destroyed)view.dispatch(view.state.replaceSelection(linkedImage(src,href)))}).catch(onError)
       return true
     }})
function Source({t,readable,value,change,wrap,onError}){

 const host=useRef(null)
 useEffect(()=>{
   const layout=sourceLayout(value,readable)
   const view=new EditorView({parent:host.current,doc:layout.doc,extensions:[layout.extensions,basicSetup,sourceSearchLanguage(t),...sourceExtensions,htmlLanguage(),...(wrap?[EditorView.lineWrapping]:[]),
     imagePaste(onError),EditorView.updateListener.of(update=>{
     if(update.docChanged){ change(layout.update(update)) }
   })]})
   return ()=>view.destroy()
 },[])
 return <div ref={host} className="source"/>
}
function Visual({value,change,t,toSource,bind,web,articleBatch}){
 const {images}=web
 const loaded=useRef(web);loaded.current=web
 const [request,askPicture]=useState(null)
 const reading=useRef(false)
 const [target,picture]=useState(null)
 const [details,describeImage]=useState(null)
 const [responsive,confirmResponsive]=useState(null)
 const file=useRef(null), [warning,setWarning]=useState(''), [pending,setPending]=useState(false)
 const [paste,choosePaste]=useState(null)
 const [batch,showBatch]=useState(false)
 const [{extensions,session}]=useState(()=>{
   const extensions=[StarterKit.configure(starterKitOptions),ArticleImage.configure({allowBase64:true}),...visualExtensions,...tableExtensions,...tableAdvancedExtensions,...legacyTableExtensions,...layoutExtensions,...fidelityExtensions(t,blockPreview)]
   return {extensions,session:prepare(value,extensions,{prepareTable})}
 })
 const editor=useEditor({
   extensions,
   content:session.content,
   onUpdate:({editor})=>change(serialize(session,editor.state.doc)),
   editorProps:{
     handleClickOn:(view,pos,node,nodePos,event,direct)=>{
       if(!direct||!view.editable||node.type.name!=='image')return false
       editor.commands.setNodeSelection(nodePos)
       return true
     },
     handleDOMEvents:{
      click(view,event){
       if(!view.editable||!event.target.closest?.('.existing-edit,.existing-details'))return false
       const img=protectedTarget(view,event.target)
       if(!img)return false
       event.preventDefault();editImage(event.target.closest('.existing-details')?{...img,action:'details'}:img);return true
      },
      dblclick(view,event){
       const card=event.target.closest?.('.olw-raw')
       if(view.editable&&card&&!event.target.closest('.existing-picture')){
        const pos=view.posAtDOM(card.parentNode,[...card.parentNode.childNodes].indexOf(card))
        editor.emit('olwEditHtml',{pos})
        return true
       }
       if(!view.editable||event.target.tagName!=='IMG')return false
       const img=protectedTarget(view,event.target)
       if(img){event.preventDefault();editImage(img);return true}
       for(let el=event.target;el&&el!==view.dom;el=el.parentElement){
        const pos=view.posAtDOM(el.parentNode,[...el.parentNode.childNodes].indexOf(el))
        const node=view.state.doc.nodeAt(pos)
        if(node?.type.name==='image'&&view.nodeDOM(pos)===el){
         event.preventDefault();editImage({...node.attrs,pos});return true
        }
       }
       return false
      }},
     handlePaste:(view,e)=>{
       const html=e.clipboardData?.getData('text/html')||''
       if(html&&e.clipboardData.getData('text/plain')&&!html.includes('data-pm-slice=')){
         choosePaste({html,text:e.clipboardData.getData('text/plain')})
         return true
       }
       if(/data:image\//i.test(html)&&(!e.clipboardData.files.length||e.clipboardData.getData('text/plain'))){
         const sanitized=clean(cleanOfficePaste(html),{FORBID_TAGS:['style','iframe','object','svg','math','form'],FORBID_ATTR:['srcset']})
         insertEmbedded(sanitized)
         return true
       }
       const img=Array.from(e.clipboardData?.files||[]).find(f=>f.type.startsWith('image/'))
       if(!img)return false
       const text=e.clipboardData.getData('text/plain')
       if(text&&e.clipboardData.getData('text/html'))return false
       if(text)return editor.commands.insertContent({type:'text',text})
       insert(img,true);return true
     },
     handleDrop:(_,e)=>!!e.dataTransfer?.files.length,
     transformPastedHTML:s=>clean(cleanOfficePaste(s),{FORBID_TAGS:['style','iframe','object','svg','math','form']})
   }
 })
 const local=src=>isAttachment(src)||src?.startsWith('data:image/')
 const failed=e=>setWarning(pasteImageError(e,t)||t('無法讀寫圖片。請確認檔案完整、輸出小於 12 MB 且磁碟有足夠空間。','Cannot read or save this image. Check the file, 12 MB limit and available space.'))
 async function editImage(img,choice,config=loaded.current){
   if(reading.current||editor.isDestroyed)return
   setWarning('')
   if(img.action==='copyUrl'||img.action==='folder'){
     try{
       if(img.action==='folder'){
         if(!isAttachment(img.src))return setWarning(t('此圖片沒有本機附件。','This picture has no local attachment.'))
         await invoke('reveal_attachment',{src:img.src})
       }else{
         if(!isAttachment(img.src)&&!/^https?:\/\//i.test(img.src))return setWarning(t('內嵌圖片沒有網址。','Embedded images have no URL.'))
         await navigator.clipboard.writeText(img.src)
       }
     }catch{setWarning(t('圖片操作失敗，請檢查附件或剪貼簿。','Could not access the file or clipboard.'))}
     return
   }
   if(img.action==='details'){
     const node=editor.state.doc.nodeAt(img.pos)
     if(node?.type.name==='olwRaw')describeImage({...img,node})
     else if(node?.type.name==='image'){
       // Serialize only this image, including its original Gutenberg wrapper, if any.
       const entry=session.entries.get(node.attrs.olwKey)
       const source=serialize({...session,tail:''},editor.state.doc.copy(editor.state.doc.content.cut(img.pos,img.pos+node.nodeSize))).slice(entry?.lead.length||0)
       describeImage({...img,index:0,node,source})
     }
     return
   }
   if(img.responsive&&!img.single&&img.action!=='saveAs'){confirmResponsive(img);return}
   const {images,profile,originals}=config
   const transfer=profile?.urls.includes(img.src)&&['ftp','ftps','sftp'].includes(profile.route)&&!originals?.has(img.src)
   if(!choice&&!local(img.src)&&/^https:\/\//i.test(img.src)&&(transfer||!images?.has(img.src))){
     askPicture({img,config,route:transfer?profile.route.toUpperCase():null});return
   }
   reading.current=true
   setPending(true)
   try{
     const node=editor.state.doc.nodeAt(img.pos)
     const prefs=cachePrefs()
     const readImage=(name,args)=>name==='article_original'
      ?invoke(name,{...args,cache:prefs.enabled,limitMb:prefs.limitMb})
      :name==='article_image'?resolveImage(args.url,{accountId:profile?.accountId,mode:'prefer',prefs}).then(r=>r.src):invoke(name,args)
     const src=await editingSource(img.src,images,readImage,profile,originals,choice)
     if(!editor.isDestroyed){askPicture(null);picture({...img,src,node,reference:img.src})}
   }catch{
     if(choice)askPicture(prev=>prev&&{...prev,error:true})
     else failed()
   }finally{reading.current=false;setPending(false)}
 }
 async function insertEmbedded(html){
   setWarning('');setPending(true)
   try{
     const parts=splitImages(html)
     for(let i=1;i<parts.length;i+=2){
       if(!isAttachment(parts[i])){
         const {src,href}=await persistClipboard(parts[i])
         parts[i]=src
         if(href)parts[parts.length-1]+=originalLink(href)
       }
     }
     if(!editor.isDestroyed&&editor.isEditable)editor.view.pasteHTML(parts.join(''),new ClipboardEvent('paste'))
   }catch(e){failed(e)}finally{setPending(false)}
 }
 async function insert(f,pasted=false){
   if(!f||editor.isDestroyed||!editor.isEditable)return
   if(!/^image\/(png|jpeg|webp|gif|avif)$/.test(f.type)||f.size>12*1024*1024){failed();return}
   setWarning('');setPending(true)
   try{
     const {src,href}=pasted?await fromClipboard(f):{src:await storeImage(await readFile(f))}
     if(!editor.isDestroyed){
       // Leave a text caret after the image so the next paste cannot replace it.
       editor.chain().focus().insertContent([{type:'image',attrs:{src,alt:f.name,original:href||null}},{type:'paragraph'}]).run()
     }
   }catch(e){failed(e)}finally{setPending(false)}
 }
 const [block,setBlock]=useState(null)
 useEffect(()=>{
   if(!editor)return
   const edit=({pos})=>setBlock(blockAt(editor,session,pos))
   editor.on('olwEditHtml',edit)
   return ()=>editor.off('olwEditHtml',edit)
 },[editor,session])
 // Say why a key did nothing; the next real edit clears the message.
 const [refused,setRefused]=useState(false)
 useEffect(()=>{
   if(!editor)return
   const show=()=>setRefused(true),hide=()=>setRefused(false)
   editor.on('olwProtected',show);editor.on('update',hide)
   return ()=>{editor.off('olwProtected',show);editor.off('update',hide)}
 },[editor])
 const [capturing,capture]=useState(false)
 useEffect(()=>{
   if(!editor)return
   bind({editor,editImage,insertBlock:html=>insertBlock(editor,session,extensions,html),image:()=>file.current.click(),batch:()=>showBatch(true),capture:()=>capture(true)})
   return ()=>bind(null)
 },[editor])
 useEffect(()=>{showWebImages(editor,images,t,{released:web.released})},[editor,images,value,t,web.released])
 useEffect(()=>{if(editor&&!editor.isDestroyed)return observeImages(editor.view.dom,web.touch)},[editor,web.touch])
 if(!editor)return null
 return <>
 <EditorToolbar editor={editor} t={t} insertImage={pending?undefined:()=>file.current.click()} editImage={editImage}/>
 {block&&<HtmlBlockEditor t={t} html={block.html} close={()=>setBlock(null)}
   apply={html=>replaceBlock(editor,session,extensions,block,html)}/>}
 {paste&&<Modal close={()=>choosePaste(null)}><h2>{t('貼上選項','Paste options')} · {pasteSource(paste.html)}</h2>
 {['clean','formatted','plain'].map((mode,i)=><button key={mode} onClick={()=>{
   const data=preparePaste(paste,mode,clean)
   choosePaste(null)
   if(data.type==='text')editor.view.pasteText(data.text)
   else if(/data:image\//i.test(data.html))insertEmbedded(data.html)
   else editor.chain().focus().insertContent(data.html).run()
 }}>{t(['清理格式','保留格式','純文字'][i],['Clean formatting','Keep formatting','Plain text'][i])}</button>)}
 <button onClick={()=>choosePaste(null)}>{t('取消','Cancel')}</button></Modal>}
 <input ref={file} hidden type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={e=>{insert(e.target.files[0]);e.target.value=''}}/>
 {(!!value&&value!=="<p></p>"||!!session.report.protected)&&<div className="picture-actions">{/<img\b/i.test(value)&&<button disabled={pending} onClick={articleBatch}>{t('批次調整本文圖片','Resize or convert article images')}</button>}<button disabled={pending} onClick={()=>showBatch(true)}><ImagePlus/>{t('批次圖片與浮水印','Batch images & watermarks')}</button>
 {!!session.report.protected&&<button onClick={toSource}>{fidelityMessage(session.report,t)}</button>}</div>}
 {capturing&&<Capture t={t} close={()=>capture(false)} insert={async ({src,alt})=>{
    try{
     const path=await storeImage(src)
     if(editor.isDestroyed)return
     editor.chain().focus().setImage({src:path,alt}).run()
     capture(false)
     let pos
     editor.state.doc.descendants((node,i)=>{if(node.type.name==='image'&&node.attrs.src===path&&i<=editor.state.selection.to)pos=i})
     if(pos!=null)editImage({src:path,alt,pos})
    }catch{failed()}
 }}/>}
 {batch&&<PictureBatch accountId={imagePreferences().siteId||localStorage.writerAccount} t={t} close={()=>showBatch(false)} insert={async images=>{
   const list=[]
   for(const attrs of images)list.push({...attrs,src:await storeImage(attrs.src)})
   if(!editor.isDestroyed&&editor.isEditable)editor.chain().focus().insertContent(list.flatMap(attrs=>[{type:'image',attrs},{type:'paragraph'}])).run()
 }}/>}
 {warning&&<div className="warn">{warning}</div>}
 {refused&&<div className="warn" role="status">{protectedMessage(t)}</div>}
 <div className="paper"><EditorContent editor={editor}/></div>
 {details&&<ExistingDetails t={t} target={details} close={()=>describeImage(null)} apply={source=>{
   const {pos,node}=details
   if(editor.isDestroyed||editor.state.doc.nodeAt(pos)!==node)throw Error('changed')
   if(source!==details.source){
     if(node.type.name==='olwRaw'){
       if(!applySource(editor.view,details,source))throw Error('changed')
     }else{
       const raw=editor.schema.nodes.olwRaw.create({source,olwKey:node.attrs.olwKey})
       editor.view.dispatch(closeHistory(editor.state.tr).replaceWith(pos,pos+node.nodeSize,raw))
       editor.view.dispatch(closeHistory(editor.state.tr))
     }
   }
   describeImage(null)
 }}/>}
 {responsive&&<ResponsiveConsent t={t} target={responsive} close={()=>confirmResponsive(null)}
   accept={img=>{confirmResponsive(null);editImage({...img,single:img.consent===true})}}/>}
 {request&&<Modal close={()=>{if(!reading.current)askPicture(null)}}>
   <h2>{t('選擇要編輯的圖片','Choose an image to edit')}</h2>
   <p style={{overflowWrap:'anywhere'}}>{request.img.src}</p>
   <p>{t('套用後會另存本機附件，原網站檔案保持不變。','Edits are saved as a local attachment. The original website file stays intact.')}</p>
   {request.route==='FTP'&&<p className="warn">{t('FTP 會以明文傳送帳密。','FTP sends credentials unencrypted.')}</p>}
   {request.error&&<p role="alert">{t('讀取失敗，請檢查網址或網站傳輸設定。','Could not load the image. Check the URL or transfer settings.')}</p>}
   {request.route&&<button disabled={pending} className="primary" onClick={()=>editImage(request.img,'original',request.config)}>{t('讀取 '+request.route+' 原圖','Load '+request.route+' original')}</button>}
   <button disabled={pending} onClick={()=>editImage(request.img,'web',request.config)}>{request.config.images?.has(request.img.src)?t('編輯已載入的圖片','Edit loaded image'):t('透過 HTTPS 下載並編輯','Download via HTTPS and edit')}</button>
   <button disabled={pending} onClick={()=>askPicture(null)}>{t('取消','Cancel')}</button>
 </Modal>}
 {target&&<Picture Effects={PictureEffects} t={t} target={target} close={()=>picture(null)} apply={async attrs=>{
   const changed=attrs.src!==target.src,alt=attrs.alt??''
   try{
    const src=changed?await storeImage(attrs.src):target.reference
    if(editor.isDestroyed)return
    const node=editor.state.doc.nodeAt(target.pos)
    if(!node||node!==target.node)throw Error('changed')
    if(changed||alt!==(target.alt||'')){
     const next={...node.attrs}
     if(node.type.name==='olwRaw'&&node.attrs.source===target.source){
      next.source=changed?patchEdited(target.source,target.index,target.reference,{src,alt},target.single===true):
        patchDetails(target.source,target.index,target.reference,{alt})
     }else if(node.type.name==='image'&&node.attrs.src===target.reference){
      next.src=src
      if(alt!==(target.alt||''))next.alt=alt
      if(changed)next.height=null
     }else throw Error('image')
     editor.view.dispatch(closeHistory(editor.state.tr).setNodeMarkup(target.pos,undefined,next))
    }
   }catch{failed()}
   picture(null)
 }}/>}</>
}
function ToolDialog({title,tools,close}){
 return <Modal close={close}>
  <h2>{title}</h2>
  <div className="writer-tool-grid">
   {tools.map(({id,icon:Icon,color,label,disabled,onClick})=>
    <button type="button" key={id} data-tool={id} disabled={disabled} onClick={onClick}>
     <span className="tool-icon" style={{backgroundColor:color}}><Icon aria-hidden="true"/></span>
     <span>{label}</span>
    </button>)}
  </div>
 </Modal>
}

function App({initial}){
 const detached=!!initial
 const [panel,show]=useState(''), [pref,update]=useState(preferences)
 const [publishing,showPublish]=useState(false)
 useEffect(()=>{
  const narrow=window.matchMedia('(max-width:720px)')
  const resize=()=>{if(narrow.matches)toggleLeft(false)}
  narrow.addEventListener('change',resize)
  return ()=>narrow.removeEventListener('change',resize)
 },[])
 const [en,language]=useState(localStorage.lang==='en'), t=(z,e)=>en?e:z
 useEffect(()=>{document.documentElement.lang=en?'en':'zh-Hant'},[en])
 const [items,setItems]=useState([]),[draft,setDraft]=useState(initial||blank),[mode,setMode]=useState(0),[key,newKey]=useState(0),[query,search]=useState(''),[problem,error]=useState(''),[skipped,skip]=useState(0),[ask,confirm]=useState(null)
 const [history,showHistory]=useState(false),[accounts,showAccounts]=useState(false)
 const latest=useRef()
 useEffect(()=>{
   const sync=()=>{
     const next=preferences()
     if(next.wrap!==pref.wrap&&mode===1)readingSnapshot.current=captureReadingPosition(mode,{html:draft.html})
     update(next);language(localStorage.lang==='en')
   }
   window.addEventListener('storage',sync)
   return ()=>window.removeEventListener('storage',sync)
 },[mode,draft.html,pref.wrap])
 function load(d){readingSnapshot.current=null;setProperties(false);setDraft(d);newKey(k=>k+1);error('');setMode(0);search('');setPage(0)}
 const [total,setTotal]=useState(0),[page,setPage]=useState(0)
 const [draftsOpen,setDraftsOpen]=useState(false)
 const generation=useRef(0)
 async function refresh(){
   const token=++generation.current
   try{
     const result=await invoke('draft_index',{query,offset:page*50,limit:50})
     if(token!==generation.current)return
     if(page&&page*50>=result.total){setPage(0);return}
     setItems(result.drafts);skip(result.skipped);setTotal(result.total)
   }catch{if(token===generation.current)error(t('草稿索引讀取失敗','Could not read the draft index'))}
 }
 useEffect(()=>{
   const timer=setTimeout(refresh,query?180:0)
   return ()=>{clearTimeout(timer);generation.current++}
 },[query,page])
 const auto=useAutosave({delay:()=>imagePreferences().delay,draft,setDraft,load,invoke,
   onSaved:()=>page?setPage(0):refresh(),onRemote:refresh})
 const {dirty,busy,open}=auto
 const guard=action=>auto.leave(action,proceed=>confirm(()=>proceed))
 const save=()=>auto.save()
 const [visual,bind]=useState(null),[left,toggleLeft]=useState(()=>window.innerWidth>720),[right,toggleRight]=useState(false),[focus,setFocus]=useState(false)
 const [properties,setProperties]=useState(false)
 const readingSnapshot=useRef(null)
 const [readable,setReadable]=useState(true)
 function switchMode(next){
   if(next===mode||visual?.editor?.isDestroyed||visual?.editor?.view.composing)return
   const el=document.querySelector('article .cm-editor'), cm=el&&EditorView.findFromDOM(el)
   if(cm?.composing)return
   readingSnapshot.current=captureReadingPosition(mode,{html:draft.html})
   setMode(next)
 }
 React.useLayoutEffect(()=>{
   const snapshot=readingSnapshot.current
   readingSnapshot.current=null
   if(snapshot)return restoreReadingPosition(mode,snapshot,{html:draft.html})
 },[mode,key,readable,pref.wrap])
 useEffect(()=>{
   const ed=visual?.editor
   if(!ed)return
   let kind=''
   function context(){
     const next=ed.isActive('table')?'table':ed.isActive('image')?'image':ed.isActive('olwDiv')?'layout':''
     if(next!==kind){kind=next;setProperties(Boolean(next))}
   }
   ed.on('selectionUpdate',context)
   const reopen=({section})=>{
     if(document.querySelector('.tt-bar'))return
     setProperties(true)
     requestAnimationFrame(()=>{if(!ed.isDestroyed&&document.querySelector('.tt-bar'))ed.emit(TABLE_PROPERTIES_EVENT,{section})})
   }
   const openBlock=()=>setProperties(true)
   ed.on('olwBlockProperties',openBlock)
   ed.on(TABLE_PROPERTIES_EVENT,reopen)
   return ()=>{ed.off('selectionUpdate',context);ed.off(TABLE_PROPERTIES_EVENT,reopen);ed.off('olwBlockProperties',openBlock)}
 },[visual])
 const [gate,setGate]=useState(null)
 const [imagesHidden,setImagesHidden]=useState(()=>{
   try{return localStorage.getItem('olw.hideImageNotice')==='1'}catch{return false}
 })
 function hideImageNotice(hidden){
   setImagesHidden(hidden)
   try{localStorage.setItem('olw.hideImageNotice',hidden?'1':'0')}catch{}
 }
 const web=useArticleImages(draft.html,key,t,draft.id,undefined,()=>hideImageNotice(true))
 const keep=React.useMemo(()=>[draft],[draft])
 const tabs=useTabs({persistSession:!detached,detach:detached?undefined:id=>invoke('detach_draft',{id}),editor:visual?.editor,draft,guard,open,blank,invoke,dirty,controller:auto.controller})
 const canPublish=!!draft.id&&!busy&&!dirty&&!auto.status.conflict&&!!draft.title.trim()
 const close=()=>show('')
 const imported=d=>{close();tabs.select(d);refresh()}
 const replace=html=>{close();change(html);newKey(k=>k+1)}
 const settings=()=>{
   localStorage.setItem('writer.preferencesOwner',getCurrentWindow().label)
   return invoke('open_preferences',{english:en}).catch(()=>error(t('設定視窗開啟失敗','Could not open settings')))
 }
 useEffect(()=>{
   const openHistory=e=>{
     if(e.key!=='writer.historyRequest'||e.newValue!==getCurrentWindow().label)return
     getCurrentWindow().setFocus().catch(()=>{})
     if(!draft.id||busy){error(t('請先完成草稿儲存，再查看版本歷史。','Finish saving the draft before viewing version history.'));return}
     showHistory(true)
   }
   window.addEventListener('storage',openHistory)
   return ()=>window.removeEventListener('storage',openHistory)
 },[draft.id,busy])
 const editingStatus=useEditingStatus()
 const actions={
   editingStatus,undo:editing.undo,redo:editing.redo,
   formatPainter:mode!==2?sticky=>editing.painter(sticky?'sticky':editingStatus.painter==='off'?'once':'off'):undefined,
   findReplace:mode!==2?()=>editingStatus.find?editing.closeFind():editing.openFind({replace:true}):undefined,
   saveAll:tabs.canSaveAll?tabs.saveAll:undefined,
   ...Object.fromEntries(['imageManager','organizer','exportPost','related','tools','center','legacy','templates','shortcuts','site','preflight','sourceTools','transfer','previewTheme'].map(k=>[k,()=>show(k)])),
   newPost:tabs.newPost,save,settings,publish:canPublish?()=>showPublish(true):undefined,
   history:draft.id?()=>showHistory(true):undefined,accounts:()=>showAccounts(true),
   library:()=>show('media'),backup:async()=>{if(dirty)await save();if(!auto.controller.dirty)show('backup');else error(t('請先儲存草稿','Save your changes first'))},
   blockTemplates:mode!==2&&!busy?()=>show('blockTemplates'):undefined,
   editImage:visual?.editImage,
   properties:visual?()=>setProperties(true):undefined,
   left:()=>toggleLeft(v=>!v),right:()=>{if(properties){setProperties(false);toggleRight(true)}else toggleRight(v=>!v)},focus:()=>{setFocus(!focus);getCurrentWindow().setFullscreen(!focus).catch(()=>{})},
   stages:draft.id&&!dirty&&!auto.status.conflict?()=>show('stage'):undefined,
   merge:draft.id&&!dirty&&!auto.status.conflict?()=>showPublish(true):undefined,
   image:visual?.image,batch:visual?.batch,capture:visual?.capture,
   jump:index=>{setMode(0);requestAnimationFrame(()=>requestAnimationFrame(()=>{
     const target=document.querySelectorAll('.paper .ProseMirror :is(h1,h2,h3,h4,h5,h6)')[index]
     if(target)target.scrollIntoView({block:'center'})
     else error(t('此標題受原始碼保護。','This heading is protected.'))
   }))}
 }
 function insert(html){
   if(busy||mode===2)return false
   if(mode===0)return visual?.editor?.chain().focus().insertContent(html).run()??false
   const el=document.querySelector('article .cm-editor')
   const view=el&&EditorView.findFromDOM(el)
   if(!view)return false
   view.dispatch(view.state.replaceSelection(html))
   view.focus()
   return true
 }
 async function exportImages(html){
   const options=await clipboardOptions(localStorage.writerAccount)
   const images=[...new Set(splitImages(html).filter((v,i)=>i%2===1&&isAttachment(v)))]
   if(!images.length||!options.exportDirectory||!draft.id)return ['請先儲存含本機圖片的草稿並設定匯出資料夾。','Save a draft with local images and set an export folder first.']
   try{
     const n=await invoke('export_post_images',{id:draft.id,directory:options.exportDirectory,images,name:exportStem(options.exportName,images[0],draft.title)})
     return [n+' 張圖片已匯出。',n+' images exported.']
   }catch{return ['圖片匯出未完成，請檢查資料夾。','Export incomplete. Check the destination folder.']}
 }
 latest.current={insert,guard,save,ask,actions,busy,focus}
 useEffect(()=>{
   if(!detached)void runAutomaticReleaseCheck(invoke)
   if(!detached)invoke('backup_run_scheduled').then(info=>{if(info?.completeness==='partial')error(t('自動備份只有部分內容，請開啟「備份與還原」查看缺少的項目。','The scheduled backup is only partial. Open Backup and restore to see what is missing.'))}).catch(()=>error(t('排程備份失敗','Scheduled backup failed')))
   const win=getCurrentWindow()
   const listener=win.onCloseRequested(e=>{e.preventDefault();latest.current.guard(()=>win.destroy())})
   function keydown(e){
     const state=latest.current
     if(e.isComposing||e.keyCode===229||state.ask||document.querySelector('dialog[open],[role=dialog]'))return
     if(!state.busy&&e.target?.closest?.('.ProseMirror,.cm-content')&&handleSnippetShortcut(e,state.insert))return
     const action=state.focus&&e.key==='Escape'?'focus':matchShortcut(e)
     if(!action)return
     e.preventDefault()
     if(!state.busy)state.actions[action]?.()
   }
   const warn=()=>error(t('圖片已存入草稿，另存副本失敗。請檢查匯出目錄。','Image saved to draft. Check the export directory for the extra copy.'))
   window.addEventListener('copy-failed',warn)
   window.addEventListener('keydown',keydown)
   return ()=>{window.removeEventListener('copy-failed',warn);listener.then(unlisten=>unlisten());window.removeEventListener('keydown',keydown)}
 },[])
 const untitled=t('未命名文章','Untitled')
 const matches=items
 const change=html=>setDraft(d=>({...d,html}))
 return <main className={'workspace'+(focus?' focused':'')} style={{"--editor-size":pref.size+"px"}}>
 {!focus&&<Ribbon t={t} actions={actions} mode={mode} editor={visual?.editor} canPublish={canPublish} busy={busy} dirty={dirty}/>}
 <div className="writing-area">
 {left&&!focus&&<aside><ResizeHandle side="left" t={t}/><div className="brand"><img src={cloudIcon} alt="" width="36" height="36"/>Writer <small>RUST</small></div>
 <button className="primary" onClick={tabs.newPost}><Plus/>{t('新增文章','New post')}</button>
 <button className="center-button sidebar-command" aria-haspopup="dialog" onClick={()=>show('center')}><Files aria-hidden="true"/>{t('文章中心','Article center')}</button>
 <button onClick={()=>show('workspaceTools')} data-workspace-tools className="sidebar-command" aria-haspopup="dialog"><LayoutGrid aria-hidden="true"/>{t('更多工具…','More tools…')}</button>
 <button className="sidebar-command drafts-toggle" aria-expanded={draftsOpen} aria-controls="local-drafts"
  onClick={()=>{setDraftsOpen(!draftsOpen);if(draftsOpen){search('');setPage(0)}}}>
  <FolderPen aria-hidden="true"/>{t('本機草稿','Local drafts')}<b>{total}</b><ChevronDown aria-hidden="true"/>
 </button>
 {!!skipped&&<div role="status" className="warn">{t('無法讀取的草稿','Unreadable drafts')} · {skipped}</div>}
 <section id="local-drafts" hidden={!draftsOpen}>{draftsOpen&&<>
 <label><Search/><input aria-label={t('搜尋草稿','Search drafts')} placeholder={t('搜尋草稿','Search drafts')} value={query} onChange={e=>{setPage(0);search(e.target.value)}}/></label>
 {matches.map(d=><button className={'item '+(draft.id===d.id?'current':'')} key={d.id} onClick={()=>{tabs.select(d)}}><FileText/><div><strong>{d.title||untitled}</strong><time>{new Date(d.updated).toLocaleString(en?'en-US':'zh-TW',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time></div></button>)}
 {!matches.length&&<p>{query?t('沒有符合的草稿','No results'):t('儲存後，文章會出現在這裡。','Saved drafts appear here.')}</p>}
 {total>50&&<div style={{display:'flex',alignItems:'center',justifyContent:'space-between'}}>
 <button disabled={!page} onClick={()=>setPage(page-1)}>{t('上一頁','Prev')}</button>{page+1}/{Math.ceil(total/50)}
 <button disabled={(page+1)*50>=total} onClick={()=>setPage(page+1)}>{t('下一頁','Next')}</button></div>}
 </>}</section>
 <button id="settings" onClick={settings}><Settings/>{t('設定…','Settings…')}</button>
 <button disabled={!draft.id} onClick={()=>show('log')}><History aria-hidden="true"/>{t('發布紀錄','Publishing log')}</button>
 </aside>}
 <article>{!focus&&<DraftTabs tabs={tabs} t={t}/>}<header>{focus&&<button onClick={actions.focus}>{t('離開專注模式','Exit focus')}</button>}<div className="modes">{[[PenLine,'編輯','Edit'],[CodeXml,'原始碼','HTML'],[Eye,'預覽','Preview'],[Columns2,'並排','Split']].map(([Icon,z,e],i)=><button key={i} className={i===mode?'selected':''} onClick={()=>switchMode(i)}><Icon/>{t(z,e)}</button>)}</div>
 <div className="row">{(mode===1||mode===3)&&<button className="source-layout" aria-pressed={readable} title={t('長篇單行 HTML 自動分行，僅影響顯示。切換後可復原至先前的快照。','Display long single-line HTML in blocks. Earlier snapshots remain available after switching.')} onClick={()=>{
 const cm=EditorView.findFromDOM(document.querySelector('article .cm-editor'))
 if(cm&&!cm.composing){readingSnapshot.current=captureReadingPosition(mode,{html:draft.html});setReadable(v=>!v)}
 }}>{readable?t('顯示原樣','Show raw'):t('自動分行','Auto layout')}</button>}{visual&&<button aria-pressed={properties} onClick={()=>setProperties(v=>!v)}>{t('屬性','Properties')}</button>}<button disabled={busy||mode===2} onClick={()=>show('insertTools')}>{t('插入…','Insert…')}</button>
 <button disabled={busy} onClick={()=>show('tools')}>{t('目錄與元件','Tools')}</button><button className="publish" disabled={busy||dirty||auto.status.conflict||!draft.id||!draft.title.trim()} title={t('請先輸入標題並儲存草稿','Enter a title and save the draft first')} onClick={()=>showPublish(true)}>{t('發布…','Publish…')}</button>
 <button className="primary" disabled={!dirty||busy} onClick={()=>save()}><Save/>{busy?t('儲存中','Saving'):t('儲存草稿','Save draft')}</button></div></header>
 <StorageStatus t={t}/>
 <ConflictBar auto={auto} t={t}/>{problem&&<div className="warn">{problem}</div>}
 <EditingTools t={t} mode={mode} editor={visual?.editor} draftId={tabs.activeKey} html={draft.html} apply={html=>{
   readingSnapshot.current=captureReadingPosition(mode,{html:draft.html})
   change(html);newKey(k=>k+1)
 }}/>
 <input className="title" aria-label={t('文章標題','Post title')} value={draft.title} placeholder={t('輸入文章標題','Post title')} onChange={e=>setDraft({...draft,title:e.target.value})}/>
 {!focus&&!publishing&&<PostProperties key={draft.id} id={draft.id} t={t} more={canPublish?()=>showPublish('advanced'):null} accounts={()=>showAccounts(true)} reload={accounts}/>}
 {mode!==1&&!imagesHidden&&web.notice}
 {mode===0?<Visual articleBatch={()=>show('articleBatch')} web={web} bind={bind} key={key} value={draft.html} t={t} change={change} toSource={()=>switchMode(1)}/>:mode===1?<Source t={t} readable={readable} key={key+String(readable)+':'+pref.wrap} value={draft.html} change={change} wrap={pref.wrap} onError={e=>error(pasteImageError(e,t)||t('圖片寫入失敗','Could not save image'))}/>:mode===2?<Preview key={key} t={t} reading web={web} html={draft.html}/>:<SplitEditor web={web} readable={readable} pasteExtension={imagePaste(e=>error(pasteImageError(e,t)||t('圖片寫入失敗','Could not save image')))} key={key+String(readable)} t={t} value={draft.html} change={change} resolveHtml={resolveHtml}/>}
 <EditorExperience t={t} mode={mode} editor={visual?.editor} html={draft.html}/>
 <footer><AutosaveStatus auto={auto} t={t}/><span>
  {mode!==1&&imagesHidden&&web.notice&&<>
   {web.loadButton}
   <button className="image-notice-show" onClick={()=>hideImageNotice(false)} title={t('顯示圖片提示','Show image notices')}>{t('圖片提示','Image notices')}</button>　·　
  </>}
  {t('離線編輯','Offline')}　·　<button onClick={actions.shortcuts}>{t('快捷鍵','Shortcuts')}</button></span></footer></article>
 {properties&&visual&&!focus?<Properties editor={visual.editor} t={t} close={()=>setProperties(false)} editImage={visual.editImage}/>:right&&!focus&&<WritingSidebar draft={draft} actions={actions} t={t}/>}</div>
 <React.Suspense fallback={<div role="status" className="overlay">{t('載入工具中…','Loading tools…')}</div>}>
 {panel==='workspaceTools'&&<ToolDialog close={close} title={t('更多工具','More tools')} tools={[
  {id:'siteLibrary',icon:Library,color:'#1768b3',label:t('多站文章庫','Site library')},
  {id:'workflow',icon:Images,color:'#7651be',label:t('圖片工作流程','Image workflows')},
  {id:'articleOriginals',icon:ImageDown,color:'#00796b',label:t('下載本文原圖','Download article originals')},
  {id:'imageCache',icon:Database,color:'#b45415',label:t('網站圖片快取','Website image cache')},
  {id:'legacy',icon:FileInput,color:'#477139',label:t('匯入 .wpost','Import .wpost')},
  {id:'backup',icon:ArchiveRestore,color:'#4358b6',label:t('備份與還原','Backups and restore')},
  {id:'accountTransfer',icon:KeyRound,color:'#a73c70',label:t('加密搬移帳號','Transfer encrypted account')},
  {id:'diagnostics',icon:Activity,color:'#206e91',label:t('診斷與更新','Diagnostics and updates')}
 ].map(tool=>({...tool,disabled:busy,onClick:()=>{
  if(tool.id==='backup'){close();actions.backup()}else show(tool.id)
 }}))}/>}
 {panel==='imageCache'&&<ImageCache accountId={web.profile?.accountId||localStorage.writerAccount||null} t={t} close={close}/>}
 {panel==='articleOriginals'&&<ArticleOriginals t={t} close={close} html={draft.html} draftId={draft.id} accountId={web.profile?.accountId||localStorage.writerAccount||null}/>}
 {panel==='workflow'&&<ImageWorkflow t={t} close={close}/>}
 {panel==='siteLibrary'&&<SiteLibrary t={t} draft={draft} open={imported} close={close}/>}
 {panel==='accountTransfer'&&<AccountTransfer t={t} close={close}/>}
 {panel==='diagnostics'&&<Diagnostics t={t} close={close}/>}
 {panel==='articleBatch'&&<ArticleBatch t={t} draft={draft} images={web.images} apply={replace} close={close}/>}
 {panel==='imageManager'&&<ImageManager t={t} draft={draft} apply={replace} close={close} exportImages={exportImages}/>}
 {panel==='organizer'&&<Organizer t={t} draft={draft} open={imported} close={close}/>}
 {panel==='exportPost'&&<ExportPost t={t} draft={draft} close={close}/>}
 {panel==='related'&&<Related t={t} draft={draft} insert={insert} close={close}/>}
 {panel==='shortcuts'&&<Shortcuts t={t} close={close}/>}
 {panel==='sourceTools'&&<SourceTools html={draft.html} t={t} apply={replace} close={close}/>}
 {panel==='templates'&&<Templates html={draft.html} t={t} apply={replace} close={close}/>}
 {panel==='previewTheme'&&<ThemePreview draft={draft} resolveHtml={resolveHtml} t={t} close={close}/>}
 {panel==='site'&&<SiteManager t={t} open={imported} close={close}/>}
 {panel==='transfer'&&<TransferManager t={t} draft={draft} close={close}/>}
 {panel==='media'&&<ToolDialog close={close} title={t('圖片與傳輸','Images and transfers')} tools={[
  {id:'articleBatch',icon:Scaling,color:'#7651be',label:t('批次調整本文圖片','Resize or convert article images'),
   disabled:busy||!draft.html,onClick:()=>show('articleBatch')},
  {id:'browse',icon:Images,color:'#1768b3',label:t('瀏覽 WordPress 媒體庫','Browse WordPress media'),
   disabled:busy||mode===2,onClick:()=>show('browse')},
  {id:'stage',icon:CloudUpload,color:'#00796b',label:t('預先上傳已儲存的圖片','Stage saved images'),
   disabled:!draft.id||dirty||busy||auto.status.conflict,onClick:()=>show('stage')},
  {id:'publishOptions',icon:SlidersHorizontal,color:'#b45415',label:t('發布設定與精選圖片媒體庫','Publish options and featured media'),
   disabled:!canPublish,onClick:()=>{close();showPublish(true)}}
 ]}/>}
 {panel==='browse'&&<MediaBrowser t={t} close={close} insert={html=>{const done=insert(html);if(done&&mode===0)leavePicture(visual?.editor);return done}}/>}
 {panel==='log'&&<PublicationLog id={draft.id} t={t} close={close}/>}
 {panel==='blockTemplates'&&<BlockTemplates t={t} close={close} insert={html=>mode===0?(visual?.insertBlock(html)??false):insert(html)}/>}
 {panel==='insertTools'&&<InsertTools t={t} editor={visual?.editor} close={close} insert={html=>mode===0&&html.startsWith('<')&&html!=='<hr>'?insertProtectedHtml(visual?.editor,html):insert(html)}/>}
 {panel==='stage'&&<Staging t={t} close={close} draft={draft}/>}
 {panel==='backup'&&<Backup t={t} close={close} draft={draft} refresh={refresh} maintenance={()=>show('maintenance')}/>}
 {panel==='maintenance'&&<Maintenance keep={keep} t={t} close={close} refresh={refresh}/>}
 {panel==='preflight'&&<Preflight t={t} close={close} draft={draft}/>}
 {panel==='center'&&<ArticleCenter downloadImages={downloadArticleImages} Preview={Preview} t={t} close={()=>show('')} current={draft} flush={save} open={(d,a)=>{
   if(a)try{sessionStorage.setItem('writer.open.'+d.id,JSON.stringify([a.id,a.settings.site,a.settings.user]))}catch{}
   if(a&&d.id===draft.id){close();open(d);refresh()}else imported(d)
 }}/>}
 {panel==='legacy'&&<LegacyImport t={t} close={()=>show('')} open={imported}/>}
 {panel==='tools'&&<ArticleTools t={t} html={draft.html} close={()=>show('')} apply={html=>{show('');change(html);newKey(k=>k+1)}}/>}
 </React.Suspense>
 {accounts&&<Accounts t={t} close={()=>showAccounts(false)}/>}
 {history&&<HistoryPanel Preview={Preview} auto={auto} t={t} invoke={invoke} id={draft.id} close={()=>showHistory(false)}/>}
 <RecoveryDialog auto={auto} t={t} ask={proceed=>confirm(()=>proceed)}/>
 {publishing&&<Publish advanced={publishing==='advanced'} open={d=>{showPublish(false);open(d);refresh()}} preflight={(options,seo)=>new Promise(resolve=>setGate({options,seo,resolve}))} t={t} draft={draft} close={()=>showPublish(false)} block={v=>auto.pause(v)} copy={()=>{showPublish(false);auto.saveCopy()}}/>}
 {gate&&<Preflight t={t} draft={draft} options={gate.options} seo={gate.seo} close={()=>{gate.resolve(false);setGate(null)}} proceed={()=>{gate.resolve(true);setGate(null)}}/>}
 {ask&&<div className="overlay"><div role="dialog"><h3>{t('捨棄未儲存的變更？','Discard unsaved changes?')}</h3><button autoFocus onClick={()=>confirm(null)}>{t('繼續編輯','Keep editing')}</button><button className="primary" onClick={()=>{confirm(null);ask()}}>{t('捨棄','Discard')}</button></div></div>}
 </main>
}
async function startWriter(){
 try{await syncSettings(invoke)}
 catch{console.warn('Settings file unavailable. Using WebView preferences.')}
 if(getCurrentWindow().label==='main'){
  const info=await invoke('storage_info').catch(()=>null)
  if(info?.warning)alert(localStorage.lang==='en'?'Storage switch failed. Still using the original folders. See Settings → Data location.':'資料位置切換失敗，仍使用原資料夾。請查看「設定 → 資料儲存位置」。')
 }
 const label=getCurrentWindow().label
 let initial
 if(label.startsWith('editor-')){
   const id=location.hash.slice('#draft-'.length)
   try{initial=await invoke('load_draft',{id})}
   catch{document.body.textContent=localStorage.lang==='en'?'Cannot open the saved draft. Reopen it from Article Center.':'無法讀取已儲存的草稿，請從文章中心重新開啟。';return}
 }
 createRoot(document.getElementById('root')).render(label==='preferences'?<Preferences/>:<App initial={initial}/>)
}
startWriter()
