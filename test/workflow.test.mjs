import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Fake,withQuote } from './fake.mjs'
import { Store } from '../lib/store.mjs'
import { Workflow } from '../lib/workflow.mjs'
import { Bridge, mediaUrl } from '../lib/bridge.mjs'

const run='test-run', init={run,title:'测试',workflowMode:'explore',budget:100}, one={run,items:[{key:'blue',prompt:'一幅蓝衣琴师'}]}
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'qijing-test-'))
  let store=new Store(dir)
  const fake=new Fake()
  const call=(name,args)=>withQuote((n,a)=>new Workflow(store,fake).call(n,a),name,args)
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  return {fake,call,dir,store,restart(){store.close();store=new Store(dir)},
    open:(params={})=>call('canvas',{...init,...params}),images:(args=one)=>call('generate_images',args),
    status:(verify=false)=>call('canvas_status',{run,verify}),
    async role() { await this.open();await this.images();fake.finish(fake.queue[0]);return (await this.status(true)).jobs[0].nodeId }}
}
test('项目检索覆盖早期记录，按字面匹配，未命中也不启动浏览器',async t=>{
  const s=setup(t)
  s.fake.login=async()=>assert.fail('本机查找不能登录')
  s.fake.request=async()=>assert.fail('本机查找不能联网')
  s.store.save({id:'old-take',title:'雨夜_100%',project:'canvasA',url:'https://qijing.kjjhz.cn/canvas/canvasA',jobs:[]})
  for (let i=0;i<12;i++) s.store.save({id:'recent'+i,title:'雨夜',jobs:[]})
  const find=async query=>(await s.call('canvas_status',{query})).recent.map(r=>r.run)
  assert.equal((await find()).length,10)
  assert.equal((await find('雨夜')).length,13)
  for (const query of ['_100%',' OLd-take ','canvasa','https://qijing.kjjhz.cn/canvas/canvasA'])
    assert.deepEqual(await find(query),['old-take'])
  assert.deepEqual(await find('无结果'),[])
  for (const opts of [{run},{reopen:true},{verify:true},{previews:true},{resumeLogin:true}])
    await assert.rejects(s.call('canvas_status',{query:'雨夜',...opts}),/仅检索本机/)
})
test('默认 HappyWan 标准版，报价按全价预留，预算不足不降级，明确指定优先',async t=>{
  const s=setup(t),rank=args=>s.call('rank_models',{kind:'video',seconds:5,...args})
  for (const priority of ['balanced','quality','economy']) {
    const q=await rank({priority,budget:30,cases:[
      {slug:'sample',sourcePublishedAt:'2026-09-01',recommendedModels:['Seedance 2.0','HappyWan']}]})
    assert.equal(q.recommended,'HappyWan')
    assert.equal(q.release.released,null)
    assert.equal(q.caseReviews[0].status,'releaseUnknown')
    assert.deepEqual(q.candidates.map(c=>[c.model,c.estimated,c.reserve]),[['HappyWan',18,30]])
  }
  assert.equal((await rank({budget:30,otherReserve:0.01})).recommended,null)
  assert.equal((await rank({lockedModel:'HappyWan'})).recommended,'HappyWan')
  assert.equal((await rank({lockedModel:'Seedance 2.0'})).recommended,'Seedance 2.0')
  assert.equal((await rank({generation:'2.5'})).recommended,'Seedance 2.5')
  await assert.rejects(rank({generation:'2.0',lockedModel:'HappyWan'}),/不符/)
  assert.equal(s.fake.projects.size,0)
})
test('默认视频报价、画布和提交一致，恢复旧编号保留原型号',async t=>{
  const s=setup(t),firstFrame=await s.role()
  const args={run,firstFrame,key:'film',prompt:'推镜'}
  const preview=await s.call('generate_video',{...args,preview:true})
  assert.equal(preview.items[0].model,'HappyWan')
  assert.equal(preview.items[0].estimate,18)
  assert.equal(preview.items[0].reserve,30)
  assert.equal(s.fake.posts.length,1)
  await s.call('generate_video',args)
  const body=s.fake.posts[1]
  assert.equal(body.model,'happywan')
  assert.equal(body.resolution,'720p')
  assert.equal(s.fake.projects.get(body._meta.projectId).doc.snapshot.nodes[1].data.model,'HappyWan')
  const old={...args,key:'old',prompt:'拉远'}
  await s.call('generate_video',{...old,model:'Seedance 2.0'})
  s.restart()
  await s.call('generate_video',old)
  await assert.rejects(s.call('generate_video',{...old,model:'HappyWan'}),/参数不同/)
  assert.equal(s.fake.posts.length,3)
})
test('排序遵守锁定和预算边界，默认均衡，质量模式无证据按配置偏好',async t=>{
  const s=setup(t),rank=args=>s.call('rank_models',{kind:'video',generation:'2.0',seconds:10,...args})
  const std='Seedance 2.0',fast=std+' fast'
  assert.equal((await rank({budget:99,priority:'quality'})).recommended,std)
  assert.equal((await rank({})).priority,'balanced')
  assert.equal((await rank({})).recommended,fast)
  assert.equal((await rank({stage:'draft'})).recommended,fast)
  assert.equal((await rank({priority:'economy',lockedModel:std})).recommended,std)
  assert.equal((await rank({budget:98,lockedModel:std})).recommended,null)
  assert.equal((await rank({budget:79})).recommended,null)
  assert.equal(s.fake.projects.size,0)
})
test('只用同案例同版本的最新可比人工复测，不用单边、自动或失败记录',async t=>{
  const s=setup(t),std='Seedance 2.0',fast=std+' fast'
  const row={slug:'a',model:std,status:'completed',automaticOnly:false,finalScore:70,testedAt:'2026-06-01T00:00:00Z'}
  const retests=[row,{...row,model:fast,automaticOnly:true},{...row,model:fast,status:'failed'},
    {...row,model:fast,slug:'b'},{...row,model:'Seedance 2.5'},{...row,finalScore:95,testedAt:'2026-03-01T00:00:00Z'}]
  const rank=()=>s.call('rank_models',{kind:'video',generation:'2.0',retests})
  assert.equal((await rank()).candidates[0].score,null)
  retests.push({...row,model:fast,finalScore:90})
  const result=await rank()
  assert.equal(result.recommended,fast)
  assert.deepEqual(result.matchedCases,['a'])
  assert.deepEqual(result.candidates.map(c=>c.score),[90,70])
  assert.equal(result.unusedRecords,5)
})
test('新版公开前、当天、日期不明和未接入型号不加分，推荐按案例去重',async t=>{
  const s=setup(t),std='Seedance 2.0',fast=std+' fast'
  const item=(slug,sourcePublishedAt,recommendedModels=[std])=>({slug,sourcePublishedAt,recommendedModels})
  const cases=[item('old','2026-06-10'),item('same','2026-08-01T01:00:00+08:00'),item('unknown',null),
    item('prior','2026-01-02'),item('future','2099-08-15'),item('other','2026-09-01',['Seedance 2.5','Seedance'])]
  const rank=(params={})=>s.call('rank_models',{kind:'video',generation:'2.0',cases,...params})
  const initial=await rank()
  assert.deepEqual(initial.caseReviews.map(r=>r.status),['beforeSuccessor','launchDay','undated','dateConflict','dateConflict','noExactMatch'])
  assert.equal(initial.recommended,fast)
  cases.push(item('after','2026-08-01',[std,std]),item('after','2026-08-01'))
  const q=await rank()
  assert.equal(q.recommended,std)
  assert.deepEqual(q.candidates[0].recommendedBy,['after'])
  assert.equal(q.candidates[0].score,null)
  assert.equal((await rank({lockedModel:fast})).recommended,fast)
  assert.equal((await rank({budget:41})).recommended,fast)
  assert.equal(s.fake.projects.size,0)
})
test('老案例的新复测独立生效，均衡允许 3 分价差，质量看高分',async t=>{
  const s=setup(t),std='Seedance 2.0',fast=std+' fast'
  const row={slug:'old',model:std,status:'completed',automaticOnly:false,finalScore:93,testedAt:'2026-10-01T00:00:00Z'}
  const cases=[{slug:'old',sourcePublishedAt:'2026-04-02',recommendedModels:[std]},
    {slug:'new',sourcePublishedAt:'2026-09-02',recommendedModels:[fast]}]
  const rank=(priority,score)=>s.call('rank_models',{kind:'video',generation:'2.0',priority,cases,
    retests:score?[row,{...row,model:fast,finalScore:score}]:[]})
  assert.equal((await rank('quality')).recommended,fast)
  assert.equal((await rank('balanced',90)).recommended,fast)
  assert.equal((await rank('balanced',89.99)).recommended,std)
  assert.equal((await rank('quality',90)).recommended,std)
  assert.equal((await rank('quality',93)).recommended,fast)
})
test('图片按代际和具体档位匹配，质量模式默认 Sunburst，支持明确推荐覆盖',async t=>{
  const s=setup(t);await s.open()
  const rank=sourcePublishedAt=>s.call('rank_models',{...one,kind:'image',priority:'quality',cases:[
    {slug:'flare',sourcePublishedAt,recommendedModels:['GPT Image 2.5 Flare','GPT Image 2.6 Sunburst','GPT Image 2.5']}]})
  assert.equal((await rank('2026-10-10')).recommended,'GPT-Image-2.5 Sunburst')
  const q=await rank('2026-11-10')
  assert.equal(q.recommended,'GPT-Image-2.5 Flare')
  assert.deepEqual(q.caseReviews[0].unmatched,['GPT Image 2.6 Sunburst','GPT Image 2.5'])
  assert.equal(s.fake.posts.length,0)
})
test('逐批图片报价与生成预览一致，排序不写入画布和本地任务',async t=>{
  const s=setup(t),id=await s.role(),before=s.store.get(run)
  const items=['青','红'].map(key=>({key,prompt:key,references:[id]}))
  const request=s.fake.request.bind(s.fake)
  s.fake.request=async(method,path,body)=>{
    if (path==='/api/credits/image-estimate') return {items:body.items.map(i=>{
      assert.equal(i.referenceImageCount,1)
      return {credits:i.model.endsWith('flare')?1:.5}
    })}
    return request(method,path,body)
  }
  const q=await s.call('rank_models',{kind:'image',items,run,stage:'draft'})
  assert.equal(q.recommended,'GPT-Image-2.5 Sunburst')
  assert.equal(q.candidates[0].totalWithReserves,1.7)
  assert.deepEqual(s.store.get(run),before)
  const preview=await s.images({run,items:items.map(i=>({...i,model:q.recommended})),preview:true})
  assert.equal(q.candidates[0].totalWithReserves,preview.totalWithReserves)
  assert.equal(s.fake.posts.length,1)
  assert.equal((await s.status()).canvas.nodes,1)
  await assert.rejects(s.call('rank_models',{kind:'image',...one}),/原编号/)
})
test('图片排序与提交共用防重签名，同词改编号也会被识别',async t=>{
  const s=setup(t);await s.role()
  const items=[{...one.items[0],key:'different'}]
  await assert.rejects(s.call('rank_models',{kind:'image',run,items}),/相同内容/)
  await assert.rejects(s.images({run,items,preview:true}),/相同内容/)
  assert.equal(s.fake.posts.length,1)
})
test('沿用原任务的合计预留，禁止覆盖预算及绕过未知回执',async t=>{
  const s=setup(t),args={run,kind:'video',seconds:10}
  await s.open({budget:99});await s.images()
  const q=await s.call('rank_models',args)
  assert.equal(q.reserved,.66);assert.equal(q.recommended,'HappyWan')
  await assert.rejects(s.call('rank_models',{...args,budget:200}),/原预算/)
  s.fake.lost='unseen';await s.images({run,items:[{key:'second',prompt:'二'}]})
  await assert.rejects(s.call('rank_models',args),/回执/)
})
test('2.6 最高档按准确型号询价、保存和提交，超分锁定含后扣费用',async t=>{
  const s=setup(t),model='GPT-Image-2.6 Sunburst',lockedModel='Seedance 2.5 超分1080p'
  await s.open({budget:2000})
  const item={key:'portrait',prompt:'定妆',quality:'max',size:'2K',ratio:'16:9'}
  const imageRank=await s.call('rank_models',{run,kind:'image',items:[item],lockedModel:model,priority:'quality'})
  assert.equal(imageRank.recommended,model)
  assert.equal(imageRank.release.generation,'GPT-Image-2.6')
  await s.images({run,items:[{...item,model}]})
  assert.equal(s.fake.posts[0].model,'gpt-image-2.6-sunburst')
  assert.equal(s.fake.posts[0].quality,'max')
  const rank=(seconds,budget=2000)=>s.call('rank_models',{kind:'video',priority:'quality',lockedModel,seconds,budget})
  assert.equal((await rank(10,78.99)).recommended,null)
  assert.equal((await rank(10,79)).recommended,lockedModel)
  for (const [seconds,fee] of [[5,6],[6,12],[10,12],[11,47]]) assert.equal((await rank(seconds)).candidates[0].upscaleEstimate,fee)
  const standard=await s.call('rank_models',{kind:'video',lockedModel:'Seedance 2.5',seconds:10,budget:2000})
  assert.equal(standard.candidates[0].estimated,105.7)
})
test('超分只取同一底片的子任务，重启和持久化延迟不重提，不把底片验收成 1080p',async t=>{
  const s=setup(t),firstFrame=await s.role(),model='Seedance 2.5 超分1080p'
  const args={run,firstFrame,model,ratio:'16:9',key:'film',prompt:'镜湖',seconds:10}
  const preview=await s.call('generate_video',{...args,preview:true})
  assert.equal(preview.items[0].estimate,58.9)
  assert.equal(preview.items[0].reserve,79)
  await s.call('generate_video',args)
  assert.equal(s.fake.posts[1].model,'seedance-2-5-upscale-1080p')
  assert.equal(s.fake.posts[1].resolution,'1080p')
  const src=s.fake.queue[1];s.fake.finish(src)
  const node=s.fake.projects.get(src.projectId).doc.snapshot.nodes[1]
  assert.equal((await s.status()).jobs[1].phase,'pending')
  assert.equal(node.data.videoUrl,null)
  const child={...src,id:'sr1',type:'upscale',status:'running',depTaskId:src.id,resultUrl:null,assetPersisted:false}
  s.fake.queue.push({...child,id:'wrong',depTaskId:'other'},child)
  assert.equal((await s.status()).jobs[1].upscaleTask,'sr1')
  s.restart();await s.call('generate_video',args)
  child.status='succeeded';child.resultUrl='https://qijing.kjjhz.cn/test/sr.mp4'
  assert.equal((await s.status()).jobs[1].phase,'pending')
  child.assetPersisted=true;s.fake.seconds=10
  assert.equal((await s.status(true)).checks.allVerified,false)
  const probe=s.fake.probe.bind(s.fake)
  s.fake.probe=async kind=>kind==='image'?probe(kind):{width:1920,height:1080,played:true,seconds:10}
  assert.equal((await s.status(true)).checks.allVerified,true)
  assert.equal(node.data.videoUrl,child.resultUrl)
  s.fake.probe=async kind=>kind==='image'?probe(kind):{width:1924,height:1080,played:true,seconds:10.048}
  const check=(await s.status(true)).checks
  assert.equal(check.allVerified,true)
  assert.match(check.rows[1].notice,/1924/)
  assert.equal(node.data.selectedHistoryTaskId,null)
  assert.equal((await s.status()).jobs[1].upscaleTask,'sr1')
  assert.equal(s.fake.posts.length,2)
})
test('只同步本账号画布中的视频进度，限频并以队列落盘结果为准',async t=>{
  const s=setup(t),firstFrame=await s.role()
  await s.call('generate_video',{run,firstFrame,model:'Seedance 2.5 超分1080p',key:'film',prompt:'飞雪'})
  const task=s.fake.queue[1],request=s.fake.request.bind(s.fake)
  Object.assign(task,{status:'polling',source:'canvas-mode',providerTaskId:'duiba:example'})
  let polls=0
  s.fake.request=async(method,path,body)=>{
    if(path==='/api/generate-video/duiba:example') {
      assert.equal(method,'GET');polls++;return {status:'succeeded'}
    }
    return request(method,path,body)
  }
  await s.status();assert.equal(polls,0)
  task.source='canvas'
  assert.equal((await s.status()).jobs[1].phase,'pending')
  s.restart();await s.status();assert.equal(polls,1)
  assert.equal(s.fake.posts.length,2)
})
test('超分失败保留来源并停止，不重复付费',async t=>{
  const s=setup(t),firstFrame=await s.role()
  const args={run,firstFrame,model:'Seedance 2.5 超分1080p',key:'film',prompt:'飞雪'}
  await s.call('generate_video',args)
  const src=s.fake.queue[1];s.fake.finish(src)
  s.fake.queue.push({...src,id:'bad',type:'upscale',depTaskId:src.id,status:'failed'})
  assert.equal((await s.status()).jobs[1].phase,'failed')
  assert.equal((await s.call('generate_video',args)).reused,true)
  assert.equal(s.fake.posts.length,2)
})
test('一张蓝衣琴师，只生成一次，重启不重复',async t=>{
  const s=setup(t);await s.open();const a=await s.images();s.restart();const b=await s.images()
  assert.equal(b.reused,true);assert.equal(a.jobs[0].task,b.jobs[0].task);assert.equal(s.fake.posts.length,1)
  assert.equal(s.fake.posts[0].prompt,one.items[0].prompt);assert.equal(a.canvas.nodes,1)
  s.fake.finish(s.fake.queue[0]);const result=await s.status(true);assert.ok(result.checks.allVerified)
  assert.equal(result.credits.project,.6);assert.equal((await s.open()).url,result.url)
})
test('新建回应丢失，原编号复用同一个画布',async t=>{
  const s=setup(t);s.fake.lost='project';await assert.rejects(s.open(),/lost/);s.restart();await s.open();assert.equal(s.fake.projects.size,1)
  await assert.rejects(s.open({title:'改动'}),/其他参数/)
})
test('仅明确指定追加，原节点保持原样',async t=>{
  const s=setup(t);await s.role();const old=await s.status();const saved=structuredClone([...s.fake.projects.values()][0].doc.snapshot)
  await s.call('canvas',{run:'new',appendTo:old.url,workflowMode:'explore',budget:100});await s.images({...one,run:'new'})
  assert.equal(s.fake.projects.size,1);const doc=[...s.fake.projects.values()][0].doc.snapshot
  assert.deepEqual(doc.nodes[0],saved.nodes[0]);assert.equal(doc.nodes.length,2)
  await assert.rejects(s.call('canvas',{run:'no',appendTo:'https://example.org/canvas/a'}))
})
test('预估不写节点，超预算不提交',async t=>{
  const s=setup(t);await s.open({budget:.1});const q=await s.images({...one,preview:true});assert.equal(q.withinBudget,false)
  await assert.rejects(s.images(),/预算/);assert.equal(s.fake.posts.length,0);assert.equal((await s.status()).canvas.nodes,0)
})
test('同 key 改词和同词换 key 均拦住',async t=>{
  const s=setup(t);await s.open();await s.images()
  await assert.rejects(s.images({run,items:[{key:'blue',prompt:'别的内容'}]}),/参数不同/)
  await assert.rejects(s.images({run,items:[{...one.items[0],key:'new'}]}),/相同内容/)
  assert.equal(s.fake.posts.length,1)
})
test('图片参考、首帧与保存后实际连线',async t=>{
  const s=setup(t),id=await s.role();const q={run,items:['梅','兰','竹'].map(key=>({key,prompt:key,references:[id]}))}
  await s.images(q);for (const j of s.fake.queue.slice(1)) s.fake.finish(j)
  const a=await s.status(true);assert.equal(a.canvas.edges,3)
  for (const p of s.fake.posts.slice(1)) assert.deepEqual(p.image,[s.fake.queue[0].resultUrl])
  const args={run,key:'v',prompt:'镜头推近',firstFrame:a.jobs[2].nodeId}
  s.fake.lost='video';await s.call('generate_video',args);s.restart();await s.call('generate_video',args)
  assert.equal(s.fake.posts.length,5);assert.equal(s.fake.posts[4].firstFrameImage,s.fake.queue[2].resultUrl)
  s.fake.finish(s.fake.queue[4]);const b=await s.status(true);assert.equal(b.canvas.nodes,5);assert.equal(b.canvas.edges,4);assert.ok(b.checks.allVerified)
  s.fake.seconds=3;assert.equal((await s.status(true)).checks.allVerified,false)
})
test('同批中断后只补从未提交的项',async t=>{
  const s=setup(t);await s.open();s.fake.lost='unseen'
  const batch={run,items:['a','b','c'].map(key=>({key,prompt:key}))}
  const first=await s.images(batch);assert.deepEqual(first.jobs.map(j=>j.phase),['unknown','planned','planned'])
  s.restart();await assert.rejects(s.images(batch),/尚未取得/);assert.equal(s.fake.posts.length,1)
  const meta=s.fake.posts[0]._meta;s.fake.queue.push({...meta,id:meta.gptRequestId,userId:s.fake.owner,type:'image',status:'running'})
  s.fake.lost='';const after=await s.status();assert.deepEqual(after.resumeImages.items.map(i=>i.key),['b','c'])
  await s.images(after.resumeImages);assert.equal(s.fake.posts.length,3)
  assert.equal(new Set(s.fake.posts.map(x=>x._meta.nodeId)).size,3)
})
test('响应丢失仍能按精确请求号找回图片',async t=>{
  const s=setup(t);await s.open();s.fake.lost='image';const a=await s.images();assert.equal(a.jobs[0].phase,'pending');s.restart()
  s.fake.finish(s.fake.queue[0]);assert.ok((await s.status(true)).checks.allVerified);assert.equal(s.fake.posts.length,1)
})
test('账号变化、只读、缺少参考时不提交',async t=>{
  const s=setup(t);await s.open();s.fake.owner='other';await assert.rejects(s.images(),/账号/)
  s.fake.owner='test-user';await assert.rejects(s.images({run,items:[{key:'x',prompt:'y',references:['no']}]}),/节点缺失/)
  const p=[...s.fake.projects.values()][0];p.info.myRole='viewer';await assert.rejects(s.images(),/权限/);assert.equal(s.fake.posts.length,0)
})
test('版本冲突停止，不覆盖手动编辑',async t=>{
  const s=setup(t);await s.open();s.fake.conflict=true;await assert.rejects(s.images(),/冲突/);assert.equal(s.fake.posts.length,0)
  s.fake.conflict=false;await s.images();const n=[...s.fake.projects.values()][0].doc.snapshot.nodes[0];n.data.prompt='手工修改'
  s.fake.finish(s.fake.queue[0]);await assert.rejects(s.status(),/已被编辑/);assert.equal(n.data.prompt,'手工修改');assert.equal(s.fake.posts.length,1)
})
test('终态失败不重试，查询也不生成',async t=>{
  const s=setup(t);await s.open();await s.images();s.fake.finish(s.fake.queue[0],false)
  assert.equal((await s.status()).jobs[0].phase,'failed');await s.images();await s.status();assert.equal(s.fake.posts.length,1)
})
test('同一时间的连续写入有确定顺序，另一个进程无法同时写',async t=>{
  const s=setup(t),b=new Store(s.dir)
  try {await s.store.exclusive(async()=>{
    await assert.rejects(b.exclusive(async()=>1),/另一个/)
    for(let i=0;i<60;i++){s.store.save({id:'r'+i,jobs:[]});assert.equal(b.recent()[0].run,'r'+i)}
  })} finally {b.close()}
})
test('不接收外站、脚本、异常路径和任意请求',async()=>{
  for (const u of ['https://notkjjhz.cn/x','javascript:void(0)','http://localhost','file:///tmp/x','//example.org','https://u@qijing.kjjhz.cn/x']) assert.throws(()=>mediaUrl(u))
  await assert.rejects(new Bridge().request('POST','/api/projects/bad/delete',{}),/只允许/)
})
test('完成后用户替换图片，查询不再显示过时的验收',async t=>{
  const s=setup(t);await s.role();const n=[...s.fake.projects.values()][0].doc.snapshot.nodes[0]
  n.data.imageUrl='https://qijing.kjjhz.cn/new.png'
  const v=await s.status();assert.equal(v.jobs[0].phase,'changed');assert.equal(v.jobs[0].verified,undefined)
  assert.equal(s.fake.posts.length,1)
})
test('视频未持久化前不能交付，重查后只提交一次',async t=>{
  const s=setup(t),id=await s.role(),args={run,key:'vid',firstFrame:id,prompt:'抬头'}
  await s.call('generate_video',args);const task=s.fake.queue[1];s.fake.finish(task);task.assetPersisted=false
  assert.equal((await s.status(true)).checks.allVerified,false)
  s.restart();task.assetPersisted=true;const saved=await s.status(true)
  assert.ok(saved.checks.allVerified);assert.equal(s.fake.posts.length,2)
  assert.equal([...s.fake.projects.values()][0].doc.snapshot.nodes[1].data.videoPersisted,true)
})
test('重新打开时显示的连线不完整，不标记验收通过',async t=>{
  const s=setup(t),id=await s.role()
  await s.images({run,items:[{key:'rain',prompt:'春雨',references:[id]}]});s.fake.finish(s.fake.queue[1])
  s.fake.missingEdge=true;assert.equal((await s.call('canvas_status',{run,reopen:true})).checks.allVerified,false)
  s.fake.missingEdge=false;assert.equal((await s.call('canvas_status',{run,reopen:true})).checks.allVerified,true)
})
test('付款请求之前已确认登录失效，重新登录可恢复尚未发出的请求',async t=>{
  const s=setup(t);await s.open();s.fake.lost='login';await assert.rejects(s.images(),/登录失效/)
  const draft=await s.status();assert.equal(draft.jobs[0].phase,'planned');assert.equal(s.fake.posts.length,0)
  s.fake.lost='';s.restart();await s.images(draft.resumeImages);assert.equal(s.fake.posts.length,1)
})
