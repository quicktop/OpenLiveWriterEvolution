// #05 picture tools: annotations, logo, nine positions, free crop, adjustments, auto paste, originals.
import test from 'node:test'
import assert from 'node:assert/strict'
import {POSITIONS,POSITION_LABELS,anchorOf,placeBox,markLayout,logoLayout,drawLogo,normalizeCrop,isFullCrop,cropToSource,sourceRect,needsCanvas,needsRedraw,
 rectFromDrag,RATIOS,mirrorRect,normalizeAnnotation,nextNumber,boxOf,mosaicRegions,drawAnnotation,drawAnnotations,pixelate,mosaicCell,strokeOf,
 normalizeAdjust,isNeutral,cssFilter,buildRequest,isMissingCommand,FORMATS,BUILTIN_PRESETS,normalizePreset,applyPreset,savePreset,
 LOGO_KEY,validLogo,loadLogo,saveLogo,AUTO_KEY,loadAutoPaste,saveAutoPaste,autoPasteSettings,autoPastable,advice,formatOf,mimeOf,
 hybridOriginals,originalStore,memoryBackend,LIMITS} from '../picture-tools.js'

const PNG='data:image/png;base64,iVBORw0KGgo='
const storage=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),m}}
const close=(a,b,eps=1e-9)=>assert.ok(Math.abs(a-b)<eps,`${a} ≈ ${b}`)
function recorder(){
 const calls=[]
 const ctx=new Proxy({calls},{get(target,k){if(k in target)return target[k];return (...a)=>calls.push([k,...a])},set(target,k,v){target[k]=v;return true}})
 return ctx
}

test('nine anchor positions with bilingual labels',()=>{
 assert.equal(POSITIONS.length,9)
 for(const p of POSITIONS){assert.ok(POSITION_LABELS[p][0]&&POSITION_LABELS[p][1],p)}
 assert.deepEqual(anchorOf('tc'),{h:'c',v:'t'});assert.deepEqual(anchorOf('ml'),{h:'l',v:'m'});assert.deepEqual(anchorOf('c'),{h:'c',v:'m'})
 assert.deepEqual(anchorOf('bogus'),{h:'r',v:'b'})
 const expect={tl:[10,10],tc:[40,10],tr:[70,10],ml:[10,40],c:[40,40],mr:[70,40],bl:[10,70],bc:[40,70],br:[70,70]}
 for(const [p,[x,y]] of Object.entries(expect)){const b=placeBox(100,100,20,20,p,10);assert.deepEqual([b.x,b.y],[x,y],p)}
 const l=markLayout(1000,500,{pos:'bc',font:10});assert.deepEqual([l.x,l.y,l.align,l.baseline],[500,480,'center','bottom'])
 const m=markLayout(1000,500,{pos:'mr'});assert.deepEqual([l.pad,m.x,m.y,m.align,m.baseline],[20,980,250,'right','middle'])
 assert.equal(normalizePreset({pos:'tc',logoPos:'ml'}).pos,'tc');assert.equal(normalizePreset({logoPos:'ml'}).logoPos,'ml')
})

test('logo layout scales with the output, keeps aspect and stays inside',()=>{
 assert.deepEqual(logoLayout(1000,800,200,100,{logoPos:'br',logoScale:20}),{x:768,y:668,width:200,height:100})
 assert.deepEqual(logoLayout(1000,800,200,100,{logoPos:'tl',logoScale:20}),{x:32,y:32,width:200,height:100})
 const tall=logoLayout(400,100,10,100,{logoPos:'c',logoScale:60});assert.ok(tall.height<=100-8&&tall.width>=1)
 assert.equal(logoLayout(100,100,0,10,{}),null)
 const ctx=recorder();drawLogo(ctx,1000,800,{width:200,height:100},{logo:false});assert.equal(ctx.calls.length,0)
 drawLogo(ctx,1000,800,null,{logo:true});assert.equal(ctx.calls.length,0)
 drawLogo(ctx,1000,800,{width:200,height:100},{logo:true,logoPos:'tr',logoScale:10,logoOpacity:50})
 const draw=ctx.calls.find(c=>c[0]==='drawImage');assert.deepEqual(draw.slice(2),[868,32,100,50]);assert.equal(ctx.globalAlpha,.5)
})

