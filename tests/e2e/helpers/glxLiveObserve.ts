import type { ElectronApplication } from '@playwright/test'

/** Install after choosing the isolated test workspace, before the ordinary Send click. */
export async function startObserve(app: ElectronApplication, dir: string, protocol: string): Promise<void> {
  await app.evaluate(async ({ app }, { dir, protocol }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path')
    const host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
    const service = await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService()
    const providers = load('./dist-electron/main/workbench/providers/ChatGPTResponsesProvider.js')
    const proto = (protocol === 'openai-responses' ? providers.OpenAIResponsesProvider : providers.ChatGPTResponsesProvider).prototype
    const state = globalThis as any
    state.__glxLiveObserveOff?.()
    const send = proto.streamPrepared
    if (typeof send !== 'function') throw new Error('Responses transport unavailable for observation')
    fs.mkdirSync(dir, { recursive: true })
    const hostFile = path.join(dir, 'host-events.jsonl'), wireFile = path.join(dir, 'wire.jsonl')
    for (const file of [hostFile, wireFile]) fs.appendFileSync(file, '')
    const log = (row: unknown) => fs.appendFileSync(hostFile, JSON.stringify(row) + '\n')
    const runs = new Set<string>(), deltas = new Set<string>(), names = new Map<string, string>()
    const offEvents = service.events.subscribe((event: any) => {
      const { runId, itemId, taskId, time: at, type, sequence, data } = event
      // The event schema starts with run.state. Mark the first observed event, not a fabricated provider timestamp.
      if (!runs.has(runId)) {
        runs.add(runId)
        log({ type: 'run.start', at, runId, taskId, derivedFromFirstEvent: type })
      }
      const key = runId + '/' + itemId
      if (type === 'text' || type === 'reasoning' || type === 'run.state' && data.receivedSource) {
        const delta = [key, type, data.requestId, data.phase, data.status].join('/')
        if (deltas.has(delta)) return
        deltas.add(delta)
      }
      if (data.toolName) names.set(key, data.toolName)
      log({ at, type, runId, taskId, itemId, sequence, requestId: data.requestId, name: names.get(key),
        status: data.status ?? data.saveStatus, phase: data.phase, documentId: data.documentId,
        revision: data.revision, operationId: data.operationId, jobId: data.jobId, usage: data.usage })
    })
    const locks = new Map<string, boolean>()
    const offDocuments = host.subscribeEvents((event: any) => {
      const head = event.head ?? event.snapshot
      if (!head) return
      const { documentId, epoch, revision, humanEditingBlocked: locked } = head
      if (locks.get(documentId) !== locked) {
        locks.set(documentId, locked)
        log({ type: 'lock', at: Date.now(), documentId, epoch, revision, locked })
      }
    })
    const copies = new Map<string, string>()
    const offSaves = host.subscribeSaves((save: any) => {
      const { status, time: at, documentId, epoch, saveId, currentRevision } = save
      const revision = save.savedRevision ?? save.revision, source = save.savedBinding?.path
      const type = status === 'saved' ? 'save' : status === 'saving' ? 'save.started' : 'save.failed'
      const row = { type, at, status, documentId, epoch, revision, currentRevision, saveId, path: source }
      if (status !== 'saved' || !source || path.extname(source).toLowerCase() !== '.glx') return log(row)
      const key = JSON.stringify([documentId, epoch, revision])
      let savedCopy = copies.get(key)
      if (!savedCopy) {
        savedCopy = path.join(dir, 'saved-' + String(copies.size + 1).padStart(3, '0') + '-r' + revision + '-' + saveId + '.glx')
        try {
          fs.copyFileSync(source, savedCopy, fs.constants.COPYFILE_EXCL)
          copies.set(key, savedCopy)
        } catch (error) {
          return log({ ...row, copyError: (error as NodeJS.ErrnoException).code ?? 'copy-failed' })
        }
      }
      log({ ...row, savedCopy, copiedAt: Date.now() })
    })

    // Observe the finalized body at adapter entry, never a budget probe or a credential/header.
    // Count UTF-8 JSON bytes, not billable tokens. A failed attempt may never reach the server.
    const bytes = (value: any) => value === undefined ? 0 : Buffer.byteLength(JSON.stringify(value))
    proto.streamPrepared = function (this: any, ...args: any[]) {
      const at = Date.now(), requestId = args[0].requestId
      try {
        const { body, names } = args[1], tools = (body.tools ?? []).map((t: any) =>
          ({ name: names.get(t.name) ?? t.type, bytes: bytes(t) }))
        const calls = new Map<string, string>()
        const parts = body.input.map((entry: any) => {
          if (entry.type === 'function_call') calls.set(entry.call_id, names.get(entry.name) ?? entry.name)
          const skill = entry.role === 'user' && entry.content?.[0]?.text?.startsWith('本任务明确指定的 Skill')
          const images = Array.isArray(entry.content) ? entry.content.filter((part: any) => part.type === 'input_image').length : 0
          return { type: entry.type ?? entry.role, callId: entry.call_id, name: calls.get(entry.call_id),
            taskSkill: skill || undefined, images: images || undefined, bytes: bytes(entry) }
        })
        const row = { at, requestId, model: body.model, effort: body.reasoning?.effort,
          serializedBytes: Buffer.byteLength(args[2]), instructionsBytes: bytes(body.instructions),
          toolsBytes: bytes(body.tools), inputBytes: bytes(body.input), tools, parts }
        fs.appendFileSync(wireFile, JSON.stringify(row) + '\n')
      } catch {
        try { log({ type: 'wire.observation-failed', at, requestId }) } catch { /* Never interrupt production. */ }
      }
      return Reflect.apply(send, this, args)
    }
    state.__glxLiveObserveOff = () => {
      delete proto.streamPrepared
      offEvents()
      offDocuments()
      offSaves()
      delete state.__glxLiveObserveOff
    }
  }, { dir, protocol })
}
