import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import { readFileSync,writeFileSync,mkdirSync } from 'node:fs'
const client=new Client({name:'qijing-local-check',version:'2.4.1'})
await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./server.mjs',import.meta.url))]}))
try {
  const [name,args]=process.argv.slice(2)
  if (!name) console.log(client.getServerVersion(),(await client.listTools()).tools.map(t=>t.name))
  else {
    const input=JSON.parse(args==='-'?readFileSync(0,'utf8'):args||'{}')
    const out=await client.callTool({name,arguments:input},undefined,{timeout:180000})
    const report=name==='review_media'&&!out.isError?JSON.parse(out.content[0].text):null
    const folder=report?.reviewId?'验收/审核-'+report.reviewId:'验收'
    console.log(report?JSON.stringify({...report,previewDirectory:folder}):out.content[0].text)
    if (out.content.length>1 && (process.argv[4]==='--preview'||report)) {
      mkdirSync(folder,{recursive:true,mode:0o700})
      for (const [i,item] of out.content.slice(1).entries()) {
        if (item.type==='image' && item.mimeType==='image/jpeg') writeFileSync(folder+'/预览'+(i+1)+'.jpg',Buffer.from(item.data,'base64'),{mode:0o600})
      }
    }
    if (out.isError) process.exitCode=1
  }
} finally { await client.close() }
