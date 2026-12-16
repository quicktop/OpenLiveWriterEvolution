// Word / Excel clipboard cleanup, using fixed fixtures shaped like real Office clipboard HTML.
import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'

const dom=new JSDOM('')
globalThis.DOMParser=dom.window.DOMParser
const {cleanOfficePaste,isOfficeHtml,parseStyle}=await import('../office-paste.js')
test.after(()=>{delete globalThis.DOMParser;dom.window.close()})

const word=body=>`<html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta http-equiv=Content-Type content="text/html; charset=utf-8"><meta name=ProgId content=Word.Document>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Normal</w:View></w:WordDocument></xml><![endif]-->
<style><!-- p.MsoNormal{margin:0cm;font-size:11.0pt;font-family:"Calibri",sans-serif;} --></style></head>
<body lang=ZH-TW style='tab-interval:24.0pt'><!--StartFragment-->${body}<!--EndFragment--></body></html>`

const parse=html=>new dom.window.DOMParser().parseFromString(html,'text/html').body

test('non-Office HTML is returned untouched and non-strings become empty',()=>{
 const html='<p class="x" style="color:red">Hello <b>web</b></p>'
 assert.equal(cleanOfficePaste(html),html)
 assert.equal(isOfficeHtml(html),false)
 assert.equal(cleanOfficePaste(null),'')
 assert.ok(isOfficeHtml(word('<p class=MsoNormal>x</p>')))
})

test('Word paragraphs lose Mso classes, fonts, o:p and conditional comments but keep formatting',()=>{
 const out=cleanOfficePaste(word(`<p class=MsoNormal style='margin-bottom:0cm;line-height:normal'><span lang=EN-US style='font-size:12.0pt;font-family:"Calibri",sans-serif;mso-ascii-theme-font:minor-latin'>Hello <b>bold</b> <span style='font-style:italic'>italic</span> <span style='text-decoration:underline'>under</span> <span style='color:#C00000'>red</span> <span style='color:windowtext'>plain</span><o:p></o:p></span></p>
<p class=MsoNormal><o:p>&nbsp;</o:p></p>
<p class=MsoNormal align=center style='text-align:center'><span style='background:yellow;mso-highlight:yellow'>marked</span> x<sup>2</sup> <span style='vertical-align:sub'>low</span></p>
<p class=MsoTitle>Title</p>`))
 assert.doesNotMatch(out,/Mso|mso-|<o:p|font-family|font-size|lang=|<!--|xml|class=/i)
 const b=parse(out)
 assert.equal(b.querySelectorAll('p').length,2,out) // the empty spacer paragraph is gone
 assert.ok(b.querySelector('b')?.textContent==='bold')
 assert.equal(b.querySelector('em')?.textContent,'italic')
 assert.equal(b.querySelector('u')?.textContent,'under')
 assert.match(out,/<span style="color: #C00000">red<\/span>/)
 assert.doesNotMatch(out,/windowtext/)
 assert.equal(b.querySelectorAll('p')[1].getAttribute('style'),'text-align: center')
 assert.equal(b.querySelector('mark')?.getAttribute('data-color'),'yellow')
 assert.equal(b.querySelector('sub')?.textContent,'low')
 assert.equal(b.querySelector('h1')?.textContent,'Title')
})

test('keepFonts keeps font family and size',()=>{
 const out=cleanOfficePaste(word(`<p class=MsoNormal><span style='font-size:14.0pt;font-family:Georgia'>x</span></p>`),{keepFonts:true})
 assert.match(out,/font-family: Georgia; font-size: 14.0pt/)
})

test('Word bullet and numbered lists become nested ul/ol with markers removed',()=>{
 const item=(cls,level,lfo,marker,text)=>`<p class=${cls} style='margin-left:${level*24}pt;text-indent:-18.0pt;mso-list:l${lfo-1} level${level} lfo${lfo}'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span></span><![endif]><span>${text}</span></p>\n`
 const out=cleanOfficePaste(word(
  item('MsoListParagraphCxSpFirst',1,1,'·','Apple')+
  item('MsoListParagraphCxSpMiddle',2,1,'o','Seed')+
  item('MsoListParagraphCxSpLast',1,1,'·','Banana')+
  '<p class=MsoNormal>between</p>\n'+
  item('MsoListParagraphCxSpFirst',1,2,'3.','Third')+
  item('MsoListParagraphCxSpLast',1,2,'4.','Fourth')))
 const b=parse(out)
 const ul=b.querySelector('ul')
 assert.ok(ul,out)
 assert.deepEqual([...ul.children].map(li=>li.querySelector('p').textContent),['Apple','Banana'])
 assert.equal(ul.querySelector('li ul li')?.textContent,'Seed')
 const ol=b.querySelector('ol')
 assert.equal(ol.getAttribute('start'),'3')
 assert.deepEqual([...ol.children].map(li=>li.textContent),['Third','Fourth'])
 assert.doesNotMatch(out,/·|supportLists|Ignore|Symbol/)
 assert.equal(b.children[1].tagName,'P') // paragraph between the two lists stays in order
})

