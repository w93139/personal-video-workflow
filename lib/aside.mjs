import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {probeMedia} from './probe.mjs'

const executable=join(homedir(),'.local','bin','aside')

// The CLI's fetch is GET-only. Browser writes use the signed-in same-origin
// page. Never pass the direct client session to Aside, even for confirmation.
async function inAside({origin,request}) {
  if (request.method==='GET'&&!request.inspect&&!request.probe) {
    return inOrigin({origin,request,readOnly:true})
  }
  if (request.inspect||request.probe) {
    const auth=await inOrigin({origin,request:{path:'/api/auth/me',method:'GET',owner:request.owner},readOnly:true})
    if (auth.error) return auth
  }
  if (request.inspect) {
    const {project,nodeIds,edgeIds,fit}=request.inspect
    const target=origin+'/canvas/'+project
    const page=await openTab(target,{waitUntil:'domcontentloaded'})
    try {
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
      return await page.evaluate(({target,nodeIds,edgeIds})=>{
        const nodes=[...document.querySelectorAll('.react-flow__node')]
        const edges=[...document.querySelectorAll('.react-flow__edge')]
        const rendered=nodes.filter(el=>nodeIds.includes(el.dataset.id) && el.getBoundingClientRect().width>0)
        const connected=edges.filter(el=>edgeIds.includes(el.dataset.id) || edgeIds.some(id=>el.dataset.testid==='rf__edge-'+id))
        return {data:{reopened:location.origin+location.pathname===target,renderedNodes:rendered.length,
          renderedEdges:connected.length,visibleTotalEdges:edges.length,expectedNodes:nodeIds.length,expectedEdges:edgeIds.length,
          readOnlyWarning:document.body.innerText.includes('仅查看')||document.body.innerText.includes('只读模式')}}
      },{target,nodeIds,edgeIds})
    } finally { await closeTab(page) }
  }
  // A dedicated inert document avoids navigating an editor with unsaved work.
  const page=await openOrAttachTab(origin+'/api/ping#qijing-mcp')
  if (new URL(await page.url()).origin!==origin) return {error:'备用页面已离开奇镜。',notSubmitted:true}
  if (request.probe) return page.evaluate(probeMedia,{origin,...request.probe})
  return page.evaluate(inOrigin,{origin,request})
}

// Everything in this function must be self-contained for Playwright.
async function inOrigin({origin,request,readOnly=false}) {
  if (!readOnly && location.origin!==origin) return {error:'页面地址已变化。',notSubmitted:true}
  async function json(path,method='GET',body) {
    const url=new URL(path,origin)
    if (url.origin!==origin || (readOnly && method!=='GET')) throw Error('无效请求。')
    const options={method,mode:'same-origin',credentials:'same-origin',cache:'no-store',
      redirect:'error',signal:readOnly?undefined:AbortSignal.timeout(path.startsWith('/api/generate-')?600000:18000)}
    if (path==='/api/upload-file') {
      const bytes=Uint8Array.from(atob(body.png),c=>c.charCodeAt(0))
      const data=new FormData()
      data.append('projectId',body.projectId)
      data.append('file',new Blob([bytes],{type:'image/png'}),'reference.png')
      options.body=data
    } else if (body) {
      options.headers={'Content-Type':'application/json'}
      options.body=JSON.stringify(body)
    }
    const response=await fetch(url.href,readOnly?{method:'GET',redirect:'error'}:options)
    const data=await response.json().catch(()=>null)
    if (!response.ok && data?.error==='SESSION_REPLACED') return {status:401,error:'登录已被替换。',revoked:true}
    if (!response.ok && data?.error==='ACCOUNT_DISABLED') return {status:403,error:'账号已停用。',disabled:true}
    if (response.status===401 && data?.error==='未登录，请先登录') return {status:401,error:'登录已到期。',expired:true}
    if (!response.ok||!data) return {status:response.status,error:'接口请求失败。'}
    return {data}
  }
  const auth=await json('/api/auth/me')
  if (auth.error) return {...auth,notSubmitted:true}
  const {user,disabledModelIds=[],hiddenModelIds=[]}=auth.data
  if (typeof user?.id!=='string'||!user.id.trim()||request.owner&&user.id!==request.owner) return {error:'登录账号与任务不一致，已停止。',notSubmitted:true}
  if (request.path==='/api/auth/me') return {data:{id:user.id,name:user.name,disabledModelIds,hiddenModelIds}}
  if (request.body?.model && [...disabledModelIds,...hiddenModelIds].includes(request.body.model))
    return {error:'当前账号不可用此模型。',status:403,notSubmitted:true}
  return json(request.path,request.method,request.body)
}

export function asideResult(output) {
  const run=JSON.parse(output).run
  // A real REPL may put its tab-open notice and console.log in one text item.
  const prefix='QJ_RESULT='
  const rows=run?.content?.flatMap(x=>x.type==='text'?x.text.split(/\r?\n/):[])
    .filter(line=>line.startsWith(prefix))
  if (run?.error||rows?.length!==1) throw Error('备用通道回执缺失或重复。')
  return JSON.parse(rows[0].slice(prefix.length))
}

export function asideScript(origin,request) {
  const encoded=Buffer.from(JSON.stringify({origin,request})).toString('base64')
  return [
    inOrigin.toString(),probeMedia.toString(),inAside.toString(),
    'const qjInput=JSON.parse(Buffer.from('+JSON.stringify(encoded)+',"base64").toString("utf8"))',
    'const qjResult=await inAside(qjInput)',
    'console.log("QJ_RESULT="+JSON.stringify(qjResult))',''
  ].join('\n')
}

export function asideRound(origin,request) {
  const code=asideScript(origin,request)
  const generation=request.method==='POST' && request.path.startsWith('/api/generate-')
  return new Promise((resolve,reject)=>{
    const child=spawn(existsSync(executable)?executable:'aside',
      ['repl','--host','local','--agent','chatgpt','--title','奇镜个人 MCP','--json','--file','-'],
      {stdio:['pipe','pipe','ignore'],timeout:generation?115000:48000})
    const chunks=[]
    let count=0
    child.on('error',()=>reject(Object.assign(Error('本机无法启动 Aside。'),{notSubmitted:true,asideUnavailable:true})))
    child.stdin.on('error',()=>{})
    child.stdout.on('data',bytes=>{
      count+=bytes.length
      if (count>32*1024*1024) child.kill()
      else chunks.push(bytes)
    })
    child.on('close',code=>{
      try {
        if (code!==0) throw Error()
        resolve(asideResult(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Error('Aside 没有返回完整回执，请查原任务。'))
      }
    })
    child.stdin.end(code)
  })
}