test('logo bitmap storage is validated and bounded; presets never contain it',()=>{
 const st=storage()
 assert.equal(loadLogo(st),'')
 assert.equal(saveLogo(st,PNG),PNG);assert.equal(loadLogo(st),PNG)
 for(const bad of ['data:image/svg+xml;base64,PHN2Zz4=','https://x/logo.png','data:image/png;base64,'+'A'.repeat(LIMITS.logoChars)])assert.throws(()=>saveLogo(st,bad),/logo/)
 assert.equal(validLogo('data:image/png;base64,abc<script>'),false)
 st.setItem(LOGO_KEY,'javascript:alert(1)');assert.equal(loadLogo(st),'')
 saveLogo(st,'');assert.equal(loadLogo(st),'')
 const p=savePreset(st,{name:'L',logo:true,logoPos:'tc',logoScale:999,logoOpacity:1,logoSrc:PNG})
 assert.deepEqual([p.logo,p.logoPos,p.logoScale,p.logoOpacity],[true,'tc',60,5])
 assert.ok(!JSON.stringify(p).includes('base64'))
})

test('free crop normalizes and legacy percent crop still works',()=>{
 assert.deepEqual(normalizeCrop(50),{x:.25,y:.25,w:.5,h:.5})
 assert.deepEqual(normalizeCrop(undefined),{x:0,y:0,w:1,h:1})
 assert.deepEqual(normalizeCrop({x:.9,y:-1,w:.5,h:2}),{x:.5,y:0,w:.5,h:1})
 assert.equal(normalizeCrop({x:0,y:0,w:0,h:0}).w,.02)
 assert.equal(isFullCrop(100),true);assert.equal(isFullCrop({x:0,y:0,w:1,h:1}),true);assert.equal(isFullCrop({x:.1,y:0,w:.9,h:1}),false)
 assert.equal(needsCanvas({x:.1,y:.1,w:.5,h:.5},0),true);assert.equal(needsCanvas({x:0,y:0,w:1,h:1},0),false)
 assert.deepEqual(sourceRect(1000,500,{x:.1,y:.2,w:.5,h:.4},0),{sx:100,sy:100,sw:500,sh:200,width:500,height:200,turn:0})
})

test('crop in rotated space maps to the same source pixels for every quarter turn',()=>{
 const crop={x:.15,y:.3,w:.5,h:.45}
 const rotate=(fx,fy,t)=>[[fx,fy],[1-fy,fx],[1-fx,1-fy],[fy,1-fx]][t]
 for(let t=0;t<4;t++){
  const s=cropToSource(crop,t)
  for(let i=1;i<40;i++)for(let j=1;j<40;j++){
   const u=i/40+.003,v=j/40+.007
   const [fx,fy]=rotate(u,v,t)
   const inRot=fx>crop.x&&fx<crop.x+crop.w&&fy>crop.y&&fy<crop.y+crop.h
   const inSrc=u>s.x&&u<s.x+s.w&&v>s.y&&v<s.y+s.h
   assert.equal(inSrc,inRot,`turn ${t} at ${u},${v}`)
  }
 }
 const r=sourceRect(1000,500,crop,1)
 assert.equal(r.turn,1);assert.equal(r.width,r.sh);assert.equal(r.height,r.sw)
 assert.ok(r.sx+r.sw<=1000&&r.sy+r.sh<=500)
})

test('drag rectangles: free, ratio-locked and clamped to the picture',()=>{
 assert.deepEqual(rectFromDrag(.8,.9,.2,.1),{x:.2,y:.1,w:.6000000000000001,h:.8})
 const sq=rectFromDrag(0,0,.5,.2,RATIOS['1:1'],2) // 2:1 picture: 1:1 pixels means h fraction = 2 × w fraction
 close(sq.w*2,sq.h*1*1);close(sq.w,.5);close(sq.h,1)
 const wide=rectFromDrag(.5,.5,1,1,RATIOS['16:9'],1)
 close(wide.w/wide.h,16/9,1e-9);assert.ok(wide.x+wide.w<=1+1e-9&&wide.y+wide.h<=1+1e-9)
 const back=rectFromDrag(.5,.5,0,0,RATIOS['4:3'],1);assert.ok(back.x>=-1e-9&&back.y>=-1e-9);close(back.w/back.h,4/3)
 assert.deepEqual(rectFromDrag(-5,2,'x',.5),{x:0,y:.5,w:0,h:.5})
 const mx=mirrorRect({x:.1,y:.2,w:.3,h:.4},true,false);close(mx.x,.6);assert.deepEqual([mx.y,mx.w,mx.h],[.2,.3,.4])
 const m=mirrorRect(mirrorRect({x:.1,y:.2,w:.3,h:.4},true,true),true,true);close(m.x,.1);close(m.y,.2)
})