test('Word images with local file paths and VML shapes are dropped, web images kept',()=>{
 const out=cleanOfficePaste(word(`<p class=MsoNormal><!--[if gte vml 1]><v:shape id="Picture_1" style='width:100pt'><v:imagedata src="file:///C:/Users/x/AppData/Local/Temp/msohtmlclip1/01/clip_image001.png"/></v:shape><![endif]--><![if !vml]><img width=133 height=100 src="file:///C:/Users/x/AppData/Local/Temp/clip_image002.png" v:shapes="Picture_1"><![endif]><img src="https://example.com/a.png" alt="A" width=200 style='width:2in'>text</p>`))
 assert.doesNotMatch(out,/file:|v:shape|imagedata/)
 assert.match(out,/<img src="https:\/\/example.com\/a.png" alt="A" width="200">text/)
})

test('links keep href, Word bookmarks and unsafe links are unwrapped',()=>{
 const out=cleanOfficePaste(word(`<p class=MsoNormal><a name="_Toc1">Heading</a> <a href="#_Toc1">toc</a> <a href="https://example.com/" style='color:#0563C1'>site</a> <a href="javascript:alert(1)">bad</a></p>`))
 assert.match(out,/<a href="https:\/\/example.com\/" style="color: #0563C1">site<\/a>/)
 assert.doesNotMatch(out,/name=|_Toc|javascript/)
 assert.match(out,/Heading toc/)
})

test('Chinese text wrapped by Word gets no stray spaces; Latin wrap becomes a space',()=>{
 const out=cleanOfficePaste(word(`<p class=MsoNormal><span>這是一段很長的中文\r\n文字，Word 會\r\n自動換行 and English\r\nwords</span></p>`))
 assert.match(out,/中文文字，Word 會自動換行 and English words/)
})

test('Excel tables keep structure, spans and class-based formatting',()=>{
 const excel=`<html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
<head><meta name=ProgId content=Excel.Sheet><meta name=Generator content="Microsoft Excel 15">
<style><!--table{mso-displayed-decimal-separator:"\\.";}
.xl65{mso-style-parent:style0;font-weight:700;text-align:center;}
.xl66{mso-style-parent:style0;color:red;mso-number-format:"0\\.00";text-align:right;}
--></style></head><body link="#0563C1" vlink="#954F72">
<table border=0 cellpadding=0 cellspacing=0 width=256 style='border-collapse:collapse;width:192pt'>
<!--StartFragment--><col width=64 span=4 style='width:48pt'>
<tr height=19 style='height:14.25pt'><td height=19 class=xl65 width=64 style='height:14.25pt;width:48pt'>品項</td><td class=xl65 width=64>價格</td><td colspan=2 class=xl65>備註</td></tr>
<tr height=19><td height=19 style='height:14.25pt'>蘋果</td><td class=xl66 align=right x:num="12.5">12.50</td><td>甜<br style='mso-data-placement:same-cell'>脆</td><td></td></tr>
<!--EndFragment--></table></body></html>`
 const out=cleanOfficePaste(excel)
 assert.doesNotMatch(out,/xl6|mso-|x:num|<col|width=|height=|border=|cellpadding/i)
 const b=parse(out), rows=b.querySelectorAll('tr')
 assert.equal(rows.length,2)
 const head=rows[0].querySelectorAll('td')
 assert.equal(head[0].querySelector('p').getAttribute('style'),'text-align: center')
 assert.equal(head[0].querySelector('strong').textContent,'品項')
 assert.equal(head[2].getAttribute('colspan'),'2')
 const price=rows[1].querySelectorAll('td')[1]
 assert.equal(price.querySelector('p').getAttribute('style'),'text-align: right')
 assert.equal(price.textContent,'12.50')
 assert.ok(rows[1].querySelectorAll('td')[2].querySelector('br'))
})

test('Google Docs bold wrapper is unwrapped and span weights become strong',()=>{
 const out=cleanOfficePaste(`<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234"><p dir="ltr"><span style="font-size:11pt;font-family:Arial;color:#000000;background-color:transparent;font-weight:700;">Bold</span><span style="font-size:11pt;color:#000000;font-weight:400;"> text</span></p></b>`)
 assert.equal(out,'<p><strong>Bold</strong> text</p>')
})

test('parseStyle handles !important, empty and malformed declarations',()=>{
 const m=parseStyle('color: Red !important; ;bad; FONT-WEIGHT:700')
 assert.equal(m.get('color'),'Red'); assert.equal(m.get('font-weight'),'700'); assert.equal(m.size,2)
})

test('page breaks, smart tags and Word content controls do not leak',()=>{
 const out=cleanOfficePaste(word(`<p class=MsoNormal><st1:place w:st="on">Taipei</st1:place><w:sdt>in control</w:sdt></p><br clear=all style='mso-special-character:line-break;page-break-before:always'><p class=MsoNormal>next</p>`))
 assert.equal(out.replace(/>\s+</g,'><'),'<p>Taipeiin control</p><p>next</p>')
})
