import { randomBytes, createHash } from 'node:crypto'
import { mediaUrl } from './bridge.mjs'

export const imageModels = {
  'GPT-Image-2.5 Flare':'gpt-image-2.5-flare', 'GPT-Image-2.5 Sunburst':'gpt-image-2.5-sunburst',
  'GPT-Image-2.6 Flare':'gpt-image-2.6-flare', 'GPT-Image-2.6 Sunburst':'gpt-image-2.6-sunburst'
}
export const upscaleModel='Seedance 2.5 超分1080p'
export const defaultVideoModel='HappyWan'
// Qijing checks both this version and the episode on the saved node.
export const canvasScopeVersion=1
export const videoModels = {
  // Qijing standard 720p, 2026-12-24. Reserve the full rate before the 40% discount.
  [defaultVideoModel]: {id:'happywan',rate:3.6,full:6,maxRefs:50},
  'Seedance 2.5': {id:'doubao-seedance-2-5-260628',rate:10.57,full:15.1,maxRefs:30},
  [upscaleModel]: {id:'seedance-2-5-upscale-1080p',rate:4.69,full:6.7,maxRefs:30},
  'Seedance 2.0': {id:'ep-20260319213857-htd7q',rate:6.93,full:9.90},
  'Seedance 2.0 fast': {id:'ep-20260319215138-fl4m6',rate:2.72,full:8}
}
export const token = n => randomBytes(n).toString('hex')
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const field = kind => kind === 'image' ? 'imageUrl' : 'videoUrl'
export const amount = n => Number(n.toFixed(4))

