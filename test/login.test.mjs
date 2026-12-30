import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,rmSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

test('Mac 登录入口复用现有会话，只在确认缺失时扫码，关闭窗口和回读失败均不报成功',
  {skip:process.platform!=='darwin'},()=>{
    const root=mkdtempSync(join(tmpdir(),'login-test-'))
    try {
      const bin=join(root,'Library','Application Support','QijingPersonal','bin')
      mkdirSync(bin,{recursive:true})
      mkdirSync(join(root,'mac'))
      const source=join(root,'mac','Login.swift')
      const fixture='// Same source, newer modification time.\n#error("unexpected rebuild")'
      writeFileSync(source,fixture)
      writeFileSync(join(bin,'qijing-login.source.sha256'),createHash('sha256').update(fixture).digest('hex')+'\n')
      copyFileSync(new URL('../登录奇镜.command',import.meta.url),join(root,'登录奇镜.command'))
      symlinkSync(new URL('../check-live.mjs',import.meta.url),join(root,'check-live.mjs'))
      // A fake helper in a private HOME. All HTTP responses are local fixtures.
      writeFileSync(join(bin,'qijing-login'),[
        '#!/bin/zsh',
        'if [[ "$1" == "--read" ]]; then',
        '  if [[ "$MODE" == locked ]]; then exit 3; fi',
        '  if [[ "$MODE" == expired && ! -f "$HOME/expired" ]]; then print -rn -- old.session >&3; exit 0; fi',
        '  if [[ "$MODE" == ready || "$MODE" == offline || "$MODE" == expired || "$MODE" == unknown || ( "$MODE" == new && -f "$HOME/new" ) ]]; then',
        '    print -rn -- sample.session >&3',
        '    exit 0',
        '  fi',
        '  exit 1',
        'fi',
        'if [[ -n "$1" || -f "$HOME/$MODE" ]]; then exit 2; fi',
        'touch "$HOME/$MODE"',
        'if [[ "$MODE" == cancel ]]; then exit 1; fi',
        'exit 0'
      ].join('\n'),{mode:0o700})
      const future=new Date(Date.now()+60000)
      utimesSync(source,future,future)
      const mock=join(root,'mock.mjs')
      writeFileSync(mock,[
        'globalThis.fetch=async (url,options)=>{',
        '  if (url!=="https://qijing.kjjhz.cn/api/auth/me" || options.method!=="GET") throw Error("bad route")',
        '  if (options.headers.cookie==="qijing_session=old.session") return Response.json({error:"未登录，请先登录"},{status:401})',
        '  if (process.env.MODE==="unknown") return new Response("unknown",{status:401})',
        '  if (options.headers.cookie!=="qijing_session=sample.session" || process.env.MODE==="offline")',
        '    throw Error("private network error")',
        '  return Response.json({user:{id:"offline-user"}})',
        '}'
      ].join('\n'))
      for (const [mode,scanned,success] of [['ready',false,true],['new',true,true],['cancel',true,false],
        ['lost',true,false],['locked',false,false],['offline',false,false],['expired',true,true],['unknown',false,false]]) {
        const {status,stdout,stderr}=spawnSync('/bin/zsh',['登录奇镜.command'],{cwd:root,encoding:'utf8',
          env:{...process.env,HOME:root,MODE:mode,NODE_OPTIONS:'--import='+pathToFileURL(mock).href},timeout:12000})
        const message=stdout+stderr
        assert.equal(status===0,success,mode+' '+message)
        assert.equal(existsSync(join(root,mode)),scanned,mode)
        assert.equal(message.includes('当前通道 direct'),success,mode)
        assert.doesNotMatch(message,/(?:sample|old)\.session|private network error|offline-user|Aside/)
        if (mode==='locked') assert.match(message,/钥匙串权限/)
      }
      const locked=spawnSync(process.execPath,['check-live.mjs','--login-only'],{cwd:root,encoding:'utf8',
        env:{...process.env,HOME:root,MODE:'locked',PATH:bin,NODE_OPTIONS:'--import='+pathToFileURL(mock).href},timeout:12000})
      assert.equal(locked.status,1)
      assert.match(locked.stderr,/钥匙串权限/)
      assert.doesNotMatch(locked.stderr,/没有已保存|Aside/)
      const second=spawnSync('/bin/zsh',['-fc',
        'zmodload zsh/system && zsystem flock -t 0 -f held "$1" && /bin/zsh 登录奇镜.command',
        'test',join(bin,'login.lock')],{cwd:root,encoding:'utf8',timeout:12000,
        env:{...process.env,HOME:root,MODE:'duplicate',NODE_OPTIONS:'--import='+pathToFileURL(mock).href}})
      assert.equal(second.status,1)
      assert.match(second.stderr,/是否已打开/)
      assert.equal(existsSync(join(root,'duplicate')),false)
    } finally { rmSync(root,{recursive:true,force:true}) }
  })
