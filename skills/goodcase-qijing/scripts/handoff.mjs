import {readFileSync,writeFileSync,realpathSync,statSync,mkdirSync,copyFileSync,constants,rmSync} from 'node:fs'
import {resolve,relative,dirname,join,isAbsolute,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {timeline} from './timeline.mjs'
const fields=(obj,names)=>Object.fromEntries(names.filter(k=>typeof obj[k]==='string').map(k=>[k,obj[k]]))
const clean=s=>String(s??'').replaceAll('|','｜').replace(/[\r\n]+/g,' ')
export function handoff(input, output) {
  const root=dirname(realpathSync(input)), dest=resolve(output)
  const data=JSON.parse(readFileSync(input,'utf8'))
  const result=timeline(data)
  const files=new Map()
  function add(file) {
    if(typeof file!=='string'||!file||isAbsolute(file)||file.includes('\\')||file.split('/').some(x=>!x||x.startsWith('.')||x==='node_modules')||/\.(key|pem|p12|sqlite|token)$/i.test(file))throw Error('仅允许项目内的普通相对路径')
    const src=realpathSync(join(root,file))
    if(relative(root,src).startsWith('..'+sep)||src!==join(root,file)||!statSync(src).isFile())throw Error('文件超出项目或为链接 '+file)
    files.set(file,src)
    return file
  }
  const assets=data.assets.map(a=>{
    if(a.kind==='existing'&&!a.file)throw Error(a.key+' 缺少本地文件')
    return {...fields(a,['key','kind','provider','prompt','notes']),ms:a.ms,...(a.file?{file:add(a.file)}:{})}
  })
  const shots=data.shots.map((s,i)=>{
    const e=result.edits[i]
    return {...fields(s,['id','asset','picture','sound','notes']),inMs:e.inMs,outMs:e.outMs,editMs:e.endMs-e.startMs,overlapMs:e.overlapMs}
  })
  const project={...fields(data,['title','script','ratio','provider']),targetMs:data.targetMs,assets,shots,attachments:(data.attachments??[]).map(add)}
  timeline(project)
  const list=['# '+clean(project.title||'本地视频交接'),'',project.script||'','','|镜号|起止毫秒|画面|声音|素材|来源文件或需求|','|---|---|---|---|---|---|']
  for(const [i,e] of result.edits.entries()){
    const a=assets.find(x=>x.key===e.asset),s=shots[i]
    list.push('|'+[s.id,e.startMs+'–'+e.endMs,s.picture,s.sound,a.key,a.file||a.prompt||'待制作'].map(clean).join('|')+'|')
  }
  mkdirSync(dest)
  try {
    for(const [rel,src] of files){const to=join(dest,rel);mkdirSync(dirname(to),{recursive:true});copyFileSync(src,to,constants.COPYFILE_EXCL)}
    writeFileSync(join(dest,'project.json'),JSON.stringify(project,null,2),{flag:'wx'})
    writeFileSync(join(dest,'镜头表.md'),list.join('\n')+'\n',{flag:'wx'})
  } catch(e){rmSync(dest,{recursive:true,force:true});throw e}
  return {files:files.size,shots:shots.length,missing:assets.filter(a=>!a.file).map(a=>a.key)}
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  try{console.log(JSON.stringify(handoff(process.argv[2],process.argv[3])))}catch(e){console.error(e.message);process.exitCode=1}
}
