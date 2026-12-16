import test from 'node:test'
import assert from 'node:assert/strict'
import {action,publishPreferencesKey,writePublishPreferences} from '../publish-options.js'
import {blankFilter,calendarEvents,filterRows,monthDate,monthDays,organizerRows,revisionsDiff} from '../organizer.js'

const site='https://one.example/blog/'
const other='https://two.example/'
const local={id:'draft',title:'Local',updated:4,site}
const remote={id:'remote:account:key:123',title:'Remote',updated:'2026-07-12T06:00:00',site:other,tags:['WordPress'],status:'future'}
const rows=organizerRows({local:[local],remote:[remote]})

test('cross-site filters distinguish archives and combine local and WordPress tags',()=>{
 const metadata={'local:draft':{starred:true,tags:['Feature']},[remote.id]:{archived:true}}
 assert.deepEqual(filterRows(rows,metadata,blankFilter).map(row=>row.title),['Local'])
 assert.equal(filterRows(rows,metadata,{...blankFilter,tag:'FEATURE',starred:true})[0].id,local.id)
 assert.equal(filterRows(rows,metadata,{...blankFilter,archived:true,site:other,tag:'wordpress'})[0].id,remote.id)
 assert.equal(filterRows(rows,metadata,{...blankFilter,source:'remote'}).length,0)
})

test('calendar separates local intent from cached remote status and filters both by site',()=>{
 const map=new Map()
 const storage={get length(){return map.size},key:i=>[...map.keys()][i],getItem:key=>map.get(key),setItem:(key,value)=>map.set(key,value)}
 const prefs={form:{date:'2026-07-12T08:00'},touched:['date'],live:true}
 const now=new Date('2026-07-01T00:00')
 writePublishPreferences(storage,publishPreferencesKey(local.id,site),prefs)
 writePublishPreferences(storage,publishPreferencesKey('removed',site),prefs)
 storage.setItem('writerPublish:v1:[','invalid')
 const all=calendarEvents(rows,storage,'',now)
 assert.equal(all.length,2)
 assert.equal(all[0].status,action(true,prefs.form,new Set(prefs.touched),now))
 assert.equal(all[0].date,new Date(prefs.form.date).getTime())
 assert.equal(all[1].date,0)
 assert.equal(calendarEvents(rows,storage,site,now).length,1)
 assert.equal(calendarEvents(rows,storage,other,now).length,1)
 const withDate=organizerRows({local:[],remote:[{...remote,dateGmt:'2026-07-12T06:30:00'}]})
 assert.equal(calendarEvents(withDate,storage,'',now)[0].date,Date.parse('2026-07-12T06:30:00Z'))
})

test('month navigation preserves month boundaries and computes leap days',()=>{
 const january=new Date(2028,0,31,23)
 const february=monthDate(january,1)
 assert.equal(february.getDate(),1)
 assert.equal(monthDays(february).at(-1).getDate(),29)
 assert.equal(monthDate(january,-1).getFullYear(),2027)
})

test('saved revision diff retains directional line changes and title differences',()=>{
 const result=revisionsDiff({title:'Before',html:'<p>old</p>'},{title:'After',html:'<p>new</p>'})
 assert.equal(result.title,false)
 assert.deepEqual(result.lines.map(line=>[line.op,line.text]),[['-','<p>old</p>'],['+','<p>new</p>']])
})
