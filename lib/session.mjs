import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {lstatSync} from 'node:fs'

export const loginHelper=join(homedir(),'Library','Application Support','QijingPersonal','bin','qijing-login')

// Only the companion's own interactive login is accepted. Never inspect a web
// browser profile, take a token as a tool argument, or log the helper output.
export function currentSession() {
  return readHelper('--read')
}
export function checkLoginPipe() {
  return readHelper('--test-pipe')==='offline.test'
}
function readHelper(mode) {
  if (process.platform!=='darwin') return
  const info=lstatSync(loginHelper,{throwIfNoEntry:false})
  if (!info?.isFile() || info.uid!==process.getuid() || (info.mode&0o022)) return
  const result=spawnSync(loginHelper,[mode],{
    stdio:['ignore','ignore','ignore','pipe'],timeout:8000,maxBuffer:16384
  })
  const raw=result.output?.[3]
  if (result.status!==0||!raw) return
  const token=raw.toString('utf8')
  raw.fill(0)
  if (validSession(token)) return token
}
export function validSession(token) {
  return typeof token==='string' && token.length<=8192 && /^[a-zA-Z0-9_.-]+$/.test(token)
}
