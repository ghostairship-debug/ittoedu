// 仓库根目录运行 node --import tsx docs/creative-production/quality/round2/leverage/print.ts
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { DocumentHostService } from '../../../../../src/main/workbench/DocumentHostService'

async function main() {
  const original = path.resolve('docs/creative-production/quality/round2/metrics/runs')
  const input = JSON.parse(await fs.readFile(path.join(original,'RCP.json'),'utf8')).officeInputs.slice(0,3)
  const workspaceRoot = await fs.mkdtemp(path.resolve('output/q14/print-same-'))
  const files = new DocumentHostService(path.join(workspaceRoot,'host')).agentFiles
  const runId = randomUUID()
  await fs.copyFile(path.join(original,'CP.pptx'),path.join(workspaceRoot,'read.pptx'))
  const rows = []
  for (const {name,input:params} of input) {
    assert.equal(name,'office.inspect')
    const start = performance.now()
    const result = await files.executeOffice({runId,workspaceRoot,permission:'workspace'},name,{...params,path:'read.pptx'},randomUUID())
    const ms = Math.round(performance.now()-start)
    const data = result.data as any
    const pages = result.proofImages?.map(p=>p.page)
    assert.deepEqual(pages,params.preview === true ? [1,2,3] : params.preview.pages)
    rows.push({ pages, ms, engine:data.preview.engine, anchors:data.preview.pages.map((p:any)=>p.anchors.length) })
    for (const im of result.proofImages!) await fs.writeFile(path.join(workspaceRoot,rows.length+'-'+im.page+'.png'),im.bytes)
  }
  files.releaseRun(runId)
  console.log(workspaceRoot,rows)
  await fs.writeFile(path.join(workspaceRoot,'print.json'), JSON.stringify(rows,null,2)+'\n')
}
main().catch(e=>{console.error(e);process.exitCode=1})
