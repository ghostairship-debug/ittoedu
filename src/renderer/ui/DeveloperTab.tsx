import { componentContainers } from '../../shared/contracts/component-platform/project'
import { FitRow } from './FitRow'
import { ProgramRootPanel } from './ProgramRootPanel'
import { resolveWorkspaceRoute } from './workspaces/WorkspaceRouteContext'
import { Braces, Code2, CopyPlus, Play, ShieldCheck, WandSparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ComponentEdit, ComponentInstance, CourseProjectV10 } from '../../shared/contracts/component-platform'
import { componentDataEdits, type ComponentDataTarget } from '../../core/course/componentDataEdits'
import { componentInstanceSchema, componentDefinitionSchema } from '../../shared/contracts/component-platform/schema'
import { interactionRuleSchema } from '../../shared/interactionSchema'
import { ComponentSourceEditor, independentComponentSourceEdits } from '../components/ComponentSourceEditor'
import { ComponentSourcesEditor } from './ComponentSourcesEditor'
import { useEditorStore, selectEditingScope } from '../store/editorStore'
import type { CapturedComponentOperation, CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { CourseV10DocumentBridge } from '../documents/CourseV10DocumentBridge'
import { isCourseComponentInputFailure, settleCourseComponentInput, type CourseComponentInputFailure } from '../documents/CourseV10DocumentBridge'
import type { DocumentOperationResult } from '../../shared/workbench/document'
import { resolveComponentPresentation } from '../../shared/contracts/component-platform/project'
import { notifyCourseDrafts, registerCourseDraftProvider, type AdvancedDraftIssue, type AdvancedDraftRecovery } from '../authoring/courseDraftLifecycle'
import { componentInteractionView, componentRuleEdits } from '../interactions/componentInteractionAuthoring'
import { replaceCourseNetworkDeclaration, type CourseNetworkDeclaration } from '../course/courseLogicAuthoringCommands'
import { loadBuiltinComponentSource } from '../../core/components/source/builtinSources'
import { applyComponentOperation } from '../../core/drivers/courseV10Operations'
import { equalComponentValue } from '../../shared/componentValue'

type DeveloperSection = 'runtime' | 'object' | 'rules' | 'component'
type JsonDraftContext = { kind: 'network' } | { kind: 'object'; instanceId: string } | { kind: 'definition'; definitionId: string }
  | { kind: 'rule'; surfaceId: string; global: boolean; ruleId: string }
type ApplyDraft = ((raw: string) => Promise<DocumentOperationResult | void>) & { target?: CapturedCourseTarget; context?: JsonDraftContext; baseline?: string; matches?(raw: string): boolean }
const errorMessage = (error: unknown) => {
  if (error instanceof SyntaxError) return 'JSON 不完整或格式有误，请检查引号、逗号和括号；原输入已保留。'
  const issues = (error as { issues?: { path: (string | number)[]; message: string }[] })?.issues
  if (Array.isArray(issues) && issues.length) return `请修正 ${issues[0].path.join('.') || 'JSON 内容'}：${issues[0].message}；原输入已保留。`
  return error instanceof Error ? error.message : String(error)
}
type CodeDraft = { key: string; value: string; binding: { apply: ApplyDraft; version: number } | null;
  busy: boolean; composing: boolean; message: string | null; listeners: Set<() => void>; pending?: Promise<boolean>; blocked?: string; baseline?: string; resumeRequired?: boolean; active?: boolean; activeOwner?: { isCurrent(key: string): boolean }; failure?: CourseComponentInputFailure }
const codeDrafts = new WeakMap<object, Map<string, CodeDraft>>()
const codeBridges = new WeakMap<object, CourseV10DocumentBridge>()
function publishCodeDraft(owner: object, draft: CodeDraft) {
  for (const notify of draft.listeners) notify()
  const bridge = codeBridges.get(owner)
  if (bridge) notifyCourseDrafts(bridge)
}
function parkCodeDraft(owner: object, draft: CodeDraft, detached = false) {
  draft.active = false
  if (detached && draft.composing) { draft.resumeRequired = true; draft.composing = false }
  if (!draft.composing) draft.activeOwner = undefined
  publishCodeDraft(owner, draft)
}
function codeDraftDirty(draft: CodeDraft): boolean { return Boolean(draft.binding || draft.busy || draft.composing || draft.blocked) }
function consumeAppliedCodeDraft(owner: object, draft: CodeDraft, previous: ApplyDraft): boolean {
  const bridge = codeBridges.get(owner)
  if (!bridge || !previous.target || !previous.context) return false
  const current = bridge.captureTarget(previous.target.documentId, true), target = { ...current,
    surfaceId: previous.target.surfaceId, activeStateId: previous.target.activeStateId,
    editingProject: resolveComponentPresentation(current.project, previous.target.surfaceId, previous.target.activeStateId) }
  const fresh = captureDeveloperJsonSession(bridge, target, previous.context)
  if (!fresh.matches?.(draft.value) && !jsonEqual(draft.value, fresh.baseline ?? '')) return false
  draft.binding = null; draft.baseline = fresh.baseline; draft.active = false; draft.failure = undefined; draft.message = '修改已应用到课件。'
  return true
}
async function applyCodeDraft(owner: object, draft: CodeDraft): Promise<boolean> {
  if (draft.pending) return draft.pending
  const binding = draft.binding
  if (!binding) return !draft.composing
  if (draft.composing || draft.blocked || draft.resumeRequired) {
    if (!draft.composing) draft.active = false
    draft.message = draft.blocked ?? (draft.resumeRequired ? '上次输入尚未结束；原输入已恢复，请继续编辑后保存。' : '输入法组合尚未结束；原输入已保留。'); publishCodeDraft(owner, draft); return false
  }
  const version = binding.version
  draft.busy = true
  const pending = (async () => {
    await Promise.resolve()
    try {
      if (draft.failure) {
        const outcome = await draft.failure.resolveInput('retry')
        if (outcome === 'pending') { draft.active = false; draft.message = '上次应用的结果尚待确认；JSON原稿仍保留，可稍后重试。'; return false }
        draft.failure = undefined
        if (outcome === 'applied') {
          if (consumeAppliedCodeDraft(owner, draft, binding.apply)) return true
          draft.active = false; draft.blocked = '上次修改已应用，当前内容又有变化；此稿仍保留，可复制核对后放弃旧稿并继续。'
          draft.message = draft.blocked; return false
        }
      }
      if (draft.baseline !== undefined && jsonEqual(draft.value, draft.baseline)) {
        draft.binding = null; draft.message = '内容未改变，无需写入历史。'; return true
      }
      const result = await binding.apply(draft.value)
      if (draft.binding === binding && binding.version === version) { draft.binding = null; draft.active = false }
      draft.message = result?.status === 'applied' ? '修改已应用到课件，可撤回。' : result?.status === 'unchanged' || draft.value === draft.baseline
        ? '内容未改变，无需写入历史。' : '修改已应用到课件。'
      return !draft.binding
    } catch (error) {
      draft.active = false
      if (isCourseComponentInputFailure(error)) {
        draft.failure = error
        try {
          if (await settleCourseComponentInput(error) === 'applied') {
            if (consumeAppliedCodeDraft(owner, draft, binding.apply)) return true
            draft.message = '上次修改已确认应用；待核对的JSON输入仍保留。'
            return false
          }
        } catch { /* Raw input and its exact resolver remain with this draft. */ }
      }
      if (draft.binding === binding) draft.message = `未应用：${errorMessage(error)}`
      return false
    }
    finally { draft.busy = false; draft.pending = undefined; publishCodeDraft(owner, draft) }
  })()
  draft.pending = pending; publishCodeDraft(owner, draft)
  return pending
}
function codeLifecycle(bridge: CourseV10DocumentBridge, cache: Map<string, CodeDraft>) {
  codeBridges.set(bridge, bridge)
  registerCourseDraftProvider(bridge, 'json', {
    hasDirty: documentId => [...cache.values()].some(draft => codeDraftDirty(draft) && (!documentId || draft.binding?.apply.target?.documentId === documentId)),
    async prepare(documentId, mode = 'apply') {
      const issues: AdvancedDraftIssue[] = []
      for (const draft of cache.values()) if (draft.binding?.apply.target?.documentId === documentId && codeDraftDirty(draft) && (draft.active || draft.pending || draft.composing)) {
        if (draft.active && draft.activeOwner && !draft.activeOwner.isCurrent(draft.key)) parkCodeDraft(bridge, draft)
        const binding = draft.binding, target = binding.apply.target!
        if (draft.composing) issues.push({ documentId, epoch: target.epoch, message: 'JSON输入法组合尚未结束；原输入已保留。' })
        else if (!draft.active && !draft.pending) continue
        else if (!await applyCodeDraft(bridge, draft)
          && (mode === 'apply' || draft.binding !== binding || !codeDraftDirty(draft) || draft.composing || draft.pending))
          issues.push({ documentId, epoch: target.epoch, message: draft.message ?? 'JSON草稿尚未应用。' })
      }
      return issues
    },
    preserve(documentId) {
      return [...cache.values()].flatMap(draft => {
        const apply = draft.binding?.apply, target = apply?.target
        if (!apply?.context || !target || target.documentId !== documentId || !codeDraftDirty(draft)) return []
        return [{ kind: 'json', documentId, epoch: target.epoch, projectId: target.project.id, key: JSON.stringify([apply.context, target.surfaceId, target.activeStateId]),
          payload: { projectId: target.project.id, context: apply.context, raw: draft.value, baseline: draft.baseline ?? apply.baseline ?? '',
            surfaceId: target.surfaceId, activeStateId: target.activeStateId, message: draft.message, composing: draft.composing || Boolean(draft.resumeRequired) } } satisfies AdvancedDraftRecovery]
      })
    },
    restore(documentId, record) {
      const saved = record.payload as unknown as { projectId?: string; context: JsonDraftContext; raw: string; baseline: string; surfaceId: string | null; activeStateId: string | null; composing: boolean }
      const fresh = bridge.captureTarget(documentId), target = { ...fresh, surfaceId: saved.surfaceId, activeStateId: saved.activeStateId,
        editingProject: resolveComponentPresentation(fresh.project, saved.surfaceId, saved.activeStateId) }
      if (saved.projectId && saved.projectId !== target.project.id) throw new Error('JSON 恢复稿属于原工程，原输入已保留。')
      const apply = captureDeveloperJsonSession(bridge, target, saved.context)
      const key = developerJsonKey(target, saved.context)
      const existing = cache.get(key)
      if (existing?.binding || existing?.busy || existing?.composing) return
      if (apply.matches?.(saved.raw) || jsonEqual(saved.raw, apply.baseline ?? '')) {
        if (existing) { Object.assign(existing, { value: saved.raw, baseline: apply.baseline, binding: null, active: false,
          blocked: undefined, resumeRequired: undefined, failure: undefined, message: null }); for (const notify of existing.listeners) notify() }
        return 'consumed' as const
      }
      const blocked = jsonEqual(saved.baseline, apply.baseline ?? '') ? undefined : 'JSON 基线已改变；原输入已恢复，请检查当前内容或放弃草稿后继续。'
      // Restore in place so an already-mounted textarea keeps observing the same owner.
      const draft: CodeDraft = existing ?? { key, value: '', binding: null, busy: false, composing: false, message: null, listeners: new Set() }
      Object.assign(draft, { value: saved.raw, binding: { apply, version: 1 }, busy: false, composing: false,
        baseline: saved.baseline, blocked, resumeRequired: saved.composing, active: false,
        message: blocked ?? (saved.composing ? '上次输入尚未结束；原输入已恢复，请继续编辑后保存。' : '已恢复 JSON 原输入；尚未自动应用。') })
      cache.set(key, draft)
      for (const notify of draft.listeners) notify()
    },
    release(documentId) {
      for (const [key, draft] of cache) if (draft.binding?.apply.target?.documentId === documentId || JSON.parse(key)[0] === documentId) {
        draft.binding = null; draft.composing = false; draft.busy = false; draft.blocked = undefined; draft.resumeRequired = undefined; draft.message = null
        cache.delete(key)
        for (const notify of draft.listeners) notify()
      }
    },
  })
}
function jsonEqual(left: string, right: string): boolean {
  try { return equalComponentValue(JSON.parse(left), JSON.parse(right)) } catch { return left === right }
}
function developerJsonKey(target: CapturedCourseTarget, context: JsonDraftContext): string {
  return JSON.stringify([target.documentId, target.epoch, context, context.kind === 'object' ? target.activeStateId : null])
}
function captureDeveloperJsonSession(bridge: CourseV10DocumentBridge, target: CapturedCourseTarget, context: JsonDraftContext): ApplyDraft {
  let initial: ComponentEdit[], baseline: unknown, plan: (raw: string) => ComponentEdit[]
  if (context.kind === 'object') {
    const current = target.editingProject.instances[context.instanceId]
    if (!current) throw new Error('对象已经不存在，原输入已保留。')
    const dataTarget = { surfaceId: target.surfaceId, stateId: target.activeStateId, instanceId: current.id }
    initial = componentObjectJsonEdits(target.project, dataTarget, current, current); baseline = current
    plan = raw => componentObjectJsonEdits(target.project, dataTarget, current, componentInstanceSchema.parse(JSON.parse(raw)))
  } else if (context.kind === 'definition') {
    const current = target.project.definitions[context.definitionId]
    if (!current) throw new Error('组件定义已不存在，原输入已保留。')
    initial = [{ type: 'definition.set', definition: current }]; baseline = current
    plan = raw => { const next = componentDefinitionSchema.parse(JSON.parse(raw)); if (next.id !== current.id) throw new Error('共享定义身份不可修改。'); return [{ type: 'definition.set', definition: next }] }
  } else if (context.kind === 'network') {
    baseline = target.project.logic?.network ?? { connectOrigins: [] }
    const create = (raw: unknown) => {
      const result = replaceCourseNetworkDeclaration(target.project, { projectId: target.project.id, baseRevision: target.project.revision }, raw as CourseNetworkDeclaration)
      if (!result.ok) throw new Error(result.reason)
      return result.edits
    }
    initial = create(baseline); plan = raw => create(JSON.parse(raw))
  } else {
    const current = componentInteractionView(target.project, context.surfaceId, context.global)
    baseline = current.rules.find(rule => rule.id === context.ruleId)
    if (!baseline) throw new Error('规则已不存在，原输入已保留。')
    initial = componentRuleEdits(target.project, current.target, current.rules)
    plan = raw => { const next = interactionRuleSchema.parse(JSON.parse(raw)); if (next.id !== context.ruleId) throw new Error('规则 ID 不可修改');
      return componentRuleEdits(target.project, current.target, current.rules.map(rule => rule.id === context.ruleId ? next : rule)) }
  }
  const command = bridge.capture(initial, target)
  const apply: ApplyDraft = async raw => {
    const planned = bridge.capture(plan(raw), target)
    const next: CapturedComponentOperation = { ...planned, documentId: command.documentId, epoch: command.epoch,
      expected: [...new Map([...command.expected, ...planned.expected].map(expected => [JSON.stringify(expected.path), expected])).values()] }
    return bridge.editCaptured(next)
  }
  return Object.assign(apply, { target, context, baseline: JSON.stringify(baseline, null, 2), matches: (raw: string) => {
    try {
      // The same field planner may materialize defaults absent from raw JSON.
      // Check its current no-op semantics instead of comparing only source shape.
      const { documentId: _documentId, epoch: _epoch, ...operation } = bridge.capture(plan(raw), target)
      return equalComponentValue(applyComponentOperation(target.project, operation, target.resources), target.project)
    } catch { return false }
  } })
}

/** Frozen application callback owns its original capture through selection changes and late ACK. */
export function CodeDocumentEditor({ title, description, value, bindingKey, language = 'json', readOnly = false,
  capture, draftOwner, applyLabel = '校验并应用' }: {
  title: string; description: string; value: string; bindingKey: string; language?: 'json' | 'javascript'
  readOnly?: boolean; capture?(): ApplyDraft; draftOwner?: object; applyLabel?: string
}) {
  const [, refresh] = useState(0)
  const localOwner = useRef<object>({}), owner = draftOwner ?? localOwner.current
  let cache = codeDrafts.get(owner)
  if (!cache) { cache = new Map(); codeDrafts.set(owner, cache) }
  if (draftOwner && 'captureTarget' in draftOwner && 'editCaptured' in draftOwner && !codeBridges.has(owner)) codeLifecycle(draftOwner as CourseV10DocumentBridge, cache)
  const fresh = (): CodeDraft => ({ key: bindingKey, value, baseline: value, binding: null, busy: false, composing: false, message: null, listeners: new Set() })
  const getDraft = () => { let draft = cache!.get(bindingKey); if (!draft) { draft = fresh(); cache!.set(bindingKey, draft) } return draft }
  const current = useRef(getDraft())
  const panel = useRef<HTMLElement>(null)
  const currentKey = useRef(bindingKey); currentKey.current = bindingKey
  const inputOwner = useRef({ isCurrent: (candidate: string) => currentKey.current === candidate && current.current.key === candidate && Boolean(panel.current?.isConnected)
    && !panel.current?.closest('[hidden],[inert],details:not([open])') })
  if (!current.current.composing && current.current.key !== bindingKey) current.current = getDraft()
  const draft = current.current, stale = !!draft.binding && draft.key !== bindingKey
  const render = () => publishCodeDraft(owner, draft)
  useEffect(() => {
    const notify = () => refresh(version => version + 1)
    draft.listeners.add(notify)
    return () => {
      draft.listeners.delete(notify)
      if (draft.activeOwner !== inputOwner.current) return
      parkCodeDraft(owner, draft, true)
    }
  }, [draft])
  useEffect(() => { if (!draft.binding && !draft.busy && draft.key === bindingKey) { draft.value = value; draft.baseline = value; render() } }, [draft, bindingKey, value])
  const begin = () => {
    draft.active = true; draft.activeOwner = inputOwner.current
    if (!draft.binding && capture) { draft.binding = { apply: capture(), version: 0 }; draft.baseline = draft.binding.apply.baseline ?? value }
    return draft.binding
  }
  const change = (raw: string) => {
    try { const binding = begin(); if (binding) binding.version++; draft.value = raw; draft.resumeRequired = false; draft.message = null; render() }
    catch (error) { draft.message = errorMessage(error); render() }
  }
  const apply = async (acceptRetained = false) => {
    if (draft.busy || draft.composing) return
    if (acceptRetained) draft.resumeRequired = false
    let binding: NonNullable<CodeDraft['binding']>
    try { const started = begin(); if (!started) return; binding = started } catch (error) { draft.message = errorMessage(error); render(); return }
    void binding
    await applyCodeDraft(owner, draft)
  }
  return <section ref={panel} className="developer-card">
    <div className="developer-card__heading"><div><strong>{title}</strong><span>{description}</span></div><code>{language === 'json' ? 'JSON' : 'JS'}</code></div>
    <textarea className="developer-code-editor" aria-label={title} value={draft.value} readOnly={readOnly || draft.busy} wrap="off" spellCheck={false}
      onChange={event => change(event.target.value)} onKeyDownCapture={event => { if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) event.stopPropagation() }}
      onBlur={event => { if (!event.currentTarget.closest('section')?.contains(event.relatedTarget as Node | null) && draft.binding) void apply() }}
      onCompositionStart={() => { try { begin(); draft.composing = true; render() } catch (error) { draft.message = errorMessage(error); render() } }}
      onCompositionEnd={() => { setTimeout(() => {
        if (current.current !== draft || draft.activeOwner !== inputOwner.current || !draft.listeners.size) return
        draft.composing = false; draft.resumeRequired = false
        if (!inputOwner.current.isCurrent(draft.key)) { parkCodeDraft(owner, draft); return }
        render(); void apply()
      }, 0) }} />
    {!readOnly && <FitRow className="developer-card__actions">
      {language === 'json' && <button className="secondary-button" disabled={draft.composing || draft.busy} onClick={() => {
        try { change(JSON.stringify(JSON.parse(draft.value), null, 2)) } catch (error) { draft.message = `格式化失败：${errorMessage(error)}`; render() }
      }}><WandSparkles size={13} />格式化</button>}
      {capture && <button className="primary-button" disabled={draft.composing || draft.busy} onClick={() => void apply(true)}><ShieldCheck size={13} />{applyLabel}</button>}
      <button className="secondary-button" disabled={draft.composing || draft.busy} onClick={() => { void (async () => {
        const next = fresh(), valueAtStart = draft.value, bindingAtStart = draft.binding, version = draft.binding?.version
        draft.busy = true; render()
        try {
          if (draft.failure) {
            const outcome = await draft.failure.resolveInput('cancel')
            if (outcome === 'pending') { draft.message = '上次应用的结果尚待确认；JSON原稿仍保留，请稍后重试。'; return }
            draft.failure = undefined
          }
          if (draft.value !== valueAtStart || draft.binding !== bindingAtStart || draft.binding?.version !== version) {
            draft.message = '处理期间又有新输入；JSON原稿仍保留。'; return
          }
          cache!.delete(draft.key); cache!.set(next.key, next)
          if (current.current === draft) current.current = next
        } catch (error) { draft.message = errorMessage(error) }
        finally { draft.busy = false; render() }
      })() }}>放弃草稿</button>
    </FitRow>}
    {stale && <p role="status" data-testid="code-document-stale">草稿属于原文档与原对象；应用仍只提交捕获的目标。</p>}
    {draft.message && <p className="developer-card__message" role="status">{draft.message}</p>}
  </section>
}

