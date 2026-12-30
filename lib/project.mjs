import { inputOf } from './assets.mjs'
import { budgetUsage } from './generate.mjs'
import { assertSelected,validatePlan,planStatus } from './production.mjs'
import { checkReferences } from './review.mjs'
import { ORIGIN } from './bridge.mjs'
import { token, digest, normalizeDoc, amount, assertOwned, field, targetEpisode } from './canvas.mjs'

export class Project {
  constructor(store,bridge) { this.store=store; this.b=bridge }
  save() { this.store.save(this.r) }
  path(suffix='') { return '/api/projects/'+this.r.project+suffix }
  async doc() { return normalizeDoc(await this.b.request('GET',this.path('/snapshot'))) }
  async patch(doc,patch) {
    if (!patch) return doc
    const {version,hash}=doc
    let reply
    try {
      reply=await this.b.request('PUT',this.path('/snapshot'),{
        patch,baseVersion:version,baseHash:hash,expected:{version,hash}
      })
    } catch(e) {
      // A refused PUT is distinct from a failed read after a successful save.
      if (e.status===409||e.notSubmitted) e.patchRejected=true
      throw e
    }
    const c=reply.conflicts
    if (reply.skipped || reply.rebased || c?.overwritten || c?.keptServer?.length || c?.deletedRemotely?.length) {
      throw Error('画布发生了并发编辑，请查原任务。')
    }
    const after=await this.doc()
    if (after.version<version || after.version<(reply.docVersion??version)) throw Error('保存尚未同步，请稍后查询。')
    return after
  }
  async usage() {
    const u=await this.b.request('GET',this.path('/usage'))
    if (u.projectId!==this.r.project || !Number.isFinite(u.totalCredits) || u.totalCredits<0) throw Error('项目消耗读取失败，已暂停。')
    this.r.initial ??= u.totalCredits
    this.r.usage=u
    for (const j of this.r.jobs) {
      if (j.phase==='failed') j.settlement??={phase:'failed',at:new Date().toISOString()}
    }
    return u
  }
  async open({run,title,appendTo,episodeId,budget,resumeLogin,workflowMode,plan}) {
    if (episodeId&&!appendTo) throw Error('只有追加已有分集画布时才能指定 episodeId。')
    if (appendTo && title) throw Error('追加已有画布时只传 appendTo，无需传标题。')
    if (!appendTo && !title) throw Error('新画布需要标题。')
    const previous=this.store.get(run)
    if (!previous && (!workflowMode||!budget)) throw Error('新任务必须指定 workflowMode 和预算 budget。')
    if ((workflowMode==='production')!==!!plan) throw Error('仅正式制作必须给出经用户确认的 plan。')
    if (plan) validatePlan(plan)
    budget??=previous?.budget
    const params=workflowMode?[title,appendTo,budget,workflowMode,plan]:[title,appendTo,budget]
    if (episodeId) params.push(episodeId)
    const signature=digest(params)
    if (previous && previous.signature!==signature) throw Error('该编号已用于其他参数，请查询原任务。')
    if (previous) return this.attach(run,resumeLogin)
    const user=await this.b.login(undefined,resumeLogin)
    const project=appendTo?.split('/').at(-1) || ('c'+token(12))
    if (appendTo && this.store.productionRun(project)) throw Error('已有正式制作任务，请使用原 run，禁止另开任务绕过。')
    this.r={id:run,workflowMode,plan,owner:user.id,signature,project,episodeId,title,budget,kind:appendTo?'append':'create',
      url:ORIGIN+'/canvas/'+project,state:appendTo?'opening':'creating',jobs:[],created:new Date().toISOString()}
    if (!appendTo) {
      this.save()
      const created=await this.b.request('POST','/api/projects',{id:project,name:title,tags:['canvas-mode'],episodeCount:1})
      if (created.id!==project) throw Error('新画布编号与预期不符，请核查刚创建的项目。')
      this.r.title=created.name
      this.save()
    }
    return this.attach(run,false,{opening:this.r,user})
  }
  async attach(run,resume=false,{readOnly=false,opening,user,deferUsage=false}={}) {
    const r=this.r=opening??this.store.get(run)
    if (!r) throw Error('本机没有这个任务编号。用 canvas_status 列出最近记录。')
    this.user=user??await this.b.login(r.owner,resume)
    if (this.user.id!==r.owner) throw Error('登录账号与原任务不一致。')
    const info=await this.b.request('GET',this.path())
    if (info.id!==r.project || info.deletedAt || !info.tags?.includes('canvas-mode') ||
        !['owner','editor','manager'].includes(info.myRole) ||
        (r.kind==='create' && (info.ownerId!==r.owner || info.myRole!=='owner'))) {
      throw Error('画布类型、归属或编辑权限不匹配，停止操作。')
    }
    r.title=info.name
    const doc=await this.doc()
    if (opening||r.state==='creating') r.episodeId=targetEpisode(doc,r.episodeId)
    if (!deferUsage || r.state==='creating') await this.usage()
    if (r.state==='creating' && (doc.nodes.length || doc.edges.length || r.initial!==0)) throw Error('新画布已有内容，已停止。')
    if (!readOnly) {
      r.state='open'
      this.save()
    }
    return doc
  }
  describe(doc) {
    const r=this.r
    const {totalCredits,txCount,refundCredits,byModel}=r.usage
    const canGenerate=['production','explore'].includes(r.workflowMode)
    const plannedImages=canGenerate?r.jobs.filter(j=>j.phase==='planned' && j.kind==='image'):[]
    const plannedVideo=canGenerate&&r.jobs.find(j=>j.phase==='planned' && j.kind==='video')
    const {spent,reserved}=budgetUsage(r)
    const jobs=r.jobs.map(j=>{
      const row={key:j.key,kind:j.kind,label:j.label,nodeId:j.nodeId,phase:j.phase,task:j.task,estimated:j.estimated,
        assetType:j.assetType,assetId:j.assetId,shotId:j.shotId,userDecision:j.userDecision?.decision,mode:j.mode,revisionOf:j.revisionOf,review:j.review,source:j.source,model:j.source==='upload'?undefined:j.spec.model,upscaleTask:j.upscaleTask,upscaleEstimate:j.upscaleEstimate,
        references:j.refs,submitted:j.submitted,completed:j.completed,verified:j.verified,notice:j.notice}
      if (j.phase==='done') {
        try {
          const n=assertOwned(doc,j)
          if (n.data.status!=='completed'||!n.data[field(j.kind)]) throw Error('画布素材不再可用。')
          checkReferences(r,doc,j.refs)
        } catch (e) {row.phase='changed';delete row.verified;row.notice=e.message}
      }
      row.usable=row.phase==='done'&&j.review?.decision==='pass'
      if (row.usable) {
        try {assertSelected(r,j)}
        catch(e) {row.usable=false;row.notice=e.message}
      }
      return row
    })
    const active=jobs.filter(j=>!jobs.some(t=>t.revisionOf===j.key&&!['failed','retired'].includes(t.phase)))
    return {run:r.id,workflowMode:r.workflowMode??'legacy',production:planStatus(r,jobs),title:r.title,url:r.url,account:this.user.name,mode:r.kind,
      transport:this.b.transport,lastChecked:r.lastChecked,episodeId:r.episodeId,
      imports:r.imports?.map(({key,state,nodeId})=>({key,state,nodeId})),
      visualReview:{blocked:active.filter(j=>j.phase==='changed').map(j=>j.key),pending:active.filter(j=>j.phase==='done'&&!j.review).map(j=>j.key),
        revise:active.filter(j=>j.review?.decision==='revise').map(j=>j.key),
        passed:active.filter(j=>j.phase==='done'&&j.review?.decision==='pass').map(j=>j.key)},
      assets:jobs.filter(j=>j.assetType).map(j=>({key:j.key,nodeId:j.nodeId,type:j.assetType,label:j.label,
        usable:j.usable,assetId:j.assetId,shotId:j.shotId,userDecision:j.userDecision,revisionOf:j.revisionOf})),
      credits:{project:totalCredits,reserved:amount(reserved),available:amount(r.budget-spent-reserved),sinceOpen:amount(totalCredits-r.initial),budget:r.budget,txCount,refundCredits,byModel},
      canvas:{version:doc.version,nodes:doc.nodes.length,edges:doc.edges.length,
        images:doc.nodes.filter(n=>n.type==='image'&&!n.hidden&&(!n.data?.episodeId||n.data.episodeId===r.episodeId)&&n.data?.imageUrl&&n.data.status==='completed').map(n=>({nodeId:n.id,label:n.data.label}))},
      jobs,
      resumeImages:plannedImages.length?{run:r.id,otherReserve:Math.max(...plannedImages.slice(0,8).map(j=>j.otherReserve??0)),items:plannedImages.slice(0,8).map(inputOf)}:undefined,
      resumeVideo:plannedVideo?{run:r.id,otherReserve:plannedVideo.otherReserve??0,...inputOf(plannedVideo)}:undefined}
  }
}