// Field fingerprints required by Qijing's incremental save format (cyrb53).
function stable(v) {
  if (!v || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'
  return '{' + Object.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',') + '}'
}
export function fingerprint(v) {
  if (v === undefined) return '~'
  const s = stable(v)
  let a = 0xdeadbeef ^ s.length, b = 0x41c6ce57 ^ s.length
  for (let i=0; i<s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 2654435761)
    b = Math.imul(b ^ s.charCodeAt(i), 1597334677)
  }
  const mix = (x,y) => Math.imul(x ^ x>>>16,2246822507) ^ Math.imul(y ^ y>>>13,3266489909)
  a=mix(a,b); b=mix(b,a)
  return ((b & 0x1fffff)*4294967296+(a>>>0)).toString(36)
}
export function normalizeDoc(raw) {
  if (!Number.isSafeInteger(raw?.docVersion) || raw.docVersion<0) throw Error('未识别的画布版本，已停止。')
  if (raw.snapshot === null && raw.reason === 'empty_project') return {version:raw.docVersion,hash:null,nodes:[],edges:[]}
  if (!raw.hash || !Array.isArray(raw.snapshot?.nodes) || !Array.isArray(raw.snapshot?.edges)) throw Error('画布读取不完整。')
  return {version:raw.docVersion,hash:raw.hash,nodes:raw.snapshot.nodes,edges:raw.snapshot.edges,
    episodes:Array.isArray(raw.snapshot.episodes)?raw.snapshot.episodes:[]}
}
export function targetEpisode(doc,requested) {
  const episodes=doc.episodes??[]
  const scoped=episodes.some(ep=>ep.scoped)||doc.nodes.some(n=>n.data?.episodeId)||
    (!doc.nodes.length&&episodes.length>0)
  if (!scoped) {
    if (requested) throw Error('此画布没有启用分集。')
    return
  }
  const ids=episodes.map(e=>e.id).filter(id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(id))
  if (!requested&&episodes.length===1&&ids.length===1) return ids[0]
  if (!requested||ids.filter(id=>id===requested).length!==1)
    throw Error('请核对追加画布的目标分集 episodeId，可用编号 '+ids.slice(0,20).join('、'))
  return requested
}
export function checkScope(doc,episodeId,refs=[]) {
  if (targetEpisode(doc,episodeId)!==episodeId) throw Error('分集范围已改变，请先核对原项目。')
  for (const id of refs) {
    const n=find(doc,id)
    if (n.hidden||n.data?.episodeId&&n.data.episodeId!==episodeId)
      throw Error('参考素材已隐藏或属于其他分集。')
  }
}
export function find(doc,id) {
  const matches=doc.nodes.filter(n=>n.id===id)
  if (matches.length!==1) throw Error('节点缺失或编号重复，已停止。')
  return matches[0]
}
export function references(doc,ids) {
  return ids.map(id => {
    const n=find(doc,id)
    if (n.type!=='image' || n.data?.status!=='completed' || !n.data.imageUrl) throw Error('参考图未生成或已变更。')
    return mediaUrl(n.data.imageUrl)
  })
}
export function linked(doc,j) {
  const incoming=doc.edges.filter(e=>e.target===j.nodeId).map(e=>e.source)
  return incoming.length===j.refs.length && incoming.every((id,index)=>id===j.refs[index])
}
export function makeNode(j) {
  const {kind,label,spec:s}=j
  const data={label,prompt:s.prompt,useAccountModel:false,model:s.model,aspectRatio:s.ratio,status:'idle'}
  if (j.episodeId) data.episodeId=j.episodeId
  if (j.source==='upload') Object.assign(data,{negativePrompt:'',style:'',size:s.size,quality:s.quality,
    imageUrl:j.uploadedUrl,imageSource:'upload',status:'completed',naturalSize:{...j.dimensions,src:j.uploadedUrl}})
  else if (kind==='image') Object.assign(data,{negativePrompt:'',style:'',size:s.size,quality:s.quality,imageUrl:null,
    submittedImageInfo:{model:s.model,aspectRatio:s.ratio,size:s.size}})
  else Object.assign(data,{duration:s.seconds,resolution:s.model===upscaleModel?'1080p':'720p',generateAudio:s.audio,genTab:j.mode||'img2video',
    videoUrl:null,thumbnailUrl:null,extractLastFrame:false,useUpstreamTailFrame:false})
  return {id:j.nodeId,type:kind,position:j.position,data}
}
export function newPatch(doc,jobs) {
  let after=doc.nodes.at(-1)?.id??null
  const nodes=[], edges=[]
  for (const j of jobs) {
    const {data,...top}=makeNode(j)
    const fields={}
    for (const [k,v] of Object.entries(top)) fields[k]={b:'~',v}
    for (const [k,v] of Object.entries(data)) fields['data.'+k]={b:'~',v}
    nodes.push({id:j.nodeId,isNew:true,after,fields}); after=j.nodeId
    for (const source of j.refs) {
      const id='e-'+source+'-'+j.nodeId
      edges.push({id,b:'~',v:{id,source,target:j.nodeId,type:'animated'}})
    }
  }
  return {v:1,nodes:{upsert:nodes},...(edges.length?{edges:{upsert:edges}}:{})}
}
export function updates(doc, items) {
  const upsert=[]
  for (const {job,values} of items) {
    const n=find(doc,job.nodeId)
    const fields={}
    for (const [k,v] of Object.entries(values)) {
      if (stable(n.data[k])!==stable(v)) fields['data.'+k]={b:fingerprint(n.data[k]),v}
    }
    if (Object.keys(fields).length) upsert.push({id:job.nodeId,fields})
  }
  return upsert.length ? {v:1,nodes:{upsert}} : null
}
export function assertOwned(doc,j) {
  const n=find(doc,j.nodeId), expected=makeNode(j)
  const keys=j.kind==='image'?['prompt','model','aspectRatio','quality','size']:['prompt','model','duration','aspectRatio','genTab','resolution','generateAudio']
  if (n.type!==j.kind || (j.source==='upload'&&n.data?.imageSource!=='upload') ||
      (n.data?.episodeId||'')!==(j.episodeId||'') || keys.some(k=>n.data[k]!==expected.data[k]) || !linked(doc,j) ||
      (n.data.queueTaskId && ![j.requestId,j.task,j.upscaleTask].includes(n.data.queueTaskId)) ||
      (n.data[field(j.kind)] && ![j.outputHash,j.phase!=='done' && j.sourceHash].includes(digest(mediaUrl(n.data[field(j.kind)]))))) {
    throw Error('节点或连线已被编辑，保留画布现状，不覆盖、不重提。')
  }
  if (digest(references(doc,j.refs))!==j.refHash) throw Error('上游参考素材已改变，已暂停。')
  return n
}
export function submission(r,j,urls,sizes) {
  const s=j.spec, meta={nodeId:j.nodeId,projectId:r.project,label:j.label.slice(0,40),
    canvasScopeVersion,...(j.episodeId?{episodeId:j.episodeId}:{})}
  if (j.kind==='image') return {prompt:s.prompt,model:imageModels[s.model],aspectRatio:s.ratio,size:s.size,quality:s.quality,n:1,
    ...(urls.length?{image:urls,referenceImageSizes:sizes}:{}),_meta:{...meta,gptRequestId:j.requestId}}
  return {prompt:s.prompt,model:videoModels[s.model].id,ratio:s.ratio,duration:s.seconds,generateAudio:s.audio,
    resolution:s.model===upscaleModel?'1080p':'720p',...(j.mode==='allref'?
      {referenceImages:urls,referenceImageLabels:j.referenceLabels}:
      {firstFrameImage:urls[0],...(j.mode==='keyframes'?{lastFrameImage:urls[1]}:{})}),_meta:meta}
}
