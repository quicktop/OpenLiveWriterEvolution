// #05 shared: edit history, draggable watermark/logo placement, per-site paste presets and AVIF
// compatibility. Pure helpers only (no DOM, no Tauri, no network).
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHistory,recordHistory,undoHistory,redoHistory,canUndo,canRedo,changedKeys,historyShortcut,editsText,HISTORY_LIMIT} from '../picture-history.js'
import {normalizePreset,normalizeAt,applyPreset,markLayout,markBox,logoLayout,watermarkHit,watermarkCenter,moveWatermark,resetWatermark,
 AUTO_KEY,loadAutoPaste,saveAutoPaste,saveSiteAutoPaste,siteAutoPaste,autoPasteSettings,savePreset,compatibleFormat,fallbackFormat,
 pictureRecipe,BUILTIN_PRESETS,normalizeSites,SITE_LIMIT} from '../picture-tools.js'

const storage=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}}
const PNG='data:image/png;base64,iVBORw0KGgo='

test('history records, undoes and redoes snapshots without duplicates',()=>{
 let h=recordHistory(createHistory(null),{a:1,b:1})
 assert.equal(canUndo(h),false)
 assert.equal(recordHistory(h,{a:1,b:1}),h,'equal snapshot is a no-op (React bails out)')
 h=recordHistory(h,{a:2,b:1},{now:1000});h=recordHistory(h,{a:2,b:2},{now:5000})
 assert.equal(h.past.length,2)
 h=undoHistory(h);assert.deepEqual(h.present,{a:2,b:1});assert.equal(canRedo(h),true)
 h=undoHistory(h);assert.deepEqual(h.present,{a:1,b:1});assert.equal(canUndo(h),false)
 assert.equal(undoHistory(h),h)
 h=redoHistory(h);assert.deepEqual(h.present,{a:2,b:1})
 h=recordHistory(h,{a:9,b:1});assert.equal(canRedo(h),false,'a new edit clears redo')
 assert.equal(redoHistory(h),h)
})

test('history coalesces quick edits of the same fields only',()=>{
 let h=createHistory({s:{q:1},marks:[]})
 h=recordHistory(h,{s:{q:2},marks:[]},{now:1000})
 h=recordHistory(h,{s:{q:3},marks:[]},{now:1200})
 h=recordHistory(h,{s:{q:4},marks:[]},{now:1500})
 assert.equal(h.past.length,1,'slider drag is one step');assert.deepEqual(undoHistory(h).present.s,{q:1})
 h=recordHistory(h,{s:{q:5},marks:[]},{now:9000});assert.equal(h.past.length,2,'after a pause it is a new step')
 const k=['s']
 h=recordHistory(h,{s:{q:5},marks:[1]},{now:9100,coalesceKeys:k})
 h=recordHistory(h,{s:{q:5},marks:[1,2]},{now:9200,coalesceKeys:k})
 assert.equal(h.past.length,4,'layer edits never merge when not listed')
 assert.equal(changedKeys({a:1,b:[1]},{a:1,b:[2],c:0}),'b,c')
 let big=createHistory(0);for(let i=1;i<=HISTORY_LIMIT+20;i++)big=recordHistory(big,i,{coalesce:false})
 assert.equal(big.past.length,HISTORY_LIMIT)
})

test('history shortcuts and native text undo',()=>{
 assert.equal(historyShortcut({ctrlKey:true,key:'z'}),'undo')
 assert.equal(historyShortcut({ctrlKey:true,shiftKey:true,key:'Z'}),'redo')
 assert.equal(historyShortcut({metaKey:true,key:'y'}),'redo')
 assert.equal(historyShortcut({key:'z'}),'');assert.equal(historyShortcut({ctrlKey:true,altKey:true,key:'z'}),'')
 assert.equal(editsText({tagName:'INPUT',type:'text'}),true);assert.equal(editsText({tagName:'INPUT',type:'range'}),false)
 assert.equal(editsText({tagName:'TEXTAREA'}),true);assert.equal(editsText({tagName:'CANVAS'}),false);assert.equal(editsText(null),false)
})

