import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Bridge, ORIGIN} from '../lib/bridge.mjs'
import {asideScript} from '../lib/aside.mjs'
import vm from 'node:vm'

const mockUser={id:'tester',name:'离线'}
const session=()=>'offline.test.value'
const auth=(user=mockUser,extra={})=>Response.json({user,...extra})
const noFallback=()=>assert.fail('不应切到浏览器')
const authOnly=async()=>auth()
const directLogin=b=>b.login(undefined,false,{directOnly:true})

test('扫码前后只核对直连，只有本机缺少登录或正常到期时才允许打开扫码窗口',async()=>{
  for (const [mode,message,allow] of [
    ['missing',/没有已保存/,true],['expired',/已到期/,true],['network',/无法连接/,false],
    ['replaced',/被替换/,false],['disabled',/停用/,false],['limit',/频繁/,false],
    ['invalid',/无权/,false],['unavailable',/无法连接/,false],['locked',/钥匙串/,false],
    ['unrecognized',/未能确认/,false],['malformed',/未能确认/,false],['damaged',/登录信息不可用/,false]
  ]) {
    let called=0,side=0
    const bridge=new Bridge({session:({strict})=>{
      assert.equal(strict,true)
      if (mode==='locked') throw Error('钥匙串不可用')
      if (mode==='damaged') return 'bad data'
      return mode==='missing'?undefined:session()
    },aside:()=>{side++; return {data:mockUser}},fetchImpl:async(url,options)=>{
      called++
      assert.equal(url,ORIGIN+'/api/auth/me')
      assert.equal(options.method,'GET')
      if (mode==='network') throw Error('private-data')
      if (mode==='invalid') return auth({id:' '})
      if (mode==='malformed') return new Response('private-data',{status:401})
      const error=({disabled:'ACCOUNT_DISABLED',replaced:'SESSION_REPLACED',expired:'未登录，请先登录'})[mode]??'private-data'
      return Response.json({error},{status:mode==='limit'?429:mode==='unavailable'?503:401})
    }})
    await assert.rejects(directLogin(bridge),error=>
      message.test(error.message)&&Boolean(error.canSignIn)===allow&&!error.message.includes('private-data'))
    assert.equal(called,['missing','locked','damaged'].includes(mode)?0:1)
    assert.equal(side,0)
    assert.equal(bridge.transport,undefined)
    await assert.rejects(bridge.request('GET','/api/projects/demo'),/先核对/)
  }
  const ready=new Bridge({session,aside:noFallback,fetchImpl:authOnly})
  await directLogin(ready)
  assert.equal(ready.transport,'direct')
  ready.getSession=()=>{throw Error('钥匙串不可用')}
  await assert.rejects(directLogin(ready),/钥匙串/)
  await assert.rejects(ready.request('GET','/api/projects/demo'),/先核对/)
})

test('没有直连登录时分清 Aside 未登录、不可用和被拒绝，保留账号限制',async()=>{
  for (const [aside,message] of [
    [async()=>({status:401,error:'login',expired:true}),/没有已保存的直连登录。Aside 也未登录/],
    [async()=>({status:401,error:'login'}),/未能确认/],
    [async()=>{throw Object.assign(Error('private-data'),{asideUnavailable:true})},/无法启动 Aside/],
    [async()=>{throw Error('private-data')},/未能核实 Aside/],
    [async()=>({status:401,error:'login',revoked:true}),/被替换/],
    [async()=>({status:403,error:'login',disabled:true}),/已停用/],
    [async()=>({status:429,error:'limit'}),/过于频繁/]
  ]) {
    const b=new Bridge({session:()=>undefined,aside,fetchImpl:noFallback})
    await assert.rejects(b.login(),e=>message.test(e.message)&&!e.message.includes('private-data')&&!e.canSignIn)
    assert.equal(b.transport,undefined)
  }
})

test('Aside 登录检查能区分停用和被挤下线，不向工具转发原始账号信息',async()=>{
  for (const [error,flag] of [['SESSION_REPLACED','revoked'],['ACCOUNT_DISABLED','disabled'],['未登录，请先登录','expired']]) {
    let result,calls=0
    const context=vm.createContext({URL,Buffer,console:{log:x=>{result=JSON.parse(x.slice('QJ_RESULT='.length))}},
      fetch:async()=>{calls++;return Response.json({error,message:'private-data'},{status:401})}})
    const code=asideScript(ORIGIN,{method:'GET',path:'/api/auth/me'})
    await vm.runInContext('(async()=>{'+code+'})()',context)
    assert.equal(calls,1)
    assert.equal(result[flag],true)
    assert.equal(result.notSubmitted,true)
    assert.equal(JSON.stringify(result).includes('private-data'),false)
  }
})

