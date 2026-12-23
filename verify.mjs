import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const root=fileURLToPath(new URL('.',import.meta.url))
const files=['test/production.test.mjs','test/review.test.mjs','test/directing.test.mjs','test/workflow.test.mjs','test/protocol.test.mjs','test/goodcase.test.mjs']
const result=spawnSync(process.execPath,['--test',...files],{cwd:root,stdio:'inherit'})
if (result.status!==0) process.exit(result.status??1)
console.log('离线检查通过。没有访问奇镜，没有扣费。')
