import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { probeMedia } from './probe.mjs'

export const ORIGIN = 'https://qijing.kjjhz.cn'
const SPACE = '奇镜个人MCP · 画布助手'
const path = join(homedir(), '.local', 'bin', 'ego-browser')
const supported = [
  /^GET \/api\/auth\/me$/,
  /^GET \/api\/projects\/[a-zA-Z0-9_-]+(?:\/(?:snapshot|usage))?$/,
  /^POST \/api\/(?:projects|credits\/image-estimate|generate-image|generate-video)$/,
  /^GET \/api\/generate-video\/[A-Za-z0-9:_-]{1,240}$/,
  /^PUT \/api\/projects\/[a-zA-Z0-9_-]+\/snapshot$/,
  /^GET \/api\/gen-queue\?projectId=[a-zA-Z0-9_-]+(?:&(?:taskId|ids)=[a-zA-Z0-9_,%-]+)?$/,
]

// Runs inside ego's Node runtime. The page handles authentication. Neither
// browser headers nor credentials are copied to the MCP process.
async function inBrowser({origin,space,request}, probe) {
  const entry = (await listTaskSpaces()).find(s => s.name === space)
  if (entry && entry.ownership !== 'agent') {
    if (entry.ownership === 'agentDelegatedToUser' && request.resume === true) await takeOverTaskSpace(space)
    else return {error:'浏览器已交给用户，请在用户确认后再恢复。',notSubmitted:true}
  }
  const task = entry ? await useTaskSpace(space) : await createTaskSpace(space)
  const page = task.page('p1')
  if (!entry) await page.goto(origin + '/')
  if (new URL(await page.url()).origin !== origin) {
    await task.handOff()
    return {error:'请在 ego lite 中回到奇镜并完成登录，确认后再继续。',notSubmitted:true}
  }
  const result = await page.evaluate(async ({origin, request}) => {
    if (location.origin !== origin) return {error:'奇镜页面地址发生了变化。',notSubmitted:true}
    async function json(path, method = 'GET', body) {
      const response = await fetch(new URL(path, origin), {method, mode:'same-origin', credentials:'same-origin',
        cache:'no-store', redirect:'error', signal:AbortSignal.timeout(path.startsWith('/api/generate-') ? 600000 : 18000),
        ...(body ? {headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})})
      const data = await response.json().catch(() => null)
      if (!response.ok || !data) return {status:response.status, error:response.status === 401 ? '请在 ego lite 里登录奇镜。' :
        response.status === 409 ? '画布版本冲突，请重新查询。' :
        String(data?.error || '奇镜未返回有效数据').replace(/https?:\/\/\S+/g,'[地址]').slice(0,160)}
      return {status:response.status,data}
    }
    const auth = await json('/api/auth/me')
    if (auth.error) return {...auth,notSubmitted:true}
    const {user,disabledModelIds = [],hiddenModelIds = []} = auth.data
    if (!user?.id || (request.owner && user.id !== request.owner)) return {error:'登录账号与任务不一致，已停止。',notSubmitted:true}
    if (request.path === '/api/auth/me' || request.probe || request.inspect) return {data:{id:user.id,name:user.name}}
    if (request.body?.model && [...disabledModelIds,...hiddenModelIds].includes(request.body.model)) {
      return {error:'当前账号不可用此模型。',status:403,notSubmitted:true}
    }
    const response = json(request.path,request.method,request.body)
    // Some canvas requests finish only after rendering. Leave the original
    // request running, and reconcile the same node through the generation queue.
    const out = request.method==='POST' && request.path.startsWith('/api/generate-') ? await Promise.race([
      response, new Promise(resolve=>setTimeout(()=>resolve({data:{status:'awaiting_receipt'}}),2500))
    ]) : await response
    if (out.error) return out
    if (request.path.endsWith('/usage')) {
      const {projectId,totalCredits,refundCredits,txCount,byModel} = out.data
      return {data:{projectId,totalCredits,refundCredits,txCount,byModel}}
    }
    if (request.path.startsWith('/api/gen-queue?')) {
      return {data:{tasks:out.data.tasks.map(({id,userId,projectId,nodeId,type,status,resultUrl,assetPersisted,createdAt,completedAt,modelName,depTaskId,source,providerTaskId}) =>
        ({id,userId,projectId,nodeId,type,status,resultUrl,assetPersisted,createdAt,completedAt,modelName,depTaskId,source,providerTaskId}))}}
    }
    if (request.path.startsWith('/api/generate-')) {
      const {_genTaskId,queueTaskId,status,gptQueued} = out.data
      return {data:{_genTaskId,queueTaskId,status,gptQueued}}
    }
    return out
  }, {origin,request})
  if (result.status === 401) await task.handOff()
  if (result.error) return result
  if (request.probe) return page.evaluate(probe, {origin,...request.probe})
  if (request.inspect) {
    const {project,nodeIds,edgeIds,fit}=request.inspect
    const target=origin+'/canvas/'+project
    if ((await page.url()).split('?')[0]===target) await page.reload()
    else await page.goto(target)
    await page.waitForFunction(({nodeIds,edgeIds})=>{
      const ids=new Set(Array.from(document.querySelectorAll('.react-flow__node'),el=>el.dataset.id))
      return nodeIds.every(id=>ids.has(id)) && document.querySelectorAll('.react-flow__edge').length>=edgeIds.length
    },{nodeIds,edgeIds},{timeout:12000}).catch(()=>false)
    if (fit && (await page.url()).split('?')[0]===target) {
      const button='button[aria-label="Fit View"]'
      if (await page.evaluate(selector=>document.querySelectorAll(selector).length===1,button)) {
        await page.click(button)
        await page.waitForFunction(ids=>ids.every(id=>{
          const n=[...document.querySelectorAll('.react-flow__node')].find(el=>el.dataset.id===id)
          const box=n?.getBoundingClientRect()
          return box && box.width>0 && box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight
        }),nodeIds,{timeout:3000}).catch(()=>false)
      }
    }
    return page.evaluate(({target,nodeIds,edgeIds})=>{
      const nodes=[...document.querySelectorAll('.react-flow__node')]
      const edges=[...document.querySelectorAll('.react-flow__edge')]
      const rendered=nodes.filter(el=>nodeIds.includes(el.dataset.id) && el.getBoundingClientRect().width>0)
      const connected=edges.filter(el=>edgeIds.includes(el.dataset.id) || edgeIds.some(id=>el.dataset.testid==='rf__edge-'+id))
      return {data:{reopened:location.origin+location.pathname===target,renderedNodes:rendered.length,
        renderedEdges:connected.length,visibleTotalEdges:edges.length,expectedNodes:nodeIds.length,expectedEdges:edgeIds.length,
        readOnlyWarning:document.body.innerText.includes('仅查看')||document.body.innerText.includes('只读模式')}}
    },{target,nodeIds,edgeIds})
  }
  return result
}

