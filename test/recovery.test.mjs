import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Store} from '../lib/store.mjs'
import {Workflow} from '../lib/workflow.mjs'
import {Fake,withQuote} from './fake.mjs'
import {Bridge,ORIGIN} from '../lib/bridge.mjs'

const it=key=>({key,prompt:'离线画面'+key})
const batch=n=>({items:Array.from({length:n},(_,i)=>it('scene'+i))})
async function fixture(t,budget=100) {
  const dir=mkdtempSync(join(tmpdir(),'qj-recovery-'))
  const store=new Store(dir),b=new Fake(),run='test',counts={}
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const request=b.request.bind(b)
  b.request=async(method,path,body)=>{
    const tag=method+' '+path.split('?')[0].split('/').at(-1).replace(/^c[a-f0-9]{24}$/,'project')
    counts[tag]=(counts[tag]??0)+1
    return request(method,path,body)
  }
  const call=(name,args={})=>new Workflow(store,b).call(name,{run,...args})
  const images=args=>withQuote(call,'generate_images',args)
  await call('canvas',{title:'离线',workflowMode:'explore',budget})
  const reset=()=>Object.keys(counts).forEach(k=>delete counts[k])
  return {store,b,call,images,counts,run,reset}
}

test('真实直连适配器配合离线接口，按原编号完成预检、提交、只读查进度与回填',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'qj-direct-'))
  const store=new Store(dir),fake=new Fake(),calls=[]
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const run='direct'
  const call=(name,args={})=>new Workflow(store,new Bridge({
    session:()=>'local.test',
    aside:()=>assert.fail('不应启用备用通道'),
    fetchImpl:async(address,options)=>{
      assert.equal(new URL(address).origin,ORIGIN)
      assert.equal(options.headers.cookie,'qijing_session=local.test')
      const path=address.slice(ORIGIN.length)
      calls.push(options.method+' '+path)
      if (path==='/api/auth/me') return Response.json({user:{id:fake.owner}})
      const data=await fake.request(options.method,path,options.body?JSON.parse(options.body):undefined)
      return Response.json(data)
    }
  })).call(name,{run,...args})
  const project=await call('canvas',{title:'直连测试',workflowMode:'explore',budget:100})
  assert.equal(project.transport,'direct')
  assert.equal(calls.filter(x=>x.endsWith('/auth/me')).length,1)
  const items=batch(2)
  const quote=await call('generate_images',{...items,preview:true})
  assert.equal(fake.posts.length,0)
  await call('generate_images',{...items,quoteId:quote.quoteId,authorization:'离线授权'})
  for (const task of fake.queue) fake.finish(task)
  calls.length=0
  const progress=await call('canvas_status',{progressOnly:true})
  assert.equal(progress.transport,'direct')
  assert.ok(progress.results[0].jobs.every(j=>j.needsWriteBack))
  assert.equal(calls.length,3)
  assert.ok(calls.every(x=>x.startsWith('GET ')))
  const complete=await call('canvas_status')
  assert.ok(complete.jobs.every(j=>j.phase==='done'))
  assert.equal(complete.credits.reserved,0)
  assert.equal(fake.posts.length,2)
})

test('同批八图集中对账和回填，逐项确认节点，常规状态只查一次账单',async t=>{
  const {call,b,counts,reset}=await fixture(t)
  const items=batch(8)
  const {quoteId}=await call('generate_images',{...items,preview:true})
  reset()
  const out=await call('generate_images',{...items,quoteId,authorization:'离线测试同意'})
  assert.equal(b.posts.length,8)
  assert.ok(out.jobs.every(j=>j.phase==='pending'))
  assert.deepEqual(counts,{'GET project':1,'GET snapshot':11,'GET usage':2,'POST image-estimate':1,
    'PUT snapshot':2,'POST generate-image':8,'GET gen-queue':1})
  reset()
  await call('canvas_status',{progressOnly:true})
  assert.deepEqual(counts,{'GET gen-queue':1,'GET usage':1})
  reset()
  await call('canvas_status')
  assert.equal(counts['GET usage'],1)
  assert.equal(counts['PUT snapshot'],undefined)
  reset()
  for(const job of b.queue) b.finish(job)
  await call('canvas_status')
  assert.equal(counts['PUT snapshot'],1)
  assert.equal(counts['GET gen-queue'],1)
})

