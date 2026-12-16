import test from 'node:test'
import assert from 'node:assert/strict'
import {termNames,termRefs,toGmt,fromGmt,fromPost,buildOptions,check,action,categoryTree,progressText,blankForm} from '../publish-options.js'
import {publishPreferencesKey,readPublishPreferences,writePublishPreferences,clearPublishPreferences,
 mergeRemoteForm,imageQueueStatus,publishAfterPreflight} from '../publish-options.js'

const t=(zh,en)=>en
test('term names split on ASCII and CJK separators, dedupe case-insensitively',()=>{
 assert.deepEqual(termNames(' Rust, rust，旅遊、 新分類 ,\n,'),['Rust','旅遊','新分類'])
 assert.deepEqual(termRefs(['Rust','新'],[{id:9,name:'rust'}]),[9,'新'])
 assert.deepEqual(termRefs(['A','a'],[{id:1,name:'A'}]),[1])
})
test('schedule round-trips between local input and UTC',()=>{
 assert.equal(toGmt(''),'')
 const local='2030-05-06T07:08'
 const gmt=toGmt(local)
 assert.match(gmt,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/)
 assert.equal(fromGmt(gmt),local)
 assert.throws(()=>toGmt('nope'),/date/)
})
test('untouched form keeps the original publish contract',()=>{
 assert.equal(buildOptions({...blankForm,slug:'x'},new Set()),null)
})
test('only touched fields are sent; names map to known ids',()=>{
 const meta={categories:[{id:3,name:'News'}],tags:[{id:9,name:'rust'}]}
 const form={...blankForm,categories:[1],newCategories:'news, 新分類',tags:'Rust, tauri',tagIds:[44],slug:' hello ',visibility:'password',password:'pw',featured:{id:5},excerpt:'e'}
 const o=buildOptions(form,new Set(['categories','tags','slug','visibility','featured']),meta)
 assert.deepEqual(o,{categories:[1,{name:'news',parent:0},{name:'新分類',parent:0}],tags:[44,9,'tauri'],slug:'hello',visibility:'password',password:'pw',featured:5})
 assert.deepEqual(buildOptions({...form,featured:null},new Set(['featured'])),{featured:0})
 assert.deepEqual(buildOptions({...form,date:''},new Set(['date'])),{date:''})
})
test('new categories use the chosen parent even when another branch has the same name',()=>{
 const form={...blankForm,newCategories:'圖片, 相片',categoryParent:'7'}
 const meta={categories:[{id:9,parent:8,name:'圖片'}]}
 const o=buildOptions(form,new Set(['categories']),meta)
 assert.deepEqual(o.categories,[{name:'圖片',parent:7},{name:'相片',parent:7}])
 assert.throws(()=>check({tags:o.categories}),/options/)
 assert.throws(()=>check({categories:[{name:'圖片',parent:-1}]}),/options/)
})
test('validation mirrors the backend',()=>{
 assert.throws(()=>check({visibility:'password',password:''}),/password/)
 assert.throws(()=>check({slug:'a/b'}),/options/)
 assert.throws(()=>check({tags:[0]}),/options/)
 assert.throws(()=>check({tags:['a\u0000']}),/options/)
 assert.throws(()=>check({date:'2030-01-01'}),/date/)
 assert.doesNotThrow(()=>check({excerpt:'a\nb\tc',visibility:'private'}))
})
test('remote post values prefill the form',()=>{
 const f=fromPost({categories:[2],tags:[9,77],author:4,slug:'s',excerpt:'ex',status:'future',password:'',date:'2031-01-01T00:00:00',featured:5},{tags:[{id:9,name:'rust'}]})
 assert.equal(f.tags,'rust');assert.deepEqual(f.tagIds,[77]);assert.equal(f.author,'4')
 assert.equal(f.visibility,'public');assert.ok(f.date.startsWith('203'));assert.deepEqual(f.featured,{id:5})
 assert.equal(fromPost({status:'publish',password:'x'}).visibility,'password')
 assert.equal(fromPost({status:'private'}).visibility,'private')
 assert.deepEqual(fromPost(null),blankForm)
})
test('server action preview',()=>{
 const now=new Date('2030-01-01T00:00:00Z')
 assert.equal(action(false,blankForm,new Set(),now),'draft')
 assert.equal(action(true,{...blankForm,date:'2031-01-01T00:00'},new Set(['date']),now),'future')
 assert.equal(action(true,{...blankForm,date:'2031-01-01T00:00'},new Set(),now),'publish')
 assert.equal(action(true,{...blankForm,visibility:'private'},new Set(['visibility']),now),'private')
})
test('category tree orders parents first and survives orphans and cycles',()=>{
 const tree=categoryTree([{id:2,name:'B',parent:1},{id:1,name:'A',parent:0},{id:3,name:'O',parent:99},{id:4,name:'X',parent:5},{id:5,name:'Y',parent:4}])
 assert.deepEqual(tree.map(c=>[c.id,c.depth]),[[1,0],[2,1],[3,0],[4,0],[5,1]])
})
test('progress labels',()=>{
 assert.equal(progressText({stage:'image',done:1,total:3},t),'Uploading images 1/3')
 assert.equal(progressText(null,t),'')
})

