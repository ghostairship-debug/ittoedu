// Adapter for the comparison. Inputs are the public office.create content or office.edit content.
import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { officeModelResult } from '../../../src/core/tools/officeModelResult'
import type { OfficeContentToolName } from '../../../src/core/tools/OfficeContentTools'

async function main() {
  const [command, target, source] = process.argv.slice(2)
  const workspaceRoot = process.cwd()
  const host = new DocumentHostService(path.join(workspaceRoot,'.host'),{}, {
    readOnlyFileRoots:[path.resolve(__dirname,'../../../creative-reference')],
  })
  const access = {runId:randomUUID(),permission:'workspace' as const,workspaceRoot}
  const files = host.agentFiles
  const input = source && JSON.parse((await fs.readFile(source,'utf8')).replace(/^\uFEFF/, ''))
  async function call(name: OfficeContentToolName,args:object) {
    const started=Date.now()
    const outcome=await files.executeOffice(access,name,args,randomUUID())
    const data=outcome.data as any
    const durationMs=Date.now()-started
    const log = {name,at:new Date(started).toISOString(),durationMs,saved:data.saved,status:data.status,applied:data.applied,
      diagnostics:data.diagnostics, output:path.basename(data.path), source}
    await fs.appendFile('calls.jsonl',JSON.stringify(log)+'\n')
    return { log,data }
  }
  try {
    const read = () => call('office.inspect',{path:target,preview:false})
    const action = async () => {
      if(command==='create')return call('office.create',{name:target,content:input})
      if(command==='inspect')return read()
      if(command==='edit'){
        await read()
        return call('office.edit',{path:target,content:input})
      }
      throw Error('usage: create file.pptx content.json | inspect file.pptx | edit file.pptx edits.json')
    }
    const {log,data}=await action()
    const filename=target.replace(/\.pptx$/i,'.receipt.json')
    const model=officeModelResult('office.'+command,{kind:'read',data})
    await fs.writeFile(filename,JSON.stringify(model,null,2))
    console.log(JSON.stringify({...log,receipt:filename,slides:data.inspection?.slides?.length,chartFacts:data.chartFacts}))
  } finally {files.releaseRun(access.runId)}
}
main().catch(error=>{console.error(error?.message??error);process.exitCode=1})
