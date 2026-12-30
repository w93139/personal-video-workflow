import { spawnSync } from 'node:child_process'
import {readdirSync} from 'node:fs'
import { fileURLToPath } from 'node:url'
const root=fileURLToPath(new URL('.',import.meta.url))
const files=readdirSync(root+'test').filter(x=>x.endsWith('.test.mjs')).sort().map(name=>'test/'+name)
const result=spawnSync(process.execPath,['--test',...files],{cwd:root,stdio:'inherit'})
if (result.status!==0) process.exit(result.status??1)
console.log('离线检查通过。没有访问奇镜，没有扣费。')
