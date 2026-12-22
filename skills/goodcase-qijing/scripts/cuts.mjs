import { fileURLToPath } from 'node:url'
// Local candidate hard cuts only. Never submit media to a service.
import { execFileSync } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
function run(bin,args) {
  return execFileSync(bin,args,{encoding:'utf8',maxBuffer:32*1024*1024,stdio:['ignore','pipe','pipe']})
}
export function cuts(file,threshold=0.3) {
  if (!(threshold>0 && threshold<1)) throw Error('阈值需在 0 和 1 之间')
  const path=realpathSync(file)
  if (!statSync(path).isFile()) throw Error('需要本地视频文件')
  const input=['-v','error','-protocol_whitelist','file','-i',path]
  const info=JSON.parse(run('ffprobe',[...input,'-select_streams','V:0','-show_entries','stream=duration,index:format=duration','-of','json']))
  const v=info.streams?.[0]
  if (!v) throw Error('未发现视频轨道')
  const durationMs=Math.round((Number(v.duration)||Number(info.format?.duration))*1000)
  if (!(durationMs>0)) throw Error('无法读取时长')
  const log=run('ffmpeg',['-nostdin',...input,'-map','0:'+v.index,'-vf',
    "setpts=PTS-STARTPTS,scale=320:-2,select='gt(scene,"+threshold+")',metadata=mode=print:key=lavfi.scene_score:file=-",'-an','-f','null','-'])
  const points=[0]
  for(const match of log.matchAll(/pts_time:([\d.eE+-]+)/g)) {
    const ms=Math.round(Number(match[1])*1000)
    if (ms>points.at(-1) && ms<durationMs) points.push(ms)
  }
  points.push(durationMs)
  const candidates=points.slice(1).map((endMs,i)=>({id:'R'+String(i+1).padStart(2,'0'),startMs:points[i],endMs,midMs:Math.floor((endMs+points[i])/2)}))
  return {durationMs,threshold,candidates}
}
if(process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(cuts(process.argv[2],process.argv[3]===undefined?0.3:Number(process.argv[3])),null,2)) }
  catch(e) { console.error(e.stderr?.trim()||e.message); process.exitCode=1 }
}
