import { reviewMedia, recordReview, recordDecision, reviewed } from './review.mjs'
import { Project } from './project.mjs'
import { digest, assertOwned, field, updates, upscaleModel, defaultVideoModel } from './canvas.mjs'
import { generate } from './generate.mjs'
import { mediaUrl } from './bridge.mjs'
import { schemas } from './schemas.mjs'
import { rankModels } from './ranking.mjs'

export class Workflow extends Project {
  async tasks(jobs) {
    const q='/api/gen-queue?projectId='+this.r.project
    const ids=jobs.flatMap(j=>[j.task||j.requestId,j.upscaleTask]).filter(Boolean)
    let found=[]
    for (let i=0;i<ids.length;i+=30) {
      const result=await this.b.request('GET',q+'&ids='+ids.slice(i,i+30).join(','))
      found=found.concat(result.tasks)
    }
    if (jobs.some(j=>!j.task && !found.some(t=>t.id===j.requestId) ||
        j.spec.model===upscaleModel && !j.upscaleTask && found.some(t=>t.id===j.task && t.status==='succeeded'))) {
      const list=await this.b.request('GET',q)
      for (const t of list.tasks) if (!found.some(row=>row.id===t.id)) found.push(t)
    }
    return found
  }
  async reconcile(doc) {
    const r=this.r
    const pending=r.jobs.filter(j=>['submitting','pending','unknown','saving'].includes(j.phase))
    if (!pending.length) return doc
    const tasks=await this.tasks(pending), edits=[], done=[]
    for (const j of pending) {
      const matches=tasks.filter(t=>t.userId===r.owner && t.projectId===r.project && t.nodeId===j.nodeId && t.type===j.kind && (!j.task || t.id===j.task))
      if (matches.length!==1 || !/^[a-zA-Z0-9_-]{1,120}$/.test(matches[0]?.id || '')) {
        j.phase='unknown';j.notice='没有匹配到唯一任务，暂不重提。';continue
      }
      let t=matches[0]
      j.task=t.id; j.providerStatus=t.status; delete j.notice
      if (j.kind==='video' && t.source==='canvas' && t.status==='polling' &&
          /^[A-Za-z0-9:_-]{1,240}$/.test(t.providerTaskId||'') && Date.now()-(j.lastPoll||0)>=15000) {
        j.lastPoll=Date.now()
        // The browser poll advances storage. Keep the project queue authoritative.
        const update=await this.b.request('GET','/api/generate-video/'+t.providerTaskId)
        if (['succeeded','failed'].includes(update.status)) {
          j.phase='pending';j.notice='等待画布队列同步视频状态。';continue
        }
      }
      if (j.spec.model===upscaleModel && t.status==='succeeded' && t.assetPersisted===true && t.resultUrl) {
        const sourceHash=digest(mediaUrl(t.resultUrl))
        if (j.sourceHash && j.sourceHash!==sourceHash) throw Error('底片已变更，请核对原任务。')
        j.sourceHash=sourceHash
        const children=tasks.filter(u=>u.userId===r.owner && u.projectId===r.project && u.nodeId===j.nodeId &&
          u.type==='upscale' && u.depTaskId===j.task && (!j.upscaleTask || u.id===j.upscaleTask))
        if (!children.length) {j.phase='pending';j.notice='底片已完成，等待奇镜自动超分。';continue}
        if (children.length!==1 || !/^[a-zA-Z0-9_-]{1,120}$/.test(children[0].id||'')) {
          j.phase='unknown';j.notice='无法唯一匹配超分任务，请核对。';continue
        }
        t=children[0];j.upscaleTask=t.id;j.providerStatus=t.status
        if (t.status==='succeeded' && t.resultUrl && digest(mediaUrl(t.resultUrl))===sourceHash) {
          j.phase='unknown';j.notice='超分与底片地址相同，尚未确认最终结果。';continue
        }
      }
      if (t.status==='succeeded' && t.resultUrl && (j.kind==='image'||t.assetPersisted===true)) {
        const url=mediaUrl(t.resultUrl)
        if (j.outputHash && j.outputHash!==digest(url)) throw Error('任务结果发生变化，请核对。')
        j.outputHash=digest(url);j.phase='saving'
        const node=assertOwned(doc,j)
        const values={status:'completed',[field(j.kind)]:url,queueTaskId:null,pendingTaskId:null,errorMessage:null,generationStartedAt:null}
        if (j.kind==='image') Object.assign(values,{imageSource:'ai',generatedInfo:node.data.submittedImageInfo,
          assetStatus:'idle',lastGptTaskCreatedAt:Date.parse(t.createdAt)||Date.parse(j.submitted)})
        else Object.assign(values,{videoPersisted:true,selectedHistoryTaskId:null,generationDetachedTaskId:null,
          ...(j.upscaleTask?{chainedUpscaleRunning:false,chainedUpscaleFailedSourceTaskId:null}:{}),
          storyboardConfirmed:false,storyboardConfirmedAt:null})
        edits.push({job:j,values})
        done.push({j,time:t.completedAt||new Date().toISOString()})
      } else if (['failed','cancelled','canceled'].includes(t.status)) {
        assertOwned(doc,j)
        j.phase='saving';j.notice=j.upscaleTask?'超分失败或取消，已保留底片任务。':'奇镜任务失败或已取消，没有自动重试。'
        edits.push({job:j,values:{status:'error',queueTaskId:null,pendingTaskId:null,errorMessage:j.notice}})
        done.push({j,failed:true})
      } else {
        const node=assertOwned(doc,j)
        j.phase='pending'
        if (j.upscaleTask) {j.notice='底片已完成，等待超分及持久化。';continue}
        if (node.data.status!=='generating' || node.data.queueTaskId!==j.task) {
          edits.push({job:j,values:{status:'generating',queueTaskId:j.task,generationStartedAt:Date.parse(j.submitted)}})
        }
      }
    }
    this.save()
    const next=await this.patch(doc,updates(doc,edits))
    for (const {j,time,failed} of done) {
      const node=assertOwned(next,j)
      if (failed && node.data.status==='error') j.phase='failed'
      if (!failed && node.data.status==='completed' && node.data[field(j.kind)] &&
          digest(mediaUrl(node.data[field(j.kind)]))===j.outputHash) {
        j.phase='done';j.completed=time
      }
    }
    this.save()
    return next
  }
  async refresh(doc) {
    const next=await this.reconcile(doc||await this.doc())
    await this.usage();this.save()
    return next
  }
  async check(doc,previews=false,jobs=this.r.jobs) {
    const report={allVerified:jobs.length>0,rows:[],media:[]}
    for (const j of jobs) {
      const row={key:j.key,phase:j.phase,ok:false}
      try {
        delete j.verified
        if (j.phase==='done') {
          const n=assertOwned(doc,j)
          if (n.data.status!=='completed' || !n.data[field(j.kind)]) throw Error('画布中没有完成素材。')
          const want=previews && report.media.length<8
          const {thumbnail,...probe}=await this.b.probe(j.kind,n.data[field(j.kind)],want).catch(e=>{
            if (!want) throw e
            return this.b.probe(j.kind,n.data[field(j.kind)])
          })
          if (thumbnail) row.previewIndex=report.media.push({type:'image',mimeType:'image/jpeg',data:thumbnail})
          // The 854x480 source can yield 1924x1080 after proportional upscaling.
          const resolutionOK=j.spec.model!==upscaleModel || (j.spec.ratio==='16:9'?[1920,1924].includes(probe.width) && probe.height===1080:
            j.spec.ratio==='9:16'?[1920,1924].includes(probe.height) && probe.width===1080:Math.min(probe.width,probe.height)>=1080)
          if (j.spec.model===upscaleModel && resolutionOK && [probe.width,probe.height].includes(1924)) row.notice='超分原片长边 1924，标准交付需两侧各裁 2 像素。'
          const ok=resolutionOK && probe.width>0 && probe.height>0 && (j.kind==='image'||(probe.played && Math.abs(probe.seconds-j.spec.seconds)<=.15))
          if (!resolutionOK) row.notice='成片分辨率与 1080p 目标不符。'
          Object.assign(row,{ok,...probe,linked:true})
          if (ok) j.verified={...probe,version:doc.version}
        }
      } catch(e) { row.notice=e.message }
      if (!row.ok&&this.r.delivery?.keys.includes(j.key))
        this.r.delivery.invalidated='所选媒体复验失败，请重新终验。'
      report.allVerified &&= row.ok
      report.rows.push(row)
    }
    this.save()
    return report
  }
  async reopen(doc,checks,jobs=this.r.jobs) {
    const r=this.r
    const ok=ui=>ui.reopened && !ui.readOnlyWarning && ui.renderedNodes===ui.expectedNodes && ui.renderedEdges===ui.expectedEdges
    if (checks.allVerified) {
      checks.page=await this.b.inspect(r.project,jobs,r.kind==='create' && doc.nodes.length===jobs.length)
      checks.allVerified=ok(checks.page)
    }
    // A failed historical take must not invalidate an unrelated delivery.
    if (r.delivery && !r.delivery.invalidated && !checks.allVerified) {
      const used=r.jobs.filter(j=>r.delivery.keys.includes(j.key))
      const same=used.length===jobs.length&&used.every(j=>jobs.includes(j))
      const page=same?checks.page:await this.b.inspect(r.project,used,false)
      if (!page||!ok(page)) {
        r.delivery.invalidated='所选节点或连线复验失败，请重新终验。'
        this.save()
      }
    }
  }
  async finish(doc,{clips,continuity,audio,exportCheck}) {
    const r=this.r
    if (!r.plan || clips.length!==r.plan.shots.length) throw Error('需按正式计划提供每镜视频。')
    if (r.jobs.some(j=>['unknown','submitting','saving','pending'].includes(j.phase))) throw Error('尚有未结任务，请先查状态。')
    // Verify only the selected cut and its upstream graph. Superseded or
    // failed attempts are preserved, but are never delivery candidates.
    const used=new Set()
    const include=j=>{
      if (used.has(j)) return
      reviewed(this,doc,j)
      used.add(j)
      for (const id of j.refs) include(r.jobs.find(t=>t.nodeId===id))
    }
    const reviews=clips.map((k,i)=>{
      const j=r.jobs.find(t=>t.key===k)
      if (j?.kind!=='video'||j.shotId!==r.plan.shots[i].id) throw Error('视频与计划镜号或顺序不符。')
      include(j)
      return j.review.reviewId
    })
    const checks=await this.check(doc,false,[...used])
    await this.reopen(doc,checks,[...used])
    if (!checks.allVerified) throw Error('选中版本的媒体或画布连线未通过终验。')
    if ((await this.doc()).version!==doc.version) throw Error('终验时画布已变更，请复核。')
    if (r.delivery) (r.deliveryHistory??=[]).push(r.delivery)
    r.delivery={keys:[...used].map(j=>j.key),clips,reviews,continuity,audio,exportCheck,at:new Date().toISOString()}
    this.save()
    return {...this.describe(doc),checks}
  }
  async call(name,args) {
    if (!Object.hasOwn(schemas,name)) throw Error('未知工具。')
    const a=schemas[name].parse(args)
    if (name==='canvas_status') {
      if (a.query && (a.run || a.verify || a.previews || a.reopen || a.resumeLogin))
        throw Error('query 仅检索本机项目，不能同时传 run 或启用联网选项。')
      if (!a.run) return {recent:this.store.recent(a.query)}
    }
    if (name==='rank_models' && !a.run) return rankModels(this,a)
    return this.store.exclusive(async()=>{
      if (name==='rank_models') return rankModels(this,a)
      if (name==='canvas') return this.describe(await this.open(a))
      let doc=await this.attach(a.run,a.resumeLogin)
      if (name==='review_media') return reviewMedia(this,doc,a)
      if (name==='record_review') return recordReview(this,doc,a)
      if (name==='record_decision') return recordDecision(this,doc,a)
      if (name==='finish_production') return this.finish(doc,a)
      if (name==='canvas_status') {
        doc=await this.refresh(doc)
        const checks=a.verify||a.previews||a.reopen?await this.check(doc,a.previews):undefined
        if (a.reopen) await this.reopen(doc,checks)
        return {...this.describe(doc),checks}
      }
      if (name==='generate_images') return generate(this,doc,'image',a.items,a)
      // Keep the original model when replaying a pre-upgrade key without a model.
      a.model??=this.r.jobs.find(j=>j.kind==='video' && j.key===a.key)?.spec.model??defaultVideoModel
      return generate(this,doc,'video',[a],a)
    })
  }
}
