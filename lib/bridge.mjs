import {asideRound} from './aside.mjs'
import {currentSession,validSession} from './session.mjs'

import {localMedia,mediaUrl,ORIGIN} from './media.mjs'
export {mediaUrl,ORIGIN} from './media.mjs'
const supported = [
  /^GET \/api\/auth\/me$/,
  /^GET \/api\/projects\/[a-zA-Z0-9_-]+(?:\/(?:snapshot|usage))?$/,
  /^POST \/api\/(?:projects|credits\/image-estimate|media\/download-url|upload-file|generate-image|generate-video)$/,
  /^GET \/api\/generate-video\/[A-Za-z0-9:_-]{1,240}$/,
  /^PUT \/api\/projects\/[a-zA-Z0-9_-]+\/snapshot$/,
  /^GET \/api\/gen-queue\?projectId=[a-zA-Z0-9_-]+(?:&(?:taskId|ids)=[a-zA-Z0-9_,%-]+)?$/,
]

const authPath='/api/auth/me'
const paid=path=>path==='/api/generate-image'||path==='/api/generate-video'
const denied=message=>Object.assign(Error(message),{notSubmitted:true})

function unwrap(reply) {
  if (reply?.data!=null && !reply.error) return reply.data
  const {status,notSubmitted}=reply??{}
  const message=reply?.revoked?'此设备的登录已被替换，请先核对登录设备，勿连续扫码。':
    reply?.disabled?'账号已停用，已停止。':({
    401:'未能确认当前登录状态，请先核对账号，勿重复扫码。',
    403:'当前账号无权执行此操作，已停止。',
    404:'目标项目或任务不可用。',
    409:'画布版本冲突，请重新查询。',
    429:'请求过于频繁，请稍后查询原任务。'
  })[status]??reply?.error??'没有收到完整回执，请查原任务。'
  throw Object.assign(Error(message),{status,notSubmitted:notSubmitted===true})
}

// Limit the data surface shared by the native client and the browser adapter.
function compact(path,data) {
  if (path.endsWith('/usage')) {
    const {projectId,totalCredits,refundCredits,txCount,byModel}=data
    return {projectId,totalCredits,refundCredits,txCount,byModel}
  }
  if (path.startsWith('/api/gen-queue?')) {
    return {tasks:data.tasks.map(({id,userId,projectId,nodeId,episodeId,type,status,resultUrl,assetPersisted,createdAt,completedAt,modelName,depTaskId,source,providerTaskId,errorMessage})=>
      ({id,userId,projectId,nodeId,episodeId,type,status,resultUrl,assetPersisted,createdAt,completedAt,modelName,depTaskId,source,providerTaskId,
        chargedCancellation:/积分照常扣除|照常扣费/.test(errorMessage??'')}))}
  }
  if (path.startsWith('/api/generate-')) {
    const {_genTaskId,queueTaskId,status,gptQueued}=data
    return {_genTaskId,queueTaskId,status,gptQueued}
  }
  return data
}

