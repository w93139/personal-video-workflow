import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('使用干净的个人目录启动 MCP，离线排序不建项目，拒绝无效参数',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'qijing-stdio-'))
  const client=new Client({name:'qijing-stdio-test',version:'2.0.0'})
  try {
    await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../server.mjs',import.meta.url))],env:{HOME:dir}}))
    assert.equal(client.getServerVersion().version,'2.4.1')
    const {tools}=await client.listTools()
    assert.deepEqual(tools.map(t=>t.name),['rank_models','canvas','generate_images','generate_video','review_media','record_review','record_decision','badcases','import_reference','download_asset','finish_production','canvas_status'])
    assert.equal(tools[0].annotations.readOnlyHint,true)
    assert.equal(tools.find(x=>x.name==='badcases').annotations.readOnlyHint,true)
    const call=(name,args)=>client.callTool({name,arguments:args})
    const defaultRank=await call('rank_models',{kind:'video'})
    assert.equal(JSON.parse(defaultRank.content[0].text).recommended,'HappyWan')
    assert.ok(tools.find(t=>t.name==='generate_video').inputSchema.properties.model.enum.includes('HappyWan'))
    const rank=await call('rank_models',{kind:'video',generation:'2.0',budget:100,seconds:10,otherReserve:3.4106})
    const result=JSON.parse(rank.content[0].text)
    assert.equal(result.recommended,'Seedance 2.0 fast')
    assert.deepEqual(result.candidates.map(c=>c.totalWithReserves),[83.4106,102.4106])
    assert.equal(result.candidates[1].remaining,-2.4106)
    const quality=await call('rank_models',{kind:'video',generation:'2.0',priority:'quality',cases:[{slug:'case1',
      sourcePublishedAt:'2026-10-01T14:30:00+08:00',recommendedModels:['Seedance 2.0 fast']}]})
    const selection=JSON.parse(quality.content[0].text)
    assert.equal(selection.priority,'quality')
    assert.equal(selection.recommended,'Seedance 2.0 fast')
    assert.deepEqual(selection.candidates[0].recommendedBy,['case1'])
    const recent=await call('canvas_status',{})
    assert.deepEqual(JSON.parse(recent.content[0].text),{recent:[]})
    for (const [name,args] of [['canvas',{run:'x',appendTo:'https://other.example/x'}],
      ['rank_models',{kind:'video',seconds:16}],['rank_models',{kind:'image'}],
      ['rank_models',{kind:'video',lockedModel:'GPT-Image-2.5 Flare'}],
      ['rank_models',{kind:'video',otherReserve:-10}],
      ['rank_models',{kind:'video',cases:[{slug:'case1',sourcePublishedAt:'2026-02-30',recommendedModels:[]}]}],
      ['canvas',{run:'foo',title:'hello',budget:2001}],['generate_video',{run:'x',key:'ok',prompt:'x',firstFrame:'a',seconds:0}],
      ['generate_images',{run:'x',items:[]}],['canvas_status',{run:'../../etc'}]]) {
      const result=await call(name,args);assert.equal(result.isError,true)
    }
  } finally {await client.close();rmSync(dir,{recursive:true,force:true})}
})

test('真实 stdio 接口能返回审核画面、记录意见、报价返工和恢复旧版',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'qijing-review-stdio-'))
  const client=new Client({name:'review-stdio',version:'2.4.1'})
  try {
    const moduleUrl=path=>JSON.stringify(new URL(path,import.meta.url).href)
    const code=[
      'import {Bridge} from '+moduleUrl('../lib/bridge.mjs'),
      'import {Fake} from '+moduleUrl('./fake.mjs'),
      'const b=new Fake()',
      'Bridge.prototype.login=b.login.bind(b)',
      'Bridge.prototype.inspect=b.inspect.bind(b)',
      'Bridge.prototype.probe=async(kind,url,preview)=>({...await b.probe(kind),...(preview?.review?{frames:(kind==="video"?[0,1,2,2.5,3,4,4.5,4.99]:[null]).map(time=>({time,data:"anBn"}))}:{})})',
      'Bridge.prototype.request=async(m,p,v)=>{const res=await b.request(m,p,v);if(p==="/api/generate-image"||p==="/api/generate-video")b.finish(b.queue.at(-1));return res}',
      'await import('+moduleUrl('../server.mjs')+')'
    ].join(';')
    await client.connect(new StdioClientTransport({command:process.execPath,args:['--input-type=module','-e',code],env:{HOME:dir}}))
    const call=async(name,args)=>{
      const out=await client.callTool({name,arguments:{run:'demo',...args}})
      assert.ok(!out.isError,out.content[0].text)
      return {...JSON.parse(out.content[0].text),media:out.content.slice(1)}
    }
    await call('canvas',{title:'local',workflowMode:'explore',budget:100})
    const item={key:'room',assetType:'scene',prompt:'空教室'}
    const authorization='离线测试授权'
    const quote=await call('generate_images',{items:[item],preview:true})
    const made=await call('generate_images',{items:[item],quoteId:quote.quoteId,authorization})
    assert.equal(made.assets[0].usable,false)
    const review=await call('review_media',{key:item.key})
    assert.equal(review.media[0].type,'image');assert.equal(review.original.ratio,'16:9')
    const result=await call('record_review',{key:item.key,reviewId:review.reviewId,decision:'revise',notes:'模拟退回'})
    assert.equal(result.generated,false)
    const issues=await call('badcases',{})
    assert.equal(issues.total,1)
    assert.equal(issues.cases[0].state,'open')
    assert.equal(issues.cases[0].category,'other')
    const items=[{...result.previousInput,key:'room2',revisionOf:item.key,prompt:'空教室，右侧是窗'}]
    const {revisionQuote,quoteId}=await call('generate_images',{items,preview:true})
    const after=await call('generate_images',{items,revisionQuote,quoteId,authorization})
    assert.equal(after.jobs.length,2);assert.equal(after.jobs[0].review.decision,'revise');assert.equal(after.jobs[1].phase,'done')
    const run='production'
    await call('canvas',{run,title:'空镜',budget:100,workflowMode:'production',
      plan:{script:'风吹窗帘',style:'自然光',confirmation:'测试',highCost:false,
        assets:[{id:'loc',type:'scene'}],shots:[{id:'a',needs:['loc'],complexAction:false}]}})
    const make=async(name,data)=>{
      const {quoteId}=await call(name,{run,...data,preview:true})
      const job=(await call(name,{run,...data,quoteId,authorization})).jobs.at(-1)
      const {key}=job
      const {reviewId}=await call('review_media',{run,key})
      await call('record_review',{run,key,reviewId,decision:'pass',notes:'模拟审核'})
      return {key,reviewId,nodeId:job.nodeId}
    }
    const {nodeId,key,reviewId}=await make('generate_images',{items:[{...item,assetId:'loc'}]})
    const decision=await call('record_decision',{run,decision:'approve',versions:[{key,reviewId}],userQuote:'选定教室'})
    assert.equal(decision.assets[0].usable,true)
    const board=await make('generate_images',{items:[{assetType:'storyboard',shotId:'a',key:'shot',prompt:'窗口',references:[nodeId]}]})
    const clip=await make('generate_video',{shotId:'a',key:'film',prompt:'风',firstFrame:board.nodeId})
    const finish=await call('finish_production',{run,clips:[clip.key],continuity:'模拟动作',audio:'模拟声效',exportCheck:'模拟导出'})
    assert.equal(finish.production.delivery.valid,true)
  } finally {await client.close();rmSync(dir,{recursive:true,force:true})}
})