test('第一张交付回执后用户修改下一张，中断且不重发已提交项',async t=>{
  const {b,images,store,run}=await fixture(t)
  const request=b.request.bind(b)
  b.request=async(m,p,data)=>{
    const reply=await request(m,p,data)
    if (p==='/api/generate-image')
      b.projects.get(data._meta.projectId).doc.snapshot.nodes[1].data.prompt='用户在编辑'
    return reply
  }
  await assert.rejects(images(batch(3)),/编辑/)
  assert.equal(b.posts.length,1)
  assert.deepEqual(store.get(run).jobs.map(j=>j.phase),['pending','planned','planned'])
})

test('跨项目只查未结任务，准确区分云端完成和画布回填，读取本机历史不联网',async t=>{
  const {b,images,call,store,counts,run,reset}=await fixture(t)
  await images(batch(2))
  const doc=b.projects.get(store.get(run).project).doc
  b.queue.forEach(task=>b.finish(task))
  for(let i=0;i<12;i++) store.save({id:'empty'+i,jobs:[]})
  const original=structuredClone(doc)
  reset()
  const result=await call('canvas_status',{progressOnly:true,run:undefined})
  assert.equal(result.results.length,1)
  assert.equal(result.results[0].credits.reserved,0)
  assert.equal(result.results[0].credits.spent,1.2)
  assert.equal(result.canvasWritten,false)
  assert.ok(result.results[0].jobs.every(j=>j.phase==='done'&&j.needsWriteBack))
  assert.deepEqual(doc,original)
  assert.equal((await call('canvas_status',{progressOnly:true,run:undefined})).results.length,0)
  assert.deepEqual(counts,{'GET gen-queue':1,'GET usage':1})
  const before=store.get(run)
  const local=(await call('canvas_status',{run:undefined,query:'test'})).recent[0]
  assert.equal(local.jobs[0].phase,'done')
  assert.equal(local.source,'local')
  assert.deepEqual(store.get(run),before)
  assert.deepEqual(counts,{'GET gen-queue':1,'GET usage':1})
  await assert.rejects(call('canvas_status',{progressOnly:true,verify:true}),/仅查/)
  const final=await call('canvas_status')
  assert.ok(final.jobs.every(j=>j.phase==='done'))
  assert.equal(counts['PUT snapshot'],1)
  assert.equal(b.posts.length,2)
})

for (const status of ['failed','cancelled','canceled']) test(status+' 终态对账后释放预留，实际消耗仍然记账',async t=>{
  const {call,b,images,store,run}=await fixture(t,1)
  await images(batch(1))
  b.queue[0].status=status
  const project=b.projects.get(store.get(run).project)
  const after=await call('canvas_status')
  assert.equal(after.jobs[0].phase,'failed')
  assert.equal(after.credits.reserved,0)
  assert.equal(after.credits.available,1)
  const quote=()=>images({items:[it('next')],preview:true})
  assert.equal((await quote()).withinBudget,true)
  project.cost=.6
  assert.equal((await quote()).withinBudget,false)
  assert.equal(b.posts.length,1)
})

test('明确照常扣费的取消保留预计消耗下限，账单延迟也不会当作免费',async t=>{
  const {call,b,images}=await fixture(t,1)
  await images(batch(1))
  Object.assign(b.queue[0],{status:'cancelled',chargedCancellation:true})
  const after=await call('canvas_status')
  assert.equal(after.credits.available,.4)
  assert.equal((await images({items:[it('next')],preview:true})).withinBudget,false)
})

test('账单失败保留额度，未知图片结果不当作失败',async t=>{
  const {call,b,store,run,images}=await fixture(t)
  await images(batch(2))
  b.queue[0].status='failed'
  b.queue.splice(1,1)
  const request=b.request.bind(b)
  b.request=async(m,p,d)=>{if (p.endsWith('/usage')) throw Error('账单错误');return request(m,p,d)}
  await assert.rejects(call('canvas_status',{progressOnly:true}),/账单/)
  assert.ok(store.get(run).jobs.every(j=>!j.settlement))
  b.request=request
  const out=await call('canvas_status',{progressOnly:true})
  assert.equal(out.results[0].credits.reserved,.66)
  assert.equal(out.results[0].jobs[1].phase,'unknown')
  assert.equal(b.posts.length,2)
})