test('dragged positions are optional, clamped and kept out of old recipes',()=>{
 assert.equal('markAt' in normalizePreset({}),false);assert.equal('logoAt' in normalizePreset({markAt:{x:'a',y:1}}),false)
 assert.deepEqual(normalizePreset({markAt:{x:1.5,y:-1},logoAt:{x:.25,y:.123456}}).markAt,{x:1,y:0})
 assert.deepEqual(normalizeAt({x:.25,y:.123456}),{x:.25,y:.1235})
 const old=pictureRecipe({mark:'©'},{}),now=pictureRecipe({mark:'©',markAt:null},{})
 assert.equal(JSON.stringify(old),JSON.stringify(now),'no markAt key unless dragged')
 assert.deepEqual(pictureRecipe({mark:'©',markAt:{x:.3,y:.4}},{}).settings.markAt,{x:.3,y:.4})
 // Presets: a saved drag travels with the preset; an anchor-only preset puts the mark back.
 const dragged={...normalizePreset({mark:'©'}),markAt:{x:.2,y:.2},logoAt:{x:.5,y:.5}}
 assert.deepEqual(applyPreset(dragged,BUILTIN_PRESETS[0]).markAt,{x:.2,y:.2},'built-ins never touch the mark')
 const anchored=applyPreset(dragged,{pos:'tl'});assert.equal('markAt' in anchored,false);assert.deepEqual(anchored.logoAt,{x:.5,y:.5})
 assert.deepEqual(applyPreset(normalizePreset({}),{pos:'tl',markAt:{x:.7,y:.7}}).markAt,{x:.7,y:.7})
})

test('mark and logo layouts follow the dragged centre and stay inside the picture',()=>{
 const l=markLayout(1000,500,{font:5,markAt:{x:.5,y:.5}})
 assert.deepEqual([l.align,l.baseline,l.x,l.y],['center','middle',500,250])
 const edge=markLayout(1000,500,{font:5,markAt:{x:0,y:1}});assert.ok(edge.x>=edge.pad&&edge.y<=500-edge.pad)
 const b=markBox(1000,500,{mark:'ABCD',font:5,markAt:{x:1,y:.5}},()=>200)
 assert.equal(b.x+b.width<=1000-20,true,'box clamped from the right edge');assert.equal(b.width,200)
 assert.equal(markBox(1000,500,{mark:''}),null)
 const r=logoLayout(1000,500,100,50,{logoScale:20,logoAt:{x:.5,y:.5}})
 assert.deepEqual(r,{x:400,y:200,width:200,height:100})
 assert.deepEqual(logoLayout(1000,500,100,50,{logoScale:20,logoAt:{x:1,y:1}}),{x:800,y:400,width:200,height:100})
 assert.deepEqual(logoLayout(1000,500,100,50,{logoScale:20,logoPos:'tl'}),{x:20,y:20,width:200,height:100},'anchor unchanged')
})

test('watermark hit testing, dragging and reset',()=>{
 const s={...normalizePreset({mark:'© me',pos:'br',logo:true,logoPos:'tl',logoScale:20})}
 const logo={width:100,height:50},W=1000,H=500
 assert.equal(watermarkHit(s,logo,.1,.1,W,H),'logo')
 const m=markBox(W,H,s);assert.equal(watermarkHit(s,logo,(m.x+m.width/2)/W,(m.y+m.height/2)/H,W,H),'mark')
 assert.equal(watermarkHit(s,logo,.5,.5,W,H),'')
 assert.equal(watermarkHit({...s,logo:false},logo,.1,.1,W,H),'','disabled logo is not hit')
 const c=watermarkCenter('logo',s,logo,W,H);assert.deepEqual(c,{x:.12,y:.14})
 const moved=moveWatermark(s,'logo',c,.3,.2);assert.deepEqual(moved.logoAt,{x:.42,y:.34})
 assert.deepEqual(moveWatermark(s,'mark',{x:.9,y:.9},.5,.5).markAt,{x:1,y:1})
 assert.equal(moveWatermark(s,'other',c,1,1),s)
 assert.equal('logoAt' in resetWatermark(moved,'logo'),false);assert.equal(resetWatermark(moved,'logo').logoPos,'tl')
 assert.equal(watermarkCenter('logo',{...s,logo:false},logo,W,H),null)
})