test('annotations are normalized, numbered and bounded',()=>{
 assert.equal(normalizeAnnotation({type:'circle'}),null)
 assert.equal(normalizeAnnotation({type:'rect',x1:.1,y1:.1,x2:.101,y2:.5}),null,'degenerate rect')
 assert.equal(normalizeAnnotation({type:'arrow',x1:.1,y1:.1,x2:.1,y2:.1}),null,'zero-length arrow')
 assert.equal(normalizeAnnotation({type:'text',x1:.1,y1:.1,text:'  '}),null)
 const a=normalizeAnnotation({type:'arrow',x1:-1,y1:.2,x2:2,y2:.8,color:'red',size:99,extra:'x'})
 assert.deepEqual(a,{type:'arrow',x1:0,y1:.2,x2:1,y2:.8,color:'#e53935',size:20})
 const txt=normalizeAnnotation({type:'text',x1:.5,y1:.5,text:'說明'.repeat(200),color:'#00FF00'})
 assert.equal(txt.text.length,LIMITS.textChars);assert.equal(txt.color,'#00ff00');assert.equal(txt.x2,.5)
 assert.equal(normalizeAnnotation({type:'number',x1:.5,y1:.5,n:0}).n,1)
 const list=[{type:'number',n:1},{type:'rect'},{type:'number',n:4}]
 assert.equal(nextNumber([]),1);assert.equal(nextNumber(list),5)
 assert.deepEqual(boxOf({x1:.8,y1:.6,x2:.2,y2:.1}),{x:.2,y:.1,w:.6000000000000001,h:.5})
 assert.deepEqual(mosaicRegions([{type:'rect',x1:0,y1:0,x2:1,y2:1},{type:'mosaic',x1:.5,y1:.5,x2:.1,y2:.1}]),[{x:.1,y:.1,w:.4,h:.4}])
})

test('drawAnnotation renders arrows, rectangles, text and numbers in output pixels; mosaic is not drawn',()=>{
 const W=1000,H=500
 const rect=recorder();drawAnnotation(rect,W,H,{type:'rect',x1:.5,y1:.6,x2:.1,y2:.2,color:'#123456',size:4})
 rect.calls.find(c=>c[0]==='strokeRect').slice(1).forEach((v,i)=>close(v,[100,100,400,200][i],1e-6));assert.equal(rect.strokeStyle,'#123456');assert.equal(rect.lineWidth,strokeOf(W,H,4))
 const arrow=recorder();drawAnnotation(arrow,W,H,{type:'arrow',x1:0,y1:0,x2:.5,y2:.5,color:'#ff0000',size:4})
 const names=arrow.calls.map(c=>c[0]);assert.ok(names.includes('stroke')&&names.includes('fill'),'shaft and head')
 assert.deepEqual(arrow.calls.filter(c=>c[0]==='moveTo')[1].slice(1),[500,250],'head starts at tip')
 const text=recorder();drawAnnotation(text,W,H,{type:'text',x1:.1,y1:.2,text:'看這裡',color:'#000000',size:4})
 assert.deepEqual(text.calls.find(c=>c[0]==='fillText').slice(1),['看這裡',100,100]);assert.ok(text.calls.some(c=>c[0]==='strokeText'),'outlined for legibility')
 const num=recorder();drawAnnotation(num,W,H,{type:'number',x1:.5,y1:.5,n:12,color:'#e53935',size:4})
 assert.equal(num.calls.find(c=>c[0]==='arc')[1],500);assert.equal(num.calls.find(c=>c[0]==='fillText')[1],'12')
 const mosaic=recorder();drawAnnotation(mosaic,W,H,{type:'mosaic',x1:0,y1:0,x2:1,y2:1});assert.equal(mosaic.calls.length,0)
 const many=recorder();drawAnnotations(many,W,H,[{type:'rect',x1:0,y1:0,x2:.5,y2:.5,color:'#000000',size:1},{type:'mosaic',x1:0,y1:0,x2:1,y2:1}])
 assert.equal(many.calls.filter(c=>c[0]==='strokeRect').length,1)
 for(const c of [rect,arrow,text,num])assert.equal(c.calls.filter(x=>x[0]==='save').length,c.calls.filter(x=>x[0]==='restore').length)
})