function round(request) {
  // Encode data separately. Prompt text never becomes executable code.
  const coded = Buffer.from(JSON.stringify({origin:ORIGIN,space:SPACE,request})).toString('base64')
  const code = [
    'const data = JSON.parse(Buffer.from(' + JSON.stringify(coded) + ',"base64").toString("utf8"))',
    inBrowser.toString(), probeMedia.toString(),
    'const response = await inBrowser(data, probeMedia)',
    'console.log("QJ_V2_RESULT=" + JSON.stringify(response))', ''
  ].join('\n')
  return new Promise((resolve,reject) => {
    const p = spawn(existsSync(path) ? path : 'ego-browser', ['nodejs'], {stdio:['pipe','pipe','pipe'],timeout:48000})
    const channels = ['', '']
    p.on('error',() => reject(Error('无法启动 ego lite。请先完成 ego lite 的首次设置。')))
    p.stdin.on('error',()=>{})
    for (const [i,stream] of [p.stdout,p.stderr].entries()) {
      stream.setEncoding('utf8')
      stream.on('data', part => { channels[i] += part; if (channels[i].length > 24000000) p.kill() })
    }
    p.on('close',code => {
      const line = channels.flatMap(s=>s.split(/\r?\n/)).find(s => s.startsWith('QJ_V2_RESULT='))
      if (code !== 0 || !line) return reject(Error('没有收到 ego lite 的有效回执。请检查登录或是否正在接管，然后查原任务。'))
      let reply
      try { reply = JSON.parse(line.slice('QJ_V2_RESULT='.length)) } catch { return reject(Error('浏览器回执不完整。')) }
      if (reply?.error) return reject(Object.assign(Error(reply.error), {status:reply.status,notSubmitted:reply.notSubmitted===true}))
      resolve(reply?.data)
    })
    p.stdin.end(code)
  })
}

export class Bridge {
  async request(method, path, body) {
    if (!supported.some(re => re.test(method+' '+path))) throw Error('只允许奇镜画布操作。')
    if (!this.owner && path !== '/api/auth/me') throw Error('请先核对登录账号。')
    return round({method,path,body,owner:this.owner,resume:this.resume})
  }
  async login(expected, resume = false) {
    this.owner = expected; this.resume = resume
    const user = await this.request('GET','/api/auth/me')
    this.resume = false
    if (!user?.id || (expected && expected!==user.id)) throw Error('账号发生变化。')
    this.owner = user.id
    return user
  }
  async probe(kind,url,preview=false) {
    if (!this.owner || !['video','image'].includes(kind)) throw Error('请先核对账号和媒体类型。')
    return round({probe:{kind,url:mediaUrl(url),preview},owner:this.owner})
  }
  async inspect(project,jobs,fit=false) {
    if (!this.owner || !/^[a-zA-Z0-9_-]{1,100}$/.test(project)) throw Error('请先核对账号和项目。')
    const nodeIds=jobs.map(j=>j.nodeId),edgeIds=jobs.flatMap(j=>j.refs.map(id=>'e-'+id+'-'+j.nodeId))
    return round({inspect:{project,nodeIds,edgeIds,fit},owner:this.owner})
  }
}

export function mediaUrl(value) {
  if (typeof value !== 'string' || !value || !/^(https:\/\/|\/(?!\/))/i.test(value)) throw Error('画布媒体地址无效。')
  const url = new URL(value, ORIGIN)
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/(^|\.)(kjjhz\.cn|aliyuncs\.com|duiba\.com\.cn|duiba\.com)$/.test(url.hostname)) throw Error('未识别的素材域名，已暂停。')
  return url.href
}
