import { createServer, type ServerResponse } from 'node:http'
import { modelToolWireName } from '../../../src/main/workbench/providers/OpenAIChatProvider'
import { answerG20VisionCapabilityProbe } from '../../helpers/g20CapabilityProbeFixture'

export type M18Mode = 'default' | 'automatic'
type Reply = { kind: string; data?: any; result?: { status?: string } }
type Request = { model?: string; messages?: Array<{ role?: string; content?: unknown; tool_call_id?: string }>;
  tools?: Array<{ function?: { name?: string } }> }
type Step = { name: string; input: () => unknown; receipt?: (result: Reply, request: Request) => void }

export const M18_MODEL = 'fixture-m18-vision'
export const M18_MATERIAL = '# 两节科学课：叶片与光\n对象：初一。先预测叶片受光前后的变化，再观察证据并解释光合作用把光能转化为化学能。学生点击揭示后能够复述证据与结论。\n'
export const M18_PLAN = '# 教学策划\n学习对象：初一，已学植物需要水。\n目标：先预测叶片在光照下的变化，再观察证据，解释光合作用把光能转化为化学能。\n主线：预测 → 观察 → 讲解与证据解释 → 复述。\n困难：不能把揭示答案当成首次讲授；教师先解释证据，再让学生练习。\n评价：学生用证据说出光照的作用。\n依据：教师提供的两节科学课材料。假设：40 分钟课堂。\n'
export const M18_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>叶片与光</title><style>body{margin:0;font:26px sans-serif;color:#17324d;background:#f1f8ed}body>section{box-sizing:border-box;width:1280px;height:720px;padding:64px 80px}h1{font-size:48px;margin:0 0 28px}button{font:24px sans-serif;padding:12px 24px}p{max-width:930px;line-height:1.5}</style></head><body><section id="predict"><h1>先预测：叶片与光</h1><p>如果叶片接受光照，会发生什么？先说出你的预测，再到下一页观察证据。</p></section><section id="explain"><h1>观察与解释</h1><p>观察叶片受光前后的现象：光照使植物能够把光能转化为化学能。</p><button type="button" onclick="document.getElementById('conclusion').hidden=false">揭示结论</button><p id="conclusion" hidden>用观察到的证据解释结论，并再次尝试。</p></section></body></html>`
export const M18_SCRIPT = '# 讲解与操作说明\n第 1 页：教师请学生先预测，不立即显示结论。\n第 2 页：学生观察后点击揭示，教师追问证据；可刷新重试，再复述结论。\n'
export const M18_REPRESENTATION = '# 表示规划\n1. 预测页：框架 HTML 的第一段为首页，观察后添加独立的文字块。\n2. 解释页：第二段为单独网页原件，保留按钮与揭示行为。\n保留公共样式，按页查看实际效果。\n'
export const M18_PAGES = [
  { id: 'start', title: '先预测', path: 'index.html', note: '先作预测' },
  { id: 'evidence', title: '观察与解释', path: 'explain.html', note: '观察后解释' },
] as const

function requireRead(result: Reply, label: string) {
  if (result?.kind !== 'read') throw new Error(`${label}: expected Gateway read receipt, got ${JSON.stringify(result)}`)
  return result.data
}
function imageIn(request: Request) {
  const image = request.messages?.flatMap(message => Array.isArray(message.content) ? message.content as any[] : [])
    .find(part => part?.type === 'image_url')?.image_url?.url
  if (typeof image !== 'string' || !image.startsWith('data:image/png;base64,')
    || !Buffer.from(image.slice('data:image/png;base64,'.length), 'base64').subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('Actual view.observe PNG did not reach the local model')
}
function sse(model: string, delta: unknown, finish: string) {
  return `data: ${JSON.stringify({ id: `m18-${model}`, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}
function sendTool(response: ServerResponse, request: Request, step: Step, callId: string) {
  const wire = modelToolWireName(step.name)
  if (!request.tools?.some(tool => tool.function?.name === wire)) throw new Error(`Workbench request omitted ${step.name}`)
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  response.end(sse(request.model ?? M18_MODEL, { role: 'assistant', tool_calls: [{ index: 0, id: callId,
    type: 'function', function: { name: wire, arguments: JSON.stringify(step.input()) } }] }, 'tool_calls') + 'data: [DONE]\n\n')
}

/** Scripted model decisions, but every step runs through the real Electron Engine and Gateway. */
export async function startG20M18Model(mode: M18Mode) {
  const docs: Record<string, string> = {}
  let project: string, version: string, revision: number, frameSource: string
  const steps: Step[] = []
  const add = (name: string, input: () => unknown, receipt?: Step['receipt']) => steps.push({ name, input, receipt })
  const skill = (sourceId: string, contains: string, path = 'SKILL.md') => add('file.read',
    () => ({ source: 'skill', sourceId, path, limit: 64_000 }), result => {
      const data = requireRead(result, `${sourceId}/${path}`)
      if (data.status !== 'read' || data.truncated || !data.content?.includes(contains))
        throw new Error(`Incomplete skill ${sourceId}/${path}`)
    })
  const document = (path: string, content: string) => {
    add('file.write', () => ({ mode: 'create', path, content }), result => {
      if (requireRead(result, path).saved !== true) throw new Error(`FileService did not save ${path}`)
    })
    add('file.read', () => ({ path, detail: 'object', view: 'raw' }), result => {
      const data = requireRead(result, path)
      if (data.text !== content || data.truncated || !data.target) throw new Error(`Current ${path} differs from saved draft`)
      docs[path] = data.target
      if (path === '02-course-frame.html') frameSource = data.text
    })
  }
  const confirm = (question: string, files: string[], label: string) => add('ask_user', () => ({
    question, options: [{ label }, { label: '需要修改' }], responseKind: 'confirm',
    currentDraft: files.map(path => ({ target: docs[path] })),
  }), result => {
    const data = requireRead(result, question)
    if (data.status !== 'answered' || data.selected?.[0]?.label !== label || data.currentDraft?.length !== files.length)
      throw new Error(`Missing confirmation of ${files.join(', ')}`)
  })
  const applied: Step['receipt'] = result => {
    const data = requireRead(result, 'GLX change')
    if (data.status !== 'applied' || !Number.isInteger(data.revision) || data.revision <= revision)
      throw new Error(`GLX change was not applied: ${JSON.stringify(data)}`)
    revision = data.revision
  }
  skill('orchestrate-workflow', 'creation-method.md')
  add('file.read', () => ({ path: 'material.md' }), result => {
    if (requireRead(result, 'material').text !== M18_MATERIAL) throw new Error('Model did not receive actual material')
  })
  document('01-teaching-plan.md', M18_PLAN)
  if (mode === 'default') confirm('请审阅当前 01-teaching-plan.md：预测、观察、证据解释这条教学主线可以继续吗？',
    ['01-teaching-plan.md'], '确认当前教学策划')
  document('02-course-frame.html', M18_HTML)
  document('02-presentation-script.md', M18_SCRIPT)
  if (mode === 'default') confirm('请审阅工作台预览的当前 02-course-frame.html 与 02-presentation-script.md：两页体验可以继续吗？',
    ['02-course-frame.html', '02-presentation-script.md'], '确认当前框架 HTML')
  const previewAt = steps.length
  skill('build-courseware-project', 'representation-capabilities.md')
  skill('build-courseware-project', '原件', 'references/representation-capabilities.md')
  document('03-representation-plan.md', M18_REPRESENTATION)
  add('file.write', () => ({ mode: 'create', name: 'assembled.glx', kind: 'glx-v2', content: '' }), (result, request) => {
    const data = requireRead(result, 'create GLX')
    if (data.kind !== 'glx-v2' || !data.target || !Number.isInteger(data.revision)) throw new Error('No formal GLX created')
    if (!request.tools?.some(tool => tool.function?.name === modelToolWireName('project.edit')))
      throw new Error('Writable GLX did not expose project.edit')
    project = data.target
    revision = data.revision
  })
  // This authored fixture has two independent fixed-size pages. Use the frame
  // read from the workbench and retain its common styles and in-page handlers.
  const pageSource = (index: number) => {
    const [head, body] = frameSource.split('<body>')
    const sections = body?.match(/<section\b[\s\S]*?<\/section>/g)
    if (sections?.length !== M18_PAGES.length) throw new Error('Frame is missing the two authored pages')
    return head + '<body>' + sections[index] + '</body></html>'
  }
  add('file.read', () => ({ source: 'project', project, path: M18_PAGES[0].path }), result => {
    version = requireRead(result, 'initial page').version
    if (!version) throw new Error('The GLX home page has no version')
  })
  for (const [index, page] of M18_PAGES.entries()) {
    add('file.write', () => ({ source: 'project', project, path: page.path,
      ...(index === 0 ? { mode: 'replace', expectedVersion: version } : { mode: 'create' }),
      content: pageSource(index) }), applied)
  }
  add('project.edit', () => ({ operationId: 'assemble', expectedRevision: revision, operations: [
    { op: 'page.update', pageId: M18_PAGES[0].id, patch: { title: M18_PAGES[0].title } },
    { op: 'page.add', page: { id: M18_PAGES[1].id, path: M18_PAGES[1].path, title: M18_PAGES[1].title, width: 1280, height: 720 } },
  ] }), applied)
  for (const page of M18_PAGES) {
    add('view.observe', () => ({ project, path: page.path, detail: 'high' }), (result, request) => {
      const data = requireRead(result, `observe ${page.path}`)
      if (data.source !== 'isolated-published' || data.identity?.locationId !== page.id || data.identity.revision !== revision)
        throw new Error(`No current GLX capture for ${page.path}: ${JSON.stringify(data)}`)
      imageIn(request)
    })
    const notePath = `notes/${page.id}.html`
    add('file.write', () => ({ source: 'project', project, mode: 'create', path: notePath,
      content: `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:12px;font:26px sans-serif;color:#17324d;background:#fff}</style>${page.note}` }), applied)
    add('project.edit', () => ({ operationId: 'polish-' + page.id, expectedRevision: revision, operations: [
      { op: 'block.place', block: { id: 'note-' + page.id, pageId: page.id, path: notePath, frame: { x: 80, y: 620, w: 800, h: 74, z: 1 } } },
    ] }), applied)
  }
  add('file.save', () => ({ target: project }), result => {
    if (requireRead(result, 'assembled.glx').status !== 'saved') throw new Error('file.save did not return saved')
  })

  const calls: Array<{ name: string; id: string; result?: Reply }> = []
  let stepIndex = 0, previewReady = false, releasePreview!: () => void
  const previewGate = new Promise<void>(resolve => { releasePreview = resolve })
  let error: string | undefined
  const server = createServer((request, response) => { void (async () => {
    if (request.url === '/v1/models') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ data: [{ id: M18_MODEL }] })); return }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') throw new Error(`Unexpected route ${request.method} ${request.url}`)
    let raw = ''; for await (const chunk of request) raw += chunk.toString()
    const payload = JSON.parse(raw) as Request
    const probe = await answerG20VisionCapabilityProbe(payload as any)
    if (probe !== null) { response.setHeader('Content-Type', 'text/event-stream'); response.end(sse(payload.model ?? M18_MODEL, { role: 'assistant', content: probe }, 'stop') + 'data: [DONE]\n\n'); return }
    if (payload.model !== M18_MODEL) throw new Error(`Unexpected model ${payload.model}`)
    const previous = calls.at(-1)
    if (previous && !previous.result) {
      const message = payload.messages?.find(message => message.role === 'tool' && message.tool_call_id === previous.id)
      if (typeof message?.content !== 'string') throw new Error(`Missing actual tool receipt for ${previous.name}`)
      previous.result = JSON.parse(message.content)
      steps[stepIndex - 1]!.receipt?.(previous.result!, payload)
    }
    if (mode === 'automatic' && stepIndex === previewAt) {
      previewReady = true
      await previewGate
    }
    const step = steps[stepIndex]
    if (!step) {
      response.setHeader('Content-Type', 'text/event-stream')
      response.end(sse(payload.model ?? M18_MODEL, { role: 'assistant', content: '已按材料完成并保存；假设为 40 分钟课堂。' }, 'stop') + 'data: [DONE]\n\n')
      return
    }
    const id = `m18-${mode}-${stepIndex}`
    sendTool(response, payload, step, id)
    calls.push({ name: step.name, id })
    stepIndex++
  })().catch(reason => {
    error ??= reason instanceof Error ? reason.stack ?? reason.message : String(reason)
    // A failed fixture assertion cannot be fixed by provider retries.
    if (!response.headersSent) response.writeHead(400, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: error } }))
  }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { endpoint: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, calls,
    get previewReady() { return previewReady }, get error() { return error }, releasePreview,
    async close() { releasePreview(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}