export function componentObjectJsonEdits(project: CourseProjectV10, target: ComponentDataTarget, current: ComponentInstance, next: ComponentInstance): ComponentEdit[] {
  if (next.id !== current.id || next.definitionId !== current.definitionId) throw new Error('对象身份和定义不可在对象 JSON 中修改。')
  if (JSON.stringify(next.childIds ?? []) !== JSON.stringify(current.childIds ?? [])) throw new Error('请通过图层与组合操作修改子对象顺序。')
  if (current.frame && !next.frame) throw new Error('请通过对象布局入口修改 frame；对象 JSON 不支持删除 frame。')
  return [
    ...componentDataEdits(project, target, { kind: 'replace', data: next.data }),
    { type: 'style.set', instanceId: current.id, path: [], value: next.style ?? {} },
    ...(next.frame ? [{ type: 'frame.set' as const, instanceId: current.id, frame: next.frame }] : []),
    { type: 'instance.patch', instanceId: current.id, patch: { name: next.name ?? current.name ?? '', visible: next.visible ?? true,
      locked: next.locked ?? false, playbackInitialVisibility: next.playbackInitialVisibility ?? 'inherit', visibility: next.visibility ?? null } },
    { type: 'implementation.set', instanceId: current.id, implementation: next.implementationOverride ?? null },
    { type: 'attachments.set', instanceId: current.id, attachments: next.attachments ?? [] },
    { type: 'instance.flowPlacement.set', instanceId: current.id, flowPlacement: next.flowPlacement ?? null },
    { type: 'instance.flowLayout.set', instanceId: current.id, flowLayout: next.flowLayout ?? null },
  ]
}
const runtimeSource = `export default {
  mount({ instance, scope }) {
    // 使用 scope.events / scope.state；作者 data 不会被运行状态覆盖。
    if (scope.isActive()) scope.state.set('started', true);
    let task;
    const startMotion = () => {
      task?.cancel();
      const attachment = instance.attachments?.find(item => item.target.kind === 'instance');
      const motion = attachment && scope.target(attachment.target)?.motion;
      task = motion?.replace('lesson-motion', async context => {
        if (context.reducedMotion) return;
        while (!context.signal.aborted) {
          const frame = await context.nextFrame();
          if (!frame) return;
          const t = Math.min(frame.elapsed / 800, 1);
          const x = Math.sin(t * Math.PI * 4) * (1 - t) * 32;
          // 作者变换后叠加局部增量；await 确认宿主实际应用。
          if (!await context.write({ transform: 'translateX(' + x + 'px)' })) return;
          if (t === 1) return;
        }
      });
    };
    const off = scope.events.subscribe('__runtime.playing', playing => { if (playing) startMotion(); });
    startMotion();
    scope.cleanup(off); scope.cleanup(() => task?.cancel());
    return { update(next) { instance = next; startMotion(); }, dispose() { off(); task?.cancel(); } };
  }
};`

