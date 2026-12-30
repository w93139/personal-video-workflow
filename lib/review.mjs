import { assertSelected, slot, selected } from './production.mjs'
import {assertOwned,field,token} from './canvas.mjs'
import {inputOf} from './assets.mjs'
import {validateIssue} from './badcases.mjs'

// Reviews apply to one immutable output, never to a label or its successors.
export function readyNode(doc,j) {
  if (j?.phase!=='done' || !j.outputHash) throw Error('请先用 canvas_status 确认原素材已完成。')
  const n=assertOwned(doc,j)
  if (n.data.status!=='completed'||!n.data[field(j.kind)]) throw Error('画布素材已失效。')
  return n
}
export function checkReferences(r,doc,refs,seen=new Set()) {
  for (const nodeId of refs) {
    const j=r.jobs.find(t=>t.nodeId===nodeId)
    if (!j && r.plan) throw Error('正式引用仅限本任务内可追溯资产。')
    if (!j || seen.has(nodeId)) continue
    seen.add(nodeId)
    readyNode(doc,j)
    if (j.review?.decision==='revise' || ((j.source==='upload'||j.assetType||j.revisionOf)&&j.review?.decision!=='pass'))
      throw Error(j.key+' 未通过视觉审核，请用 review_media 查看并记录审核，或改用已通过的版本。')
    assertSelected(r,j)
    checkReferences(r,doc,j.refs,seen)
  }
}
export function checkRevision(r,doc,job,batch) {
  if (!job.revisionOf) return
  const parent=r.jobs.find(t=>t.key===job.revisionOf)
  readyNode(doc,parent)
  if (parent.kind!==job.kind || parent.assetType!==job.assetType || (parent.review?.decision!=='revise' && parent.userDecision?.decision!=='reject'))
    throw Error('返工需同类且审核为 revise 的原素材。')
  if (job.shotId!==parent.shotId||job.assetId!==parent.assetId) throw Error('返工必须保留镜号和资产编号。')
  if (batch.some(t=>t.revisionOf===parent.key && t.key!==job.key && !['failed','retired'].includes(t.phase)))
    throw Error('该素材已有返工版本，请先查原任务，后续只改最新版本。')
  if (parent.spec.prompt===job.spec.prompt && JSON.stringify(parent.refs)===JSON.stringify(job.refs) && (parent.mode||'img2video')===(job.mode||'img2video'))
    throw Error('返工需针对审核意见修改提示词、参考图或控制方式。')
}
export async function reviewMedia(ctx,doc,a) {
  const j=ctx.r.jobs.find(t=>t.key===a.key),n=readyNode(doc,j)
  if (a.times && (j.kind!=='video'||a.times.some((t,i)=>t>=j.spec.seconds||(i>0&&t<=a.times[i-1])))) throw Error('抽帧时间须递增且在视频时长内。')
  const {frames,width,height,seconds}=await ctx.b.probe(j.kind,n.data[field(j.kind)],{review:true,times:a.times})
  const video=j.kind==='video'
  if (!width||!height||!frames||frames.length!==(video?(a.times?.length??8):1)||frames.some(f=>!f.data||video&&!Number.isFinite(f.time))) throw Error('抽帧不完整，未签发审核编号。')
  if (video&&(!Number.isFinite(seconds)||Math.abs(seconds-j.spec.seconds)>.15)) throw Error('视频时长不符，请先核实技术状态。')
  const reviewId=token(16),times=video?frames.map(f=>f.time):undefined
  j.sample={reviewId,width,height,outputHash:j.outputHash,times,at:new Date().toISOString()}
  ctx.save()
  return {run:a.run,key:j.key,reviewId,width,height,seconds,times,original:inputOf(j),effectivePrompt:j.spec.prompt,
    references:j.refs.map(id=>({nodeId:id,key:ctx.r.jobs.find(t=>t.nodeId===id)?.key})),previous:j.review,
    scope:'仅画面抽样。核对角色、场景、道具、动作和前后接点，声音另审。',
    checks:{media:frames.map(f=>({type:'image',mimeType:'image/jpeg',data:f.data}))}}
}
export function recordReview(ctx,doc,a) {
  const j=ctx.r.jobs.find(t=>t.key===a.key)
  readyNode(doc,j)
  const {reviewId,decision,notes,issue}=a
  validateIssue(j,issue,decision==='pass')
  if (j.sample?.reviewId!==reviewId||j.sample.outputHash!==j.outputHash) throw Error('审核编号失效，请重新查看原素材。')
  if (j.review?.reviewId===reviewId) {
    if (j.review.decision!==decision||j.review.notes!==notes||JSON.stringify(j.review.issue)!==JSON.stringify(issue))
      throw Error('该审核编号已用，请重新取样再改判。')
  } else {
    if (decision==='pass') {
      if (ctx.r.jobs.some(t=>t.revisionOf===j.key&&!['failed','retired'].includes(t.phase))) throw Error('已有返工版本，请审核新版本。')
      checkReferences(ctx.r,doc,j.refs)
      const times=j.sample.times
      if (j.kind==='video' && (!times||times.length<3||times[0]>.25||times.at(-1)<j.spec.seconds-.3||!times.some(t=>t>=j.spec.seconds*.25&&t<=j.spec.seconds*.75)))
        throw Error('通过前需查看首、中、尾画面，请用默认抽帧。')
    }
    if (j.review) (j.reviewHistory??=[]).push(j.review)
    j.review={reviewId,decision,notes,...(issue?{issue}:{}),times:j.sample.times,at:new Date().toISOString()}
    invalidateDependents(ctx.r)
    ctx.save()
  }
  return {run:a.run,key:a.key,review:j.review,generated:false,
    ...(decision==='revise'?{previousInput:inputOf(j),next:'原任务已保留。获授权后修改原输入，换新 key 并指定 revisionOf 为本次 key，先 preview，再带回 revisionQuote。'}:{})}
}

