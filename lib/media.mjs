import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {existsSync,createWriteStream,createReadStream,constants} from 'node:fs'
import {mkdir,mkdtemp,lstat,link,rm,open,writeFile} from 'node:fs/promises'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {pipeline} from 'node:stream/promises'

export const ORIGIN='https://qijing.kjjhz.cn'
const execute=promisify(execFile)
const limits={image:32*1024*1024,video:256*1024*1024}
const extensions=['jpg','png','webp','mp4','webm']
const canFallback=message=>Object.assign(Error(message),{browserPreview:true})

export function mediaUrl(value) {
  if (typeof value!=='string'||!/^(https:\/\/|\/(?!\/))/i.test(value)||/[\s\\]/.test(value))
    throw Error('画布媒体地址无效。')
  let url
  try { url=new URL(value,ORIGIN) } catch { throw Error('画布媒体地址无效。') }
  if (url.protocol!=='https:'||url.username||url.password||url.port||url.hash||
      !/(^|\.)(kjjhz\.cn|aliyuncs\.com|duiba\.com\.cn|duiba\.com)$/.test(url.hostname)||
      url.origin===ORIGIN&&/^\/api(?:\/|$)/i.test(url.pathname)) throw Error('未识别的素材域名或路径，已暂停。')
  return url.href
}

// Only the application receives a session. A storage request never follows a
// redirect or receives credentials, even when signing was done through Aside.
async function receive({kind,url,request,fetchImpl},file) {
  const source=new URL(mediaUrl(url))
  const signed=await request('POST','/api/media/download-url',{url:source.href,filename:kind==='image'?'image.png':'video.mp4'})
  if (typeof signed?.signed!=='boolean') throw Error('下载签名回执不完整。')
  const target=signed.signed?new URL(mediaUrl(signed.url)):source
  if (target.origin!==source.origin || target.pathname!==source.pathname) throw Error('下载目标与原素材不符。')
  let response
  try {
    response=await fetchImpl(target.href,{method:'GET',redirect:'error',credentials:'omit',
      signal:AbortSignal.timeout(60000),cache:'no-store'})
  } catch { throw canFallback('存储连接不可用。') }
  if (response.status!==200||!response.body) {
    await response.body?.cancel().catch(()=>{})
    throw Error('存储未返回完整的素材。')
  }
  const limit=limits[kind]
  if (Number(response.headers.get('content-length'))>limit) {
    await response.body.cancel().catch(()=>{})
    throw Error('素材超过本次文件大小上限。')
  }
  let bytes=0,head=Buffer.alloc(0)
  const hash=createHash('sha256')
  try {
    await pipeline(response.body,async function* (stream) {
      for await (const part of stream) {
        bytes+=part.length
        if (bytes>limit) throw Error('limit')
        if (head.length<16) head=Buffer.concat([head,part.subarray(0,16-head.length)])
        hash.update(part)
        yield part
      }
    },createWriteStream(file,{flags:'wx',mode:0o600}))
  } catch {
    throw Error(bytes>limit?'素材超过本次文件大小上限。':'原片下载中断，未保存不完整的文件。')
  }
  const length=Number(response.headers.get('content-length'))
  if (!bytes||length&&!response.headers.has('content-encoding')&&bytes!==length)
    throw Error('文件长度不完整。')
  const magic=head.toString('hex')
  let ext
  if (kind==='image') {
    if (magic.startsWith('89504e470d0a1a0a')) ext='png'
    if (magic.startsWith('ffd8ff')) ext='jpg'
    if (/^52494646.{8}57454250/.test(magic)) ext='webp'
  } else {
    if (/^.{8}66747970/.test(magic)) ext='mp4'
    if (magic.startsWith('1a45dfa3')) ext='webm'
  }
  if (!ext) throw Error('素材格式与图片或视频类型不符。')
  return {ext,bytes,sha256:hash.digest('hex')}
}

