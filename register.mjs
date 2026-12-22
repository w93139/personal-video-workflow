import { execFileSync,spawnSync } from 'node:child_process'
import { mkdirSync,realpathSync,lstatSync,symlinkSync,accessSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const root=realpathSync(import.meta.dirname)
const codex=(...args)=>execFileSync('codex',['mcp',...args],{encoding:'utf8'})
const servers=[['qijing-personal','server.mjs'],['goodcase','goodcase.mjs']]
const source=join(root,'skills','goodcase-qijing')
const skills=join(homedir(),'.agents','skills'), link=join(skills,'goodcase-qijing')
const existing=lstatSync(link,{throwIfNoEntry:false})
accessSync(join(source,'SKILL.md'))
if (existing && (!existing.isSymbolicLink() || realpathSync(link)!==source)) throw Error('已有同名 Skill，保留原状。请先检查 '+link)
const installed=JSON.parse(codex('list','--json'))
function check(c,file) {
  const t=c.transport
  if (!c.enabled || t.type!=='stdio' || t.args?.length!==1 || realpathSync(t.args[0])!==file || c.enabled_tools || c.disabled_tools?.length)
    throw Error(c.name+' 已有不同配置，保留原状。请先核对原路径和权限。')
  if (spawnSync(t.command,['-e','if(Number(process.versions.node.split(".")[0])<24 || !require("node:sqlite").DatabaseSync)process.exit(1)'],{timeout:5000}).status!==0)
    throw Error(c.name+' 的 Node 环境需要检查。')
}
const missing=[]
for (const [name,entry] of servers) {
  const file=join(root,entry)
  accessSync(file)
  const current=installed.find(c=>c.name===name)
  if (current) check(current,file)
  else missing.push([name,file])
}
for (const [name,file] of missing) codex('add',name,'--',process.execPath,file)
for (const [name,entry] of servers) check(JSON.parse(codex('get',name,'--json')),join(root,entry))
mkdirSync(skills,{recursive:true})
if (!existing) symlinkSync(source,link,'dir')
console.log('已核对 goodcase、qijing-personal 和 goodcase-qijing。')