test('pixelate downsamples each region and scales it back without smoothing',()=>{
 const tctx=recorder(),made=[],scratch=(w,h)=>{made.push([w,h]);return {getContext:()=>tctx}}
 const ctx=recorder(),canvas={id:'src'}
 pixelate(ctx,canvas,1000,500,[{x:.1,y:.2,w:.2,h:.2}],4,scratch)
 const cell=mosaicCell(1000,500,4);assert.equal(cell,20)
 assert.deepEqual(made,[[10,5]])
 assert.deepEqual(tctx.calls.find(c=>c[0]==='drawImage').slice(1),[canvas,100,100,200,100,0,0,10,5])
 assert.deepEqual(ctx.calls.find(c=>c[0]==='drawImage').slice(2),[0,0,10,5,100,100,200,100])
 assert.equal(ctx.imageSmoothingEnabled,false)
 const none=recorder();pixelate(none,canvas,100,100,[{x:1,y:1,w:0,h:0}],4,scratch);assert.equal(none.calls.length,0)
})

test('adjustments follow the #04 contract and are omitted when neutral',()=>{
 assert.deepEqual(normalizeAdjust(),{brightness:0,contrast:0,flipX:false,flipY:false})
 assert.deepEqual(normalizeAdjust({brightness:150,contrast:-300,flipX:'yes',flipY:true}),{brightness:100,contrast:-100,flipX:false,flipY:true})
 assert.equal(isNeutral({}),true);assert.equal(isNeutral({flipX:true}),false)
 assert.equal(cssFilter({}),'none');assert.equal(cssFilter({brightness:20,contrast:-50}),'brightness(1.20) contrast(0.50)')
 const plain=buildRequest({src:PNG,width:10,format:'png',quality:90,brightness:0,contrast:0,flipX:false,flipY:false})
 assert.deepEqual(Object.keys(plain).sort(),['format','quality','src','width'])
 assert.deepEqual(buildRequest({src:PNG,width:10,format:'avif',quality:60,brightness:-120,contrast:30,flipX:true,flipY:true}),
  {src:PNG,width:10,format:'avif',quality:60,brightness:-100,contrast:30,flipX:true,flipY:true})
 assert.ok(FORMATS.includes('avif'));assert.ok(BUILTIN_PRESETS.some(p=>p.format==='avif'))
 assert.throws(()=>buildRequest({src:'data:image/avif;base64,AAAA',width:1,format:'png',quality:1}),/invalid/,'AVIF input is redrawn first')
 assert.equal(isMissingCommand('Command keep_original not found'),true);assert.equal(isMissingCommand(new Error('unknown command get_original')),true)
 assert.equal(isMissingCommand('too-large'),false)
})

test('sources that the Rust decoder cannot read are redrawn first',()=>{
 assert.equal(needsRedraw(PNG,100,0),false)
 assert.equal(needsRedraw('data:image/gif;base64,R0lG',100,0),true)
 assert.equal(needsRedraw('data:image/avif;base64,AAAA',100,0),true)
 assert.equal(needsRedraw(PNG,100,0,[{type:'mosaic'}]),true)
 assert.equal(formatOf('data:image/avif;base64,AA'),'avif');assert.equal(mimeOf('data:image/svg+xml;base64,AA'),'image/svg+xml')
 assert.deepEqual(advice('data:image/avif;base64,AA','webp',false),['avif-input'])
 assert.deepEqual(advice('data:image/avif;base64,AA','avif',true),['avif-restore','avif-output'])
 assert.deepEqual(advice(PNG,'jpeg',false),[])
})

