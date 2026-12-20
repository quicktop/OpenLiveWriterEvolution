// Keep source text verbatim until the user explicitly edits it.
export function normalize(text) { return text.replace(/\r\n?/g,'\n') }
export function sourceChange(before, changeSet) {
  const offsets = [0]
  for (let i=0;i<before.length;i++) {
    if (before[i]==='\r' && before[i+1]==='\n') i++
    offsets.push(i+1)
  }
  const newline=before.match(/\r\n?|\n/)?.[0] || '\n'
  let cursor=0, result=''
  changeSet.iterChanges((a,b,_c,_d,inserted)=>{
    result+=before.slice(cursor,offsets[a])+inserted.sliceString(0,inserted.length,newline)
    cursor=offsets[b]
  })
  return result+before.slice(cursor)
}
export function preview(html, clean) {
  const safe = clean(html,{FORBID_TAGS:['style','form','iframe','object','svg','math','audio','video','source','link','base','meta'],FORBID_ATTR:['href','srcset','action']})
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>body{font:17px/1.85 'Segoe UI',sans-serif;color:#243341;overflow-wrap:anywhere;margin:0}a[data-olw-url]{color:#0969da;text-decoration:underline;cursor:pointer}img{max-width:100%}pre{white-space:pre-wrap}</style>${safe}`
}