test('旧项目可以取回，不能通过报价、断点续传或缺失计划新增付费',async t=>{
  const {call,b,store,run,images}=await fixture(t)
  await images(batch(1))
  const r=store.get(run)
  delete r.workflowMode
  store.save(r)
  b.finish(b.queue[0])
  const prior=await call('canvas_status')
  assert.equal(prior.workflowMode,'legacy')
  assert.equal(prior.jobs[0].phase,'done')
  for(const preview of [true,false]) {
    await assert.rejects(call('generate_images',{items:[it('new')],preview}),/旧版/)
    await assert.rejects(call('generate_video',{key:'new',prompt:'测试',firstFrame:prior.jobs[0].nodeId,preview}),/旧版/)
  }
  r.workflowMode='production'
  store.save(r)
  await assert.rejects(images(batch(1)),/计划不完整/)
  assert.equal(b.posts.length,1)
})

test('分集画布必须锁定目标集，图片、视频和回执保持一致，不能跨集引用或提交',async t=>{
  const {call,b,store,run}=await fixture(t)
  const r=store.get(run),project=b.projects.get(r.project)
  project.doc={snapshot:{nodes:[
    {id:'wrong',type:'image',data:{episodeId:'ep-2',status:'completed',imageUrl:'https://media.kjjhz.cn/ref.png'}},
    {id:'shared',type:'image',data:{status:'completed',imageUrl:'https://media.kjjhz.cn/shared.png'}}],
    edges:[],episodes:[{id:'ep-1',scoped:true},{id:'ep-2',scoped:true}],activeEpisodeId:'ep-2'},docVersion:1,hash:'snapshot'}
  const args={run:'added',workflowMode:'explore',appendTo:r.url,budget:100}
  await assert.rejects(call('canvas',args),/目标分集/)
  await assert.rejects(call('canvas',{...args,episodeId:'ep-missing'}),/目标分集/)
  assert.equal(store.get(args.run),undefined)
  const current=await call('canvas',{...args,episodeId:'ep-1'})
  assert.deepEqual(current.canvas.images.map(x=>x.nodeId),['shared'])
  assert.equal(current.episodeId,'ep-1')
  const request=(name,body)=>withQuote(call,name,{run:args.run,...body})
  await assert.rejects(request('generate_images',{items:[{...it('room'),references:['wrong']}]}),/其他分集/)
  assert.equal(b.posts.length,0)
  const image=await request('generate_images',{items:[{...it('room'),references:['shared']}]})
  assert.equal(project.doc.snapshot.nodes[2].data.episodeId,'ep-1')
  b.finish(b.queue[0]);await call('canvas_status',{run:args.run})
  await request('generate_video',{key:'clip',prompt:'镜头推进',firstFrame:image.jobs[0].nodeId})
  for (const body of b.posts) {
    assert.equal(body._meta.canvasScopeVersion,1)
    assert.equal(body._meta.episodeId,'ep-1')
  }
  b.finish(b.queue[1]);b.queue[1].episodeId='ep-2'
  const unknown=await call('canvas_status',{run:args.run,progressOnly:true})
  assert.equal(unknown.results[0].jobs[1].phase,'unknown')
  b.queue[1].episodeId='ep-1'
  project.doc.snapshot.nodes.at(-1).data.episodeId='ep-2'
  await assert.rejects(call('canvas_status',{run:args.run}),/被编辑/)
  assert.equal(b.posts.length,2)
})

test('普通旧画布保留未分集语义，改成分集后原计划不会静默追加',async t=>{
  const {call,b,images,store,run}=await fixture(t)
  await images(batch(1));b.finish(b.queue[0]);await call('canvas_status')
  const doc=b.projects.get(store.get(run).project).doc.snapshot
  doc.episodes=[{id:'ep-1'},{id:'ep-2'}]
  await images({items:[it('next')]})
  assert.equal(b.posts.at(-1)._meta.episodeId,undefined)
  doc.episodes[1].scoped=true
  await assert.rejects(images({items:[it('stop')]}),/分集/)
  assert.equal(b.posts.length,2)
})

test('未转存或轮询中的视频仅对账，不访问推进任务的接口，转存成功后等待显式回填',async t=>{
  const {call,b,images,counts,reset}=await fixture(t)
  const row=await images(batch(1));b.finish(b.queue[0]);await call('canvas_status')
  await withQuote(call,'generate_video',{key:'vid',firstFrame:row.jobs[0].nodeId,prompt:'推镜'})
  const video=b.queue[1],check=async()=> (await call('canvas_status',{progressOnly:true})).results[0]
  Object.assign(video,{source:'canvas',status:'polling',providerTaskId:'source_1'})
  reset()
  assert.equal((await check()).jobs[1].phase,'pending')
  b.finish(video);video.assetPersisted=false
  assert.equal((await check()).jobs[1].phase,'pending')
  video.assetPersisted=true
  const res=await check()
  assert.equal(res.jobs[1].phase,'done');assert.equal(res.jobs[1].needsWriteBack,true)
  assert.deepEqual(counts,{'GET gen-queue':3,'GET usage':3})
  assert.equal(res.credits.reserved,0)
  assert.equal((await call('canvas_status')).jobs[1].phase,'done')
  assert.equal(b.posts.length,2)
})

