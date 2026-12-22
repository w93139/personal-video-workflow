import { fileURLToPath } from 'node:url'
// Offline planning only. Distinguish edit decisions from paid source clips.
import { readFileSync, realpathSync } from 'node:fs'

function check(ok, msg) { if (!ok) throw Error(msg) }
const positive = n => Number.isSafeInteger(n) && n > 0
const key = s => typeof s === 'string' && /^[\p{L}\p{N}_-]{1,80}$/u.test(s)
export function timeline({targetMs, assets, shots, provider = 'qijing'}) {
  check(positive(targetMs) && Array.isArray(assets) && Array.isArray(shots) && shots.length, '需要目标毫秒数、素材数组和镜头数组')
  const sources = new Map(), edits = [], ids = new Set(), requested = new Map()
  for (const a of assets) {
    check(key(a.key) && !sources.has(a.key), '素材标识非法或重复 '+a.key)
    check(['new','existing','local'].includes(a.kind) && positive(a.ms), a.key+' 需要有效类型和时长')
    const backend = a.provider ?? provider
    check(key(backend),'平台标识无效')
    if (a.kind === 'new' && backend.toLowerCase() === 'qijing') check(a.ms >= 4000 && a.ms <= 15000 && a.ms % 1000 === 0, a.key+' 奇镜新视频需要 4–15 整秒')
    sources.set(a.key, a)
  }
  let cursor = 0
  for (const {id, asset, inMs = 0, outMs, editMs, overlapMs = 0} of shots) {
    check(key(id) && !ids.has(id), '镜号非法或重复 '+id)
    ids.add(id)
    const a = sources.get(asset)
    check(a, id+' 找不到素材 '+asset)
    check(Number.isSafeInteger(inMs) && inMs >= 0 && positive(outMs) && outMs > inMs && outMs <= a.ms, id+' 源区间越界')
    const length = editMs === undefined ? outMs-inMs : editMs
    check(positive(length), id+' 成片镜长无效')
    check(Number.isSafeInteger(overlapMs) && overlapMs >= 0 && overlapMs < length &&
      (overlapMs === 0 || (edits.length && cursor-overlapMs > edits.at(-1).startMs)), id+' 相邻转场重叠无效')
    const startMs = cursor-overlapMs
    cursor = startMs+length
    edits.push({id, startMs, endMs:cursor, asset, inMs, outMs, overlapMs, speed:(outMs-inMs)/length})
    if (a.kind === 'new') requested.set(asset, {seconds:a.ms/1000, provider:a.provider ?? provider})
  }
  check(cursor === targetMs, '当前成片 '+cursor+' ms，目标 '+targetMs+' ms')
  return {durationMs:cursor, edits, videoPlan:[...requested].map(([key,{seconds,provider}])=>provider.toLowerCase() === 'qijing' ? {key,seconds} : {key,seconds,provider,needsValidation:true}),
    newVideoSeconds:[...requested.values()].reduce((sum,n)=>sum+n.seconds,0)}
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(timeline(JSON.parse(readFileSync(process.argv[2], 'utf8'))), null, 2)) }
  catch(e) { console.error(e.message); process.exitCode = 1 }
}
