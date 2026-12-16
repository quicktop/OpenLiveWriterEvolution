const fields={
 categories:['分類','Categories'],tags:['標籤','Tags'],author:['作者','Author'],slug:['網址代稱','Slug'],
 excerpt:['摘要','Excerpt'],visibility:['可見度','Visibility'],date:['發布日期（UTC）','Publication date (UTC)'],
 featured:['精選圖片','Featured image']
}

export function changedFields(t,job,title,status,meta={}){
 const blank=t('清空','Clear')
 const visibility={public:t('公開','Public'),private:t('私密','Private'),password:t('密碼保護','Password protected')}
 const render=(key,value)=>{
  if(key==='visibility')return visibility[value]
  if(key==='featured')return value?'#'+value:t('移除','Remove')
  if(Array.isArray(value)){
   const names=new Map((meta?.[key]||[]).map(term=>[term.id,term.name]))
   const name=id=>names.get(id)||'#'+id
   return value.map(item=>{
    if(typeof item==='number')return name(item)
    if(typeof item==='string')return item
    return item.parent?name(item.parent)+' › '+item.name:item.name
   }).join(', ')||blank
  }
  if(key==='author')return '#'+value
  return value||blank
 }
 const changes=[
  [t('標題','Title'),title||blank],[t('內文','Content'),t('目前草稿的內文','Current draft content')],
  [t('發布狀態','Publication status'),status]
 ]
 for(const [key,value] of Object.entries(job.options||{})){
  if(Object.hasOwn(fields,key))changes.push([t(...fields[key]),render(key,value)])
 }
 if(job.preserveDate)changes.push([t(...fields.date),t('保留 WordPress 上的日期','Keep the WordPress date')])
 if(job.featuredSource||job.featuredImage!=null)changes.push([t(...fields.featured),job.featuredSource
  ?t('裁切副本','Cropped copy'):t(`本文圖片 ${job.featuredImage+1}`,`Article image ${job.featuredImage+1}`)])
 if(Object.keys(job.seo||{}).length)changes.push(['SEO',t('已選擇的 SEO 欄位','Selected SEO fields')])
 return changes
}

export function validEstimate(value){
 return ['newCount','reusedCount','bytes'].every(key=>Number.isSafeInteger(value?.[key])&&value[key]>=0)
}

export function publishErrorCode(error){
 const raw=String(error?.message??error??'').trim()
 const status=error?.status??error?.statusCode??/^(?:HTTP[:_ -]*)?([345]\d\d)$/i.exec(raw)?.[1]
 if(/^[345]\d\d$/.test(String(status)))return 'http_'+status
 if(/^command publish_estimate not found$/i.test(raw))return 'estimate_unavailable'
 return raw
}

export function httpHelp(t,code){
 const match=/^http_([345]\d\d)$/.exec(code)
 if(!match)return null
 const status=Number(match[1])
 const hint=status<400?t('請在網站帳號確認重新導向後的最終 HTTPS 網址。','Check the final HTTPS URL in Site accounts.')
  :status===401?t('請檢查使用者名稱與應用程式密碼。','Check your username and application password.')
  :status===403?t('請確認 WordPress 帳號有編輯、發布及上傳媒體的權限。','Check that your WordPress account can edit, publish and upload media.')
  :status===404||status===410?t('請確認 WordPress 安裝網址、永久連結及內容是否仍存在。','Check the WordPress installation URL, permalinks and whether the item still exists.')
  :status===409?t('請重新讀取網站內容並比對變更。','Reload the WordPress item and compare changes.')
  :status===413?t('請縮小圖片或確認網站的上傳大小限制。','Reduce the image size or check your site’s upload limit.')
  :status===429?t('請稍候，並在 WordPress 確認結果後再重試。','Wait and verify the outcome in WordPress before retrying.')
  :status>=500?t('請在 WordPress 確認結果及網站狀態後再重試。','Check the outcome in WordPress and the site’s status before retrying.')
  :t('請核對發布欄位及 WordPress REST API 設定。','Check the publish fields and WordPress REST API configuration.')
 return t(`WordPress 回傳 HTTP ${status}。`,`WordPress returned HTTP ${status}. `)+hint
}

// WordPress often returns ?p=ID for drafts even on pretty-permalink sites.
export function publicationLink(post,slug,template){
 const link=post?.link
 const fallback={link,estimated:false}
 if(!link||!slug?.trim())return fallback
 try{
  const saved=new URL(link)
  if(saved.protocol!=='https:'||saved.username||saved.password)return fallback
  const query=[...saved.searchParams]
  const idLink=query.length===1&&['p','page_id'].includes(query[0][0])&&query[0][1]===String(post.post)
  if(!idLink&&slug===post.slug)return fallback
  const raw=decodeURIComponent(slug.trim())
  if(!raw||raw==='.'||raw==='..'||/[\/\\?#\x00-\x1f]/.test(raw))return fallback
  const segment=encodeURIComponent(raw)
  let target
  if(template){
   if(!/%(?:postname|pagename)%/.test(template))return fallback
   const resolved=template.replace(/%(?:postname|pagename)%/g,segment)
   if(/%[a-z_]{3,}%/i.test(resolved))return fallback
   target=new URL(resolved)
  }else if(idLink){
   target=new URL(saved)
   target.search=''
   target.pathname=target.pathname.replace(/\/?$/,'/')+segment+'/'
  }else return fallback
  if(target.origin!==saved.origin||target.username||target.password)return fallback
  return {link:target.href,estimated:target.href!==saved.href&&(!template||slug!==post.slug)}
 }catch{return fallback}
}
