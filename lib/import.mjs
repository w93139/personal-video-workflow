import {checkScope,digest,field,newPatch,token} from './canvas.mjs'
import {mediaUrl,referencePNG} from './media.mjs'
import {checkBinding} from './production.mjs'
import {readyNode} from './review.mjs'

function nearestRatio(width,height) {
  const choices={'16:9':16/9,'9:16':9/16,'4:3':4/3,'3:4':3/4,'1:1':1}
  const delta=k=>Math.abs(width/height-choices[k])
  return Object.keys(choices).sort((a,b)=>delta(a)-delta(b))[0]
}

// Imported files have their own receipts. They never enter the paid queue.
// Only a successful upload AND the verified canvas node create a usable job.
export async function importReference(ctx,doc,a) {
  const {r,b,store}=ctx
  if (!['explore','production'].includes(r.workflowMode)||(r.workflowMode==='production')!==!!r.plan)
    throw Error('旧版任务或制作计划不完整，不能导入新参考图。')
  const owner=store.productionRun(r.project)
  if (owner&&owner!==r.id) throw Error('画布已进入正式制作，请使用对应正式任务。')
  checkScope(doc,r.episodeId)
  const {key,file,assetType,assetId}=a
  const label=a.label??key
  const binding={key,label,kind:'image',source:'upload',assetType,assetId,refs:[],episodeId:r.episodeId}
  checkBinding(r,binding)
  const existing=r.jobs.find(j=>j.key===key)
  if (existing&&existing.source!=='upload') throw Error('此编号已用于生成任务。')
  const {png,sha256,width,height}=await referencePNG(store.inputs,file)
  const uploadId=digest([r.id,r.project,r.owner,binding,file,sha256])
  let record=r.imports?.find(row=>row.key===key)
  if (record&&record.uploadId!==uploadId) throw Error('文件、用途或目标已变更，不能复用原编号。')
  if (existing) {
    if (existing.signature!==uploadId) throw Error('原参考图已变更。')
    readyNode(doc,existing)
    return {run:r.id,key,nodeId:existing.nodeId,reused:true,uploaded:false}
  }
  if (r.imports?.some(x=>x.key!==key&&x.sha256===sha256))
    throw Error('本项目已登记相同参考图，请按原编号核查。')
  if (record?.state==='unknown') throw Error('参考图上传回执不明，请先核对原项目的素材，不能自动重传。')
  const summary={run:r.id,key,file,width,height,bytes:png.length,uploadId,project:r.url,episodeId:r.episodeId}
  if (a.preview) return {...summary,preview:true,uploaded:false,state:record?.state??'new'}
  if (!a.authorization||a.uploadId!==uploadId)
    throw Error('导入前请先预览，提供对应 uploadId 和用户上传授权原话。')
  const first=!record
  if (!record) {
    record={key,sha256,uploadId,nodeId:'img-'+token(10),state:'unknown',authorization:a.authorization,at:new Date().toISOString()}
    r.imports??=[]
    r.imports.push(record)
    ctx.save()
    let result
    try {
      result=await b.request('POST','/api/upload-file',{png,projectId:r.project})
    } catch(e) {
      if (e.notSubmitted===true) {
        r.imports=r.imports.filter(x=>x!==record)
        ctx.save()
      }
      throw e
    }
    if (result?.storage!=='oss'||result.fileSize!==png.length||typeof result.publicUrl!=='string')
      throw Error('上传回执不完整，请核对原项目，不要重传。')
    const target=new URL(mediaUrl(result.publicUrl))
    if (target.search) throw Error('上传地址不是永久地址，未回填，请核对原项目。')
    record.url=target.href
    record.state='uploaded'
    ctx.save()
    doc=await ctx.doc()
  }
  checkScope(doc,r.episodeId)
  const job={...binding,nodeId:record.nodeId,refHash:digest([]),outputHash:digest(record.url),
    signature:uploadId,phase:'done',estimated:0,reserve:0,completed:record.at,
    position:{x:doc.nodes.reduce((x,n)=>Math.max(x,(n.position?.x??0)+Math.max(540,(n.width??0)+140)),80),y:100},
    spec:{prompt:'',ratio:nearestRatio(width,height),model:'GPT-Image-2.5 Flare',quality:'medium',size:'1K'},
    dimensions:{width,height}}
  if (!doc.nodes.some(n=>n.id===job.nodeId)) {
    if (record.state!=='uploaded') throw Error('原节点未找到，已保留回执，未重复上传或覆盖。')
    record.state='linking'
    ctx.save()
    try {
      doc=await ctx.patch(doc,newPatch(doc,[{...job,uploadedUrl:record.url}]))
    } catch(e) {
      if (e.patchRejected) {
        record.state='uploaded'
        ctx.save()
      }
      throw e
    }
  }
  const node=readyNode(doc,job)
  if (node.data.imageSource!=='upload'||digest(mediaUrl(node.data[field('image')]))!==job.outputHash)
    throw Error('上传节点与回执不符。')
  record.state='done'
  delete record.url
  r.jobs.push(job)
  ctx.save()
  return {...summary,nodeId:job.nodeId,uploaded:first,reviewRequired:true}
}
