import {readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'

// Include nested and scoped packages. Optional binaries for other platforms are absent.
const lock=JSON.parse(readFileSync('package-lock.json','utf8'))
for(const dir of Object.keys(lock.packages).sort()){
 if(!dir)continue
 if(!dir.startsWith('node_modules/')||dir.includes('..')||dir.includes('\\'))throw Error('Unexpected package path')
 let pkg
 try{pkg=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'))}
 catch(e){if(e.code==='ENOENT'&&lock.packages[dir].optional)continue;throw e}
 console.log('---- npm '+pkg.name+'@'+pkg.version+' | '+(pkg.license||'see package')+' | https://www.npmjs.com/package/'+pkg.name+' ----')
 if(pkg.name==='saxes'&&pkg.version==='6.0.0')console.log(readFileSync('signing/licenses/saxes.txt','utf8'))
 if(pkg.name==='@esbuild/win32-x64'&&pkg.version===lock.packages['node_modules/esbuild'].version)
   console.log(readFileSync('node_modules/esbuild/LICENSE.md','utf8'))
 for(const file of readdirSync(dir,{withFileTypes:true})){
  if(file.isFile()&&/^(licen[cs]e|copying|notice|patents|thirdpartynotices)([.-]|$)/i.test(file.name))
   console.log(readFileSync(join(dir,file.name),'utf8'))
 }
}