test('同一操作先直连一次核验账号，接口和会话均锁定到固定域名',async()=>{
  const calls=[]
  const b=new Bridge({session,aside:noFallback,fetchImpl:async(url,init)=>{
    calls.push({url,init})
    return url.endsWith('/me')?auth():Response.json({projectId:'demo',totalCredits:1,extra:'private'})
  }})
  assert.deepEqual(await b.login('tester'),mockUser)
  assert.equal(b.transport,'direct')
  await b.request('GET','/api/projects/demo')
  assert.deepEqual(await b.request('GET','/api/projects/demo/usage'),{
    projectId:'demo',totalCredits:1,refundCredits:undefined,txCount:undefined,byModel:undefined})
  assert.equal(calls.length,3)
  for (const {url,init} of calls) {
    assert.equal(new URL(url).origin,ORIGIN)
    assert.equal(init.redirect,'error')
    assert.equal(init.headers.cookie,'qijing_session='+session())
  }
  assert.equal(JSON.stringify(b).includes(session()),false)
  for (const path of ['/api/projects/demo/delete','//example.test','/api/projects/../admin','/api/projects/ab?redirect=1'])
    await assert.rejects(b.request('GET',path),/只允许/)
  assert.equal(calls.length,3)
})

test('连接缺失、到期、网络不可用时只在登录阶段选 Aside，账号不匹配时停止',async()=>{
  for (const mode of ['none','expired','unreachable','invalid']) {
    const calls=[]
    const b=new Bridge({
      session:()=>mode==='none'?undefined:mode==='invalid'?'bad;\r\n':session(),
      fetchImpl:async()=>{
        if (mode==='unreachable') throw Error('offline')
        if (mode==='expired') return Response.json({error:'未登录，请先登录'},{status:401})
        assert.fail('没有合规会话时不发请求')
      },
      aside:async(origin,request)=>{
        assert.ok(!JSON.stringify(request).includes(session()))
        assert.equal(origin,ORIGIN)
        calls.push(request)
        return {data:request.path.endsWith('/me')?mockUser:{id:'demo'}}
      }
    })
    await b.login('tester')
    await b.request('GET','/api/projects/demo')
    assert.equal(b.transport,'aside')
    assert.deepEqual(calls.map(c=>c.owner),['tester','tester'])
    await assert.rejects(b.login('different'),/账号/)
    await assert.rejects(b.request('POST','/api/projects',{}),/先核对/)
  }
})

test('停用、被挤下线、限流、账号错误和模型无权限都不会换通道',async()=>{
  for (const [status,error] of [[401,'ACCOUNT_DISABLED'],[401,'SESSION_REPLACED'],[401,'unknown'],[403,'disabled'],[429,'slow']]) {
    const b=new Bridge({session,aside:noFallback,fetchImpl:async()=>Response.json({error},{status})})
    await assert.rejects(b.login())
  }
  await assert.rejects(new Bridge({session,aside:noFallback,fetchImpl:authOnly}).login('other'),/账号/)
  const b=new Bridge({session,aside:noFallback,fetchImpl:async()=>auth(mockUser,{hiddenModelIds:['hidden']})})
  await b.login()
  await assert.rejects(b.request('POST','/api/generate-image',{model:'hidden'}),err=>err.notSubmitted===true)
})

test('直连付款请求回执丢失、拒绝或转向时零重发，不回显隐私或内部错误',async()=>{
  for (const status of [0,401,502,307]) {
    let posts=0
    const b=new Bridge({session,aside:noFallback,fetchImpl:async(url,opts)=>{
      if (opts.method==='GET') return auth()
      posts++
      if (!status) throw Error('sensitive-test-body')
      return Response.json({error:'sensitive-test-body'},{status})
    }})
    await b.login()
    await assert.rejects(b.request('POST','/api/generate-video',{}),e=>
      !e.message.includes('sensitive-test-body')&&!e.notSubmitted)
    assert.equal(posts,1)
  }
})

