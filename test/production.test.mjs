import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Store} from '../lib/store.mjs'
import {Workflow} from '../lib/workflow.mjs'
import {digest} from '../lib/canvas.mjs'
import {Fake,withQuote} from './fake.mjs'

const plan={
  script:'一人换装登车',style:'胶片',confirmation:'按此剧本和画风制作',highCost:false,
  assets:[{id:'day',faceId:'actor',type:'character',multiAngle:false},
    {id:'night',faceId:'actor',type:'character',multiAngle:false},{id:'station',type:'scene'}],
  shots:[{id:'A',needs:['day','station'],complexAction:true},{id:'B',needs:['night','station'],complexAction:false}],
  pilotShot:'A'
}
const base={title:'离线短片',workflowMode:'production',plan,budget:500}
const approval='同意在预算内制作'
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'production-')),b=new Fake(),run='film'
  let store=new Store(dir)
  t.after(()=>{store.close();rmSync(dir,{force:true,recursive:true})})
  const raw=(name,args={})=>new Workflow(store,b).call(name,{run,...args})
  const send=(name,args)=>withQuote(raw,name,args)
  const probe=b.probe.bind(b)
  b.probe=async(kind,url,p)=>{
    const info=await probe(kind)
    if(p?.review) info.frames=(kind==='video'?[0,1,2,2.5,3,4,4.5,4.99]:[null]).map(time=>({time,data:'eA=='}))
    return info
  }
  const decide=(key,decision='approve')=>raw('record_decision',{decision,userQuote:'用户选用或否决的原话',
    versions:[{key,reviewId:store.get(run).jobs.find(j=>j.key===key).review?.reviewId}]})
  const pass=async key=>{
    const {reviewId}=await raw('review_media',{key})
    return raw('record_review',{key,reviewId,decision:'pass',notes:'已查看'})
  }
  const make=async(name,args,key,choose)=>{
    await send(name,args)
    b.finish(b.queue.at(-1))
    const status=await raw('canvas_status')
    await pass(key)
    if (choose) await decide(key)
    return status.jobs.find(j=>j.key===key).nodeId
  }
  const image=(key,assetType,assetId,references=[],choose=true)=>
    make('generate_images',{items:[{key,prompt:key,assetType,assetId,references}]},key,choose)
  const board=(key,shotId,references)=>make('generate_images',{items:[{key,prompt:key,assetType:'storyboard',shotId,references}]},key,false)
  const video=(key,shotId,firstFrame)=>make('generate_video',{key,prompt:key,shotId,firstFrame},key,false)
  return {raw,b,send,decide,pass,image,board,video,store,run,restart(){store.close();store=new Store(dir)}}
}
test('新任务选择模式与预算，正式计划需确认且不能降级，旧任务可恢复',async t=>{
  const {raw,b,store,run}=fixture(t)
  await assert.rejects(raw('canvas',{title:'未选'}),/workflowMode/)
  await assert.rejects(raw('canvas',{...base,plan:undefined}),/plan/)
  await assert.rejects(raw('canvas',{...base,plan:{...plan,pilotShot:'B'}}),/复杂/)
  await assert.rejects(raw('canvas',{...base,plan:{...plan,shots:[{...plan.shots[0],needs:['不存在']}]}}),/资产/)
  assert.equal(b.projects.size,0)
  const opened=await raw('canvas',base)
  await assert.rejects(raw('canvas',{...base,workflowMode:'explore',plan:undefined}),/其他参数/)
  await assert.rejects(raw('canvas',{run:'other',workflowMode:'explore',appendTo:opened.url,budget:50}),/禁止另开/)
  const r=store.get(run)
  delete r.plan;delete r.workflowMode;r.signature=digest([base.title,undefined,base.budget]);store.save(r)
  assert.equal((await raw('canvas',{title:base.title})).workflowMode,'legacy')
})
test('探索允许自由出图，但无预览、授权缺失、改价或换模型都不能提交',async t=>{
  const {raw,b}=fixture(t)
  await raw('canvas',{workflowMode:'explore',budget:5,title:'试图'})
  const item={key:'test',prompt:'溪水'}
  const args={items:[item],authorization:approval}
  await assert.rejects(raw('generate_images',args),/quoteId/)
  const {quoteId}=await raw('generate_images',{...args,preview:true})
  await assert.rejects(raw('generate_images',{items:[item],quoteId}),/授权/)
  await assert.rejects(raw('generate_images',{...args,items:[{...item,model:'GPT-Image-2.6 Flare'}],quoteId}),/quoteId/)
  b.quote=.7
  await assert.rejects(raw('generate_images',{...args,quoteId}),/quoteId/)
  assert.equal(b.posts.length,0)
  assert.equal((await raw('canvas_status')).canvas.nodes,0)
  const preview=await raw('generate_images',{...args,preview:true})
  await raw('generate_images',{...args,quoteId:preview.quoteId})
  assert.equal(b.posts.length,1)
})
test('角色基准要用户选定，拒绝无类型图、外部节点、未确认的脸与错版定妆',async t=>{
  const {raw,b,image,decide,pass}=fixture(t)
  await raw('canvas',base)
  const img=(i={})=>raw('generate_images',{preview:true,items:[{key:'test',prompt:'新',...i}]})
  await assert.rejects(img(),/正式资产/)
  await assert.rejects(img({assetType:'storyboard',shotId:'A'}),/缺少/)
  await assert.rejects(img({assetType:'storyboard',shotId:'A',references:['outside']}),/本任务/)
  const face=await image('face1','face','actor',[],false)
  const look={assetType:'character',assetId:'day',references:[face]}
  await assert.rejects(img(look),/用户/)
  await assert.rejects(raw('record_decision',{decision:'approve',versions:[{key:'face1'}],userQuote:'确认'}),/审核通过编号/)
  await decide('face1')
  const day=await image('day1','character','day',[face])
  await assert.rejects(img({assetType:'turnaround',assetId:'night',references:[day]}),/首张/)
  await decide('face1','reject')
  await pass('face1')
  await assert.rejects(img(look),/否决/)
  assert.equal(b.posts.length,2)
})
async function assets(s) {
  await s.raw('canvas',base)
  const face=await s.image('f','face','actor')
  const day=await s.image('d','character','day',[face]),night=await s.image('n','character','night',[face])
  const a=await s.image('da','turnaround','day',[day]),b=await s.image('nb','turnaround','night',[night])
  const room=await s.image('r','scene','station')
  return {face,day,night,a,b,room}
}
test('同脸多造型绑定、三视图与逐镜清单，切换造型后仅阻断引用链，重启后保留历史',async t=>{
  const s=fixture(t),{face,day,a,b,room}=await assets(s)
  await assert.rejects(s.board('x','A',[day,room]),/turnaround/)
  await assert.rejects(s.board('x','A',[b,room]),/day/)
  await assert.rejects(s.board('x','A',[a]),/station/)
  const left=await s.board('left','A',[a,room])
  await s.board('right','B',[b,room])
  await s.image('day2','character','day',[face])
  s.restart()
  const status=await s.raw('canvas_status')
  const row=k=>status.jobs.find(j=>j.key===k)
  assert.equal(row('d').userDecision,'superseded')
  assert.equal(row('da').usable,false)
  assert.equal(row('left').usable,false)
  assert.equal(row('right').usable,true)
  assert.equal(row('f').usable,true)
  await assert.rejects(s.video('bad','A',left),/替代/)
  assert.equal(s.b.posts.length,9)
})
test('动态样片先行，逐镜审核、片序、重开连线和手工声画记录共同决定终验',async t=>{
  const s=fixture(t),{a,b,room}=await assets(s)
  const left=await s.board('left','A',[a,room]),right=await s.board('right','B',[b,room])
  await assert.rejects(s.video('V1','A',a),/分镜/)
  await assert.rejects(s.raw('generate_video',{key:'V1',prompt:'试',shotId:'A',referenceImages:[right],preview:true}),/分镜/)
  await assert.rejects(s.video('V2','B',right),/样片/)
  await s.video('V1','A',left)
  await assert.rejects(s.video('V2','B',right),/样片/)
  await s.decide('V1')
  await s.video('V2','B',right)
  const args={clips:['V1','V2'],continuity:'动作连续',audio:'已试听',exportCheck:'已核对导出'}
  await assert.rejects(s.raw('finish_production',{...args,clips:['V2','V1']}),/顺序/)
  await assert.rejects(s.raw('finish_production',{...args,audio:''}))
  s.b.missingEdge=true
  await assert.rejects(s.raw('finish_production',args),/终验/)
  s.b.missingEdge=false
  assert.equal((await s.raw('finish_production',args)).production.delivery.valid,true)
  const after=await s.decide('r','reject')
  assert.equal(after.production.delivery.valid,false)
  assert.equal(after.production.pilotReady,false)
  assert.equal(s.b.posts.length,10)
})

