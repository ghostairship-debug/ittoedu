import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { modelToProjectData, projectDataToGlxModel } from '../../../core/v2/glxDocumentModel'
import { blocksForPage, parseProject, type ProjectData } from '../../../core/v2/guolingProject'
import { restoreMatchedHtmlFields } from '../../../shared/html/v2/coeditThreeWayMerge'
import type { DocumentCommand, DocumentSnapshot } from '../../../shared/workbench/document'
import type { ElementChangeView, ElementRevertResult, ExecutionSelectionTarget } from '../../../shared/workbench/executionDesktop'
import { mergeGlxSource } from './mergeGlxSource'

type Receipt = ReturnType<DocumentSession['committedChangesSince']>[number]
type Request = { from: number; through: number } & ({ runId: string; toolOperationId?: string } | { inverseId: string })
type Plan = { fields: string[]; skipped: string[]; command?: DocumentCommand }
const unavailable = '原修改已无法定位，请查看工程历史。'

// Selection is the initial context. A whole-document grant can also produce
// real commits on other pages. Attribute only the accepted writes of this run.
function selectedPath(project: ProjectData, target: ExecutionSelectionTarget) {
  if (target.kind !== 'course-surface' && target.kind !== 'course-instance') return
  const page = project.deck.pages.find(p => p.id === target.surfaceId)
  if (!page || target.stateId && !project.canvas.states.some(s => s.pageId === page.id && s.id === target.stateId)) return
  return target.kind === 'course-surface' ? page.path : blocksForPage(project, page.id).find(b => b.id === target.instanceId)?.path
}

/** Invert confirmed fields on the latest draft. Never replay the tool or
 * replace the document with an earlier snapshot, even after a forced retry. */
