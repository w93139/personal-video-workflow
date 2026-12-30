import { amount, imageModels, videoModels, upscaleModel, defaultVideoModel } from './canvas.mjs'
import { budgetUsage, plan, videoCost } from './generate.mjs'
import { schemas } from './schemas.mjs'

// Public launch dates are separate from the endpoints available in Qijing.
// https://seed.bytedance.com/en/blog/official-launch-of-seedance-2-0
// https://seed.bytedance.com/en/blog/one-take-creation-flexible-referencing-introducing-seedance-2-5
// https://openai.com/index/introducing-chatgpt-images-2-5/
// https://openai.com/index/introducing-images-2-6/
const releases={
  video:{generation:'Seedance 2.0',released:'2026-02-12',successor:'Seedance 2.5',successorReleased:'2026-07-31',preferred:'Seedance 2.0'},
  image:{generation:'GPT-Image-2.5',released:'2026-09-08',successor:'GPT-Image-2.6',successorReleased:'2026-11-04',preferred:'GPT-Image-2.5 Sunburst'}
}
const normalize=name=>name.toLowerCase().replace(/[\s\u2010-\u2015-]+/gu,' ')
const day=date=>new Date(date).toISOString().slice(0,10)

function recommendations(models,cases,release) {
  const names=new Map(models.map(model=>[normalize(model),model]))
  const votes=Object.fromEntries(models.map(model=>[model,[]]))
  const seen=new Set(),reviews=[]
  for (const {slug,sourcePublishedAt=null,recommendedModels} of cases) {
    const matched=new Set(),unmatched=[]
    for (const name of recommendedModels) {
      const model=names.get(normalize(name))
      if (model) matched.add(model)
      else unmatched.push(name)
    }
    const date=sourcePublishedAt && day(sourcePublishedAt)
    let status
    if (seen.has(slug)) status='duplicate'
    else if (!matched.size) status='noExactMatch'
    else if (!date) status='undated'
    else if (Date.parse(sourcePublishedAt)>Date.now() || (release.released && date<release.released)) status='dateConflict'
    else if (!release.released) status='releaseUnknown'
    else if (date<release.successorReleased) status='beforeSuccessor'
    else if (date===release.successorReleased) status='launchDay'
    else {
      status=release.successorReleased?'afterSuccessor':'currentGeneration'
      for (const model of matched) votes[model].push(slug)
    }
    seen.add(slug)
    reviews.push({slug,sourcePublishedAt,status,matched:[...matched],unmatched})
  }
  return {votes,reviews}
}

// Compare the same cases across models. A frequently retested case gets one vote.
function evidence(models,records,release) {
  const cases=new Map()
  for (const row of records) {
    if (!models.includes(row.model) || row.automaticOnly || (release.released && day(row.testedAt)<release.released) || Date.parse(row.testedAt)>Date.now() ||
        !['completed','succeeded','success','passed'].includes(row.status.toLowerCase())) continue
    if (!cases.has(row.slug)) cases.set(row.slug,new Map())
    const byModel=cases.get(row.slug),time=Date.parse(row.testedAt)
    const prev=byModel.get(row.model)
    if (!prev || time>prev.time) byModel.set(row.model,{time,score:row.finalScore})
  }
  const matched=[...cases].filter(([,rows])=>rows.size===models.length)
  const scores=Object.fromEntries(models.map(model=>[model,matched.length ?
    amount(matched.reduce((sum,[,rows])=>sum+rows.get(model).score,0)/matched.length) : null]))
  return {cases:matched.map(([slug])=>slug),scores,unused:records.length-matched.length*models.length}
}

