import {selected,slot} from './production.mjs'
import {imageModels,videoModels} from './canvas.mjs'
import {assetTypes} from './assets.mjs'

// These are prompts for inspection, not diagnoses or permission to regenerate.
export const reminders={
  identity:'核对脸型、发型和身份参照，检查跨镜是否换人。',
  wardrobe:'核对服装、道具、左右手和佩戴位置。',
  anatomy:'放大检查手指、关节和物体接触处。',
  motion:'逐帧核对动作起点、受力、转折和落点。',
  framing:'核对景别、遮挡、主体位置和画面边界。',
  continuity:'对照前镜尾帧与后镜首帧，检查轴线、方向和位置。',
  lighting:'比对主光方向、色温和时段。',
  text:'放大并逐字核对画中文字。',
  lip_sync:'结合声音复听台词，检查说话人和口型时点。',
  style:'核对本次确认的风格和材质。',
  other:'核对本次具体要求，旧记录未分类时不猜测原因。'
}
export const technical=['generation_failure','upscale_failure','cancelled']
export const states=['open','in_progress','reviewed','confirmed','reconsidered']

export function validateIssue(j,issue,accepted) {
  if (!issue) return
  if (accepted) throw Error('问题说明仅用于退回或否决。')
  if (issue.atSeconds!==undefined && (j.kind!=='video'||issue.atSeconds>=j.spec.seconds))
    throw Error('问题时间须在该视频时长内，图片不填时间。')
}

function lastNegative(previous,current,value) {
  if (current?.decision===value) return current
  return previous?.findLast(row=>row.decision===value)
}

// This is a local history report. Do not turn a stale approval or a broken
// upstream dependency into evidence for a successful revision.
function validRefs(r,j,byNode,seen=new Set()) {
  if (seen.has(j)) return false
  seen.add(j)
  const valid=(j.refs??[]).every(id=>{
    const x=byNode.get(id)
    if (!x) return !r.plan
    return x.phase==='done' && !['reject','superseded'].includes(x.userDecision?.decision) &&
      x.review?.decision!=='revise' && (!(x.source==='upload'||x.assetType||x.revisionOf)||x.review?.decision==='pass') &&
      (!slot(r,x)||selected(x)) && validRefs(r,x,byNode,seen)
  })
  seen.delete(j)
  return valid
}

function outcome(r,job,children,byNode) {
  const visited=new Set([job.key])
  let latest=job
  while (children.has(latest.key)) {
    latest=children.get(latest.key)
    if (visited.has(latest.key)) return {state:'open'}
    visited.add(latest.key)
  }
  if (job===latest) {
    const reconsidered=job.review?.decision==='pass' && !['reject','superseded'].includes(job.userDecision?.decision)
    return {state:reconsidered?'reconsidered':'open'}
  }
  const changes=[]
  if (job.spec.prompt!==latest.spec.prompt) changes.push('prompt')
  if (JSON.stringify(job.refs)!==JSON.stringify(latest.refs)) changes.push('references')
  if (job.mode!==latest.mode) changes.push('mode')
  if (job.spec.model!==latest.spec.model) changes.push('model')
  const version={revision:latest.key,changes}
  if (['failed','retired'].includes(latest.settlement?.phase??latest.phase) ||
      latest.review?.decision==='revise'||['reject','superseded'].includes(latest.userDecision?.decision) ||
      !validRefs(r,latest,byNode)) return {...version,state:'open'}
  if (latest.phase!=='done'||latest.review?.decision!=='pass') return {...version,state:'in_progress'}
  return {...version,state:selected(latest)?'confirmed':'reviewed'}
}

