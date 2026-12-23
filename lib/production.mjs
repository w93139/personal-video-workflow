// Logical IDs belong to the plan. A key identifies one immutable output version.
// Keep the two separate: replacing one outfit must not replace the actor's face.
export function validatePlan(plan) {
  const {assets,shots,highCost,pilotShot}=plan
  const ids=new Set(assets.map(a=>a.id))
  if (ids.size!==assets.length || new Set(shots.map(s=>s.id)).size!==shots.length)
    throw Error('计划中的资产编号、镜号各自必须唯一。')
  for (const a of assets) {
    if (a.type==='character') {
      if (!a.faceId || ids.has(a.faceId) || a.multiAngle===undefined) throw Error('角色需独立的 faceId 和明确的 multiAngle。')
    } else if (a.faceId || a.multiAngle!==undefined) throw Error('只有角色造型能指定 faceId 和 multiAngle。')
  }
  for (const s of shots) {
    if (new Set(s.needs).size!==s.needs.length || s.needs.some(id=>!ids.has(id)))
      throw Error(s.id+' 需求中有重复或未声明的资产。')
  }
  const pilot=shots.find(s=>s.id===pilotShot),complex=shots.some(s=>s.complexAction)
  if (((highCost||complex||pilotShot)&&!pilot) || (complex&&!pilot?.complexAction))
    throw Error('复杂动作或高成本计划需指定 pilotShot，有复杂动作时选其中一镜。')
}

export function requirements(plan,shot) {
  return shot.needs.map(id=>{
    const a=plan.assets.find(a=>a.id===id)
    if (a.type!=='character') return {id,type:a.type}
    const looks=plan.assets.filter(x=>x.faceId===a.faceId)
    const recurring=plan.shots.filter(s=>looks.some(x=>s.needs.includes(x.id))).length>1
    return {id,type:recurring||a.multiAngle?'turnaround':'character'}
  })
}

// Only these roles need a unique user-selected version. Auxiliary views, acting
// references and boards are checked by visual review and bound by exact node.
export function slot(r,j) {
  if (!r.plan) return
  if (j.kind==='video') return r.plan.pilotShot===j.shotId?'pilot':undefined
  if (['face','character','turnaround','scene','prop','effect'].includes(j.assetType))
    return j.assetType+':'+j.assetId
}
export function selected(j) {
  return j.userDecision?.decision==='approve' && j.userDecision.outputHash===j.outputHash &&
    j.userDecision.reviewId===j.review?.reviewId && j.review?.decision==='pass'
}
export function assertSelected(r,j) {
  if (j.userDecision?.decision==='reject') throw Error(j.key+' 已被用户否决。')
  if (j.userDecision?.decision==='superseded') throw Error(j.key+' 已被其他版本替代。')
  if (slot(r,j)&&!selected(j)) throw Error(j.key+' 尚未获得用户对该版本的确认。')
}

export function checkBinding(r,j) {
  const {assetType:type,assetId:id,shotId,kind}=j
  if (!r.plan) {
    if (id||shotId) throw Error('探索模式不接受正式计划编号。')
    return
  }
  const {plan}=r
  const refs=j.refs.map(nodeId=>r.jobs.find(t=>t.nodeId===nodeId))
  if (refs.some(t=>!t||t.kind!=='image'||!t.assetType)) throw Error('正式引用必须是本任务有类型的图片。')
  if (kind==='video'||type==='storyboard') {
    const shot=plan.shots.find(s=>s.id===shotId)
    if (!shot||id) throw Error('正式分镜或视频需指定计划内 shotId，不填 assetId。')
    const needs=requirements(plan,shot)
    if (kind==='image') {
      for (const need of needs) {
        if (!refs.some(t=>t.assetId===need.id && (t.assetType===need.type ||
          (need.type==='scene'&&t.assetType==='scene_view') || (need.type==='character'&&t.assetType==='turnaround'))))
          throw Error(shotId+' 缺少指定资产 '+need.id+' / '+need.type)
      }
    } else if (refs[0]?.assetType!=='storyboard'||refs[0].shotId!==shotId) {
      throw Error('视频首帧或多参第一张必须是本镜已审分镜。')
    }
    for (const [i,t] of refs.entries()) {
      if (t.assetType==='storyboard') {
        if (kind==='video' && (t.shotId===shotId ||
          (j.mode==='keyframes'&&i===1&&plan.shots[plan.shots.indexOf(shot)+1]?.id===t.shotId))) continue
        throw Error('不能混入其他镜头的分镜。')
      }
      if (!shot.needs.includes(t.assetId) && !(t.assetType==='face'&&plan.assets.some(a=>a.faceId===t.assetId&&shot.needs.includes(a.id))))
        throw Error('引用不属于该镜头的资产 '+t.key)
    }
    return
  }
  if (!type||!id||shotId) throw Error('正式资产必须声明 assetType 和 assetId，不能使用普通图片绕过。')
  if (type==='face') {
    if (!plan.assets.some(a=>a.faceId===id)||refs.length) throw Error('定脸必须使用计划内 faceId，独立生成。')
    return
  }
  const a=plan.assets.find(t=>t.id===id)
  const base={character:['face'],turnaround:['character'],expression:['character','turnaround'],scene_view:['scene']}[type]
  const family={turnaround:'character',expression:'character',scene_view:'scene'}[type]??type
  if (!a||a.type!==family) throw Error('资产类型与计划中的编号不符。')
  if (base) {
    const need=type==='character'?a.faceId:id
    if (!base.includes(refs[0]?.assetType)||refs[0].assetId!==need)
      throw Error(id+' 的首张参考须为 '+need+' / '+base.join(' 或 '))
  }
  // A locked version cannot depend on its own predecessor. Selecting the
  // new version would immediately retire that predecessor and break the graph.
  if (refs.length>(base?1:0)) throw Error('基准资产只允许规定的首张参考，不能依赖被替换的旧版。')
}

export function planStatus(r,jobs) {
  if (!r.plan) return
  const {shots,script,style,pilotShot,assets,highCost}=r.plan
  const usable=jobs.filter(t=>t.usable)
  const pilot=usable.find(t=>t.kind==='video'&&t.shotId===pilotShot)
  const final=r.delivery
  return {script,style,assets,highCost,pilotShot,pilotReady:!pilotShot||!!pilot,
    shots:shots.map(s=>({...s,required:requirements(r.plan,s),
      boards:usable.filter(j=>j.assetType==='storyboard'&&j.shotId===s.id).map(j=>j.key),
      clips:usable.filter(j=>j.kind==='video'&&j.shotId===s.id).map(j=>j.key)})),
    delivery:final && {clips:final.clips,at:final.at,
      invalidated:final.invalidated,valid:!final.invalidated&&final.clips.every((k,i)=>usable.some(j=>j.key===k&&j.review.reviewId===final.reviews[i]))}}
}
