import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Store} from '../lib/store.mjs'
import {Workflow} from '../lib/workflow.mjs'
import {Fake,withQuote} from './fake.mjs'
import {digest} from '../lib/canvas.mjs'

async function fixture(t,budget=500) {
  const dir=mkdtempSync(join(tmpdir(),'qijing-review-')),b=new Fake(),run='unit'
  let store=new Store(dir)
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const call=(name,args={})=>withQuote((n,a)=>new Workflow(store,b).call(n,a),name,{run,...args})
  const probe=b.probe.bind(b)
  b.probe=async(kind,url,preview)=>{
    const info=await probe(kind)
    if(preview?.review) info.frames=(kind==='video'?preview.times??[0,.7,1.4,2.1,2.8,3.5,4.2,4.99]:[null]).map(time=>({time,data:'anBn'}))
    return info
  }
  await call('canvas',{title:'离线测试',budget,workflowMode:'explore'})
  const inspect=(key,times)=>call('review_media',{key,times})
  const judge=async(key,decision='pass',notes='构图稳定，服饰与基准一致')=>{
    const {reviewId}=await inspect(key)
    return call('record_review',{key,decision,notes,reviewId})
  }
  const finish=async()=>{
    for(const task of b.queue) if(task.status==='running') b.finish(task)
    return call('canvas_status')
  }
  const image=async (key,assetType,references=[])=>{
    await call('generate_images',{items:[{key,prompt:key,assetType,references}]})
    return (await finish()).jobs.at(-1).nodeId
  }
  return {b,call,inspect,judge,finish,image,read:()=>store.get(run),restart(){store.close();store=new Store(dir)},doc:()=>[...b.projects.values()][0].doc.snapshot}
}

test('定妆和场景审核后驱动三视图与反打，预览和排序不写入，重启保留审核',async t=>{
  const s=await fixture(t),a=await s.image('青衣','character'),b=await s.image('山门','scene')
  const items=[{key:'三视',assetType:'turnaround',references:[a],prompt:'肩甲在左'},
    {key:'反打',assetType:'scene_view',references:[b],prompt:'从门内向外'}]
  const generate=extra=>s.call('generate_images',{items,...extra})
  await assert.rejects(generate(),/视觉审核/)
  await s.judge('青衣');await s.judge('山门');s.restart()
  const q=await generate({preview:true})
  assert.equal(q.items[0].ratio,'16:9');assert.match(q.items[0].effectivePrompt,/正面.*正侧面.*背面/)
  const r=await s.call('rank_models',{kind:'image',items})
  assert.equal(r.candidates[0].totalWithReserves,q.totalWithReserves);assert.equal(s.b.posts.length,2)
  await generate();const result=await s.finish()
  assert.equal(s.b.posts[2].prompt,q.items[0].effectivePrompt);assert.equal(s.b.posts[3].image[0],s.b.queue[1].resultUrl)
  assert.deepEqual(result.assets.map(x=>x.usable),[true,true,false,false]);assert.deepEqual(result.visualReview.pending,['三视','反打'])
  assert.equal(s.doc().edges.length,2)
  await assert.rejects(s.image('缺参考','turnaround'),/基准/)
})

test('有序多参和首尾帧准确落到画布和请求体，不能混用、重复或截断',async t=>{
  const s=await fixture(t),a=await s.image('a'),b=await s.image('b'),args={key:'v',prompt:'图片1到图片2'}
  const gen=opts=>s.call('generate_video',{...args,...opts})
  await assert.rejects(gen({lastFrame:a}),/首帧/)
  await assert.rejects(gen({referenceImages:[b,a],firstFrame:a}),/分开/)
  await assert.rejects(gen({referenceImages:[b,b]}),/重复/)
  await assert.rejects(gen({model:'Seedance 2.0',referenceImages:Array.from({length:10},(_,i)=>'a'+i)}),/9 张/)
  await gen({referenceImages:[b,a]});await s.finish()
  assert.deepEqual(s.b.posts[2].referenceImages,s.b.queue.slice(0,2).map(t=>t.resultUrl).reverse())
  assert.deepEqual(s.b.posts[2].referenceImageLabels,['b','a']);assert.ok(!s.b.posts[2].firstFrameImage)
  assert.equal(s.doc().nodes[2].data.genTab,'allref')
  await gen({key:'kf',firstFrame:a,lastFrame:b});await s.finish()
  assert.equal(s.b.posts[3].lastFrameImage,s.b.queue[1].resultUrl);assert.ok(!s.b.posts[3].referenceImages)
  assert.equal(s.doc().nodes[3].data.genTab,'keyframes');assert.deepEqual(s.doc().edges.map(e=>e.source),[b,a,a,b])
  await gen({key:'legacy',model:'Seedance 2.0',firstFrame:a});const job=s.read().jobs.at(-1)
  assert.equal(job.signature,digest(['video',{prompt:args.prompt,ratio:'9:16',seconds:5,model:'Seedance 2.0',audio:true},[a]]))
})