export async function rankModels(ctx,a) {
  const video=a.kind==='video',available=Object.keys(video?videoModels:imageModels)
  const defaultGroup=video && !a.generation && (!a.lockedModel || a.lockedModel===defaultVideoModel)
  const generation=a.generation??a.lockedModel?.match(/[0-9][.][0-9]/)?.[0]??'2.5'
  const models=defaultGroup ? [defaultVideoModel] :
    available.filter(m=>m.includes(generation) && (m===upscaleModel)===(a.lockedModel===upscaleModel))
  if (!models.length) throw Error('未接入该类型的模型代际。')
  if (a.run && a.budget!==undefined) throw Error('已有任务沿用原预算，请移除 budget。')
  if (a.lockedModel && !models.includes(a.lockedModel)) throw Error('指定模型与素材类型不符。')
  if (video && a.items) throw Error('视频排序只需时长，无需传图片批次。')
  if (!video && (!a.run || !a.items || a.seconds!==undefined)) throw Error('图片排序需要已有 run 和 items，不接受视频时长。')
  const doc=a.run ? await ctx.attach(a.run,false,{readOnly:true}) : null
  const r=doc?ctx.r:null
  if (r?.jobs.some(j=>['unknown','submitting'].includes(j.phase))) throw Error('回执未明确，请先查 canvas_status。')
  if (a.items?.some(item=>r.jobs.some(j=>j.key===item.key))) throw Error('只比较新图片，请用 canvas_status 核对原编号。')
  const budget=r?.budget??a.budget??100,seconds=video?a.seconds??5:undefined
  const {spent,reserved}=r?budgetUsage(r):{spent:0,reserved:0}
  const {priority}=a,prior=releases[a.kind]
  const release=defaultGroup ? {generation:defaultVideoModel,released:null,preferred:defaultVideoModel} :
    prior.successor.endsWith(generation)?{generation:prior.successor,released:prior.successorReleased,
    preferred:video?models[0]:'GPT-Image-2.6 Sunburst'}:prior
  const {votes,reviews}=recommendations(models,a.cases,release)
  const comparison=evidence(models,a.retests,release),candidates=[]
  for (const model of models) {
    let estimated,reserve,upscaleEstimate
    if (video) {
      const price=videoCost(model,seconds)
      estimated=price.estimated;reserve=price.reserve;upscaleEstimate=price.upscaleEstimate
    } else {
      // Use generation's field order because existing job signatures hash JSON.
      const {items}=schemas.generate_images.parse({run:a.run,items:a.items.map(item=>({...item,model}))})
      const {planned}=await plan(ctx,doc,'image',items)
      estimated=amount(planned.reduce((sum,p)=>sum+p.job.estimated,0))
      reserve=amount(planned.reduce((sum,p)=>sum+p.job.reserve,0))
    }
    const totalWithReserves=amount(spent+reserved+a.otherReserve+reserve)
    const remaining=amount(budget-totalWithReserves),reasons=[]
    if (r&&ctx.b.isBlocked?.(video?videoModels[model].id:imageModels[model])) reasons.push('当前账号不可用')
    if (a.lockedModel && a.lockedModel!==model) reasons.push('用户已指定其他模型')
    if (totalWithReserves>budget) reasons.push('超出预算 '+amount(-remaining)+' 积分')
    candidates.push({model,estimated,reserve,upscaleEstimate,totalWithReserves,remaining,eligible:!reasons.length,
      score:comparison.scores[model],recommendedBy:votes[model],reasons})
  }
  const best=Math.max(...candidates.filter(c=>c.eligible).map(c=>c.score??0))
  const tolerance=priority==='balanced'?3:0
  const close=c=>c.score!==null && amount(best-c.score)<=tolerance
  function compare(x,y) {
    const cost=x.estimated-y.estimated,quality=(y.score??0)-(x.score??0)
    const support=y.recommendedBy.length-x.recommendedBy.length
    if (priority==='economy' && cost) return [cost,'预估消耗最低。']
    if (priority==='balanced' && close(x) && close(y) && cost)
      return [cost,'同案例复测均分距最高分不超过 3 分，优先低估价。']
    if (quality) return [quality,'同案例可比复测均分更高。']
    if (support) return [support,'有效的同类 GoodCase 对该型号的推荐更多，仅作偏好参考。']
    if (priority==='balanced' && cost) return [cost,'缺少可区分的复测和推荐，均衡模式优先低估价。']
    if (priority==='quality') return [Number(y.model===release.preferred)-Number(x.model===release.preferred),
      '缺少可区分的复测和推荐，采用质量模式默认型号。']
    return [0,'依据相同，沿用配置顺序。']
  }
  candidates.sort((x,y)=>Number(y.eligible)-Number(x.eligible) || compare(x,y)[0])
  const eligible=candidates.filter(c=>c.eligible)
  let reason='没有符合指定模型和预算的候选，暂停生成。'
  if (eligible.length===1) reason=a.lockedModel?'指定模型在预算内。':'只有该模型满足预算。'
  if (defaultGroup && !a.lockedModel) reason=eligible.length ?
    '默认使用 HappyWan 标准版，在预算内。' :
    'HappyWan 标准版'+(candidates[0].reasons.includes('当前账号不可用')?'当前账号不可用':'超出预算')+'，暂停生成，不自动切换型号。'
  if (eligible.length>1) reason=compare(eligible[0],eligible[1])[1]
  return {kind:a.kind,stage:a.stage,priority,seconds,run:a.run,budget,spent:amount(spent),reserved:amount(reserved),
    otherReserve:a.otherReserve,pricing:a.lockedModel===upscaleModel?'480p 生成按全价预留，含 1080p 超分估价，超分按实际后扣':video?'内置费率，按全价预留':'在线询价，逐图预留 110%',
    recommended:eligible[0]?.model??null,reason,release,caseReviews:reviews,matchedCases:comparison.cases,unusedRecords:comparison.unused,candidates}
}