export function prepareGlxRollback(session: DocumentSession, snapshot: DocumentSnapshot, request: Request): Plan {
  const receipts = session.committedChangesSince(request.from).filter(receipt => {
    if (receipt.result.revision > request.through) return false
    if ('inverseId' in request) return receipt.actor === 'human' && receipt.operationId === request.inverseId
    return receipt.actor === 'agent' && receipt.runId === request.runId
      && (!request.toolOperationId || receipt.operationId === request.toolOperationId)
  })
  if (!receipts.length) return { fields: [], skipped: [] }
  const draft = modelToProjectData(snapshot.model)
  const fields = new Set<string>(), skipped = new Set<string>()
  const sourcePaths = new Set<string>()
  function restore<T extends object>(before: T, after: T, current: T, key: keyof T, label: string) {
    if (equal(before[key], after[key])) return
    if (!equal(current[key], after[key])) { skipped.add(label); return }
    if (before[key] === undefined) delete current[key]
    else current[key] = before[key]
    fields.add(label)
  }
  type Owner = Pick<ProjectData['deck']['pages'][number], 'outlets'>
  const targetExists = (target: { pageId: string; cameraId?: string }) =>
    draft.deck.pages.some(page => page.id === target.pageId)
    && (!target.cameraId || draft.canvas.cameras.some(camera => camera.id === target.cameraId && camera.pageId === target.pageId))
  function restoreOutlets(a: Owner, b: Owner, c: Owner, label: string) {
    if (equal(a.outlets, b.outlets)) return
    const ids = new Set([...(a.outlets ?? []), ...(b.outlets ?? [])].map(link => link.id))
    for (const id of ids) {
      const before = a.outlets?.find(link => link.id === id), after = b.outlets?.find(link => link.id === id)
      if (equal(before, after)) continue
      const index = c.outlets?.findIndex(link => link.id === id) ?? -1
      const text = ids.size > 1 ? label + ' ' + id : label
      if (!equal(c.outlets?.[index], after) || before && !targetExists(before)) {
        skipped.add(text)
        continue
      }
      if (!before) {
        c.outlets!.splice(index, 1)
        if (!c.outlets!.length) delete c.outlets
      } else if (index < 0) (c.outlets ??= []).splice(a.outlets!.indexOf(before), 0, before)
      else c.outlets![index] = before
      fields.add(text)
    }
  }
  function records<T extends { id: string; path: string }>(before: T[], after: T[], current: T[],
    patch: (a: T, b: T, c: T) => void) {
    const original = new Map(before.map(item => [item.id, item]))
    const latest = new Map(current.map(item => [item.id, item]))
    for (const b of after) {
      const a = original.get(b.id), c = latest.get(b.id)
      original.delete(b.id)
      if (equal(a, b)) continue
      if (!a || !c || a.path !== b.path || c.path !== b.path) { skipped.add(b.id + ' 结构'); continue }
      patch(a, b, c)
    }
    for (const id of original.keys()) skipped.add(id + ' 结构')
  }
  function invert(receipt: Receipt) {
    if (!receipt.before || !receipt.after) throw new Error(unavailable)
    const before = modelToProjectData(receipt.before), after = modelToProjectData(receipt.after)
    records(before.canvas.blocks, after.canvas.blocks, draft.canvas.blocks, (a, b, c) => {
      if (a.pageId !== b.pageId || b.pageId !== c.pageId) { skipped.add(b.id + ' 页面'); return }
      const name = (c.name || c.id) + ' '
      for (const key of ['x', 'y', 'w', 'h', 'z'] as const)
        restore(a.frame, b.frame, c.frame, key, name + ({ x: '横坐标', y: '纵坐标', w: '宽度', h: '高度', z: '层级' })[key])
      const keys = { name: '名称', rotation: '旋转', opacity: '透明度', image: '图片样式', fit: '适配',
        sourceWidth: '原件宽度', sourceHeight: '原件高度',
        initiallyHidden: '初始显隐', hidden: '显隐', locked: '锁定', clip: '裁剪', captions: '字幕' } as const
      for (const key of Object.keys(keys) as (keyof typeof keys)[]) restore(a, b, c, key, name + keys[key])
      restoreOutlets(a, b, c, name + '互动出口')
      if (!equal(a.onClick, b.onClick)) {
        // A click can emphasize and then navigate. The target is indivisible,
        // but changing the timing by hand must not prevent undoing navigation.
        const parts = (click: typeof a.onClick) => ({
          target: click?.pageId ? { pageId: click.pageId, ...(click.cameraId && { cameraId: click.cameraId }) } : undefined,
          emphasis: click?.emphasis,
        })
        const old = parts(a.onClick), applied = parts(b.onClick), current = parts(c.onClick)
        if (old.target && !targetExists(old.target)) skipped.add(name + '单击跳转')
        else restore(old, applied, current, 'target', name + '单击跳转')
        restore(old, applied, current, 'emphasis', name + '单击强调')
        if (current.target || current.emphasis) c.onClick = { ...current.target, ...(current.emphasis && { emphasis: current.emphasis }) }
        else delete c.onClick
      }
    })
    records(before.deck.pages, after.deck.pages, draft.deck.pages, (a, b, c) => {
      const keys = { title: '标题', background: '背景', nextPageId: '跳转' } as const
      for (const key of Object.keys(keys) as (keyof typeof keys)[]) {
        if (key === 'nextPageId' && a.nextPageId && !targetExists({ pageId: a.nextPageId })) skipped.add(c.title + ' 跳转')
        else restore(a, b, c, key, c.title + ' ' + keys[key])
      }
      restoreOutlets(a, b, c, c.title + ' 互动出口')
    })
    for (const path of new Set([...Object.keys(before.files), ...Object.keys(after.files)])) {
      const a = before.files[path], b = after.files[path], c = draft.files[path]
      if (equal(a, b)) continue
      if (typeof a !== 'string' || typeof b !== 'string' || typeof c !== 'string') { skipped.add(path); continue }
      const partial = b !== c && /\.html?$/i.test(path) ? restoreMatchedHtmlFields(a, b, c) : undefined
      for (const key of partial?.skipped ?? []) skipped.add(path + ' ' + (key === 'text' ? '文字' : key))
      const restored = b === c ? a : partial?.html ?? mergeGlxSource(path, b, c, a)
      if (restored === undefined || restored === c) { skipped.add(path); continue }
      draft.files[path] = restored
      sourcePaths.add(path)
    }
  }
  for (const receipt of receipts.reverse()) invert(receipt)
  for (const path of sourcePaths) fields.add(sourcePaths.size === 1 ? '原件源码' : path + ' 原件源码')
  if (!fields.size) return { fields: [], skipped: [...skipped] }
  const { source, resources } = projectDataToGlxModel(parseProject(draft), snapshot.model)
  return { fields: [...fields], skipped: [...skipped], command: { type: 'markdown.replace', source, resources } }
}