test('审核后返工需改稿、预览并留足后续预算。保留旧版，断线重查不重复计费',async t=>{
  const s=await fixture(t,100),firstFrame=await s.image('role')
  const gen=opts=>s.call('generate_video',{firstFrame,model:'Seedance 2.0',key:'take',prompt:'拔剑',...opts})
  await gen();await assert.rejects(s.inspect('take'),/完成/);await s.finish()
  const args={key:'take2',revisionOf:'take',prompt:'拔剑后定住，右手不换边',otherReserve:10}
  await assert.rejects(gen({...args,preview:true}),/revise/)
  const original=s.doc().nodes[1],saved=structuredClone(original)
  const review=await s.judge('take','revise','第3秒换手');assert.equal(review.generated,false)
  await assert.rejects(gen({...args,prompt:'拔剑'}),/修改/)
  await assert.rejects(gen(args),/preview/)
  const over=await gen({...args,otherReserve:20,preview:true});assert.equal(over.withinBudget,false)
  await assert.rejects(gen({...args,otherReserve:20,revisionQuote:over.revisionQuote}),/预算/)
  const {revisionQuote}=await gen({...args,preview:true});assert.ok(revisionQuote)
  await assert.rejects(gen({...args,otherReserve:0,revisionQuote}),/preview/)
  s.b.lost='video';await gen({...args,revisionQuote});s.restart();await gen({...args,revisionQuote})
  assert.equal(s.b.posts.length,3);assert.deepEqual(original,saved)
  await assert.rejects(gen({...args,key:'take3',preview:true}),/已有返工/)
  await s.finish();await s.judge('take2');const state=await s.call('canvas_status')
  assert.deepEqual(state.visualReview.passed,['take2']);assert.equal(state.jobs[1].review.notes,'第3秒换手')
  assert.equal(state.jobs[2].revisionOf,'take');assert.equal(state.credits.sinceOpen,69.9)
})

test('抽帧覆盖、审核编号及素材变更检查，不将技术成功当成视觉合格',async t=>{
  const s=await fixture(t),firstFrame=await s.image('a')
  await s.call('generate_video',{key:'film',firstFrame,prompt:'抬头'});await s.finish()
  const status=await s.call('canvas_status',{verify:true});assert.ok(status.checks.allVerified);assert.deepEqual(status.visualReview.passed,[])
  const pass=reviewId=>s.call('record_review',{key:'film',reviewId,decision:'pass',notes:'看过动作'})
  await assert.rejects(s.inspect('film',[1,1]),/递增/)
  const a=await s.inspect('film',[1,2]);await assert.rejects(pass(a.reviewId),/首、中、尾/)
  const b=await s.inspect('film');assert.equal(b.checks.media.length,8);await assert.rejects(pass(a.reviewId),/失效/)
  await pass(b.reviewId);assert.deepEqual(await pass(b.reviewId),await pass(b.reviewId))
  s.doc().nodes[1].data.videoUrl='https://qijing.kjjhz.cn/test/replaced.mp4'
  await assert.rejects(pass(b.reviewId),/编辑/);assert.deepEqual((await s.call('canvas_status')).visualReview.passed,[])
})

test('版本回退会阻止下游继续复用失效资产，丢图不签发审核编号',async t=>{
  const s=await fixture(t),a=await s.image('role','character');await s.judge('role')
  const b=await s.image('views','turnaround',[a]);await s.judge('views')
  await s.judge('role','revise','服饰左右颠倒');await assert.rejects(s.image('shot','storyboard',[b]),/视觉审核/)
  const status=await s.call('canvas_status');assert.ok(status.assets.every(a=>!a.usable))
  s.b.probe=async()=>({width:720,height:1280});await assert.rejects(s.inspect('role'),/抽帧/)
  assert.equal(s.b.posts.length,2)
})

test('已暂存的资产和多参任务重启后保持输入、模板及预留，恢复只补一次',async t=>{
  const s=await fixture(t),a=await s.image('定妆','character');await s.judge('定妆')
  s.b.lost='login'
  const items=[{key:'views',assetType:'turnaround',references:[a],prompt:'袖口暗红'}]
  await assert.rejects(s.call('generate_images',{items,otherReserve:80}),/登录/)
  s.restart();s.b.lost=''
  const {resumeImages}=await s.call('canvas_status');assert.equal(resumeImages.otherReserve,80)
  assert.equal(resumeImages.items[0].prompt,'袖口暗红');await s.call('generate_images',resumeImages)
  const b=(await s.finish()).jobs[1].nodeId;await s.judge('views')
  assert.equal(s.b.posts[1].prompt.match(/恰好三个/g).length,1)
  s.b.lost='login'
  await assert.rejects(s.call('generate_video',{key:'film',prompt:'抬头',referenceImages:[b,a],otherReserve:50}),/登录/)
  s.restart();s.b.lost='';const {resumeVideo}=await s.call('canvas_status')
  assert.deepEqual(resumeVideo.referenceImages,[b,a]);assert.equal(resumeVideo.otherReserve,50)
  await s.call('generate_video',resumeVideo);await s.call('generate_video',resumeVideo)
  assert.equal(s.b.posts.length,3);assert.equal(s.b.posts[2].referenceImages.length,2)
})

test('错误基准、在途预留、改稿前后版本和上游引用检查',async t=>{
  const s=await fixture(t,100),scene=await s.image('桥','scene');await s.judge('桥')
  await assert.rejects(s.image('三视','turnaround',[scene]),/定妆/)
  const old=await s.image('道具','prop');await s.judge('道具','revise','护手形状错了')
  const items=[{key:'新道具',revisionOf:'道具',assetType:'prop',prompt:'圆形护手'}]
  await s.call('generate_video',{key:'试拍',prompt:'推镜',firstFrame:scene})
  const q=await s.call('generate_images',{items,preview:true,otherReserve:70});assert.equal(q.withinBudget,false)
  const {revisionQuote}=await s.call('generate_images',{items,preview:true});await s.call('generate_images',{items,revisionQuote})
  const revised=(await s.finish()).jobs.at(-1);assert.notEqual(revised.nodeId,old)
  await assert.rejects(s.image('特写','storyboard',[revised.nodeId]),/视觉审核/)
  await s.judge('新道具');await s.image('特写','storyboard',[revised.nodeId])
  await assert.rejects(s.image('旧特写','storyboard',[old]),/视觉审核/)
  assert.ok(s.doc().nodes.some(n=>n.id===old))
})
