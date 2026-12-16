// SYNTHETIC local fixtures, saved through the app's own IPC into the disposable sandbox only.
(async()=>{
 const inv=window.__TAURI_INTERNALS__.invoke
 const table='<table><tbody><tr><th>欄位一</th><th>欄位二</th><th>很長的欄位標題用來測試窄視窗</th><th>D</th></tr>'+
  Array.from({length:6},(_,r)=>'<tr>'+Array.from({length:4},(_,c)=>'<td>儲存格 '+r+'-'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table>'
 const long='<p>'+'這是一段很長的模擬內文，用來產生長草稿與捲動。'.repeat(30)+'</p>'
 const titles=[
  '這是一個非常非常長的文章標題，用來檢查分頁、側欄、發布視窗與文章中心是否會被裁切或重疊，並且包含 English words 與數字 1234567890',
  'Supercalifragilisticexpialidocious_AnUnbrokenEnglishTitleWithoutAnySpacesToForceOverflow_0123456789',
  '表格屬性測試文章', '短標題', '模擬已發布文章（代稱測試）']
 const ids={}
 for(const [i,title] of titles.entries()){
  const html=i===2?'<p>表格如下：</p>'+table+long:'<h2>小節</h2>'+long+'<p>結尾。</p>'
  const d=await inv('save',{draft:{id:'',revision:0,title,html,updated:0}})
  ids[title]=d.id
 }
 for(let i=0;i<50;i++)await inv('save',{draft:{id:'',revision:0,title:(i%6===0?'長草稿標題測試第 '+i+' 篇，包含相當多的中文字以觀察側欄換行情形':'模擬草稿 '+i),html:'<p>草稿 '+i+'</p>',updated:0}})
 const acct=await inv('account_save',{account:{id:'',name:'模擬網站（example.invalid）',remember:true,settings:{site:'https://example.invalid/',user:'writer',password:'synthetic-not-sent',route:'wp',host:'',login:'',port:21,secret:'',folder:'',public:''}}})
 return JSON.stringify({ids,account:acct.id})
})()
