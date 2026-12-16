import React,{useState} from 'react'
import {version} from './package.json'
import zh from './CHANGELOG.md?raw'
import en from './CHANGELOG.en.md?raw'
import {matchesRelease,releases} from './changelog.js'

const chinese=releases(zh),english=releases(en)

export function About({t}){
 const [query,setQuery]=useState('')
 const rows=t(chinese,english).filter(row=>matchesRelease(row,query))
 const search=t('搜尋版本或功能，例如 α48、表格','Search versions or features, e.g. alpha.48 or table')
 return <section className="release-notes">
  <strong>Open Live Writer Evolution Rust</strong>
  <p>{t('目前版本','Current version')}　{version} · Windows x64</p>
  <h3>{t('版本更新紀錄','Release notes')}</h3>
  <input type="search" aria-label={search} placeholder={search} value={query} onChange={e=>setQuery(e.target.value)}/>
  {!rows.length&&<p role="status">{t('找不到符合的版本。','No matching releases.')}</p>}
  {rows.map(({name,groups},i)=><details key={name} open={i===0||!!query.trim()}>
   <summary>{name}</summary>
   {groups.map(g=><div key={g.name}><h4>{g.name}</h4>
    <ul>{g.items.map(item=><li key={item}>{item}</li>)}</ul></div>)}
  </details>)}
 </section>
}