export function DeveloperTab() {
  const view = useEditorStore(state => state.courseView), kernel = useEditorStore(state => state.courseKernel)
  const setCanvasMode = useEditorStore(state => state.setCanvasMode), report = useEditorStore(state => state.setError)
  const defaultScope = useEditorStore(selectEditingScope)
  const [scope, setScope] = useState<'scene' | 'global'>(defaultScope)
  const [section, setSection] = useState<DeveloperSection>('runtime'), [ruleId, setRuleId] = useState('')
  const [visitedSources, setVisitedSources] = useState(() => new Set<DeveloperSection>(['runtime']))
  const [sourceScope, setSourceScope] = useState<'definition' | 'instance'>('definition')
  const [visitedSourceScopes, setVisitedSourceScopes] = useState(() => new Set<'definition' | 'instance'>(['definition']))
  const visitSourceScope = (next: 'definition' | 'instance') => {
    setSourceScope(next); setVisitedSourceScopes(current => current.has(next) ? current : new Set([...current, next]))
  }
  const project = view.project, documentId = view.activeDocumentId, surfaceId = view.surfaceId
  const interactions = project && surfaceId ? componentInteractionView(project, surfaceId, scope === 'global') : null
  const rules = interactions?.rules ?? []
  useEffect(() => { if (!rules.some(rule => rule.id === ruleId)) setRuleId(rules[0]?.id ?? '') }, [rules, ruleId])
  if (!project || !documentId) return <div className="developer-tab" data-testid="developer-tab"><p>请先打开课件。</p></div>
  if (!surfaceId) {
    const route = resolveWorkspaceRoute(view)
    return <div className="developer-tab" data-testid="developer-tab">
      {route.kind === 'program' ? <ProgramRootPanel rootInstanceId={route.rootInstanceId} /> : <p>{view.error ?? '请重新选择当前页面。'}</p>}
    </div>
  }
  const instance = view.editingProject?.instances[view.selectedInstanceId ?? ''] ?? project.instances[view.selectedInstanceId ?? '']
  const definition = instance && project.definitions[instance.definitionId]
  const implementation = instance?.implementationOverride ?? definition?.implementation
  const draftKey = (context: JsonDraftContext) => JSON.stringify([documentId, view.snapshot?.epoch, context, context.kind === 'object' ? view.activeStateId : null])
  const captureJson = (context: JsonDraftContext) => captureDeveloperJsonSession(kernel.bridge, kernel.captureTarget(documentId), context)
  const rule = rules.find(value => value.id === ruleId)
  const runtime = Object.values(project.instances).find(value => value.definitionId.startsWith('guoling.runtime.')
    && value.attachments?.some(attachment => attachment.instanceId === value.id && attachment.target.kind === (scope === 'global' ? 'project' : 'surface')
      && (attachment.target.kind !== 'surface' || attachment.target.surfaceId === surfaceId)))
  const runtimeImplementation = runtime && (runtime.implementationOverride ?? project.definitions[runtime.definitionId]?.implementation)
  const createRuntime = async () => {
    const target = kernel.captureTarget(documentId), id = crypto.randomUUID(), definitionId = `guoling.runtime.${id}`
    const container = scope === 'global' ? { kind: 'global' as const, plane: 'underlay' as const } : { kind: 'surface' as const, surfaceId }
    const roots = container.kind === 'global' ? target.project.global.underlay : componentContainers(target.project).find(surface => surface.id === surfaceId)?.childIds
    if (!roots) throw new Error('目标页面已不存在')
    const motionTarget = target.instanceId && target.project.instances[target.instanceId]
    const targetRole = motionTarget && target.project.definitions[motionTarget.definitionId]?.role
    const behavior: ComponentInstance = { id, definitionId, name: scope === 'global' ? '全局运行时' : '页面运行时', data: {},
      attachments: [{ instanceId: id, target: scope === 'global' ? { kind: 'project' } : { kind: 'surface', surfaceId } },
        ...(motionTarget && targetRole !== 'behavior' ? [{ instanceId: id, target: { kind: 'instance' as const, instanceId: motionTarget.id } }] : [])] }
    await kernel.editCaptured(kernel.capture([{ type: 'definition.set', definition: { id: definitionId, role: 'behavior', title: behavior.name,
      implementation: { kind: 'source', source: runtimeSource, language: 'javascript' } } },
      { type: 'instance.insert', container, index: roots.length, instances: [behavior], rootIds: [id] }], target))
  }
  const sections: { id: DeveloperSection; label: string; status: string }[] = [
    { id: 'runtime', label: '运行时', status: runtime ? '组件 API 5' : '未创建' },
    { id: 'object', label: '对象 JSON', status: instance?.name ?? '未选择' },
    { id: 'rules', label: '规则 JSON', status: `${rules.length} 条` },
    { id: 'component', label: '组件代码', status: definition ? '共享定义／实例源码' : '未选择' },
  ]
  return <div className="developer-tab" data-testid="developer-tab">
    <header className="developer-workbench-header"><div className="developer-workbench-title"><Code2 size={19} /><div><strong>工程开发工作台</strong><span>编辑课件组件、行为与工程数据。</span></div></div>
      <div className="developer-workbench-meta"><label>作用域<select aria-label="开发作用范围" value={scope} onChange={event => setScope(event.target.value as typeof scope)}><option value="scene">当前页面</option><option value="global">全局层</option></select></label>
        <button className="secondary-button" onClick={() => setCanvasMode('run')}><Play size={13} />试运行</button></div></header>
    <FitRow className="developer-workspace-tabs" role="tablist" aria-label="开发工作区">{sections.map(value => <button key={value.id} role="tab" aria-selected={section === value.id} className={section === value.id ? 'is-active' : ''} onClick={() => {
      if (value.id === 'runtime' || value.id === 'component') setVisitedSources(current => current.has(value.id) ? current : new Set([...current, value.id]))
      setSection(value.id)
    }}><span>{value.label}</span><small>{value.status}</small></button>)}</FitRow>
    <div className="developer-workspace-content" role="tabpanel" aria-label={sections.find(value => value.id === section)?.label}>
      {visitedSources.has('runtime') && <div hidden={section !== 'runtime'}><ComponentSourceEditor instance={runtime} implementation={runtimeImplementation} bridge={kernel.bridge} documentId={documentId} report={report} /></div>}
      {section === 'runtime' && (!runtime &&
        <section className="developer-empty-card" data-testid="runtime-source-missing"><Code2 size={20} /><strong>当前作用域没有自定义运行时</strong><span>创建可编辑行为源码。若已选择对象，模板会绑定该对象并提供正弦逐帧动效。</span><button className="secondary-button" onClick={() => void createRuntime().catch(error => report(errorMessage(error)))}>创建运行时模板</button></section>)}
      {section === 'runtime' && <CodeDocumentEditor draftOwner={kernel.bridge} title="课程网络声明" description="声明源码实际使用的来源；联网授权由现有宿主处理。" value={JSON.stringify(project.logic?.network ?? { connectOrigins: [] }, null, 2)} bindingKey={draftKey({ kind: 'network' })}
        capture={() => captureJson({ kind: 'network' })} />}
      {section === 'object' && (instance ? <CodeDocumentEditor draftOwner={kernel.bridge} title={`所选对象 · ${instance.name ?? instance.id}`} description="布局、data 与实现进入撤销历史；身份、组合关系由图层操作维护。" value={JSON.stringify(instance, null, 2)} bindingKey={draftKey({ kind: 'object', instanceId: instance.id })}
        capture={() => captureJson({ kind: 'object', instanceId: instance.id })} /> : <section className="developer-empty-card"><Braces size={20} /><strong>未选择对象</strong><span>在画布或图层面板选择对象后修改其 JSON。</span></section>)}
      {section === 'rules' && <div className="developer-rule-workspace"><section className="developer-rule-picker"><label htmlFor="developer-rule-select">当前规则</label><select id="developer-rule-select" value={ruleId} onChange={event => setRuleId(event.target.value)}><option value="">未选择</option>{rules.map(value => <option key={value.id} value={value.id}>{value.name ?? value.id}</option>)}</select></section>
        {rule && interactions ? <CodeDocumentEditor draftOwner={kernel.bridge} title={`规则 · ${rule.name ?? rule.id}`} description="标准 trigger / conditions / actions，使用实际组件与页面身份。" value={JSON.stringify(rule, null, 2)} bindingKey={draftKey({ kind: 'rule', surfaceId, global: scope === 'global', ruleId: rule.id })}
          capture={() => captureJson({ kind: 'rule', surfaceId, global: scope === 'global', ruleId: rule.id })} /> :
          <section className="developer-empty-card"><Braces size={20} /><strong>当前作用域没有规则</strong><span>先在“互动与动画”中创建规则，再检查完整 JSON。</span></section>}</div>}
      {visitedSources.has('component') && <div hidden={section !== 'component'}>
        <div className="developer-document-tabs" role="tablist" aria-label="组件源码作用域">
          <button type="button" role="tab" aria-selected={sourceScope === 'definition'} onClick={() => visitSourceScope('definition')}>共享定义源码</button>
          <button type="button" role="tab" aria-selected={sourceScope === 'instance'} onClick={() => visitSourceScope('instance')}>当前实例源码</button>
        </div>
        {visitedSourceScopes.has('definition') && <div hidden={sourceScope !== 'definition'}><ComponentSourcesEditor instance={instance} bridge={kernel.bridge} documentId={documentId} report={report} /></div>}
        {visitedSourceScopes.has('instance') && <div hidden={sourceScope !== 'instance'}><ComponentSourceEditor instance={instance} implementation={implementation} bridge={kernel.bridge} documentId={documentId} report={report} /></div>}
      </div>}
      {section === 'component' && (instance && definition && implementation ? <>
        <section className="developer-card"><strong>{definition.title ?? definition.id}</strong><span>共享定义影响所有继承实例；当前实例源码保持独立。未应用的草稿保留在各自作用域。</span>
          <button className="secondary-button" disabled={instance.locked === true} onClick={() => {
            const selectedDocument = documentId, selectedInstance = instance.id, selectedImplementation = implementation
            void (async () => {
              if (selectedImplementation.kind === 'builtin') await loadBuiltinComponentSource(selectedImplementation.key)
              const { target, edits } = independentComponentSourceEdits(kernel.bridge, selectedDocument, selectedInstance)
              await kernel.editCaptured(kernel.capture(edits, target))
              visitSourceScope('instance')
            })().catch(error => report(errorMessage(error)))
          }}><CopyPlus size={13} />为当前实例创建独立副本</button></section>
        <CodeDocumentEditor draftOwner={kernel.bridge} title="共享定义与编辑元数据" description="定义、数据规则和专业编辑页面随工程保存；源码文件通过上方对应作用域编辑。" readOnly={instance.locked === true} value={JSON.stringify(definition, null, 2)} bindingKey={draftKey({ kind: 'definition', definitionId: definition.id })}
          capture={() => captureJson({ kind: 'definition', definitionId: definition.id })} />
      </> : <section className="developer-empty-card"><Code2 size={20} /><strong>未选择组件</strong><span>选择对象后编辑共享定义或当前实例源码。</span></section>)}
    </div>
  </div>
}