export function rollbackDetails(plan: Plan) {
  return [...plan.fields, ...plan.skipped.map(label => '跳过 ' + label)]
}

/** Store only identifiers into the document history. Redo inverts exactly
 * what the preceding undo wrote, including the case of a partial undo. */
export class GlxChangeTracker {
  private readonly epoch: string
  private readonly from: number
  private readonly paths: (string | undefined)[]
  private request?: Request
  private undone = false
  private cached?: ElementChangeView
  private skipped: string[] = []
  constructor(private readonly session: DocumentSession, snapshot: DocumentSnapshot, private readonly targets: ExecutionSelectionTarget[]) {
    this.epoch = snapshot.epoch
    this.from = snapshot.revision
    const project = targets.length ? modelToProjectData(snapshot.model) : undefined
    this.paths = project ? targets.map(target => selectedPath(project, target)) : []
  }
  finish(runId?: string) {
    if (runId && !this.request) this.request = { runId, from: this.from, through: this.session.readIdentity().revision }
  }
  private plan(snapshot: DocumentSnapshot) {
    if (!this.request || snapshot.epoch !== this.epoch) throw new Error(unavailable)
    if (this.targets.length) {
      const project = modelToProjectData(snapshot.model)
      if (this.targets.some((target, i) => !this.paths[i] || selectedPath(project, target) !== this.paths[i]))
        throw new Error('原选区已删除或更换原件，未改动当前稿。')
    }
    return prepareGlxRollback(this.session, snapshot, this.request)
  }
  view(submissionId: string): ElementChangeView {
    const { epoch, revision } = this.session.readIdentity()
    if (this.cached?.epoch === epoch && this.cached.revision === revision) return structuredClone(this.cached)
    const view: ElementChangeView = { submissionId, epoch, revision, fields: [], state: 'none' }
    if (!this.request) return view
    try {
      const plan = this.plan(this.session.read())
      view.fields = rollbackDetails({ ...plan, skipped: [...new Set([...this.skipped, ...plan.skipped])] })
      if (view.fields.length) view.state = this.undone ? 'undone' : 'applied'
      if (!plan.command && view.fields.length) view.unavailable = '保留后续修改，' + view.fields.join('、')
      if (this.targets.length === 1) view.target = structuredClone(this.targets[0])
    } catch (error) { view.unavailable = error instanceof Error ? error.message : unavailable }
    this.cached = structuredClone(view)
    return view
  }
  async revert(submissionId: string, direction: 'undo' | 'redo'): Promise<ElementRevertResult> {
    const snapshot = await this.session.drain()
    if ((direction === 'undo') === this.undone) return { status: 'unavailable', message: '这次修改已处于所选状态。' }
    let plan: Plan
    try { plan = this.plan(snapshot) }
    catch (error) { return { status: 'unavailable', message: error instanceof Error ? error.message : unavailable } }
    if (!plan.command) return { status: 'unavailable', message: plan.skipped.length ? '保留后续修改，跳过 ' + plan.skipped.join('、') : unavailable }
    const inverseId = randomUUID()
    const result = await this.session.execute({ documentId: snapshot.documentId, epoch: this.epoch,
      baseRevision: snapshot.revision, operationId: inverseId, actor: 'human', mutation: { type: 'command', command: plan.command } })
    if (result.status !== 'applied') return { status: 'unavailable', message: 'message' in result ? result.message : unavailable }
    this.request = { inverseId, from: result.beforeRevision, through: result.revision }
    this.skipped = plan.skipped
    this.undone = direction === 'undo'
    this.cached = undefined
    return { status: 'applied', change: this.view(submissionId) }
  }
}
