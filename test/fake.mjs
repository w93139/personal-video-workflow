import { digest } from '../lib/canvas.mjs'
import assert from 'node:assert/strict'

// Minimal in-memory Qijing fixture. No browser, network, or account.
export class Fake {
  owner='test-user'
  posts=[]
  projects=new Map()
  queue=[]
  quote=.6
  lost=''
  async login(expected) {
    if (expected && expected!==this.owner) throw Error('账号不一致')
    return {id:this.owner,name:'测试'}
  }
  async probe(kind) {
    return {width:720,height:1280,...(kind==='video'?{seconds:this.seconds??5.088,played:true}:{})}
  }
  async inspect(project,jobs) {
    const edges=jobs.flatMap(j=>j.refs).length
    return {reopened:true,renderedNodes:jobs.length,expectedNodes:jobs.length,renderedEdges:this.missingEdge?0:edges,expectedEdges:edges}
  }
  finish(task,ok=true) {
    task.status=ok?'succeeded':'failed'
    task.assetPersisted=ok
    if (ok) {
      task.resultUrl='https://qijing.kjjhz.cn/test/'+task.nodeId+(task.type==='image'?'.png':'.mp4')
      this.projects.get(task.projectId).cost+=task.type==='image'?this.quote:34.65
    }
  }
  async request(method,path,body) {
    const u=new URL(path,'https://qijing.kjjhz.cn')
    if (method==='POST' && path==='/api/projects') {
      assert.ok(!this.projects.has(body.id))
      const result={...body,ownerId:this.owner,myRole:'owner'}
      this.projects.set(body.id,{info:result,cost:0,doc:{snapshot:null,docVersion:0,reason:'empty_project'}})
      if (this.lost==='project') throw Error('lost project')
      return result
    }
    if (path.startsWith('/api/projects/')) {
      const project=this.projects.get(path.split('/')[3]);assert.ok(project)
      if (path.endsWith('/usage')) return {projectId:project.info.id,totalCredits:project.cost}
      if (!path.endsWith('/snapshot')) return structuredClone(project.info)
      const doc=project.doc
      if (method==='GET') return structuredClone(doc)
      assert.equal(method,'PUT');assert.equal(body.expected.version,doc.docVersion);assert.equal(body.expected.hash,doc.hash??null)
      if (this.conflict) throw Error('画布版本冲突')
      const s=doc.snapshot??={nodes:[],edges:[]}
      for (const edit of body.patch.nodes.upsert) {
        const n=edit.isNew?{id:edit.id,data:{}}:s.nodes.find(n=>n.id===edit.id)
        if (edit.isNew) s.nodes.push(n)
        for (const [k,v] of Object.entries(edit.fields)) {
          if (k.startsWith('data.')) n.data[k.slice(5)]=v.v
          else n[k]=v.v
        }
      }
      for (const e of body.patch.edges?.upsert||[]) s.edges.push(e.v)
      doc.docVersion++;doc.hash=digest(s)
      return {docVersion:doc.docVersion}
    }
    if (path==='/api/credits/image-estimate') return {items:body.items.map(()=>({credits:this.quote}))}
    if (path.startsWith('/api/generate-')) {
      if (this.lost==='login') throw Object.assign(Error('登录失效'),{notSubmitted:true})
      const {nodeId,projectId,gptRequestId,canvasScopeVersion,episodeId}=body._meta
      const type=path.endsWith('image')?'image':'video'
      const staged=this.projects.get(projectId).doc.snapshot.nodes.find(n=>n.id===nodeId)
      assert.equal(canvasScopeVersion,1)
      assert.equal(staged?.type,type)
      assert.equal(staged?.data.episodeId,episodeId)
      const id=gptRequestId||'vid_'+this.queue.length
      this.posts.push(structuredClone(body))
      if (this.lost==='unseen') throw Error('lost response')
      this.queue.push({id,projectId,nodeId,episodeId,userId:this.owner,type,status:'running'})
      if (this.lost===type) throw Error('lost response')
      return {_genTaskId:id}
    }
    if (u.pathname==='/api/gen-queue') {
      const ids=u.searchParams.get('ids')?.split(',')
      return {tasks:structuredClone(this.queue.filter(t=>t.projectId===u.searchParams.get('projectId')&&(!ids||ids.includes(t.id))))}
    }
    throw Error('Unexpected request: '+method+' '+path)
  }
}

// Exercise the public preview and submission path in existing offline scenarios.
export async function withQuote(call,name,args) {
  if (!['generate_images','generate_video'].includes(name)||args.preview) return call(name,args)
  const {quoteId}=await call(name,{...args,preview:true})
  return call(name,{...args,quoteId,authorization:'离线测试授权'})
}
