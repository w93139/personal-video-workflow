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
    assert.equal(client.getServerVersion().version,'2.1.0')
    const {tools}=await client.listTools()
    assert.deepEqual(tools.map(t=>t.name),['rank_models','canvas','generate_images','generate_video','review_media','record_review','canvas_status'])
    assert.equal(tools[0].annotations.readOnlyHint,true)
    const call=(name,args)=>client.callTool({name,arguments:args})
    const rank=await call('rank_models',{kind:'video',budget:100,seconds:10,otherReserve:3.4106})
    const result=JSON.parse(rank.content[0].text)
    assert.equal(result.recommended,'Seedance 2.0 fast')
    assert.deepEqual(result.candidates.map(c=>c.totalWithReserves),[83.4106,102.4106])
    assert.equal(result.candidates[1].remaining,-2.4106)
    const quality=await call('rank_models',{kind:'video',priority:'quality',cases:[{slug:'case1',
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
  const client=new Client({name:'review-stdio',version:'2.1.0'})
  try {
    const moduleUrl=path=>JSON.stringify(new URL(path,import.meta.url).href)
    const code=[
      'import {Bridge} from '+moduleUrl('../lib/bridge.mjs'),
      'import {Fake} from '+moduleUrl('./fake.mjs'),
      'const b=new Fake()',
      'Bridge.prototype.login=b.login.bind(b)',
      'Bridge.prototype.probe=async()=>({width:1600,height:900,frames:[{data:"anBn"}]})',
      'Bridge.prototype.request=async(m,p,v)=>{const res=await b.request(m,p,v);if(p==="/api/generate-image")b.finish(b.queue.at(-1));return res}',
      'await import('+moduleUrl('../server.mjs')+')'
    ].join(';')
    await client.connect(new StdioClientTransport({command:process.execPath,args:['--input-type=module','-e',code],env:{HOME:dir}}))
    const call=async(name,args)=>{
      const out=await client.callTool({name,arguments:{run:'demo',...args}})
      assert.ok(!out.isError,out.content[0].text)
      return {...JSON.parse(out.content[0].text),media:out.content.slice(1)}
    }
    await call('canvas',{title:'local'})
    const item={key:'room',assetType:'scene',prompt:'空教室'}
    const made=await call('generate_images',{items:[item]})
    assert.equal(made.assets[0].usable,false)
    const review=await call('review_media',{key:item.key})
    assert.equal(review.media[0].type,'image');assert.equal(review.original.ratio,'16:9')
    const result=await call('record_review',{key:item.key,reviewId:review.reviewId,decision:'revise',notes:'模拟退回'})
    assert.equal(result.generated,false)
    const items=[{...result.previousInput,key:'room2',revisionOf:item.key,prompt:'空教室，右侧是窗'}]
    const {revisionQuote}=await call('generate_images',{items,preview:true})
    const after=await call('generate_images',{items,revisionQuote})
    assert.equal(after.jobs.length,2);assert.equal(after.jobs[0].review.decision,'revise');assert.equal(after.jobs[1].phase,'done')
  } finally {await client.close();rmSync(dir,{recursive:true,force:true})}
})
