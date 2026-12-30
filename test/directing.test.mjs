import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { timeline } from '../skills/goodcase-qijing/scripts/timeline.mjs'
import { cuts } from '../skills/goodcase-qijing/scripts/cuts.mjs'
const doc = readFileSync(new URL('../skills/goodcase-qijing/references/timeline.md',import.meta.url),'utf8')
const sample = () => JSON.parse(doc.split('```json')[1].split('```')[0])

test('分镜示例的复用素材只计划一次，已完成素材不重复计费',()=>{
  const project = sample(), result = timeline(project)
  assert.equal(result.durationMs,12000)
  assert.deepEqual(result.edits.map(e=>e.startMs),[0,3000,5000])
  assert.equal(result.newVideoSeconds,15)
  project.assets[0].kind='existing'
  project.assets.push({key:'unused',kind:'new',ms:4000})
  assert.deepEqual(timeline(project).videoPlan,[{key:'face_v1',seconds:4}])
})

test('变速及画面叠化按剪辑时长计算，片尾卡不进生成清单',()=>{
  const p=sample()
  p.assets[1].kind='local'
  p.shots[1].editMs=1000
  p.shots[2].overlapMs=250
  p.targetMs=10750
  const r=timeline(p)
  assert.equal(r.edits[1].speed,2)
  assert.equal(r.edits[2].startMs,3750)
  assert.equal(r.newVideoSeconds,11)
})

test('总长不符、重复编号、错误素材引用、非法转场和越界生成应报错',()=>{
  for(const change of [p=>p.targetMs++,p=>p.shots[1].id='S01',p=>p.assets[1].key='ridge_v1',
    p=>p.shots[0].asset='missing',p=>p.shots[0].inMs=-1,p=>p.shots[2].outMs++,p=>p.shots[0].overlapMs=200,
    p=>p.shots[2].overlapMs=2000,p=>p.assets[1].ms=3500,p=>p.assets[0].ms=16000,p=>p.assets[1].ms=4100]) {
    const p=sample();change(p);assert.throws(()=>timeline(p))
  }
})

test('本地切点检测包含首尾并识别 1 秒硬切', t=>{
  if(['ffmpeg','ffprobe'].some(bin=>spawnSync(bin,['-version']).status!==0))return t.skip('未安装可选的 FFmpeg 工具')
  const dir=mkdtempSync(join(tmpdir(),'qijing-cuts-'))
  try {
    const file=join(dir,'本地 测试.mkv')
    execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=black:s=96x64:r=25:d=1','-f','lavfi','-i','color=white:s=96x64:r=25:d=1','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0','-c:v','ffv1',file])
    assert.deepEqual(cuts(file).candidates.map(c=>[c.startMs,c.endMs]),[[0,1000],[1000,2000]])
    assert.throws(()=>cuts(file,2))
  } finally {rmSync(dir,{recursive:true,force:true})}
})

import { handoff } from '../skills/goodcase-qijing/scripts/handoff.mjs'
import { writeFileSync, existsSync, symlinkSync } from 'node:fs'

test('非奇镜素材可以规划不同的生成时长，明确标记尚待平台核实',()=>{
  const p=sample();p.provider='libtv';p.assets[1].ms=3000
  assert.deepEqual(timeline(p).videoPlan[1],{key:'face_v1',provider:'libtv',seconds:3,needsValidation:true})
  p.assets[1].provider='qijing';assert.throws(()=>timeline(p),/整秒/)
})

test('Blender 本地预演按镜号交接工程附件和已有片段，不加入生成计划',t=>{
  const dir=mkdtempSync(join(tmpdir(),'handoff-blender-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const input=join(dir,'plan.json'),out=join(dir,'offline')
  const p={provider:'blender',targetMs:1200,attachments:['机位.blend'],
    assets:[{key:'shot',kind:'existing',ms:1200,file:'预演.mp4'}],
    shots:[{id:'S02',asset:'shot',outMs:1200}]}
  for(const name of ['机位.blend','预演.mp4']) writeFileSync(join(dir,name),'fixture-'+name)
  writeFileSync(input,JSON.stringify(p))
  assert.deepEqual(handoff(input,out),{files:2,shots:1,missing:[]})
  const copied=JSON.parse(readFileSync(join(out,'project.json'),'utf8'))
  assert.equal(copied.provider,'blender')
  assert.equal(copied.shots[0].id,'S02')
  assert.deepEqual(timeline(copied).videoPlan,[])
  assert.equal(readFileSync(join(out,'机位.blend'),'utf8'),'fixture-机位.blend')
})

test('交接只保留镜头和本地文件，保持原编号和变速，不携带后台记录，不覆盖旧版',()=>{
  const dir=mkdtempSync(join(tmpdir(),'handoff-'))
  try {
    const input=join(dir,'plan.json'),out=join(dir,'v1'),p=sample()
    p.run='private-run';p.billing=88;p.assets[0].nodeId='id';p.script='完整剧本';p.shots[0].sound='风声'
    p.assets[0].kind='existing';p.assets[0].file='片段.mp4';p.attachments=['片尾.srt']
    p.shots[1].editMs=1500;p.targetMs-=500
    for(const file of ['片段.mp4','片尾.srt']) writeFileSync(join(dir,file),file)
    writeFileSync(input,JSON.stringify(p))
    assert.deepEqual(handoff(input,out),{files:2,shots:3,missing:['face_v1']})
    const q=JSON.parse(readFileSync(join(out,'project.json'),'utf8'))
    assert.deepEqual(timeline(q),timeline(p));assert.equal(q.shots[0].sound,'风声');assert.equal(q.script,p.script)
    assert.equal(q.run,undefined);assert.equal(q.billing,undefined);assert.equal(q.assets[0].nodeId,undefined)
    assert.throws(()=>handoff(input,out));assert.equal(readFileSync(join(out,'片尾.srt'),'utf8'),'片尾.srt')
    symlinkSync(input,join(dir,'link'))
    for(const file of ['../out','.env','missing.mp4','link','project.json']){
      p.attachments=[file]; if(file==='project.json')writeFileSync(join(dir,file),'x')
      writeFileSync(input,JSON.stringify(p));assert.throws(()=>handoff(input,join(dir,'v2')))
      assert.equal(existsSync(join(dir,'v2')),false)
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
})