export class Bridge {
  #session
  #blocked=new Set()
  constructor({session=currentSession,fetchImpl=globalThis.fetch,aside=asideRound}={}) {
    this.getSession=session
    this.fetch=fetchImpl
    this.aside=request=>aside(ORIGIN,request)
  }
  isBlocked(id) { return this.#blocked.has(id) }
  async #direct(method,path,body) {
    const headers={cookie:'qijing_session='+this.#session,accept:'application/json'}
    const multipart=body instanceof FormData
    if (body&&!multipart) headers['content-type']='application/json'
    try {
      const res=await this.fetch(ORIGIN+path,{method,headers,redirect:'error',cache:'no-store',
        signal:AbortSignal.timeout(paid(path)?600000:multipart?45000:18000),
        body:multipart?body:body?JSON.stringify(body):undefined})
      const data=await res.json().catch(()=>null)
      if (!res.ok||!data) {
        if (data?.error==='ACCOUNT_DISABLED') return {status:403,error:'账号已停用。',disabled:true}
        if (data?.error==='SESSION_REPLACED') return {status:401,error:'原登录已失效。',revoked:true}
        if (res.status===401 && data?.error==='未登录，请先登录') return {status:401,expired:true}
        return {status:res.status,error:'奇镜接口没有返回有效结果，请核对原任务。'}
      }
      if (path===authPath) {
        const {user,disabledModelIds,hiddenModelIds}=data
        if (typeof user?.id!=='string'||!user.id.trim()) return {status:403,error:'接口账号不明。'}
        return {data:{id:user.id,name:user.name,disabledModelIds,hiddenModelIds}}
      }
      return {data}
    } catch {
      // Never include network exception text, response headers or request bodies.
      return {unreachable:true,error:'奇镜直连未收到有效回执，请查原任务。'}
    }
  }
  async login(expected,resume=false,{directOnly=false}={}) {
    const pinned=expected??this.owner
    this.owner=undefined
    this.transport=undefined
    this.#session=undefined
    const candidate=this.getSession({strict:directOnly})
    if (directOnly && candidate!==undefined && !validSession(candidate))
      throw denied('保存的登录信息不可用，请检查登录组件，勿重复扫码。')
    this.#session=validSession(candidate)?candidate:undefined
    const probe=this.#session?await this.#direct('GET',authPath):null
    // Only discovery can choose a channel. Refusals, throttling and ambiguity
    // after an operation starts never cause another login or a second POST.
    const fallback=!probe||probe.unreachable||[502,503,504].includes(probe.status)||
      probe.expired
    let reply=probe
    if (fallback) {
      this.#session=undefined
      const reason=!probe?'本机没有已保存的直连登录。':probe.expired?'本机直连登录已到期。':
        '暂时无法连接奇镜接口，请检查网络或稍后重试。'
      if (directOnly) throw Object.assign(denied(reason),{canSignIn:!probe||probe.expired===true})
      try {
        reply=await this.aside({method:'GET',path:authPath,owner:pinned,resume})
      } catch (error) {
        if (error?.asideUnavailable) throw denied(reason+'本机无法启动 Aside。')
        throw denied(reason+'未能核实 Aside 登录。')
      }
      if (reply?.status===401 && reply.expired===true)
        throw Object.assign(denied(reason+'Aside 也未登录奇镜。'),{status:401})
    }
    const user=unwrap(reply)
    if (!user?.id || pinned&&pinned!==user.id) throw denied('登录账号与原任务不一致，已停止。')
    this.#blocked=new Set([...(user.disabledModelIds??[]),...(user.hiddenModelIds??[])])
    this.owner=user.id
    this.transport=fallback?'aside':'direct'
    return {id:user.id,name:user.name}
  }
  async request(method,path,body) {
    if (!supported.some(re=>re.test(method+' '+path))) throw denied('只允许奇镜画布操作。')
    if (!this.owner || !this.transport) throw denied('请先核对登录账号。')
    if (body?.model && this.#blocked.has(body.model)) throw denied('当前账号不可用此模型。')
    if (path===authPath) throw denied('请通过登录检查核对账号。')
    if (path==='/api/upload-file') {
      const {png,projectId}=body??{}
      if (!Buffer.isBuffer(png)||!png.length||png.length>8*1024*1024||!/^[a-zA-Z0-9_-]{1,100}$/.test(projectId??''))
        throw denied('无效的参考图。')
      if (this.transport==='direct') {
        body=new FormData()
        body.append('projectId',projectId)
        body.append('file',new Blob([png],{type:'image/png'}),'reference.png')
      } else body={projectId,png:png.toString('base64')}
    }
    const response=this.transport==='direct'?this.#direct(method,path,body):
      this.aside({method,path,body,owner:this.owner})
    // A one-shot Aside session closes its tabs at exit. Let the request
    // finish inside that process, even if the MCP caller must check later.
    let timer
    try {
      const reply=paid(path)?await Promise.race([response,new Promise(resolve=>{
        timer=setTimeout(()=>resolve({data:{status:'awaiting_receipt'}}),2500)
      })]):await response
      return compact(path,unwrap(reply))
    } finally { clearTimeout(timer) }
  }
  async probe(kind,url,preview=false) {
    if (!this.owner || !['video','image'].includes(kind)) throw Error('请先核对账号和媒体类型。')
    if (this.transport==='direct') {
      try {
        return await localMedia({kind,url,preview,request:this.request.bind(this),fetchImpl:this.fetch})
      } catch(e) {
        if (!e.browserPreview) throw e
      }
    }
    return unwrap(await this.aside({probe:{kind,url:mediaUrl(url),preview},owner:this.owner}))
  }
  async download(kind,url,save) {
    if (!this.owner) throw denied('请先核对登录账号。')
    const source=mediaUrl(url)
    return localMedia({kind,url:source,save,request:this.request.bind(this),fetchImpl:this.fetch})
  }
  async inspect(project,jobs,fit=false) {
    if (!this.owner || !/^[a-zA-Z0-9_-]{1,100}$/.test(project)) throw Error('请先核对账号和项目。')
    const nodeIds=jobs.map(j=>j.nodeId),edgeIds=jobs.flatMap(j=>j.refs.map(id=>'e-'+id+'-'+j.nodeId))
    return unwrap(await this.aside({inspect:{project,nodeIds,edgeIds,fit},owner:this.owner}))
  }
}
