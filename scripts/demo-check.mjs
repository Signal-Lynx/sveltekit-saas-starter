import {readdirSync,existsSync,statSync} from 'node:fs'
const root='demo-dist'
if (!existsSync(root+'/index.html')) throw new Error('Missing static homepage')
for(const p of ['_worker.js','functions','.env','server','.git']) if(existsSync(root+'/'+p)) throw new Error('Forbidden deployable path '+p)
function walk(d){return readdirSync(d).flatMap(n=>{let p=d+'/'+n;return statSync(p).isDirectory()?walk(p):[p]})}
const files=walk(root)
if(files.some(f=>f.endsWith('.env')||f.endsWith('.map'))) throw new Error('Forbidden artifact')
console.log('STATIC DEMO:',files.length,'files;',files.reduce((s,p)=>s+statSync(p).size,0),'bytes; no server or secret output')
