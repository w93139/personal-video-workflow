import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Store} from '../lib/store.mjs'
import {Workflow} from '../lib/workflow.mjs'
import {Fake,withQuote} from './fake.mjs'

const issue={category:'wardrobe',keep:'蓝色长袍和机位',change:'肩甲保持在画面左侧'}
async function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'qj-cases-')),b=new Fake()
  let store=new Store(dir)
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const call=(name,args={})=>withQuote((n,a)=>new Workflow(store,b).call(n,a),name,{run:'original',...args})
  const create=run=>call('canvas',{run,title:'private-project-title',budget:100,workflowMode:'explore'})
  await create('original')
  b.probe=async(kind,url,preview)=>({width:720,height:1280,...(preview?.review?{frames:[{data:'fake'}]}:{})})
  const finish=async item=>{
    const args={items:[item]}
    const {revisionQuote}=await call('generate_images',{...args,preview:true})
    await call('generate_images',{...args,revisionQuote})
    b.finish(b.queue.at(-1))
    return (await call('canvas_status')).jobs.at(-1)
  }
  const judge=async(key,decision,info)=>{
    const {reviewId}=await call('review_media',{key})
    await call('record_review',{key,decision,reviewId,notes:'本机审核原文',issue:info})
    return reviewId
  }
  const decide=(key,decision,reviewId,info)=>call('record_decision',{decision,userQuote:'仅本机的用户原话',versions:[{key,reviewId,issue:info}]})
  const cases=args=>call('badcases',args)
  const update=fn=>{const r=store.get('original');fn(r);store.save(r)}
  return {call,b,create,finish,judge,decide,cases,update,read:()=>store.get('original'),
    restart(){store.close();store=new Store(dir)}}
}

test('同一审核重复记录只计一次，改写同一审核编号被拒，返工结果区分复看、选定与撤销',async t=>{
  const s=await setup(t)
  await s.finish({key:'coat',assetType:'character',prompt:'私人要求'})
  const reviewId=await s.judge('coat','revise',issue)
  const retry=change=>s.call('record_review',{reviewId,key:'coat',decision:'revise',notes:'本机审核原文',issue:{...issue,change}})
  await retry(issue.change)
  await assert.rejects(retry('新的决定'),/审核编号/)
  s.restart()
  const {cases,total}=await s.cases()
  assert.equal(total,1);assert.equal(cases[0].state,'open')
  assert.equal(cases[0].keep,issue.keep)
  const item={key:'coat2',assetType:'character',revisionOf:'coat',prompt:'保持蓝色和构图，固定肩甲位置'}
  const preview=await s.call('generate_images',{items:[item],preview:true})
  assert.equal(preview.badcases.current[0].change,issue.change)
  assert.equal(preview.badcases.checks[0].count,1)
  assert.equal(s.b.posts.length,1)
  await s.finish(item)
  assert.equal((await s.cases()).cases[0].state,'in_progress')
  const pass=await s.judge('coat2','pass')
  const result=(await s.cases()).cases[0]
  assert.deepEqual(result.changes,['prompt']);assert.equal(result.revision,'coat2')
  assert.equal(result.state,'reviewed')
  assert.deepEqual((await s.cases({scope:'account'})).groups[0].adjustments,{reviewed:{prompt:1}})
  await s.decide('coat2','approve',pass)
  assert.equal((await s.cases()).cases[0].state,'confirmed')
  assert.deepEqual((await s.cases({scope:'account'})).groups[0].adjustments,{confirmed:{prompt:1}})
  await s.decide('coat2','reject',undefined,{category:'style',change:'更简洁'})
  await s.decide('coat2','reject',undefined,{category:'style',change:'更简洁'})
  const now=await s.cases()
  assert.equal(now.total,2);assert.ok(now.cases.every(row=>row.state==='open'))
  assert.equal((await s.cases({source:'preference'})).cases[0].category,'style')
  assert.equal(s.read().jobs[1].decisionHistory.length,1)
  assert.ok(!JSON.stringify(now).includes('用户原话'))
  await s.finish({...item,key:'coat3',revisionOf:'coat2',prompt:'保留蓝色肩甲，简洁轮廓'})
  await s.decide('coat3','approve',await s.judge('coat3','pass'))
  assert.equal((await s.cases({state:'confirmed'})).total,2)
  assert.equal((await s.cases({source:'visual'})).cases[0].revision,'coat3')
  assert.equal(s.b.posts.length,3)
})