test('presets apply only their own keys',()=>{
 const base=normalizePreset({mark:'© me',logo:true,width:300})
 const after=applyPreset(base,BUILTIN_PRESETS.find(p=>p.id==='web800'))
 assert.deepEqual([after.width,after.format,after.mark,after.logo],[800,'webp','© me',true])
})

test('automatic paste presets are opt-in and fall back safely',()=>{
 const st=storage()
 assert.deepEqual(loadAutoPaste(st),{enabled:false,preset:'web1200'})
 assert.equal(autoPasteSettings(st,PNG),null,'off by default')
 st.setItem(AUTO_KEY,'{oops');assert.deepEqual(loadAutoPaste(st),{enabled:false,preset:'web1200'})
 saveAutoPaste(st,{enabled:true,preset:'web800',junk:1});assert.equal(st.getItem(AUTO_KEY),'{"enabled":true,"preset":"web800"}')
 const s=autoPasteSettings(st,PNG);assert.deepEqual([s.width,s.format,s.quality,s.mark,s.logo],[800,'webp',80,'',false])
 const p=savePreset(st,{name:'Shop',width:640,format:'jpeg',quality:70,mark:'© shop',pos:'bc',logo:true,logoPos:'tl'})
 saveAutoPaste(st,{enabled:true,preset:p.id})
 const u=autoPasteSettings(st,PNG);assert.deepEqual([u.width,u.format,u.mark,u.pos,u.logo,u.logoPos],[640,'jpeg','© shop','bc',true,'tl'])
 saveAutoPaste(st,{enabled:true,preset:'deleted'});assert.equal(autoPasteSettings(st,PNG),null)
 assert.equal(autoPastable(PNG),true);assert.equal(autoPastable('data:image/avif;base64,AA'),true)
 for(const bad of ['data:image/gif;base64,R0lG','data:image/svg+xml;base64,PHN2Zz4=','https://example.com/a.png','blob:x',null])assert.equal(autoPastable(bad),false,String(bad))
})

test('originals use the native SQLite commands with earliest-original semantics',async()=>{
 const db=new Map(),calls=[]
 const invoke=async(cmd,args)=>{calls.push([cmd,args]);if(cmd==='get_original')return db.get(args.src)??null;if(cmd==='keep_original'){db.set(args.src,args.original);return null}throw new Error('unexpected')}
 const fallback=originalStore(memoryBackend())
 const store=hybridOriginals(invoke,fallback)
 await store.remember('data:edit1','data:orig')
 assert.deepEqual(calls.at(-1),['keep_original',{src:'data:edit1',original:'data:orig'}])
 await store.remember('data:edit2','data:edit1')
 assert.deepEqual(calls.at(-1),['keep_original',{src:'data:edit2',original:'data:orig'}],'re-edit keeps the first original')
 assert.equal(await store.find('data:edit2'),'data:orig')
 await store.remember('data:same','data:same');assert.equal(db.has('data:same'),false)
 assert.equal(store.native,true)
 // Entries saved in IndexedDB by earlier builds stay reachable.
 await fallback.remember('data:legacy','data:legacy-orig')
 assert.equal(await store.find('data:legacy'),'data:legacy-orig')
})

test('originals fall back to IndexedDB when the native commands are missing',async()=>{
 let n=0
 const invoke=async cmd=>{n++;throw new Error(`Command ${cmd} not found`)}
 const backend=memoryBackend(),store=hybridOriginals(invoke,originalStore(backend))
 await store.remember('data:b','data:a')
 assert.equal(store.native,false)
 assert.equal(await store.find('data:b'),'data:a')
 const before=n;await store.find('data:b');assert.equal(n,before,'no more native attempts after a missing command')
 assert.equal((await backend.all()).length,1)
 const failing=hybridOriginals(async cmd=>{if(cmd==='get_original')return null;throw new Error('disk full')},originalStore(memoryBackend()))
 await assert.rejects(failing.remember('data:x','data:y'),/disk full/,'real storage errors surface to the caller')
 const noInvoke=hybridOriginals(undefined,originalStore(memoryBackend()))
 await noInvoke.remember('data:q','data:p');assert.equal(await noInvoke.find('data:q'),'data:p')
})
