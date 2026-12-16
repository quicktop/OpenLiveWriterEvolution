import test from 'node:test'
import assert from 'node:assert/strict'
import {addTag,tagChoices,accountBinding,postAccount,rememberPostAccount,fromPost,
 readPublishPreferences,writePublishPreferences,mergeRemoteForm,publishPreferencesKey,buildOptions} from '../publish-options.js'

const storage=()=>{const map=new Map();return {getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v)}}
const a={id:'one',settings:{user:'a',site:'https://one.invalid'}},b={id:'two',settings:{user:'b',site:'https://two.invalid/'}}
test('article account follows linked site, survives reopening and ignores repointed profiles',()=>{
 globalThis.localStorage=storage()
 globalThis.sessionStorage=storage()
 localStorage.writerAccount=b.id
 sessionStorage.setItem('writer.open.1',accountBinding(a))
 assert.equal(postAccount('1',[a,b],{}),a)
 rememberPostAccount('1',b)
 assert.equal(postAccount('1',[a,b],{}),b)
 assert.equal(postAccount('1',[a,b],{site:'https://one.invalid/'}),a)
 assert.equal(postAccount('1',[a,b],{site:'https://other.invalid/'}),null)
 localStorage.writerAccount=''
 assert.equal(postAccount('1',[a,{...b,settings:{...b.settings,user:'changed'}}],{}),a)
})
test('popular suggestions match the final tag and preserve earlier tags',()=>{
 const tags=['Windows','網頁教學','教室'].map((name,id)=>({id,name}))
 assert.deepEqual(tagChoices('Windows，教',tags),tags.slice(1))
 assert.deepEqual(tagChoices('WINDOWS、',tags),tags.slice(1))
 assert.equal(addTag('Windows、教','教室'),'Windows, 教室, ')
})
test('changing tags preserves unlisted IDs, keeps SEO and sends no untouched taxonomy or date',()=>{
 const m={tags:[{id:3,name:'Windows'}]}
 const base=fromPost({tags:[3,88],categories:[6],status:'future',date:'2030-01-01T01:00:00'},m)
 const store=storage(),key=publishPreferencesKey('d',a.settings.site)
 writePublishPreferences(store,key,{form:{...base,tags:'Windows, 新聞'},touched:new Set(['tags']),seo:{title:'SEO'}})
 const p=readPublishPreferences(store,key)
 const merged=mergeRemoteForm(base,p.form,p.touched)
 assert.deepEqual(buildOptions(merged,p.touched,m),{tags:[88,3,'新聞']})
 assert.deepEqual(merged.categories,[6])
 assert.equal(p.seo.title,'SEO')
 for(const k of [publishPreferencesKey('x',a.settings.site),publishPreferencesKey('d',b.settings.site)])assert.equal(readPublishPreferences(store,k).touched.size,0)
})
