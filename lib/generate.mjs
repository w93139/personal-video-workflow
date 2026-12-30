import { token, digest, find, references, assertOwned, newPatch, submission, amount, imageModels,videoModels, field, upscaleModel,checkScope } from './canvas.mjs'

import { prepareImage, videoInput } from './assets.mjs'
import { checkBinding } from './production.mjs'
import { checkReferences, checkRevision, checkPilot } from './review.mjs'
import { pastChecks } from './badcases.mjs'

function specification(kind,item) {
  const image=kind==='image'
  const {key,label,prompt,ratio,model,quality,size,seconds,audio,assetType,revisionOf}=image?prepareImage(item):item
  const {refs,mode}=image?{refs:item.references}:videoInput(item)
  if (new Set(refs).size!==refs.length) throw Error('同一张参考图重复出现。')
  // Preserve v2 fingerprints and the exact field order for older in-flight runs.
  const spec=image?{prompt,ratio,model,quality,size}:{prompt,ratio,seconds,model,audio}
  const signature=digest(mode && mode!=='img2video'?[kind,spec,refs,mode]:[kind,spec,refs])
  return {kind,key,label:label||key,spec,refs,signature,assetId:item.assetId,shotId:item.shotId,...(mode?{mode}:{}),
    ...(assetType?{assetType,brief:item.prompt}:{}),...(revisionOf?{revisionOf}:{})}
}
export function videoCost(model,seconds) {
  const price=videoModels[model]
  // Topaz charges after generation. Mirror Qijing's 1080p duration bands.
  const extra=model===upscaleModel ? Math.ceil(72*(seconds<=5?.08:seconds<=10?.16:.64)) : 0
  return {estimated:amount(price.rate*seconds+extra),reserve:amount(price.full*seconds+extra),
    ...(extra?{upscaleEstimate:extra}:{})}
}
export function budgetUsage(r,exclude=new Set()) {
  const existing=r.jobs.filter(j=>!exclude.has(j.key))
  // Only a successful usage refresh after the terminal receipt clears a hold.
  // A failed upscale can still have a paid source clip. Retain its cost floor.
  const phase=j=>j.settlement?.phase??(j.phase==='done'?'done':null)
  const settled=existing.reduce((s,j)=>s+(phase(j)==='done'||phase(j)==='failed'&&j.chargedCancellation?j.estimated:
    phase(j)==='failed'&&j.sourceHash?Math.max(0,j.estimated-(j.upscaleEstimate??0)):0),0)
  const reserved=existing.filter(j=>!['done','retired'].includes(j.phase)&&!j.settlement).reduce((s,j)=>s+j.reserve,0)
  return {spent:Math.max(0,r.usage.totalCredits-r.initial,settled),reserved}
}
export async function plan(ctx,doc,kind,items) {
  const {r,b}=ctx, planned=[], known=[], sizes=new Map()
  const all=items.map(item=>specification(kind,item))
  if (new Set(all.map(j=>j.key)).size!==items.length) throw Error('批次内 key 重复。')
  const fresh=all.filter(j=>!r.jobs.some(t=>t.key===j.key))
  const rightmost=doc.nodes.reduce((max,n)=>Math.max(max,(n.position?.x||0)+Math.max(540,(n.width||0)+140)),80)
  let row=0
  for (const [i,setting] of all.entries()) {
    const {key,signature,refs}=setting
    const j=r.jobs.find(t=>t.key===key)
    if (j && (j.signature!==signature || j.label!==setting.label || j.revisionOf!==setting.revisionOf || j.assetType!==setting.assetType || j.shotId!==setting.shotId || j.assetId!==setting.assetId)) throw Error('同一编号参数不同，原任务保留。')
    if (j && j.phase!=='planned') { known.push({key,phase:j.phase});continue }
    if (j&&j.episodeId!==r.episodeId) throw Error('已预留节点分集与原项目不符。')
    checkRevision(r,doc,setting,[...r.jobs,...all])
    checkReferences(r,doc,refs)
    checkScope(doc,r.episodeId,refs)
    checkBinding(r,setting)
    checkPilot(ctx,doc,setting)
    const baseType=r.jobs.find(t=>t.nodeId===refs[0])?.assetType
    if (baseType && ['turnaround','expression'].includes(setting.assetType) && !['character','turnaround'].includes(baseType)) throw Error('第一张参考图需要角色定妆或三视图。')
    if (baseType && setting.assetType==='scene_view' && !['scene','scene_view'].includes(baseType)) throw Error('第一张参考图需要场景基准图。')
    if (!j && !items[i].repeat && [...r.jobs,...planned.map(p=>p.job)].some(t=>t.phase!=='retired' && t.signature===signature)) {
      throw Error('已存在相同内容。确需额外一份时才可设置 repeat。')
    }
    const urls=references(doc,refs)
    if (new Set(urls).size!==urls.length) throw Error('多个节点指向相同参考素材。')
    if (j && digest(urls)!==j.refHash) throw Error('参考图已更换。')
    const source=refs.length?find(doc,refs[0]):null
    const y0=source?.position?.y??100
    const position={x:rightmost,y:source ? y0+(row-(fresh.length-1)/2)*730 : y0+row*730}
    if (!j) row++
    const job=j||{...setting,episodeId:r.episodeId,phase:'planned',nodeId:(kind==='image'?'img-':'vid-')+token(10),
      requestId:kind==='image'?'gpt_'+token(16):undefined,position,refHash:digest(urls)}
    if (!j && job.mode==='allref') job.referenceLabels=refs.map(id=>find(doc,id).data.label||'')
    if (j && doc.nodes.some(n=>n.id===job.nodeId)) assertOwned(doc,job)
    for (const [index,url] of urls.entries()) {
      if (sizes.has(url)) continue
      const sourceJob=r.jobs.find(t=>t.nodeId===refs[index])
      const size=sourceJob?.sample?.width?sourceJob.sample:await b.probe('image',url)
      if (!(size.width>0 && size.height>0)) throw Error('参考图无法解码。')
      if (kind==='video' && (Math.min(size.width,size.height)<300 || Math.max(size.width,size.height)>6000 ||
          Math.max(size.width/size.height,size.height/size.width)>2.5)) throw Error('视频参考图尺寸不合适。')
      sizes.set(url,{width:size.width,height:size.height})
    }
    const body=submission(r,job,urls,urls.map(url=>sizes.get(url)))
    planned.push({job,body})
  }
  if (kind==='image' && planned.length) {
    const inputs=planned.map(({body:{image,_meta,...params}})=>({...params,referenceImageCount:image?.length||0}))
    const quote=await b.request('POST','/api/credits/image-estimate',{items:inputs})
    if (quote.items?.length!==inputs.length) throw Error('图片报价不完整。')
    for (const [i,p] of planned.entries()) {
      p.job.estimated=quote.items[i].credits
      p.job.reserve=amount(p.job.estimated*1.1)
    }
  } else if (kind==='video' && planned.length) {
    const {job}=planned[0]
    Object.assign(job,videoCost(job.spec.model,job.spec.seconds))
  }
  if (planned.some(p=>!Number.isFinite(p.job.estimated) || p.job.estimated<=0)) throw Error('费用预估无效。')
  const {spent,reserved}=budgetUsage(r,new Set(planned.map(p=>p.job.key)))
  const next=amount(spent+reserved+planned.reduce((s,p)=>s+p.job.reserve,0))
  return {planned,known,next}
}

