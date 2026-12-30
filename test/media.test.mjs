import {test} from 'node:test'
import {crc32} from 'node:zlib'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {lstatSync,readFileSync,mkdtempSync,rmSync,readdirSync,writeFileSync,symlinkSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Bridge,ORIGIN,mediaUrl} from '../lib/bridge.mjs'
import {localMedia} from '../lib/media.mjs'
import {Store} from '../lib/store.mjs'
import {Workflow} from '../lib/workflow.mjs'
import {Fake,withQuote} from './fake.mjs'

const url='https://media.kjjhz.cn/offline/test'
const path='/api/media/download-url'
const signed={signed:true,url:url+'?signed=offline-private'}
const ffmpeg=['ffmpeg','ffprobe'].every(name=>spawnSync(name,['-version']).status===0)
const cli={skip:!ffmpeg&&'选装 FFmpeg 和 FFprobe 后验证媒体解码'}
const fixture=kind=>execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=160x120:r=25:d=1',
  ...kind==='image'?['-frames:v','1','-vcodec','png','-f','image2pipe']:
    ['-movflags','frag_keyframe+empty_moov','-c:v','mpeg4','-f','mp4'],'pipe:1'])
const dir=t=>{
  const root=mkdtempSync(join(tmpdir(),'qj-download-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}
const save={key:'镜头1',run:'offline',outputHash:'d'.repeat(64),seconds:1}

test('原片由存储端直传，签名及登录信息不传给媒体工具或模型，真实抽帧和连续解码',cli,async()=>{
  let blob
  const calls=[]
  const b=new Bridge({session:()=>'test.session',aside:()=>assert.fail('直连可用时不启动浏览器'),fetchImpl:async(address,options)=>{
    if (address===ORIGIN+'/api/auth/me') return Response.json({user:{id:'tester'}})
    if (address===ORIGIN+path) {
      assert.equal(options.method,'POST')
      assert.equal(options.headers.cookie,'qijing_session=test.session')
      assert.equal(JSON.parse(options.body).url,url)
      return Response.json(signed)
    }
    assert.equal(address,signed.url)
    calls.push(options)
    return new Response(blob)
  }})
  await b.login()
  for (const kind of ['image','video']) {
    blob=fixture(kind)
    const preview=await b.probe(kind,url,true)
    assert.equal(preview.width,160)
    assert.equal(preview.height,120)
    assert.ok(preview.thumbnail.startsWith('/9j/'))
    if (kind==='video') {assert.equal(preview.played,true);assert.equal(preview.seconds,1)}
    const review=await b.probe(kind,url,{review:true})
    assert.equal(review.frames.length,kind==='image'?1:8)
    assert.ok(review.frames.every(x=>x.data.startsWith('/9j/')))
    assert.ok(!JSON.stringify(review).includes('offline-private'))
  }
  assert.equal(calls.length,4)
  for (const opts of calls) {
    assert.equal(opts.redirect,'error')
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.headers,undefined)
  }
})

test('取回前核对任务和节点，校验本机副本后不重复取流，保留人工修改',cli,async t=>{
  const movies=dir(t),store=new Store(join(movies,'store')),b=new Fake()
  t.after(()=>store.close())
  const run='download-test',key='take'
  const call=(name,args)=>withQuote((n,a)=>new Workflow(store,b).call(n,a),name,{run,...args})
  await call('canvas',{title:'local',workflowMode:'explore',budget:100})
  await call('generate_images',{items:[{key,prompt:'离线'}]})
  await assert.rejects(call('download_asset',{key}),/确认原素材/)
  b.finish(b.queue[0]);await call('canvas_status',{})
  const bytes=fixture('image')
  let count=0
  b.download=(kind,url,save)=>localMedia({kind,url,save,movies,
    request:async()=>({signed:false}),fetchImpl:async()=>{count++;return new Response(bytes)}})
  const download=()=>call('download_asset',{key})
  const first=await download()
  assert.ok(first.file.startsWith(join(movies,'QijingPersonal',run)))
  assert.equal(first.reused,false)
  assert.deepEqual(readFileSync(first.file),bytes)
  assert.equal(lstatSync(first.file).mode&0o077,0)
  assert.equal((await download()).reused,true)
  assert.equal(count,1)
  const changed=Buffer.alloc(bytes.length,0xff)
  writeFileSync(first.file,changed)
  await assert.rejects(download(),/已变更/)
  assert.deepEqual(readFileSync(first.file),changed)
  assert.equal(count,1)
  const project=b.projects.get(store.get(run).project)
  project.doc.snapshot.nodes[0].data.imageUrl=url
  await assert.rejects(download(),/编辑/)
  await assert.rejects(call('download_asset',{key,path:'/tmp/a'}))
  await assert.rejects(call('download_asset',{key:'../../x'}))
  assert.equal(count,1)
  assert.equal(b.posts.length,1)
})

test('不支持跨域或换路径的签名、任意业务接口、超限、截断及不匹配的文件',async t=>{
  const movies=dir(t)
  const get=options=>localMedia({kind:'image',url,movies,save,request:async()=>signed,
    fetchImpl:async()=>assert.fail('不能下载'),...options})
  for (const address of [ORIGIN+'/api/auth/me','file:///tmp','//invalid.test','https://127.0.0.1/a','https://qijing.kjjhz.cn:1234/','/api/generate-video/demo'])
    assert.throws(()=>mediaUrl(address))
  for (const address of [url.replace('media','other'),url+'-b','https://other.example/test']) {
    await assert.rejects(get({request:async()=>({signed:true,url:address})}),/原素材|域名/)
  }
  await assert.rejects(get({fetchImpl:async()=>{throw Error('offline-private')}}),e=>!e.message.includes('offline-private'))
  await assert.rejects(get({fetchImpl:async()=>new Response('x',{headers:{'content-length':33554433}})}),/上限/)
  await assert.rejects(get({fetchImpl:async()=>new Response('x',{headers:{'content-length':4}})}),/长度/)
  await assert.rejects(get({fetchImpl:async()=>new Response('x',{status:206})}),/完整/)
  await assert.rejects(get({fetchImpl:async()=>new Response('<html>not media</html>')}),/格式/)
  const body=new ReadableStream({start(c){c.enqueue(new Uint8Array([1]));c.error(Error('offline-private'))}})
  await assert.rejects(get({fetchImpl:async()=>new Response(body)}),/中断/)
  assert.deepEqual(readdirSync(join(movies,'QijingPersonal',save.run)),[])
  await assert.rejects(get({save:{...save,run:'../malicious'}}),/编号/)
  const destination=join(movies,'keep')
  mkdirSync(destination)
  symlinkSync(destination,join(movies,'QijingPersonal','linked'))
  await assert.rejects(get({save:{...save,run:'linked'}}),/目录不安全/)
  assert.deepEqual(readdirSync(destination),[])
})

test('视频下载时长不符不留半成品，核验正常后保存真实文件',cli,async t=>{
  const movies=dir(t),bytes=fixture('video')
  const get=seconds=>localMedia({kind:'video',url,movies,save:{...save,seconds},request:async()=>signed,
    fetchImpl:async()=>new Response(bytes)})
  await assert.rejects(get(5),/时长/)
  assert.deepEqual(readdirSync(join(movies,'QijingPersonal',save.run)),[])
  const saved=await get(1)
  assert.equal(saved.played,true)
  assert.deepEqual(readFileSync(saved.file),bytes)
  assert.equal((await get(1)).reused,true)
})

async function staged(t,mode='explore') {
  const root=dir(t),store=new Store(root),b=new Fake(),run='import-test'
  t.after(()=>store.close())
  const call=(name,args={})=>withQuote((n,a)=>new Workflow(store,b).call(n,a),name,{run,...args})
  await call('canvas',{title:'local',workflowMode:mode,budget:100,...(mode==='production'?{
    plan:{script:'外景',style:'测试',confirmation:'模拟计划',assets:[{id:'place',type:'scene'}],shots:[{id:'s1',complexAction:false,needs:['place']}],highCost:false}
  }:{})})
  mkdirSync(store.inputs)
  const file='sample.png',key='background'
  const local=join(store.inputs,file),extra='not-to-upload'
  const png=fixture('image'),text=Buffer.from('tEXtComment\0'+extra)
  const length=Buffer.alloc(4),crc=Buffer.alloc(4)
  length.writeUInt32BE(text.length-4);crc.writeUInt32BE(crc32(text))
  writeFileSync(local,Buffer.concat([png.subarray(0,33),length,text,crc,png.subarray(33)]))
  const input={file,key,assetType:'scene',...(mode==='production'?{assetId:'place'}:{})}
  const request=b.request.bind(b)
  const uploads=[]
  b.request=async(m,p,d)=>{
    if (p!=='/api/upload-file') return request(m,p,d)
    assert.equal(m,'POST')
    assert.equal(d.projectId,store.get(run).project)
    assert.deepEqual(Object.keys(d),['png','projectId'])
    assert.ok(!d.png.includes(extra))
    uploads.push(d)
    return {storage:'oss',publicUrl:'https://media.kjjhz.cn/test/input.png',fileSize:d.png.length}
  }
  const preview=args=>call('import_reference',{...input,...args})
  const send=(uploadId,args)=>preview({uploadId,preview:false,authorization:'模拟允许上传此图',...args})
  return {b,run,store,key,uploads,call,preview,send,local}
}

test('参考图先校验专用目录和上传授权，未获授权或改图不会发请求，去元数据后只传一次',cli,async t=>{
  const s=await staged(t)
  const before=s.store.get(s.run)
  const {uploadId,width,height}=await s.preview()
  assert.deepEqual([width,height],[160,120])
  assert.deepEqual(s.store.get(s.run),before)
  assert.equal(s.uploads.length,0)
  await assert.rejects(s.preview({preview:false,uploadId}),/上传授权/)
  await assert.rejects(s.send('0'.repeat(64)),/上传授权/)
  await assert.rejects(s.send(uploadId,{assetType:'prop'}),/上传授权/)
  const bytes=readFileSync(s.local)
  const red=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=160x120','-frames:v','1','-vcodec','png','-f','image2pipe','pipe:1'])
  writeFileSync(s.local,red)
  await assert.rejects(s.send(uploadId),/上传授权/)
  assert.equal(s.uploads.length,0)
  writeFileSync(s.local,bytes)
  const imported=await s.send(uploadId)
  assert.ok(imported.reviewRequired)
  assert.equal((await s.send(uploadId)).reused,true)
  assert.equal(s.uploads.length,1)
  await assert.rejects(s.preview({key:'renamed'}),/相同参考图/)
  const state=await s.call('canvas_status')
  assert.equal(state.jobs[0].source,'upload')
  assert.equal(state.credits.available,100)
  assert.equal(state.credits.reserved,0)
  assert.equal(s.b.posts.length,0)
  const board=()=>s.call('generate_images',{items:[{key:'next',prompt:'桥',references:[imported.nodeId]}],preview:true})
  await assert.rejects(board(),/视觉审核/)
  s.b.probe=async()=>({width:160,height:120,frames:[{data:'anBn'}]})
  const {reviewId}=await s.call('review_media',{key:s.key})
  await s.call('record_review',{key:s.key,decision:'pass',reviewId,notes:'模拟复核'})
  assert.ok((await board()).withinBudget)
  const node=s.b.projects.get(before.project).doc.snapshot.nodes[0]
  assert.equal(node.data.imageSource,'upload')
  assert.equal(node.data.naturalSize.width,160)
  assert.ok(!JSON.stringify(node).includes('sample.png'))
  assert.ok(!JSON.stringify(state).includes('模拟允许上传此图'))
})

test('不接受任意路径、链接、伪装图片或超限图片，不允许 legacy 写入',cli,async t=>{
  const s=await staged(t)
  for (const file of ['/etc/hosts','../file.jpg','https://example.org/pic.png','a.svg','a.mp4','file.png.js'])
    await assert.rejects(s.preview({file}))
  const bad=join(s.store.inputs,'bad.png')
  writeFileSync(bad,'not real image')
  await assert.rejects(s.preview({file:'bad.png'}),/格式/)
  writeFileSync(bad,Buffer.alloc(8*1024*1024+1))
  await assert.rejects(s.preview({file:'bad.png'}),/8 MiB/)
  symlinkSync(s.local,join(s.store.inputs,'link.png'))
  await assert.rejects(s.preview({file:'link.png'}),/链接/)
  const r=s.store.get(s.run)
  delete r.workflowMode
  s.store.save(r)
  await assert.rejects(s.preview(),/旧版/)
  assert.equal(s.uploads.length,0)
})

test('正式导入仅能绑定计划内的基准，仍然需要审核和用户选定',cli,async t=>{
  const s=await staged(t,'production')
  await assert.rejects(s.preview({assetId:'missing'}),/编号/)
  await assert.rejects(s.preview({assetType:'turnaround'}))
  const imported=await s.send((await s.preview()).uploadId)
  s.b.probe=async()=>({width:160,height:120,frames:[{data:'anBn'}]})
  const {reviewId}=await s.call('review_media',{key:s.key})
  await s.call('record_review',{key:s.key,decision:'pass',reviewId,notes:'模拟复核'})
  const board=()=>s.call('generate_images',{items:[{key:'board',assetType:'storyboard',shotId:'s1',prompt:'夜景',references:[imported.nodeId]}],preview:true})
  await assert.rejects(board(),/用户/)
  await s.call('record_decision',{decision:'approve',versions:[{key:s.key,reviewId}],userQuote:'模拟选中夜景'})
  assert.ok((await board()).withinBudget)
  assert.equal(s.b.posts.length,0)
  assert.equal(s.uploads.length,1)
})

test('JPEG 转 PNG 后上传，明确的版本冲突只补节点，不能重传文件',cli,async t=>{
  const s=await staged(t)
  const file='view.jpeg'
  const jpg=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=256x128','-frames:v','1','-c:v','mjpeg','-f','image2pipe','pipe:1'])
  writeFileSync(join(s.store.inputs,file),jpg)
  const {uploadId,width,height}=await s.preview({file})
  assert.deepEqual([width,height],[256,128])
  const request=s.b.request.bind(s.b)
  let puts=0
  s.b.request=async(m,p,d)=>{
    if (m==='PUT'&&++puts===1) throw Object.assign(Error('版本冲突'),{status:409})
    return request(m,p,d)
  }
  await assert.rejects(s.send(uploadId,{file}),/版本冲突/)
  assert.equal((await s.preview({file})).state,'uploaded')
  assert.equal((await s.send(uploadId,{file})).uploaded,false)
  assert.equal(puts,2)
  assert.equal(s.uploads.length,1)
  assert.equal(s.uploads[0].png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
})

test('上传回执丢失不重传，已写入的节点能按原编号找回，不重复建节点',cli,async t=>{
  for(const failure of ['upload','patch']) {
    const s=await staged(t)
    const request=s.b.request.bind(s.b)
    let puts=0
    s.b.request=async(m,p,d)=>{
      const result=await request(m,p,d)
      if (p==='/api/upload-file'&&failure==='upload') throw Error('lost upload')
      if (m==='PUT'&&failure==='patch') { puts++;throw Error('lost patch') }
      return result
    }
    const {uploadId}=await s.preview()
    await assert.rejects(s.send(uploadId),/lost/)
    if (failure==='upload') {
      await assert.rejects(s.send(uploadId),/不明/)
      await assert.rejects(s.preview({key:'renamed'}),/相同/)
      assert.equal((await s.call('canvas_status')).imports[0].state,'unknown')
    } else {
      const recovered=await s.send(uploadId)
      assert.equal(recovered.uploaded,false)
      assert.equal((await s.call('canvas_status')).jobs[0].nodeId,recovered.nodeId)
      assert.equal(puts,1)
    }
    assert.equal(s.uploads.length,1)
    assert.equal(s.b.posts.length,0)
  }
})