function binary(name) {
  return ['/opt/homebrew/bin','/usr/local/bin','/usr/bin'].map(dir=>join(dir,name)).find(existsSync)??name
}
async function run(name,args,maxBuffer=6*1024*1024) {
  try {
    return (await execute(binary(name),args,{encoding:'buffer',timeout:18000,maxBuffer})).stdout
  } catch(e) {
    if (e.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Error('处理后的参考图超过 8 MiB，请先缩小图片。')
    if (e.code==='ENOENT') throw canFallback('本机未找到 FFmpeg 或 FFprobe。')
    throw Error('本机媒体解码未通过。')
  }
}

// Read only one staged image. Re-encode its first frame without metadata so
// GPS, camera fields, trailing data and the local filename never travel.
export async function referencePNG(folder,name) {
  if (!/^[\p{L}\p{N}_-]{1,60}\.(png|jpe?g)$/iu.test(name)) throw Error('请提供专用目录内单张 PNG 或 JPEG 的文件名。')
  const root=await lstat(folder).catch(()=>null)
  if (!root?.isDirectory()||root.uid!==process.getuid()) throw Error('未找到本机参考图专用目录。')
  const source=await open(join(folder,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    .catch(()=>{throw Error('请确认本机参考图存在且不是链接。')})
  const max=8*1024*1024
  let bytes
  try {
    const info=await source.stat()
    if (!info.isFile()||info.nlink!==1||info.uid!==process.getuid()||info.size<8||info.size>max)
      throw Error('仅支持本人存放的独立图片文件，上限 8 MiB。')
    bytes=Buffer.alloc(info.size)
    if ((await source.read(bytes)).bytesRead!==bytes.length) throw Error('读取参考图时文件发生了变化。')
  } finally { await source.close() }
  const ext=/\.png$/i.test(name)?'png':'jpg'
  const head=bytes.subarray(0,8).toString('hex')
  if (ext==='png'?head!=='89504e470d0a1a0a':!head.startsWith('ffd8ff')) throw Error('文件格式不符。')
  const dir=await mkdtemp(join(tmpdir(),'.qijing-input-'))
  try {
    const path=join(dir,'input')
    await writeFile(path,bytes,{flag:'wx',mode:0o600})
    await decode(path,ext,'image',false)
    const png=await run('ffmpeg',['-v','error','-nostdin','-xerror','-max_alloc','268435456','-threads','2',
      '-protocol_whitelist','file,pipe','-f',ext==='png'?'png_pipe':'jpeg_pipe','-i',path,
      '-frames:v','1','-map_metadata','-1','-threads','1','-c:v','png','-f','image2pipe','pipe:1'],max)
    if (png.length<24||png.length>max) throw Error('未能准备合规的参考图。')
    return {png,width:png.readUInt32BE(16),height:png.readUInt32BE(20),sha256:createHash('sha256').update(png).digest('hex')}
  } finally { await rm(dir,{recursive:true,force:true}) }
}

async function decode(file,ext,kind,preview) {
  // Lock both the demuxer and the protocols. Never treat an untrusted
  // playlist as input or let external tools resolve remote addresses.
  const format={png:'png_pipe',jpg:'jpeg_pipe',webp:'webp_pipe',mp4:'mov',webm:'matroska'}[ext]
  const input=['-v','error','-max_alloc','268435456','-protocol_whitelist','file,pipe','-f',format]
  const metadata=await run('ffprobe',[...input,'-select_streams','v:0','-show_entries','stream=width,height:format=duration','-of','json',file])
  const info=JSON.parse(metadata.toString('utf8'))
  const {width,height}=info.streams?.[0]??{}
  const video=kind==='video',seconds=Number(info.format?.duration),review=preview?.review===true
  if (!(width>0&&height>0&&width*height<=48_000_000&&Math.max(width,height)<=12000)) throw Error('媒体像素尺寸异常。')
  if (video && !(seconds>0.1&&seconds<=60)) throw Error('视频时长异常。')
  const out={width,height,...(video?{seconds}:{})}
  const decodeAt=time=>[...input,'-nostdin','-xerror','-threads','2',...(time?['-ss',String(time)]:[]),
    '-i',file,'-map','0:v:0','-an','-sn','-dn']
  if (!review && (video||!preview)) {
    const goal=video?Math.min(5,seconds):0
    const result=await run('ffmpeg',[...decodeAt(0),...(video?['-t',String(goal)]:['-frames:v','1']),
      '-progress','pipe:1','-f','null','-'])
    const progress=result.toString('utf8')
    if (!/frame=[1-9]\d*/.test(progress)) throw Error('未解出完整画面。')
    if (video) {
      out.advancedTo=Number([...progress.matchAll(/out_time_us=(\d+)/g)].at(-1)?.[1])/1e6
      out.played=out.advancedTo>=goal-.15
      if (!out.played) throw Error('视频未通过连续解码。')
    }
  }
  if (!preview) return out
  const size=review?(video?800:1800):640
  const scale=Math.min(1,size/Math.max(width,height))
  const times=review&&video?(preview.times??Array.from({length:8},(_,i)=>Math.round((seconds-.1)*1000*i/7)/1000)):[0]
  const frames=[]
  for (const time of times) {
    if (time<0||video&&time>=seconds) throw Error('抽帧时间超出原片。')
    const jpeg=await run('ffmpeg',[...decodeAt(time),'-frames:v','1','-vf',
      'scale='+Math.max(1,Math.round(width*scale))+':'+Math.max(1,Math.round(height*scale)),
      '-threads','1','-c:v','mjpeg','-q:v','3','-f','image2pipe','pipe:1'])
    if (!jpeg.length) throw Error('指定时间没有可用画面。')
    frames.push({...video?{time}:{},data:jpeg.toString('base64')})
  }
  return {...out,...(review?{frames}:{thumbnail:frames[0].data})}
}

async function directory(root,run) {
  if (!/^[\p{L}\p{N}_-]{1,80}$/u.test(run)) throw Error('本机任务编号无效。')
  let path=root
  await mkdir(path,{recursive:true,mode:0o700})
  if (!(await lstat(path)).isDirectory()) throw Error('本机影片目录不安全。')
  for (const name of ['QijingPersonal',run]) {
    if (Buffer.byteLength(name)>245) throw Error('本机任务编号过长，不能保存原片。')
    path=join(path,name)
    await mkdir(path,{recursive:true,mode:0o700})
    const stat=await lstat(path)
    if (!stat.isDirectory()||stat.uid!==process.getuid()) throw Error('本机保存目录不安全。')
  }
  return path
}

async function cached(folder,stem,kind,previous) {
  if (!previous||!extensions.includes(previous.ext)) return
  const file=join(folder,stem+'.'+previous.ext)
  const stat=await lstat(file).catch(e=>{if (e.code!=='ENOENT') throw e})
  if (!stat) return
  if (!stat.isFile()||stat.size!==previous.bytes||stat.size>limits[kind]) throw Error('本机文件已变更，保留原文件。')
  const hash=createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('hex')!==previous.sha256) throw Error('本机文件已变更，保留原文件。')
  return {file,...previous,reused:true}
}

export async function localMedia(options) {
  const {kind,preview,save}=options
  if (!Object.hasOwn(limits,kind)) throw Error('媒体类型无效。')
  let folder=tmpdir(),stem
  if (save) {
    if (!/^[\p{L}\p{N}_-]{1,80}$/u.test(save.key)||!/^[a-f0-9]{64}$/.test(save.outputHash))
      throw Error('不完整的素材版本。')
    folder=await directory(options.movies??join(homedir(),'Movies'),save.run)
    stem=[Array.from(save.key).slice(0,44).join(''),save.outputHash.slice(0,16)].join('-')
    const prior=await cached(folder,stem,kind,save.previous)
    if (prior) return prior
  }
  const dir=await mkdtemp(join(folder,'.qijing-'))
  try {
    const source=join(dir,'media')
    const receipt=await receive(options,source)
    const probe=await decode(source,receipt.ext,kind,preview)
    if (!save) return probe
    if (kind==='video'&&Math.abs(probe.seconds-save.seconds)>.15) throw Error('视频时长与原任务不符。')
    const file=join(folder,stem+'.'+receipt.ext)
    // Publish only fully verified bytes. link() cannot overwrite another take.
    try { await link(source,file) } catch(e) {
      if (e.code==='EEXIST') {
        const prior=await cached(folder,stem,kind,receipt)
        if (prior) return {...prior,...probe}
      }
      throw Error('原片未能安全保存。')
    }
    return {file,...receipt,...probe,reused:false}
  } finally { await rm(dir,{force:true,recursive:true}) }
}