export async function generate(ctx,doc,kind,items,{preview,otherReserve,revisionQuote,authorization,quoteId}) {
  const start=Date.now()
  const {r,b}=ctx
  if (!['production','explore'].includes(r.workflowMode) || (r.workflowMode==='production')!==!!r.plan)
    throw Error('旧版任务或制作计划不完整，仅允许查询、取回和整理已有成果，不能新增生成。')
  const {planned,known,next:base}=await plan(ctx,doc,kind,items)
  if (planned.some(({job:j})=>b.isBlocked?.(imageModels[j.spec.model]??videoModels[j.spec.model]?.id)))
    throw Error('当前账号不可用指定模型，未写画布或生成。')
  // One local account can have at most a full image batch in flight across
  // projects. Do not count drafts or settled results awaiting a canvas sync.
  const active=ctx.store.inFlight(r.owner),limit=8
  const capacity={active,limit,withinLimit:active+planned.length<=limit}
  otherReserve=Math.max(otherReserve,...planned.map(({job})=>job.otherReserve??0))
  const next=amount(base+otherReserve)
  const revisions=planned.filter(p=>p.job.revisionOf)
  const ticket=revisions.length?digest([r.id,otherReserve,planned.map(({job:j})=>[j.key,j.signature,j.revisionOf,j.refHash,j.reserve,r.jobs.find(t=>t.key===j.revisionOf)?.review?.reviewId])]):undefined
  // Keep preview read-only. Bind the receipt to the effective batch, not the
  // random temporary node IDs created by plan(). Requote after partial sends.
  const receipt=digest([r.id,r.project,r.signature,r.episodeId,otherReserve,next,planned.map(({job:j})=>[
    j.key,j.label,j.signature,j.shotId,j.assetId,j.assetType,j.revisionOf,j.refHash,j.estimated,j.reserve,
    j.refs.map(id=>r.jobs.find(t=>t.nodeId===id)?.review?.reviewId)
  ]),ticket])
  const quote={run:r.id,known,capacity,quoteId:receipt,items:planned.map(({job})=>({key:job.key,model:job.spec.model,estimate:job.estimated,
    reserve:job.reserve,upscaleEstimate:job.upscaleEstimate,references:job.refs,mode:job.mode,referenceLabels:job.referenceLabels,
    assetType:job.assetType,assetId:job.assetId,shotId:job.shotId,revisionOf:job.revisionOf,...(job.assetType?{effectivePrompt:job.spec.prompt,ratio:job.spec.ratio}:{})})),
    otherReserve,revisionQuote:ticket,
    totalWithReserves:next,budget:r.budget,withinBudget:next<=r.budget}
  if (preview) return {...quote,preview:true,badcases:pastChecks(ctx.store,r,planned)}
  if (!planned.length) return {...ctx.describe(doc),reused:true}
  if (next>r.budget) throw Error('预计消耗含在途预留 '+next+' 积分，超过本次预算，未提交。')
  if (ticket && revisionQuote!==ticket) throw Error('返工请先 preview，核对预留并原样传回 revisionQuote。')
  if (r.jobs.some(j=>['submitting','unknown'].includes(j.phase))) throw Error('有任务尚未取得回执，请先查原任务。')
  if (!capacity.withinLimit) throw Error('本机此账号已有 '+active+' 项在途，本批将超过 '+limit+' 项。请先查 progressOnly，再按可用名额分批预览。')
  if (quoteId!==receipt || !authorization) throw Error('请先 preview，核对本批 quoteId 和用户费用授权原话。')
  const owner=ctx.store.productionRun(r.project)
  if (owner && owner!==r.id) throw Error('画布已进入正式制作，请使用对应正式任务。')
  for (const {job} of planned) {
    job.payment={quoteId,authorization,at:new Date().toISOString()}
    job.otherReserve=otherReserve
    if (!r.jobs.includes(job)) r.jobs.push(job)
  }
  ctx.save()
  const missing=planned.map(p=>p.job).filter(j=>!doc.nodes.some(n=>n.id===j.nodeId))
  if (missing.some(j=>j.staged)) throw Error('已保存的节点被移除，请先核对画布。')
  if (missing.length) doc=await ctx.patch(doc,newPatch(doc,missing))
  for (const {job} of planned) {assertOwned(doc,job);job.staged=true}
  ctx.save()
  // Only batch the receipt checks and canvas updates. Persist the intent and
  // the result of each individual paid call, even if the next call fails.
  for (const [index,{job,body}] of planned.entries()) {
    // Leave time for a durable status reply on clients with a one-minute limit.
    if (Date.now()-start>38000) break
    if (index || !missing.length) doc=await ctx.doc()
    const node=assertOwned(doc,job)
    checkScope(doc,job.episodeId,job.refs)
    checkReferences(r,doc,job.refs)
    checkBinding(r,job)
    checkPilot(ctx,doc,job)
    if (job.revisionOf) checkRevision(r,doc,job,r.jobs)
    if (node.data.status!=='idle' || node.data.queueTaskId || node.data[field(kind)]) throw Error('节点已有提交迹象，已暂停。')
    // The durable boundary is before the one paid POST. Any crash after it
    // requires reconciliation. A status check will never retry this request.
    delete job.notice
    job.phase='submitting';job.submitted=new Date().toISOString();job.payloadHash=digest(body)
    ctx.save()
    try {
      const receipt=await b.request('POST','/api/generate-'+kind,body)
      const task=receipt.queueTaskId||receipt._genTaskId
      if (task && /^[a-zA-Z0-9_-]{1,120}$/.test(task)) job.task=task
      job.phase=job.task?'pending':'unknown'
      if (!job.task) job.notice='等待奇镜回执，只按原编号查询。'
    } catch (error) {
      if (error.notSubmitted===true) {
        job.phase='planned';delete job.submitted;delete job.payloadHash
        job.notice=error.message;ctx.save();throw error
      }
      job.phase='unknown'; job.notice=error.message
    }
    ctx.save()
    if (job.phase==='unknown') break
  }
  return ctx.describe(await ctx.refresh())
}