test('Aside 备用脚本在隔离环境中运行，身份改变时不发请求，文本不会混入代码',async()=>{
  const run=async(request,id='tester')=>{
    const calls=[]
    let result
    const page={url:()=>ORIGIN+'/api/ping',evaluate:async(fn,input)=>fn(input)}
    const context=vm.createContext({console:{log:x=>{result=JSON.parse(x.slice('QJ_RESULT='.length))}},
      URL,Buffer,AbortSignal,FormData,Blob,atob,location:{origin:ORIGIN},openOrAttachTab:async()=>page,
      fetch:async(url,opts)=>{
        if (url.endsWith('/me')) return auth({id})
        calls.push({url,opts})
        return Response.json({id:'demo'})
      }})
    const script=asideScript(ORIGIN,request)
    assert.ok(!script.includes('text-in-body'))
    await vm.runInContext('(async()=>{'+script+'})()',context)
    return {calls,result}
  }
  const write={owner:'tester',method:'POST',path:'/api/projects',body:{name:"text-in-body');throw Error('not code')"}}
  const {calls,result}=await run(write)
  assert.equal(calls.length,1)
  assert.deepEqual(JSON.parse(calls[0].opts.body),write.body)
  assert.equal(result.data.id,'demo')
  assert.equal((await run(write,'other')).calls.length,0)
  assert.equal((await run({method:'GET',path:'/api/projects/demo',owner:'tester'})).calls.length,1)
  const bytes=Buffer.from([0,128,255,0])
  const upload={...write,path:'/api/upload-file',body:{projectId:'demo',png:bytes.toString('base64')}}
  const posted=await run(upload)
  assert.equal(posted.calls.length,1)
  const body=posted.calls[0].opts.body
  assert.equal(body.get('projectId'),'demo')
  assert.deepEqual(Buffer.from(await body.get('file').arrayBuffer()),bytes)
  assert.equal((await run(upload,'other')).calls.length,0)
})

test('直连上传使用独立表单，回执丢失不换通道，不发送本机文件名',async()=>{
  const forms=[]
  const b=new Bridge({session,aside:noFallback,fetchImpl:async(url,opts)=>{
    if (url.endsWith('/me')) return auth()
    forms.push(opts)
    throw Error('lost')
  }})
  await b.login()
  const png=Buffer.from([0,128,255,0])
  await assert.rejects(b.request('POST','/api/upload-file',{projectId:'demo',png}),/回执/)
  assert.equal(forms.length,1)
  const {body,headers}=forms[0]
  assert.equal(headers['content-type'],undefined)
  assert.deepEqual([...body.keys()],['projectId','file'])
  assert.equal(body.get('file').name,'reference.png')
  assert.equal(body.get('file').type,'image/png')
  assert.deepEqual(Buffer.from(await body.get('file').arrayBuffer()),png)
})

test('Aside 同一段中的标签消息不遮住回执，重复或损坏的回执不采信',async()=>{
  const {asideResult}=await import('../lib/aside.mjs')
  const wrap=text=>JSON.stringify({run:{content:[{type:'text',text}],error:null}})
  const row='QJ_RESULT='+JSON.stringify({data:{id:'one',label:'text\nQJ_RESULT=abc'}})
  const result=asideResult(wrap('✔︎ Opened a new tab\n'+row+'\n[system] tab closed.'))
  assert.equal(result.data.id,'one')
  assert.throws(()=>asideResult(wrap(row+'\n'+row)))
  assert.throws(()=>asideResult(wrap('missing')))
  assert.throws(()=>asideResult(wrap('QJ_RESULT=broken')))
})

test('备用通道提交回执太慢时只返回待核对，原进程继续等，不换路补发',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let complete,calls=0
  const b=new Bridge({session:()=>undefined,aside:async(_,req)=>{
    if (req.method==='GET') return {data:mockUser}
    calls++
    return new Promise(resolve=>{complete=resolve})
  },fetchImpl:async()=>assert.fail('不能切换直连')})
  await b.login()
  const response=b.request('POST','/api/generate-image',{})
  t.mock.timers.tick(2501)
  assert.equal((await response).status,'awaiting_receipt')
  complete({data:{_genTaskId:'receipt'}})
  assert.equal(calls,1)
})