// User intent is separate from the assistant's visual review. Persist the batch
// only after validating every version; do not submit or regenerate anything.
export function recordDecision(ctx,doc,{versions,decision,userQuote}) {
  const r=ctx.r, chosen=new Set(),seen=new Set(),at=new Date().toISOString()
  const write=(j,value)=>{
    if (j.userDecision?.decision===value.decision && j.userDecision.userQuote===userQuote &&
        j.userDecision.outputHash===j.outputHash && j.userDecision.reviewId===j.review?.reviewId &&
        JSON.stringify(j.userDecision.issue)===JSON.stringify(value.issue)) return
    if (j.userDecision) (j.decisionHistory??=[]).push(j.userDecision)
    j.userDecision={...value,at,userQuote,outputHash:j.outputHash,reviewId:j.review?.reviewId}
  }
  for (const {key,reviewId,issue} of versions) {
    const j=r.jobs.find(t=>t.key===key)
    if (!j||j.phase!=='done'||seen.has(key)) throw Error('版本不存在、重复或尚未完成。')
    seen.add(key)
    validateIssue(j,issue,decision==='approve')
    if (decision==='approve') {
      readyNode(doc,j)
      if (j.review?.decision!=='pass'||reviewId!==j.review.reviewId) throw Error(key+' 需提供有效的视觉审核通过编号。')
      checkReferences(r,doc,j.refs)
      const role=slot(r,j)
      if (role) {
        if (chosen.has(role)) throw Error('同一用途只能选定一个版本。')
        chosen.add(role)
        for (const prev of r.jobs) {
          if (prev!==j&&slot(r,prev)===role&&prev.userDecision?.decision==='approve')
            write(prev,{decision:'superseded',replacement:key})
        }
      }
    }
    write(j,{decision,...(issue?{issue}:{})})
  }
  if (decision==='approve') for (const j of r.jobs.filter(j=>seen.has(j.key))) checkReferences(r,doc,j.refs)
  invalidateDependents(r)
  ctx.save()
  return ctx.describe(doc)
}

export function reviewed(ctx,doc,j) {
  readyNode(doc,j)
  if (j.review?.decision!=='pass') throw Error(j.key+' 需先通过视觉审核。')
  assertSelected(ctx.r,j)
  checkReferences(ctx.r,doc,j.refs)
}

export function checkPilot(ctx,doc,j) {
  const {plan,jobs}=ctx.r
  if (j.kind!=='video'||!plan?.pilotShot||j.shotId===plan.pilotShot) return
  const pilot=jobs.find(t=>t.kind==='video'&&t.shotId===plan.pilotShot&&selected(t))
  if (!pilot) throw Error('请先审核并由用户确认动态样片 '+plan.pilotShot)
  reviewed(ctx,doc,pilot)
}

// References always point to earlier jobs. Never release an in-flight reserve.
function invalidateDependents(r) {
  const invalid=new Set()
  for (const j of r.jobs) {
    if (j.review?.decision==='revise' || ['reject','superseded'].includes(j.userDecision?.decision)
        || (slot(r,j)&&j.userDecision&&!selected(j)) || j.refs.some(id=>invalid.has(id))) {
      invalid.add(j.nodeId)
      if (j.phase==='planned'&&!j.submitted&&!j.task&&!j.payloadHash) {
        j.phase='retired'
        j.notice='上游版本已失效，未提交，不再预留。'
      }
      if (r.delivery?.keys.includes(j.key)) r.delivery.invalidated='所选版本或上游已失效，请重新终验。'
    }
  }
}
