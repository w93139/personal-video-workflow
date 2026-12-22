import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

test('GoodCase 只允许固定公开接口，避免把异常、未复测或私有字段当作可用结果',async()=>{
  const c=new Client({name:'offline',version:'1'})
  const fake=async (url,opts)=>{
    if(url.origin!=='https://goodcase.ai'||opts.redirect!=='error'||opts.credentials!=='omit'||opts.method||opts.body) throw Error()
    const item={slug:'abc',title:'电影',creator:'署名',stabilityScore:0,extra:'private',
      sourcePublishedAt:'2026-11-03T07:54:11+00:00',recommendedModels:['Seedance 2.0']}
    if(url.pathname==='/api/public/cases' && url.searchParams.get('q')==='电影 & 水' && url.searchParams.get('take')==='5') return Response.json({items:[item]})
    if(url.pathname==='/api/public/cases/abc') return Response.json({item:{...item,promptFull:'内容'}})
    if(url.pathname.endsWith('/undated')) return Response.json({item:{...item,slug:'undated',sourcePublishedAt:'invalid',sourceMetricsCapturedAt:'2026-11-20'}})
    if(url.pathname==='/api/public/cases/abc/retests') return Response.json({slug:'abc',count:0,records:[]})
    if(url.pathname.endsWith('/busy')) return new Response('',{status:429})
    return Response.json(item)
  }
  try {
    const code='globalThis.fetch='+fake.toString()+';await import('+JSON.stringify(new URL('../goodcase.mjs',import.meta.url).href)+')'
    await c.connect(new StdioClientTransport({command:process.execPath,args:['--input-type=module','-e',code]}))
    const {tools}=await c.listTools()
    assert.deepEqual(tools.map(t=>t.name),['search_cases','get_case','get_retests'])
    assert.ok(tools.every(t=>t.annotations.readOnlyHint))
    const call=(name,args)=>c.callTool({name,arguments:args})
    const read=async(name,args)=>JSON.parse((await call(name,args)).content[0].text)
    const row=(await read('search_cases',{q:'电影 & 水'})).items[0]
    assert.equal(row.stabilityScore,'待复测')
    assert.equal(row.extra,undefined)
    assert.equal(row.sourcePublishedAt,'2026-11-03T07:54:11+00:00')
    assert.deepEqual(row.recommendedModels,['Seedance 2.0'])
    assert.equal((await read('get_case',{slug:'abc'})).sourcePublishedAt,row.sourcePublishedAt)
    assert.equal((await read('get_case',{slug:'undated'})).sourcePublishedAt,null)
    assert.equal((await read('get_case',{slug:'abc'})).promptFull,'内容')
    assert.equal((await read('get_retests',{slug:'abc'})).count,0)
    for(const slug of ['../abc','a?token=xxx','wrong','busy']) assert.ok((await call('get_case',{slug})).isError)
    for(const args of [{q:'https://example.org'},{take:100},{q:'me@example.org'},{url:'private'}]) assert.ok((await call('search_cases',args)).isError)
  } finally {await c.close()}
})