test('旧账号排在最前时也只查询当前账号，分页轮转且不可访问项目不挤占后续项目',async t=>{
  const {call,store,images,run,b,counts,reset}=await fixture(t)
  await images(batch(1))
  const base=store.get(run)
  store.save({...base,id:'hidden',owner:'different',project:'hidden'})
  store.save({...base,id:'missing',project:'missing'})
  for (let i=0;i<12;i++) store.save({...base,id:'page'+i})
  const request=b.request.bind(b)
  b.request=async(m,p,d)=>{
    assert.ok(!p.includes('hidden'))
    if (p.includes('missing')) throw Object.assign(Error('不可访问'),{status:404})
    return request(m,p,d)
  }
  reset()
  const page=()=>call('canvas_status',{run:undefined,progressOnly:true})
  const a=await page()
  assert.equal(a.results.length,10);assert.equal(a.more,true)
  assert.ok(a.results.some(x=>x.run==='missing'&&x.skipped))
  assert.equal(store.get('missing').lastChecked,base.lastChecked)
  assert.equal(store.get('hidden').lastChecked,base.lastChecked)
  const next=await page()
  assert.equal(new Set([...a.results,...next.results].map(x=>x.run)).size,14)
  assert.equal(counts['PUT snapshot'],undefined)
  await assert.rejects(call('canvas_status',{run:'hidden',progressOnly:true}),/账号/)
})

test('普通回填后账单异常不释放失败额度，账单恢复后对账且不重发',async t=>{
  const {call,b,images,store,run}=await fixture(t)
  await images(batch(1))
  b.queue[0].status='failed'
  const request=b.request.bind(b)
  b.request=async(m,p,d)=>{if (p.endsWith('/usage')) throw Error('账单缺失');return request(m,p,d)}
  await assert.rejects(call('canvas_status'),/账单缺失/)
  const j=store.get(run).jobs[0]
  assert.equal(j.phase,'failed')
  assert.equal(j.settlement,undefined)
  assert.deepEqual(store.pending(),[run])
  b.request=request
  const check=(await call('canvas_status',{progressOnly:true})).results[0]
  assert.equal(check.credits.reserved,0);assert.deepEqual(store.pending(),[])
  assert.equal(b.posts.length,1)
})

test('同一账号跨画布限制在途数，先核价提示，超限时没有新节点，单独核对可释放名额',async t=>{
  const {call,b,images,store,run}=await fixture(t)
  await images(batch(8))
  const second='second'
  await call('canvas',{run:second,title:'第二个项目',budget:100,workflowMode:'explore'})
  const args={run:second,items:[it('one')]}
  const preview=()=>call('generate_images',{...args,preview:true})
  const first=await preview()
  assert.deepEqual(first.capacity,{active:8,limit:8,withinLimit:false})
  await assert.rejects(images(args),/在途/)
  assert.equal(b.posts.length,8)
  assert.equal(store.get(second).jobs.length,0)
  assert.equal(store.inFlight('someone-else'),0)
  b.finish(b.queue[0])
  await call('canvas_status',{run,progressOnly:true})
  assert.deepEqual((await preview()).capacity,{active:7,limit:8,withinLimit:true})
  await images(args)
  assert.equal(b.posts.length,9)
  assert.equal(store.inFlight(b.owner),8)
  assert.equal(b.projects.get(store.get(run).project).doc.snapshot.nodes[0].data.status,'generating')
})

test('已有任务按登录账号的禁用清单排序，指定不可用模型不暂存节点、不代选',async t=>{
  const {call,b,images,store,run}=await fixture(t)
  b.isBlocked=id=>['happywan','gpt-image-2.5-flare'].includes(id)
  const q=await call('rank_models',{kind:'video'})
  assert.equal(q.recommended,null);assert.match(q.reason,/不可用/)
  const image=await call('rank_models',{kind:'image',...batch(1)})
  assert.equal(image.recommended,'GPT-Image-2.5 Sunburst')
  await assert.rejects(images(batch(1)),/不可用指定模型/)
  assert.equal(store.get(run).jobs.length,0);assert.equal(b.posts.length,0)
})