test('跨项目只读统计按本机所属账号隔离，不回传私有字段，也不把个人选择当模型缺陷',async t=>{
  const s=await setup(t)
  await s.finish({key:'private-key',assetType:'character',prompt:'私人要求'})
  await s.judge('private-key','revise',issue)
  await s.decide('private-key','reject',undefined,{category:'style'})
  await s.create('next')
  const item={key:'new',assetType:'character',prompt:'一个角色'}
  const preview=run=>s.call('generate_images',{run,items:[item],preview:true})
  const local=await preview('next')
  assert.equal(local.badcases.checks.length,1)
  assert.equal(local.badcases.checks[0].source,'visual')
  assert.deepEqual(local.badcases.current,[])
  const scope='account'
  assert.equal((await s.cases({run:'next'})).total,0)
  const summary=await s.cases({scope,run:'next',limit:1})
  assert.equal(summary.total,2);assert.equal(summary.more,true)
  assert.equal((await s.cases({scope,limit:1,offset:1})).more,false)
  for (const text of ['用户原话','私人要求','本机审核原文','蓝色长袍','private-key','private-project-title','https://','test-user','肩甲保持'])
    assert.ok(!JSON.stringify([local.badcases,summary,await s.cases({scope})]).includes(text))
  await assert.rejects(s.cases({scope,shotId:'shot1'}),/镜号/)
  s.b.owner='another-account'
  await s.create('other')
  assert.equal((await preview('other')).badcases,undefined)
  assert.equal((await s.cases({scope,run:'other'})).total,0)
  s.b.login=()=>assert.fail('纯本机检索不登录')
  s.b.request=()=>assert.fail('纯本机检索不联网')
  const before=s.read()
  assert.equal((await s.cases({scope,source:'visual'})).total,1)
  assert.deepEqual(s.read(),before)
})

test('历史退回缺少分类仍可复盘，同一版改判不当成返工成功，时间和决定有约束',async t=>{
  const s=await setup(t)
  await s.finish({key:'image',prompt:'教室'})
  await assert.rejects(s.judge('image','revise',{...issue,atSeconds:1}),/图片/)
  await assert.rejects(s.judge('image','pass',issue),/退回/)
  await s.judge('image','revise')
  await s.judge('image','pass')
  assert.equal((await s.cases({category:'other',state:'reconsidered'})).total,1)
  await s.decide('image','reject')
  assert.equal((await s.cases({source:'preference',state:'open'})).total,1)
  assert.equal((await s.cases({scope:'account',state:'confirmed'})).total,0)
  assert.equal((await s.cases({kind:'video'})).total,0)
  await assert.rejects(s.cases({run:'unknown'}),/原项目/)
  await assert.rejects(s.cases({limit:51}))
})

test('只纳入明确失败或取消，不判定未知、失联和上游已失效的版本已修复',async t=>{
  const s=await setup(t)
  const first=await s.finish({key:'face',assetType:'character',prompt:'人物'})
  await s.judge('face','pass')
  const item={key:'views',assetType:'turnaround',references:[first.nodeId],prompt:'转身'}
  await s.finish(item);await s.judge('views','revise',issue)
  await s.finish({...item,key:'views2',revisionOf:'views',prompt:'肩甲在左'})
  await s.decide('views2','approve',await s.judge('views2','pass'))
  assert.equal((await s.cases({state:'confirmed'})).total,1)
  await s.judge('face','revise')
  assert.equal((await s.cases({state:'confirmed'})).total,0)
  s.update(r=>{
    for(const phase of ['unknown','pending','failed','saving','retired'])
      r.jobs.push({key:phase,phase,kind:'video',spec:{model:'HappyWan'},refs:[],
        ...(phase==='saving'?{settlement:{phase:'failed'},terminalStatus:'cancelled'}:{})})
  })
  assert.deepEqual((await s.cases({source:'technical'})).cases.map(x=>x.category).sort(),['cancelled','generation_failure'])
  const q=await s.call('generate_images',{items:[{key:'other',prompt:'换场'}],preview:true})
  assert.equal(q.badcases,undefined)
})