test('被否决的基准不再复用，失效草稿释放预算，回执不明的任务保持预留',async t=>{
  const s=fixture(t)
  await s.raw('canvas',base)
  const f=await s.image('f','face','actor')
  const item={key:'a',assetType:'character',assetId:'day',prompt:'正面',references:[f]}
  s.b.lost='unseen'
  await s.send('generate_images',{items:[item,{...item,key:'b',prompt:'造型二'}]})
  const result=await s.decide('f','reject')
  assert.deepEqual(result.jobs.map(j=>j.phase),['done','unknown','retired'])
  assert.equal(result.credits.reserved,.66)
  assert.equal(result.resumeImages,undefined)
  assert.equal(s.b.posts.length,2)
})
test('换版前防止自依赖，失败的追加不锁住原画布',async t=>{
  const s=fixture(t)
  const opened=await s.raw('canvas',{workflowMode:'explore',title:'原图',budget:100})
  const info=[...s.b.projects.values()][0].info
  info.myRole='viewer'
  const append={...base,title:undefined,run:'later',appendTo:opened.url}
  await assert.rejects(s.raw('canvas',append),/权限/)
  assert.equal(s.store.get('later'),undefined)
  info.myRole='owner'
  await s.raw('canvas',append)
  await assert.rejects(s.image('new','scene','station'),/探索模式/)
  await assert.rejects(s.send('generate_images',{items:[{key:'one',prompt:'草图'}]}),/已进入正式/)
  assert.equal(s.b.posts.length,0)
  const other=fixture(t)
  await other.raw('canvas',base)
  const room=await other.image('room','scene','station')
  await assert.rejects(other.image('new','scene','station',[room]),/旧版/)
  assert.equal(other.b.posts.length,1)
})
test('非复杂单镜免样片，复核连线或媒体失败撤销交付状态，失败旧版不阻止终验',async t=>{
  const s=fixture(t)
  const simple={...plan,shots:[{id:'S',needs:['station'],complexAction:false}],pilotShot:undefined}
  await assert.rejects(s.raw('canvas',{...base,plan:{...simple,highCost:true}}),/高成本/)
  await s.raw('canvas',{...base,plan:simple})
  await s.send('generate_images',{items:[{key:'unused',prompt:'失败版本',assetType:'scene',assetId:'station'}]})
  s.b.finish(s.b.queue[0],false)
  await s.raw('canvas_status')
  const room=await s.image('place','scene','station')
  const board=await s.board('a','S',[room])
  await s.video('v','S',board)
  const finish=()=>s.raw('finish_production',{clips:['v'],audio:'无声',continuity:'一镜',exportCheck:'已核对'})
  assert.equal((await finish()).production.delivery.valid,true)
  assert.equal((await s.raw('canvas_status',{reopen:true})).production.delivery.valid,true)
  s.b.missingEdge=true
  assert.equal((await s.raw('canvas_status',{reopen:true})).production.delivery.valid,false)
  s.b.missingEdge=false
  await finish()
  s.b.seconds=1
  assert.equal((await s.raw('canvas_status',{verify:true})).production.delivery.valid,false)
  s.restart()
  assert.equal((await s.raw('canvas_status')).production.delivery.valid,false)
})
