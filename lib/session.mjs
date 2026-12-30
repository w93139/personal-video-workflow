import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {lstatSync} from 'node:fs'

export const loginHelper=join(homedir(),'Library','Application Support','QijingPersonal','bin','qijing-login')

// Only the companion's own interactive login is accepted. Never inspect a web
// browser profile, take a token as a tool argument, or log the helper output.
export function currentSession({strict=false}={}) {
  return readHelper('--read',strict)
}
export function checkLoginPipe() {
  return readHelper('--test-pipe')==='offline.test'
}
function readHelper(mode,strict=false) {
  function unavailable(missing=false) {
    if (mode==='--test-pipe' || (missing && !strict)) return
    const message=missing?'未安装直连登录组件，请先检查安装。':
      '无法安全读取本机直连登录，请检查登录组件和钥匙串权限，勿重复扫码。'
    throw Object.assign(Error(message),{notSubmitted:true})
  }
  if (process.platform!=='darwin') return unavailable(true)
  let info
  try { info=lstatSync(loginHelper,{throwIfNoEntry:false}) } catch { return unavailable() }
  if (!info) return unavailable(true)
  if (!info.isFile() || info.uid!==process.getuid() || (info.mode&0o022)) return unavailable()
  const result=spawnSync(loginHelper,[mode],{
    stdio:['ignore','ignore','ignore','pipe'],timeout:8000,maxBuffer:16384
  })
  const raw=result.output?.[3]
  if (result.status===1 && !result.error && !raw?.length) return
  if (result.status!==0||!raw) {
    raw?.fill(0)
    return unavailable()
  }
  const token=raw.toString('utf8')
  raw.fill(0)
  if (validSession(token)) return token
  return unavailable()
}
export function validSession(token) {
  return typeof token==='string' && token.length<=8192 && /^[a-zA-Z0-9_.-]+$/.test(token)
}
