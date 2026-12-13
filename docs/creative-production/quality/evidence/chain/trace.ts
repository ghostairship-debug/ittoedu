// 从仓库根目录执行 node --import tsx docs/creative-production/quality/evidence/chain/trace.ts
// 只读本次虚构题的本机试验记录。仅输出下列统计，未连接模型或打开账号配置。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeRunCheckpoint, restoreRunChanges } from '../../../../../src/main/workbench/execution/executionRunCheckpoint'
import { initialHistorySources, projectExecutionContext } from '../../../../../src/main/workbench/execution/ExecutionContextProjection'
import { modelAcceptsImages } from '../../../../../src/shared/workbench/modelProvider'
import { workflowUnfinished } from '../../../../../src/main/workbench/execution/workflowExecution'

const base = join(process.cwd(), 'output/q13')
const text = (path: string) => readFileSync(path, 'utf8')
const dirs = (path: string) => readdirSync(path, { withFileTypes: true }).filter(x => x.isDirectory()).map(x => x.name)
const words = (m: any) => Array.isArray(m?.content) ? m.content.map((part: any) => part.text ?? '').join('') : m?.content ?? ''
const known = (s: unknown) => typeof s === 'string' && /^[a-zA-Z._-]{1,48}$/.test(s) ? s : undefined
const skill = (d: any) => ({ skill: known(d?.skill), file: known(d?.path?.split('/').at(-1)), chars: d?.content?.length, truncated: d?.truncated })

function auditRun(file: string) {
  // 不调用会修复不完整尾帧的 store.read。只在内存里解码原始检查点和已提交增量。
  const checkpoint = decodeRunCheckpoint(text(file))
  const tail = file + '.' + checkpoint.generation + '.changes'
  const run = checkpoint.generation && existsSync(tail) ? restoreRunChanges(checkpoint, readFileSync(tail)).record : checkpoint.record
  const manifest = run.initialPayload
  const messages = run.messages
  const intro = words(messages[0])
  const initialUser = words(messages[run.initialUserMessageIndex ?? -1])
  const marker = '共享约定、目标、来源版本和成果如下：\n'
  const brief = run.delegatedBy && initialUser.includes(marker) ? JSON.parse(initialUser.split(marker)[1]) : null
  const injected = messages.flatMap(m => {
    const body = words(m)
    if (m.role !== 'user' || !body.startsWith('本任务明确指定的 Skill')) return []
    return [skill(JSON.parse(body.slice(body.indexOf('\n') + 1)).result?.data)]
  })
  const tools = run.tools as any[]
  const blank = tools.find(t => t.call.name === 'file.create' && t.result?.data?.course?.surfaces)?.result.data.course.surfaces[0]?.path
  const targets = tools.find(t => t.call.name === 'project.apply' && t.result?.data?.targets?.length)?.result.data.targets ?? []
  const page = (id: string) => targets.findIndex((x: any) => x.surfaceId === id) + 1 || null
  const calls = tools.flatMap((t, i) => {
    const name = t.call.name, d = t.result?.data
    if (!/^(?:skills\.|view\.|project\.apply$|file\.save$|workflow$)/.test(name)) return []
    return [{ tool: i + 1, name: known(name), origin: t.origin === 'host' ? 'host' : 'model',
      ...(t.result?.kind === 'error' ? { error: known(t.result.code) } : {}),
      ...(name === 'skills.list' ? { catalog: d?.entries?.map((x: any) => known(x.name)).filter(Boolean) } : {}),
      ...(name === 'skills.read' ? skill(d) : {}),
      ...(name === 'workflow' ? { action: known(t.call.input?.action) } : {}),
      ...(name === 'file.save' ? { saved: d?.savedRevision, current: d?.currentRevision } : {}),
      ...(name === 'project.apply' ? { newPages: d?.targets?.length, commit: known(d?.commit), revision: d?.receipt?.revision,
        ...(typeof t.call.input?.firstPage === 'string' ? { sameBlankPagePath: t.call.input.firstPage === blank,
          firstPageType: known(t.call.input.firstPage.match(/\.(html|json)$/)?.[1]), fromScript: !!t.call.input.pagesFrom } : {}),
        diagnostics: [...new Set((d?.diagnostics ?? []).map((x: any) => known(x.code)).filter(Boolean))] } : {}),
      ...(name === 'view.check' ? { status: known(d?.check?.status), steps: d?.check?.steps.map((s: any) => known(s.result?.code ?? s.expectation?.status)) } : {}) }]
  })
  const frames: any[] = []
  let last = 0
  const vision = modelAcceptsImages(run.input.selection.connection.capabilities.vision)
  for (const [q, request] of run.requests.entries()) {
    const until = request.assistantMessageIndex
    if (!vision || request.kind || request.state !== 'completed' || until === undefined) continue
    // 新观察批在后继请求受保护。只报告第一次交付，不重复累计历史图，也不输出图像字节或句柄。
    const fresh = messages.slice(last, until)
    const start = last
    last = until + 1
    if (!fresh.some(m => Array.isArray(m.content) && m.content.some((x: any) => x.type === 'image_url'))) continue
    if (run.compacted) throw new Error('该样本存在额外上下文压缩，须另核后继请求。')
    const prefix = messages.slice(0, until)
    const projected = projectExecutionContext(run.runId, prefix, run.initialMessageCount, 2, undefined,
      new Set(initialHistorySources(run).keys()), new Set(run.hostDataMessageIndexes ?? [])).messages
    for (const m of projected.slice(start)) {
      if (m.role !== 'user' || !Array.isArray(m.content)) continue
      let caption = ''
      for (const part of m.content as any[]) {
        if (part.type === 'text') { caption = part.text; continue }
        if (part.type !== 'image_url') continue
        const id = /toolCallId=([^;]+)/.exec(caption)?.[1]
        const i = id ? tools.findIndex(t => t.providerCallId === id) : -1
        const found = id && projected.find(n => n.role === 'tool' && n.tool_call_id === id)
        let labels: string[] = []
        if (found && typeof found.content === 'string') {
          const receipt = JSON.parse(found.content)
          labels = (receipt.data?.elements ?? []).map((e: any) => e.label)
        }
        const n = /check\.steps\[(\d+)\]/.exec(caption)?.[1]
        frames.push({ request: q + 1, tool: i + 1 || null, step: n === undefined ? undefined : Number(n),
          revision: Number(/revision=(\d+)/.exec(caption)?.[1]) || null, page: page(/locationId=([^;]+)/.exec(caption)?.[1] ?? ''),
          receiptCoinLabels: [2, 9].filter(num => labels.includes(num + ' 枚硬币')),
          completedWithFetch: !!request.timing?.provider?.fetchStartedAt && !!request.timing.provider.terminalEventAt })
      }
    }
  }
  return { role: run.delegatedBy ? 'child' : 'parent', status: known(run.status), profile: known(run.input.capabilityProfile),
    workflow: run.workflow && { status: known(run.workflow.status), unfinished: workflowUnfinished(run.workflow).map(id => {
      const node = run.workflow!.definition.nodes.find(n => n.id === id)
      return { tool: node?.kind === 'tool' ? known(node.call.name) : node?.kind, status: known(run.workflow!.nodes[id]?.status) }
    }) },
    sent: manifest?.delivery.status === 'sent', toolCount: manifest?.tools.length, initialBytes: manifest?.totals.serializedBytes,
    directEntryHint: intro.includes('skills.read({skill:"orchestrate-courseware"})'), injected,
    inlineMarkdownChars: (brief?.sources ?? []).filter((s: any) => s.mimeType === 'text/markdown').map((s: any) => s.text?.length ?? 0),
    userChars: initialUser.length, requests: run.requests.length, calls, frames }
}

