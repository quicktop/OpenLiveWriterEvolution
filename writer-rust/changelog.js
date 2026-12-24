// The Markdown files are the only source of release notes. Render as plain text.
export function releases(text){
 const versions=[]
 let version,group
 for(const line of text.split(/\r?\n/)){
  if(line.startsWith('## ')){
   version={name:line.slice(3),groups:[]}
   versions.push(version)
   group=null
  }else if(line.startsWith('### ')){
   group={name:line.slice(4),items:[]}
   version.groups.push(group)
  }else if(line.startsWith('- '))group.items.push(line.slice(2))
  else if(version&&line.trim())throw Error('Unexpected changelog line: '+line)
 }
 return versions
}
export function matchesRelease(release,search){
 const q=search.normalize('NFKC').trim().toLowerCase().replace(/^α\s*/,'alpha.').replace(/^β\s*/,'beta.')
 if(/^(?:\d+\.\d+\.\d+-)?(?:(?:alpha|beta)\.?)?\d+$/.test(q))
  return release.name===q||new RegExp('-'+(/alpha|beta/.exec(q)?.[0]||'(?:alpha|beta)')+'\\.'+q.match(/\d+$/)[0]+'$').test(release.name)
 return [release.name,...release.groups.flatMap(g=>[g.name,...g.items])].some(s=>s.normalize('NFKC').toLowerCase().includes(q))
}
