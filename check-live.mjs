import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import { Bridge } from './lib/bridge.mjs'

const root=realpathSync(import.meta.dirname)
const skill='goodcase-qijing'
const clients=[]
async function checkLogin(directOnly=false) {
  const bridge=new Bridge()
  await bridge.login(undefined,false,{directOnly})
  console.log('奇镜已登录，当前通道',bridge.transport)
}
const directOnly=process.argv.includes('--direct-only')
if (directOnly || process.argv.includes('--login-only')) {
  if (process.argv.length!==3) {
    console.error('登录检查选项不能同时使用。')
    process.exit(2)
  }
  try {
    await checkLogin(directOnly)
    process.exit(0)
  } catch (error) {
    console.error(error.message)
    // Only a confirmed missing or expired local login may start the QR flow.
    process.exit(directOnly && error.canSignIn===true?3:1)
  }
}
assert.equal(realpathSync(join(homedir(),'.agents','skills',skill)),join(root,'skills',skill))
async function connect(id,file,names) {
  const {enabled,transport:t}=JSON.parse(execFileSync('codex',['mcp','get',id,'--json']))
  assert.ok(enabled && t.type==='stdio' && t.args.length===1 && realpathSync(t.args[0])===join(root,file))
  const c=new Client({name:'read-only-check',version:'1'})
  clients.push(c)
  await c.connect(new StdioClientTransport({command:t.command,args:t.args}))
  assert.deepEqual((await c.listTools()).tools.map(x=>x.name).sort(),names.sort())
  console.log(id,names.join(' '))
  return async(name,args)=>{
    const result=await c.callTool({name,arguments:args})
    if(result.isError) throw Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
}
try {
  const q=await connect('qijing-personal','server.mjs',['canvas','canvas_status','generate_images','generate_video','review_media','record_review','record_decision','badcases','import_reference','download_asset','finish_production','rank_models'])
  const g=await connect('goodcase','goodcase.mjs',['search_cases','get_case','get_retests'])
  console.log('本机最近任务数',(await q('canvas_status',{})).recent.length)
  const {items}=await g('search_cases',{category:'video',q:'电影感',take:3})
  assert.ok(items.length,'未搜到案例')
  const {slug}=items[0], detail=await g('get_case',{slug}), tests=await g('get_retests',{slug})
  assert.ok(detail.title && detail.promptFull && Number.isInteger(tests.count))
  assert.ok(Object.hasOwn(detail,'sourcePublishedAt'))
  const {sourcePublishedAt,recommendedModels}=detail
  const ranked=await q('rank_models',{kind:'video',cases:[{slug,sourcePublishedAt,recommendedModels}]})
  assert.equal(ranked.priority,'balanced')
  assert.equal(ranked.recommended,'HappyWan')
  assert.equal(ranked.caseReviews[0].sourcePublishedAt,sourcePublishedAt)
  console.log('推荐时间核验',sourcePublishedAt,ranked.caseReviews[0].status,ranked.reason)
  console.log('已读取案例和提示词',detail.title,detail.url,'复测数',tests.count)
  if (!process.argv.includes('--skip-login')) {
    await checkLogin()
  } else console.log('跳过登录检查。')
  console.log('只读检查完成，无创建或生成请求。')
} finally {for(const c of clients) await c.close()}
