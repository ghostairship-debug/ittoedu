// 在仓库根目录 node --import tsx docs/creative-production/quality/round2/leverage/replay.ts
// 只回放归档的工具输入。格式化和引用位置是作者指定的，无网络或模型调用。
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { DocumentHostService } from '../../../../../src/main/workbench/DocumentHostService'
import { inspectOfficeContent } from '../../../../../src/main/workbench/office/OfficeContentService'
import type { OfficeCreateContent } from '../../../../../src/shared/workbench/officeFiles'

type Deck = Extract<OfficeCreateContent, { format: 'pptx' }>
const sources = path.resolve('docs/creative-production/quality/round2/metrics/runs')
const reference = 'creative-reference/samples/sketches/'
const read = async (file: string) => JSON.parse(await fs.readFile(file, 'utf8'))
function view(bytes: Uint8Array) {
  const file = inspectOfficeContent(bytes, 'pptx')
  assert(file.format === 'pptx')
  return file.slides.map(s => ({
    notes: s.notes,
    texts: Object.fromEntries(s.shapes.filter(v => v.text).map(v => [v.name, v.text])),
    charts: s.shapes.flatMap(v => v.chart ? [{ data: v.chart.series, book: !!v.chart.embeddedWorkbook }] : []),
    shapes: s.shapes.filter(v => v.name.startsWith('sketch-')).length,
  }))
}
async function main() {
  const home = path.resolve('output/q14')
  const dir = await fs.mkdtemp(path.join(home,'reuse-'))
  const target = path.join(dir, 'workspace')
  await fs.mkdir(target)
  const files = new DocumentHostService(path.join(dir,'host'), {}, { readOnlyFileRoots: [path.resolve(reference)] }).agentFiles
  const grant = { permission:'workspace' as const, workspaceRoot:target, runId: randomUUID() }
  const results = []
  for (const key of ['FP', 'EP']) {
    const input = (await read(path.join(sources, key + '.json'))).officeInputs[0].input
    const before = view(await fs.readFile(path.join(sources, key + '.pptx')))
    const deck: Deck = input.content
    let directLength = 0, refLength = 0
    if (key === 'FP') {
      deck.chartText = true
      const page = deck.slides[1]
      page.body![0] = page.body![0].replace('旧版 5 秒｜新版 6 秒','旧版 {{旧版.mean}} 秒｜新版 {{新版.mean}} 秒')
      page.body![1] = page.body![1].replace('旧版 5 秒｜新版 4 秒','旧版 {{旧版.median}} 秒｜新版 {{新版.median}} 秒')
      page.highlights![0].value = '{{旧版.mean}} → {{新版.mean}} 秒'
      page.highlights![1].value = '{{旧版.median}} → {{新版.median}} 秒'
      page.notes = page.notes!.replace('总共35秒，平均5秒','总共{{旧版.sum}}秒，平均{{旧版.mean}}秒')
        .replace('总共42秒，平均6秒','总共{{新版.sum}}秒，平均{{新版.mean}}秒')
        .replace('旧版中位数是5秒，新版是4秒','旧版中位数是{{旧版.median}}秒，新版是{{新版.median}}秒')
    } else {
      for (const [i, name] of ['sky', 'orbit', 'stars'].entries()) {
        const from = reference + name + '.json'
        deck.slides[i].sketchFrom = path.resolve(from)
        directLength += JSON.stringify({ sketch: await read(from) }).length
        refLength += JSON.stringify({ sketchFrom: deck.slides[i].sketchFrom }).length
      }
    }
    const start = performance.now()
    const result = await files.executeOffice(grant, 'office.create', input, randomUUID())
    const ms = Math.round(performance.now()-start)
    const saved = result.data as { saved: boolean; diagnostics: unknown[] }
    assert(saved.saved)
    assert.deepEqual(saved.diagnostics, [])
    const output = path.join(target, input.name)
    const after = view(await fs.readFile(output))
    assert.deepEqual(after.map(s=>s.charts),before.map(s=>s.charts))
    if (key === 'FP') {
      assert.equal(after[1].texts['highlight-2'], '5 → 3 秒')
      assert.match(after[1].notes!, /旧版中位数是5秒，新版是3秒/)
      assert.match(after[1].texts.body, /中位数：旧版 5 秒｜新版 3 秒/)
      assert(!JSON.stringify(after).includes('{{'))
      assert.deepEqual(after[0],before[0])
      assert.deepEqual(after[2],before[2])
    } else {
      const withoutArt = (s: typeof before[number]) => ({...s,shapes:0})
      assert.deepEqual(after.map(withoutArt),before.map(withoutArt))
      assert.deepEqual(after.map(s=>s.shapes),[32,22,21])
      for (const s of deck.slides) s.sketchFrom = path.relative(process.cwd(),s.sketchFrom!).replaceAll('\\','/')
    }
    await fs.copyFile(output, path.join(dir,key+'.pptx'))
    await fs.writeFile(path.join(dir,key+'.json'),JSON.stringify(input,null,2)+'\n')
    results.push({key,ms, ...(directLength ? {directLength,refLength}:{}), before,after})
  }
  files.releaseRun(grant.runId)
  await fs.writeFile(path.join(dir,'results.json'),JSON.stringify(results,null,2)+'\n')
  console.log(dir, results.map(({key,ms,directLength,refLength})=>({key,ms,directLength,refLength})))
}
main().catch(e=>{console.error(e);process.exitCode=1})