test('per-site paste presets: inherit, off, own preset and AVIF support',()=>{
 const st=storage()
 const shop=savePreset(st,{name:'Shop',width:640,format:'avif',quality:60,mark:'© shop',logo:true})
 assert.deepEqual(loadAutoPaste(st),{enabled:false,preset:'web1200'},'no sites key by default')
 assert.equal(autoPasteSettings(st,PNG,'blog-a'),null,'global off, no site choice')
 saveSiteAutoPaste(st,'blog-a',{preset:shop.id})
 const a=autoPasteSettings(st,PNG,'blog-a');assert.deepEqual([a.width,a.format,a.mark,a.logo],[640,'avif','© shop',true],'site preset enables auto paste')
 assert.equal(autoPasteSettings(st,PNG,'blog-b'),null,'other sites still follow the global switch')
 saveSiteAutoPaste(st,'blog-a',{avif:false})
 assert.equal(autoPasteSettings(st,PNG,'blog-a').format,'webp','site without AVIF gets WebP')
 assert.deepEqual(JSON.parse(st.getItem(AUTO_KEY)).sites,{'blog-a':{preset:shop.id,avif:false}})
 saveAutoPaste(st,{...loadAutoPaste(st),enabled:true,preset:'web800'})
 assert.equal(autoPasteSettings(st,PNG,'blog-b').format,'webp');assert.equal(autoPasteSettings(st,PNG).width,800,'no account = global')
 saveSiteAutoPaste(st,'blog-b',{preset:'none'});assert.equal(autoPasteSettings(st,PNG,'blog-b'),null,'site opted out')
 assert.deepEqual(siteAutoPaste(st,'blog-b'),{enabled:false,preset:'web800',avif:true,site:true})
 saveSiteAutoPaste(st,'blog-b',{preset:''});assert.equal('blog-b' in loadAutoPaste(st).sites,false,'empty choice removes the entry')
 saveSiteAutoPaste(st,'blog-a',{preset:'',avif:undefined});assert.equal('sites' in loadAutoPaste(st),false)
 saveSiteAutoPaste(st,'blog-c',{preset:'gone'});assert.equal(autoPasteSettings(st,PNG,'blog-c'),null,'deleted preset keeps the original')
 assert.throws(()=>saveSiteAutoPaste(st,'',{preset:'web800'}),/account/)
 const many=Object.fromEntries(Array.from({length:SITE_LIMIT+5},(_,i)=>['s'+i,{preset:'web800',junk:1}]))
 const n=normalizeSites({...many,'':{preset:'x'}});assert.equal(Object.keys(n).length,SITE_LIMIT);assert.deepEqual(n.s0,{preset:'web800'})
 assert.deepEqual(normalizeSites([1]),{});assert.deepEqual(normalizeSites({x:{}}),{})
})

test('format compatibility and AVIF fallback',()=>{
 assert.equal(compatibleFormat('avif',{avif:false}),'webp');assert.equal(compatibleFormat('avif',{}),'avif')
 assert.equal(compatibleFormat('auto',{avif:false}),'auto');assert.equal(compatibleFormat('png',{avif:false}),'png')
 assert.equal(fallbackFormat('avif'),'webp');assert.equal(fallbackFormat('webp'),'');assert.equal(fallbackFormat('auto'),'')
})