test('draft preferences share equivalent URLs and isolate sites and drafts',()=>{
 const key=publishPreferencesKey('draft-a','https://EXAMPLE.test:443/wp/')
 assert.equal(key,publishPreferencesKey('draft-a','https://example.test/wp'))
 assert.notEqual(key,publishPreferencesKey('draft-a','https://example.test/wp//'))
 assert.notEqual(key,publishPreferencesKey('draft-a','https://example.test/WP'))
 assert.notEqual(key,publishPreferencesKey('draft-b','https://example.test/wp'))
 for(const site of ['http://example.test','https://user:pw@example.test','https://example.test/?key=token','https://example.test/?','bad']){
  assert.equal(publishPreferencesKey('draft-a',site),null)
 }
})

test('preferences restore touched edits and omit secrets and media URLs',()=>{
 const data=new Map()
 const storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}
 const key=publishPreferencesKey('a','https://example.test')
 const otherKey=publishPreferencesKey('a','https://other.test')
 const form={...blankForm,categories:[],newCategories:'圖像',categoryParent:'5',categoryParentName:'工具',tags:'Rust',tagIds:[7],slug:'untouched',password:'do-not-store',
  visibility:'password',featured:{id:5,thumb:'https://example.test?token=do-not-store'},date:'2030-05-06T07:08'}
 const touched=new Set(['categories','tags','visibility','featured','date'])
 const seo={plugin:'yoast',noindex:false,title:'發文',password:'do-not-store'}
 writePublishPreferences(storage,key,{form,touched,seo,live:true,secret:'do-not-store'})
 writePublishPreferences(storage,otherKey,{form:{...blankForm,excerpt:'Other site'},touched:new Set(['excerpt'])})
 assert.doesNotMatch(data.get(key),/do-not-store|untouched/)
 const restored=readPublishPreferences(storage,key)
 assert.deepEqual(restored.touched,touched)
 assert.deepEqual(restored.seo,{plugin:'yoast',noindex:false,title:'發文'})
 assert.equal(restored.live,true)
 assert.deepEqual(restored.form,{...form,slug:'',password:'',featured:{id:5}})
 assert.throws(()=>buildOptions(restored.form,restored.touched),/password/)
 clearPublishPreferences(storage,key)
 assert.deepEqual(readPublishPreferences(storage,key),{form:blankForm,seo:{},touched:new Set(),live:false})
 assert.equal(readPublishPreferences(storage,otherKey).form.excerpt,'Other site')
 data.set(key,'{bad JSON')
 assert.deepEqual(readPublishPreferences(storage,key).form,blankForm)
})

test('loading remote metadata fills untouched fields and keeps explicit clears',()=>{
 const remote={...blankForm,tags:'remote',categories:[1],featured:{id:99},date:'2039-01-01T00:00',slug:'remote'}
 const touched=new Set(['categories','featured','date'])
 const merged=mergeRemoteForm(remote,blankForm,touched)
 assert.equal(merged.tags,'remote')
 assert.equal(merged.slug,'remote')
 assert.deepEqual(buildOptions(merged,touched),{categories:[],date:'',featured:0})
})

test('image queue reflects current index and final completion',()=>{
 assert.equal(imageQueueStatus(0,null),'queued')
 assert.deepEqual([0,1,2].map(i=>imageQueueStatus(i,{stage:'image',done:1})),['done','active','queued'])
 assert.equal(imageQueueStatus(2,{stage:'image',done:3}),'done')
 assert.equal(imageQueueStatus(2,{stage:'post',done:3}),'done')
})

test('preflight receives current options and SEO before the one publish request',async ()=>{
 const options={categories:[],featured:12},seo={plugin:'yoast',title:'現在'}
 let calls=0,approve
 const submit=()=>{calls++}
 const attempt=publishAfterPreflight(async (actualOptions,actualSeo)=>{
  assert.deepEqual(actualOptions,options)
  assert.deepEqual(actualSeo,seo)
  return new Promise(resolve=>{approve=resolve})
 },options,seo,submit)
 assert.equal(calls,0)
 approve(true)
 assert.equal(await attempt,true)
 assert.equal(await publishAfterPreflight(async ()=>false,options,seo,submit),false)
 await assert.rejects(publishAfterPreflight(async ()=>{throw Error('failed')},options,seo,submit),/failed/)
 assert.equal(calls,1)
 assert.equal(await publishAfterPreflight(undefined,options,seo,submit),true)
 assert.equal(calls,2)
})