// One row per output and source, derived from the existing immutable review
// and version history. Re-reading a project never imports or duplicates text.
function* records(r) {
  const children=new Map(),byNode=new Map()
  for (const j of r.jobs) {
    byNode.set(j.nodeId,j)
    if (j.revisionOf && j.phase!=='retired') children.set(j.revisionOf,j)
  }
  for (const j of r.jobs) {
    const {key,kind,assetType,assetId,shotId}=j
    const base={key,kind,assetType,assetId,shotId,model:j.source==='upload'?'upload':j.spec?.model,mode:j.mode}
    const failed=(j.settlement?.phase??j.phase)==='failed'
    if (failed) {
      const cancelled=['cancelled','canceled'].includes(j.terminalStatus)
      const category=cancelled?'cancelled':j.upscaleTask?'upscale_failure':'generation_failure'
      yield {...base,source:'technical',category,state:'open',at:j.endedAt??j.checkedAt??j.submitted}
      continue
    }
    const visual=lastNegative(j.reviewHistory,j.review,'revise')
    const preference=lastNegative(j.decisionHistory,j.userDecision,'reject')
    if (!visual && !preference) continue
    const result=outcome(r,j,children,byNode)
    for (const [source,record] of [['visual',visual],['preference',preference]]) {
      if (!record) continue
      const {category='other',atSeconds,keep,change}=record.issue??{}
      yield {...base,source,category,at:record.at,atSeconds,keep,change,
        ...(source==='visual'?{notes:record.notes}:{}),...result}
    }
  }
}

const match=(row,a)=>['kind','model','category','source','state','shotId'].every(k=>!a[k]||row[k]===a[k])
const safeModel=row=>row.model==='upload'||Object.hasOwn(row.kind==='video'?videoModels:imageModels,row.model)?row.model:'unknown'

// No project identifiers, free text, reference names, quotes or URLs in
// account-wide output. A repeated issue counts once per affected version.
function addGroup(groups,row) {
  const model=safeModel(row)
  const assetType=Object.hasOwn(assetTypes,row.assetType)?row.assetType:undefined
  const category=Object.hasOwn(reminders,row.category)||technical.includes(row.category)?row.category:'other'
  const kind=row.kind==='image'?'image':'video'
  const {source,state}=row
  const id=JSON.stringify([kind,model,assetType,source,category])
  if (!groups.has(id)) groups.set(id,{kind,model,assetType,source,category,count:0,states:{},
    ...(source==='visual'?{check:reminders[category]}:{})})
  const group=groups.get(id)
  group.count++
  group.states[state]=(group.states[state]??0)+1
  // Report only what changed on subsequent accepted takes, never infer that
  // an edit caused the improvement or share the content of those edits.
  if (source==='visual'&&['reviewed','confirmed'].includes(state)) {
    const counts=(group.adjustments??={})[state]??={}
    for (const change of row.changes) counts[change]=(counts[change]??0)+1
  }
}
const ranked=groups=>[...groups.values()].sort((a,b)=>b.count-a.count)

export function badcases(store,a) {
  const r=store.get(a.run)
  if (!r?.owner) throw Error('找不到本机原项目或未记录所属账号。')
  if (a.scope==='account'&&a.shotId) throw Error('镜号只能在本项目中查询。')
  const groups=new Map(),details=[]
  let total=0
  for (const run of a.scope==='account'?store.runsForOwner(r.owner):[r]) {
    for (const row of records(run)) {
      if (!match(row,a)) continue
      total++
      if (a.scope==='project') details.push(row)
      else addGroup(groups,row)
    }
  }
  const rows=a.scope==='project'?details.sort((x,y)=>(y.at??'').localeCompare(x.at??'')):ranked(groups)
  return {scope:a.scope,localOnly:true,total,more:rows.length>a.offset+a.limit,
    [a.scope==='project'?'cases':'groups']:rows.slice(a.offset,a.offset+a.limit)}
}

export function pastChecks(store,r,planned) {
  if (!planned.length||!r.owner) return
  const current=[],groups=new Map()
  for (const run of store.runsForOwner(r.owner)) {
    for (const row of records(run)) {
      if (row.source==='technical'||row.state==='reconsidered') continue
      const same=run.id===r.id
      if (same && planned.some(({job:j})=>j.revisionOf===row.key ||
          j.kind===row.kind && (j.shotId&&j.shotId===row.shotId || j.assetId&&j.assetId===row.assetId))) {
        current.push(row)
      }
      if (row.source==='visual' && planned.some(({job:j})=>
        j.kind===row.kind && j.spec.model===row.model && j.assetType===row.assetType && (j.mode??'img2video')===(row.mode??'img2video')))
        addGroup(groups,row)
    }
  }
  if (!current.length&&!groups.size) return
  return {current:current.slice(-12),checks:ranked(groups).slice(0,6),localOnly:true}
}
