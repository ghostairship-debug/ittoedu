import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { modelToProjectData, projectDataToGlxModel } from '../../../core/v2/glxDocumentModel'
import { blocksForPage, canDropPlacement, parseProject, type ProjectData } from '../../../core/v2/guolingProject'
import { groupPath, setGroupPath } from '../../../core/v2/placementGroups'
import { restoreMatchedHtmlFields } from '../../../shared/html/v2/coeditThreeWayMerge'
import type { DocumentCommand, DocumentSnapshot } from '../../../shared/workbench/document'
import type { ElementChangeView, ElementRevertResult, ExecutionSelectionTarget } from '../../../shared/workbench/executionDesktop'
import { mergeGlxSource } from '../../../shared/html/v2/mergeGlxSource'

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
  type Destination = { pageId?: string; cameraId?: string; back?: boolean }
  const targetExists = (target: Destination) => target.back
    ? !target.pageId && !target.cameraId
    : draft.deck.pages.some(page => page.id === target.pageId)
      && (!target.cameraId || draft.canvas.cameras.some(camera => camera.id === target.cameraId && camera.pageId === target.pageId))
  function restoreNavigation<T extends { target?: Destination; disabled?: boolean }>(old: T, applied: T, current: T, name: string) {
    if (old.target && !targetExists(old.target) && !equal(old.target, applied.target)) skipped.add(name)
    else restore(old, applied, current, 'target', name)
    restore(old, applied, current, 'disabled', name + '启停')
  }
  function restoreOutlets(a: Owner, b: Owner, c: Owner, label: string) {
    if (equal(a.outlets, b.outlets)) return
    const ids = new Set([...(a.outlets ?? []), ...(b.outlets ?? [])].map(link => link.id))
    for (const id of ids) {
      const before = a.outlets?.find(link => link.id === id), after = b.outlets?.find(link => link.id === id)
      if (equal(before, after)) continue
      const index = c.outlets?.findIndex(link => link.id === id) ?? -1
      const text = ids.size > 1 ? label + ' ' + id : label
      const live = c.outlets?.[index]
      if (before && after && live) {
        const parts = ({ disabled, id: _id, ...target }: NonNullable<typeof live>) => ({ target, disabled })
        const current = parts(live)
        restoreNavigation(parts(before), parts(after), current, text)
        c.outlets![index] = { id, ...current.target, ...(current.disabled !== undefined && { disabled: current.disabled }) }
        continue
      }
      if (!equal(live, after) || before && !targetExists(before)) {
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
  function records<T extends { id: string; path?: string }>(before: T[], after: T[], current: T[],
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
  // Both initial steps and initial cameras are a page-wide choice. A newer
  // choice must protect both ends of a previous transfer.
  function initialChoice<T extends { pageId: string; id: string; initial?: boolean }>(before: T[], after: T[], current: T[]) {
    const initial = (items: T[]) => new Map(items.filter(item => item.initial).map(item => [item.pageId, item.id]))
    const old = initial(before), applied = initial(after), live = initial(current)
    return (a: T, b: T, c: T, label: string) => {
      if (a.initial === b.initial) return
      const endpoints = [old.get(c.pageId), applied.get(c.pageId)].every(id => !id || [before, after, current]
        .every(items => items.some(item => item.id === id && item.pageId === c.pageId)))
      if (endpoints && live.get(c.pageId) === applied.get(c.pageId)) restore(a, b, c, 'initial', label)
      else skipped.add(label)
    }
  }
  type Step = ProjectData['canvas']['states'][number]
  function restoreVisibility(before: ProjectData, after: ProjectData, a: Step, b: Step, c: Step, label: string) {
    if (equal(a.visibleBlockIds, b.visibleBlockIds)) return
    if (!c.visibleBlockIds && b.visibleBlockIds) { skipped.add(label); return }
    const layers = (project: ProjectData) => blocksForPage(project, c.pageId).filter(item => !item.global)
    const shown = (blocks: ReturnType<typeof layers>, step?: Step) =>
      step?.visibleBlockIds ?? blocks.filter(item => !item.initiallyHidden).map(item => item.id)
    const original = layers(before), applied = layers(after), active = layers(draft)
    const previous = shown(original, a), expected = shown(applied, b), current = shown(active, c)
    const visible = new Set(current)
    const owners = new Map([...original, ...applied, ...active].map(block => [block.id, block.stepSourceId ?? block.id]))
    const members = (ids: string[], owner: string) => new Set(ids.filter(id => owners.get(id) === owner))
    let changed = false
    // Replacing an object by its independent copy is one choice. Never show
    // both versions or hide a private copy the author has since edited.
    for (const owner of new Set(owners.values())) {
      const old = members(previous, owner), next = members(expected, owner)
      if (equal(old, next)) continue
      const conflict = !equal(next, members(current, owner)) ||
        [...old].some(id => !active.some(block => block.id === id)) ||
        [...next].some(id => {
          const copy = applied.find(block => block.id === id)
          return copy?.stepSourceId && (!equal(active.find(block => block.id === id), copy) ||
            !equal(draft.files[copy.path], after.files[copy.path]))
        })
      if (conflict) { skipped.add(label + ' ' + owner); continue }
      for (const id of next) visible.delete(id)
      for (const id of old) visible.add(id)
      changed = true
    }
    if (!changed && !equal(c.visibleBlockIds, b.visibleBlockIds)) return
    if (!a.visibleBlockIds && equal(visible, new Set(shown(active)))) delete c.visibleBlockIds
    else if (a.visibleBlockIds && equal(visible, new Set(previous))) c.visibleBlockIds = [...previous]
    else if (changed) c.visibleBlockIds = [...visible]
    else return
    fields.add(label)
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
        sourceWidth: '原件宽度', sourceHeight: '原件高度', officeView: 'Office 显示范围',
        initiallyHidden: '初始显隐', hidden: '显隐', locked: '锁定', clip: '裁剪', captions: '字幕' } as const
      for (const key of Object.keys(keys) as (keyof typeof keys)[]) restore(a, b, c, key, name + keys[key])
      if (!equal(groupPath(a), groupPath(b))) {
        if (!equal(groupPath(b), groupPath(c))) skipped.add(name + '分组')
        else { setGroupPath(c, groupPath(a)); fields.add(name + '分组') }
      }
      restoreOutlets(a, b, c, name + '互动出口')
      if (!equal(a.onClick, b.onClick)) {
        const action = name + (a.onClick?.trigger || b.onClick?.trigger || c.onClick?.trigger ? '手势' : '单击')
        if (!!b.onClick !== !!c.onClick) {
          skipped.add(action + '互动')
          return
        }
        // Trigger and drop zone form a pair, independent of the destination,
        // enabled state and emphasis. Preserve any other live placement fields.
        const parts = ({ pageId, cameraId, back, trigger, dropBlockId, disabled, emphasis, ...rest }: NonNullable<typeof a.onClick> = {}) => ({
          target: pageId || back ? { ...(pageId && { pageId }), ...(cameraId && { cameraId }), ...(back !== undefined && { back }) } : undefined,
          gesture: trigger ? { trigger, ...(dropBlockId && { dropBlockId }) } : undefined,
          disabled, emphasis, rest,
        })
        const old = parts(a.onClick), applied = parts(b.onClick), current = parts(c.onClick)
        if (!a.onClick && (applied.disabled !== current.disabled || !equal(applied.gesture, current.gesture))
          && equal(applied.target, current.target) && equal(applied.emphasis, current.emphasis)) {
          // Removing the only action would discard the author's new gesture.
          skipped.add(action + '互动')
          return
        }
        const drop = old.gesture?.dropBlockId
        if (drop && !equal(old.gesture, applied.gesture) && !draft.canvas.blocks.some(block =>
          block.id === drop && canDropPlacement(draft, c, block))) {
          skipped.add(name + '触发方式')
          if (!c.onClick) return
        } else restore(old, applied, current, 'gesture', name + '触发方式')
        restoreNavigation(old, applied, current, action + '跳转')
        restore(old, applied, current, 'emphasis', action + '强调')
        if (current.target || current.emphasis) c.onClick = { ...current.rest, ...current.target, ...current.gesture,
          ...(current.disabled !== undefined && { disabled: current.disabled }), ...(current.emphasis && { emphasis: current.emphasis }) }
        else delete c.onClick
      }
    })
    records(before.deck.pages, after.deck.pages, draft.deck.pages, (a, b, c) => {
      const keys = { title: '标题', background: '背景', nextPageId: '跳转', thumbnail: '缩略图' } as const
      for (const key of Object.keys(keys) as (keyof typeof keys)[]) {
        if (key === 'nextPageId' && a.nextPageId && !targetExists({ pageId: a.nextPageId })) skipped.add(c.title + ' 跳转')
        else if (key === 'thumbnail' && a.thumbnail?.kind === 'state' && !equal(a.thumbnail, b.thumbnail)
          && !draft.canvas.states.some(state => state.id === a.thumbnail!.id && state.pageId === c.id)) skipped.add(c.title + ' 缩略图')
        else restore(a, b, c, key, c.title + ' ' + keys[key])
      }
      if (a.flowPosition && b.flowPosition && c.flowPosition) {
        restore(a.flowPosition, b.flowPosition, c.flowPosition, 'x', c.title + ' 编排横坐标')
        restore(a.flowPosition, b.flowPosition, c.flowPosition, 'y', c.title + ' 编排纵坐标')
      } else restore(a, b, c, 'flowPosition', c.title + ' 编排位置')
      if (a.transition && b.transition && c.transition) {
        restore(a.transition, b.transition, c.transition, 'seconds', c.title + ' 转场时长')
        restore(a.transition, b.transition, c.transition, 'effect', c.title + ' 转场效果')
      } else restore(a, b, c, 'transition', c.title + ' 转场')
      restoreOutlets(a, b, c, c.title + ' 互动出口')
    })
    const stepInitial = initialChoice(before.canvas.states, after.canvas.states, draft.canvas.states)
    records(before.canvas.states, after.canvas.states, draft.canvas.states, (a, b, c) => {
      const name = '步骤 ' + c.name + ' '
      if (a.pageId !== b.pageId || b.pageId !== c.pageId) { skipped.add(name + '归属页'); return }
      restore(a, b, c, 'name', name + '名称')
      stepInitial(a, b, c, name + '初始步骤')
      restoreVisibility(before, after, a, b, c, name + '显隐')
      if (equal(a.background, b.background)) return
      const old = a.background ?? {}, applied = b.background ?? {}, current = { ...c.background }
      restore(old, applied, current, 'color', name + '背景色')
      if (old.image && old.image !== applied.image && !Object.hasOwn(draft.files, old.image) && !draft.manifest.media?.includes(old.image))
        skipped.add(name + '背景图')
      else restore(old, applied, current, 'image', name + '背景图')
      if (current.image || current.color) c.background = current
      else delete c.background
    })
    const oldCameras = before.canvas.cameras, appliedCameras = after.canvas.cameras, liveCameras = draft.canvas.cameras
    const cameraInitial = initialChoice(oldCameras, appliedCameras, liveCameras)
    records(oldCameras, appliedCameras, liveCameras, (a, b, c) => {
      const name = '镜头 ' + c.name + ' '
      if (a.pageId !== b.pageId || b.pageId !== c.pageId) { skipped.add(name + '归属页'); return }
      restore(a, b, c, 'name', name + '名称')
      restore(a, b, c, 'seconds', name + '时长')
      restore(a, b, c, 'easing', name + '缓动')
      cameraInitial(a, b, c, name + '初始镜头')
      if (a.viewport && b.viewport && c.viewport) {
        for (const key of ['x', 'y', 'w', 'h'] as const)
          restore(a.viewport, b.viewport, c.viewport, key, name + ({ x: '横坐标', y: '纵坐标', w: '宽度', h: '高度' })[key])
      } else if (a.blockId !== b.blockId || !equal(a.viewport, b.viewport)) {
        if (b.blockId !== c.blockId || !equal(b.viewport, c.viewport)
          || a.blockId && !blocksForPage(draft, a.pageId).some(block => block.id === a.blockId)) skipped.add(name + '取景目标')
        else {
          restore(a, b, c, 'blockId', name + '取景目标')
          restore(a, b, c, 'viewport', name + '取景目标')
        }
      }
    })
    const order = (cameras: typeof oldCameras) => cameras.map(camera => camera.id)
    const oldOrder = order(oldCameras), appliedOrder = order(appliedCameras)
    if (!equal(oldOrder, appliedOrder) && equal([...oldOrder].sort(), [...appliedOrder].sort())) {
      if (!equal(order(liveCameras), appliedOrder)) skipped.add('镜头顺序')
      else {
        const current = new Map(liveCameras.map(camera => [camera.id, camera]))
        draft.canvas.cameras = oldOrder.map(id => current.get(id)!)
        fields.add('镜头顺序')
      }
    }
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