const oauth = ['GA2', 'GB'].flatMap(name => {
  const root = join(base, 'oauth', name)
  if (!existsSync(root)) return []
  return dirs(root).filter(s => s.startsWith('freeform-')).map(s => {
    const dir = join(root, s)
    const e = JSON.parse(text(join(dir, 'evidence.json')))
    const folder = join(dir, 'profile/workbench-v2/runs')
    const records = readdirSync(folder).filter(f => /^[a-f0-9]{64}\.json$/.test(f)).map(f => auditRun(join(folder, f)))
    return { name, builtMain: e.build?.builtMain, firstContentSaveMs: e.firstFullSave && e.firstFullSave.at - e.submittedAt,
      finalSaveMs: e.requestToSavedMs, editableMs: e.requestToEditableMs, coldPages: e.cold?.pages.length, records }
  })
})
const acp = dirs(join(base, 'acp/runs')).flatMap(folder => {
  const file = join(base, 'acp/runs', folder, 'events.jsonl')
  if (!existsSync(file)) return []
  const rows = text(file).trim().split(/\r?\n/).map(x => JSON.parse(x))
  const name = rows[0].workspace
  if (!['PA','PS','WA','XA','WC','WD','WN','WR'].includes(name)) return []
  const t = Date.parse(rows.find(e => e.event === 'native-prompt')?.time)
  return [{ name, promptImages: rows.filter(r => r.event === 'image-block').length,
    selectedOfficeSkill: JSON.parse(text(join(base, 'job-' + name + '.json'))).command.includes('office-content'),
    calls: rows.filter(r => r.event === 'mcp' && ['completed','failed'].includes(r.status)).map(r => known(r.name) + (r.code ? '/' + known(r.code) : '')),
    savedMs: rows.filter(r => r.event === 'office-receipt' && r.saved).map(r => Date.parse(r.time) - t),
    parsedMs: Date.parse(rows.find(r => r.event === 'reopened')?.time) - t }]
}).sort((a, b) => a.name.localeCompare(b.name))
console.log(JSON.stringify({ oauth, acp }, null, 2))
