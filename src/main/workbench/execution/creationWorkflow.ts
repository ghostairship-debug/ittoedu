import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { CreationCandidate, CreationCandidateEvidence, CreationCandidateFile, CreationCandidateRuntime, CreationCandidateScope,
  CreationCheckKind, CreationDeliveryUnit, CreationReviewAssessment, CreationReviewContext, CreationReviewGate, CreationReviewIntent, CreationReviewIssue, CreationReviewVerdict,
  CreationWorkflowIntent, CreationRequirements, CreationNecessaryReviewResolution, CreationSceneLink, CreationEntryCheck } from '../../../shared/workbench/creationWorkflow'
import { FIRST_DRAFT_REVIEW_GUIDANCE, isBlockingPreviewAction } from '../../../shared/workbench/creationWorkflow'
import type { DelegationTarget, PreparedTaskSource, ObservationResult } from '../../../shared/workbench/toolPorts'
import type { ToolResult } from '../../../shared/workbench/tools'
import type { WorkflowDefinition, WorkflowJsonValue, WorkflowNode } from '../../../shared/workbench/workflow'
import { glxWorkflowCreateSchema, workflowTaskIdentity, type GlxWorkflowManuscript } from '../../../core/tools/WorkflowIntent'
import { creationWorkflowSchema, creationRequirementsSchema } from '../../../core/tools/CreationWorkflowInput'
import { evaluateNecessaryConditions, conditionsForScope } from './creationRequirements'
import { resolveJobArtifactSource } from '../../../core/tools/HostArtifactTools'
import type { ViewObservationSnapshot } from '../../../shared/workbench/viewObservation'
import { resolveTaskSourceBindings, validateSealedTaskModuleBindings, type SealedTaskModuleBindings } from '../../../shared/workbench/taskSourceBindings'
import { createGlxModel, type GlxV2Driver } from '../../../core/drivers/GlxV2Driver'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { readWorkflowSource } from '../projectFiles/readWorkflowSource'
import { captureProgramOriginal } from '../htmlImport/programOriginal'
import { compiledNativePage } from '../htmlImport/compiledNativePage'
import { encodePortableHtml } from '../../../shared/html/sourceEncoding'
import { independentPages } from '../../../core/v2/independentPages'
import { sharedPageImport } from '../../../core/v2/sharedPageImport'
import { inspectFlowHtml } from '../../../core/v2/glxFlowHtml'
import { extractHtmlResources } from '../../../core/htmlImport/extractHtmlResources'
import type { ImportDiagnostic } from '../../../core/htmlImport/types'
import { applyPageDraftStyle } from '../../../shared/html/pageDraftStyle'
import { bindPresentationNavigation, parsePresentationScriptPages, pageFromHtml, type ScriptIssue, type ScriptPage } from '../../../shared/html/presentationScriptPages'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { id as projectName, type ProjectData } from '../../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../../core/v2/projectEdit'
import { sourceIndex } from '../../../core/v2/projectPaths'
import { modelToProjectData } from '../glx/GlxV2ProjectAdapter'
import { formalCreationScope, glxSourceIssues } from '../../../core/tools/creationReviewScope'

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const canonical = (value: unknown): string => JSON.stringify(value, (_key, entry) =>
  object(entry) ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b))) : entry)
const ref = (node: string, path: string[] = []): WorkflowJsonValue => ({ $ref: { node, path } })
const readData = (value: unknown): Record<string, unknown> | undefined => {
  const result = object(value)
  return result?.kind === 'read' ? object(result.data) : undefined
}
function fail(code: string, message: string): never { throw Object.assign(new Error(message), { code }) }
const requiredChecks = (review: CreationReviewIntent) => [...new Set(review.checks ?? ['content'])] as CreationCheckKind[]
const allChecks: CreationCheckKind[] = ['content', 'visual', 'interaction']
const target = (project: string, paths: string[]) => ({ project, path: paths[0]!, ...(paths.length > 1 ? { paths } : {}) })
const scopePathKey = (path: string) => path.replace(/\\/g, '/').replace(/^\.\//u, '')

/** Reconstructed only from the original accepted creation intent and root
 * request. A mutable graph or a candidate cannot establish its own contract. */
export interface CreationTaskContract { requirements?: CreationRequirements; paths: string[] }
export function creationTaskContract(raw: CreationWorkflowIntent, request?: string): CreationTaskContract {
  const input = creationWorkflowSchema.parse(raw)
  // Preserve the original goal without turning its mere presence into a model
  // review policy. Independent judgment must be selected in the accepted intent.
  const requirements = input.requirements ?? (request?.trim() ? { criteria: request, checks: [] } : undefined)
  const paths = input.units?.flatMap(unit => unit.paths) ?? input.pages!.map(page => page.path)
  return { ...(requirements ? { requirements: structuredClone(requirements) } : {}), paths: [...paths] }
}

function validateTaskRequirements(requirements: unknown, contract: CreationTaskContract): void {
  if (canonical(requirements) !== canonical(contract.requirements))
    fail('creation-review-protocol', '候选不得省略或更换原任务的完整必要条件')
}

/** This check accompanies every new definition/revision before execution. The
 * original task also remains a trusted delivery input, so omitting an earlier
 * attempt or replacing the unit list cannot erase its obligations. */
export function validateCreationTaskContract(definition: WorkflowDefinition, contract: CreationTaskContract): void {
  for (const node of definition.nodes) {
    if (node.kind !== 'tool' || node.call.name !== 'workflow.candidate') continue
    const input = object(node.call.input)
    validateTaskRequirements(input?.requirements, contract)
    if (!contract.requirements || !contract.requirements.conditions?.length && !contract.requirements.checks?.length && !input?.review) continue
    const review = object(input?.review), checks = review?.checks ?? ['content']
    if (!review || typeof review.criteria !== 'string' || !review.criteria.includes(contract.requirements.criteria)
      || !Array.isArray(checks) || checks.some(check => !allChecks.includes(check as CreationCheckKind))
      || (contract.requirements.checks ?? []).some(check => !checks.includes(check)))
      fail('creation-review-protocol', '候选检查不得降低原任务的必要判断条件或维度')
    const limit = review.maxRepairs ?? 1
    if (!Number.isSafeInteger(limit) || Number(limit) < 0 || Number(limit) > (contract.requirements.maxRepairs ?? 1))
      fail('creation-review-protocol', '候选检查不得扩大原任务的有限返修上限')
  }
}

/** Compile model-chosen units once into the current schema2. No parent production
 * phase, fixed concurrency count, forced preview or extra scheduler is introduced. */
export function buildCreationWorkflow(raw: CreationWorkflowIntent, request?: string): WorkflowDefinition {
  const input = creationWorkflowSchema.parse(raw)
  // The root goal remains part of the contract even when no independent check
  // is needed. A draft does not acquire a checker just by having an instruction.
  const { requirements } = creationTaskContract(input, request)
  const units = input.units ?? input.pages!.map(page => ({ ...page, paths: [page.path], after: undefined }))
  const handoffs = new Set(units.flatMap(unit => unit.after ?? []))
  const playbackControls = new Map<string, Set<string>>()
  if (input.entryCheck) {
    let source: string | undefined = scopePathKey(input.entryCheck.path)
    for (const step of input.entryCheck.steps) {
      if (source) {
        const controls = playbackControls.get(source) ?? new Set<string>()
        controls.add(step.target.label)
        playbackControls.set(source, controls)
      }
      source = 'path' in step.expect ? scopePathKey(step.expect.path) : undefined
    }
  }
  const shared = [
    `整体体验（${input.design.mode}）：${input.design.summary}`, input.design.shared,
  ].filter(Boolean).join('\n')
  const nodes: WorkflowNode[] = [{ id: 'design', label: '整体体验决定', kind: 'tool', call: { name: 'task.note', input: {
    experienceFlow: { target: input.project, mode: input.design.mode, summary: input.design.summary },
  } } }]
  const deliveries: CreationDeliveryUnit[] = [], tails: string[] = []
  for (const unit of units) {
    const id = workflowTaskIdentity(unit.name)
    const necessary = requirements
    const review = necessary && (necessary.conditions?.length || necessary.checks?.length || unit.review)
      ? { criteria: [necessary.criteria, unit.review?.criteria].filter(Boolean).join('\n'),
      checks: [...new Set([...(necessary.checks ?? []), ...(unit.review ? requiredChecks(unit.review) : [])])],
      maxRepairs: Math.min(necessary.maxRepairs ?? 1, unit.review?.maxRepairs ?? necessary.maxRepairs ?? 1) } : unit.review
    const checks = review ? requiredChecks(review) : []
    const verify = input.depth === 'final' ? '' : [
      checks.includes('visual') || checks.includes('interaction') ? '关键画面由指定预览检查者负责' : '复用已有画面，缺证据时轻验代表画面的渲染、可读性和操作入口',
      checks.includes('interaction') ? '交互由指定检查者负责' : input.entryCheck
        ? '已声明播放路径由宿主合流后统一实点。本单元只补足路径未覆盖的独有必要交互；并发写入影响预览时，随制作结果交回已有证据和未验项'
        : '按设计轻验必要交互和实际结果',
    ].join('；')
    const pathSet = new Set(unit.paths.map(scopePathKey))
    const exits = input.links?.filter(link => pathSet.has(scopePathKey(link.from.path))).map(link => link.from) ?? []
    const entries = input.links?.filter(link => link.to.state && pathSet.has(scopePathKey(link.to.path))).map(link => link.to) ?? []
    const ownedPlayback = unit.paths.flatMap(path => {
      const controls = playbackControls.get(scopePathKey(path))
      return controls?.size ? [`${path}「${[...controls].join('」「')}」`] : []
    })
    const linkBrief = [exits.length ? `宿主接线的出口：${JSON.stringify(exits)}。用按钮文字或 aria-label 对应 control；交付可见且可辨认的控件，跳转和实点留到宿主接线后。` : '',
      entries.length ? `宿主接线使用的命名入口：${JSON.stringify(entries)}。按 state 保留可进入的命名状态。` : '',
      ownedPlayback.length ? `宿主统一实点的本组控件：${ownedPlayback.join('；')}。本组可复用已有画面，直接交回这些动作的正式实现。` : '',
    ].filter(Boolean).join('\n')
    const unitShared = [shared, linkBrief, necessary ? '本任务必要交付约定（不可通过省略能力声明免检）：' + JSON.stringify({ ...necessary,
      ...(necessary.conditions ? { conditions: necessary.conditions.filter(condition => unit.paths.some(path => conditionsForScope(necessary, path).includes(condition))) } : {}) }) : ''].filter(Boolean).join('\n')
    nodes.push({ id, label: unit.name, kind: 'worker', needs: ['design', ...(unit.after ?? []).map(name => `${workflowTaskIdentity(name)}:candidate`)],
      task: unit.task, shared: unitShared + (verify ? '\n交回前，' + verify
        + '。本单元只检查未分配给独立检查者的范围。' + FIRST_DRAFT_REVIEW_GUIDANCE : ''),
      capabilityProfile: 'glx',
      delegation: { delivery: 'document', role: 'producer', target: target(input.project, unit.paths),
        ...(unit.materials?.length ? { sources: [...unit.materials] } : {}) } })
    const attempts: CreationDeliveryUnit['attempts'] = []
    let producer = id, previousGate: string | undefined
    const reviewContext = { task: unit.task, design: input.design, ...(request ? { request } : {}),
      ...(input.depth !== 'final' ? { draft: true as const } : {}) } satisfies CreationReviewContext
    for (let attempt = 0; attempt <= (review?.maxRepairs ?? (review ? 1 : 0)); attempt++) {
      const suffix = attempt ? `:repair:${attempt}` : '', candidate = `${id}${suffix}:candidate`
      nodes.push({ id: candidate, label: `${unit.name} · 候选${attempt + 1}`, kind: 'tool', needs: [producer],
        ...(previousGate ? { when: { node: previousGate, path: ['data', 'next'], equals: 'repair' } } : {}),
        call: { name: 'workflow.candidate', input: { storage: 'document', project: input.project, producer, production: ref(producer),
          ...(!attempt && handoffs.has(unit.name) ? { handoff: true } : {}),
          paths: previousGate ? ref(previousGate, ['data', 'repairTarget', 'paths']) : unit.paths,
          ...(review ? { review, reviewContext } : {}), ...(necessary ? { requirements: necessary } : {}) } } })
      if (!review) { attempts.push({ candidate }); tails.push(candidate); break }
      const checker = `${id}${suffix}:checker`, gate = `${id}${suffix}:check`
      nodes.push({ id: checker, label: `${unit.name} · 独立判断${attempt + 1}`, kind: 'tool', needs: [candidate],
        when: { node: candidate, path: ['data', 'reviewReady'], equals: true },
        call: { name: 'workflow.interaction-review', input: { candidate: ref(candidate, ['data', 'candidate']), review,
          ...(previousGate ? { previous: ref(previousGate, ['data']) } : {}) } } },
      { id: gate, label: `${unit.name} · 判断消费${attempt + 1}`, kind: 'tool', needs: [checker],
        call: { name: 'workflow.review-gate', input: { mode: 'review', project: input.project,
          candidate: ref(candidate, ['data', 'candidate']), replyNode: checker, review, attempt,
          ...(previousGate ? { previous: ref(previousGate, ['data']) } : {}) } } })
      attempts.push({ candidate, check: gate })
      if (attempt === (review.maxRepairs ?? 1)) { tails.push(gate); break }
      producer = `${id}:repair:${attempt + 1}`
      nodes.push({ id: producer, label: `${unit.name} · 局部返修${attempt + 1}`, kind: 'worker', needs: [gate],
        when: { node: gate, path: ['data', 'next'], equals: 'repair' },
        task: '只修复给定候选的阻断缺陷；保留已通过内容和人工修改，完成本次局部候选即结束。不得增加精修、自行开启检查循环或扩大范围。',
        shared: unitShared, inputs: { repair: ref(gate, ['data', 'repair']) }, capabilityProfile: 'glx', skills: ['edit-content'],
        delegation: { delivery: 'document', role: 'repair', target: ref(gate, ['data', 'repairTarget']) } })
      previousGate = gate
    }
    deliveries.push({ name: unit.name, attempts, ...(unit.after?.length ? {
      dependencies: unit.after.map(name => ({ unit: name, candidate: `${workflowTaskIdentity(name)}:candidate` })),
    } : {}) })
  }
  nodes.push({ id: 'delivery:gate', label: '交付版本核对', kind: 'tool', needs: tails,
    call: { name: 'workflow.review-gate', input: { mode: 'delivery', project: input.project, units: deliveries as unknown as WorkflowJsonValue,
      ...(input.links ? { links: input.links as unknown as WorkflowJsonValue } : {}),
      ...(input.entryCheck ? { entryCheck: input.entryCheck as unknown as WorkflowJsonValue } : {}) } } })
  const gateRevision = ref('delivery:gate', ['data', 'currentDocument'])
  if (input.links) nodes.push({ id: 'delivery:connect', label: '接通跨组场景', kind: 'tool', needs: ['delivery:gate'],
    call: { name: 'project.edit', input: { operations: ref('delivery:gate', ['data', 'linkOperations']), expected: gateRevision } } })
  const saveRevision = input.links ? {
    documentId: ref('delivery:gate', ['data', 'currentDocument', 'documentId']),
    epoch: ref('delivery:gate', ['data', 'currentDocument', 'epoch']),
    revision: ref('delivery:connect', ['data', 'revision']),
  } : gateRevision
  const settledContent = input.links ? 'delivery:connect' : 'delivery:gate'
  nodes.push({ id: 'delivery:save', label: '正式保存当前稿', kind: 'tool', needs: [settledContent],
    call: { name: 'file.save', input: { target: input.project, expected: saveRevision,
      ...(input.destination ? { destination: input.destination } : {}) } } })
  if (input.entryCheck) nodes.push({ id: 'delivery:play', label: '实点必要播放路径', kind: 'tool', needs: ['delivery:save'],
    call: { name: 'view.check', input: { purpose: 'required',
      preparedEntryCheck: ref('delivery:gate', ['data', 'entryCheck']) } } })
  return { schemaVersion: 2, name: '正式内容创作与交付', nodes }
}

/** The existing workspace/artifact owner resolves external sources and the
 * workbook read scope. A path in a graph never grants access to local files. */
export interface GlxWorkflowSources {
  files: Record<string, Uint8Array>
  pages: { path: string; title?: string; designSize?: { width: number; height: number }
    view?: ProjectData['deck']['pages'][number]['view'] }[]
  bindings?: ProjectData['bindings']
  sourceDiagnostics?: string[]
  liveWorkbook?: { path: string; filename: string }
}
export type ResolveGlxWorkflowSources = (input: GlxWorkflowManuscript) => Promise<GlxWorkflowSources>

/** Keep the exact approved entry and relative closure. Artifact references are
 * resolved by the job owner, never by a same-named workspace file. */
export function resolveGlxWorkflowSources(gateway: DocumentToolGateway, runId: string): ResolveGlxWorkflowSources {
  const readers = gateway.workflowSourceReaders
  return async manuscript => {
    const pages: GlxWorkflowSources['pages'] = []
    const files = new Map<string, Uint8Array>()
    const issues = new Set<string>()
    const bind = (draft: ScriptPage, i: number, ids: string[]) => {
      const position = `第 ${i + 1} 页`
      const title = draft.title === position ? position : position + '“' + draft.title + '”'
      return bindPresentationNavigation(draft, ids, message => issues.add(title + '的' + message))
    }
    const add = (path: string, bytes: Uint8Array) => {
      const prior = files.get(path)
      if (prior && !Buffer.from(prior).equals(bytes)) fail('workflow-source-conflict', '工程来源重名：' + path)
      files.set(path, bytes)
    }
    const workbook = 'workbook' in manuscript && manuscript.workbook
    const standalone = !workbook && ('from' in manuscript || 'content' in manuscript)
    const page = async (entry: string, input: string | Uint8Array, retained?: ReadonlyMap<string, Uint8Array>, title?: string, diagnostics?: ImportDiagnostic[]) => {
      const native = standalone && typeof input === 'string' && !retained?.size ? await compiledNativePage(input) : undefined
      const html = native ? encodePortableHtml(native.html) : typeof input === 'string' ? Buffer.from(input) : input
      const siblings = native?.siblings ?? retained
      const findings = native?.diagnostics ?? diagnostics ?? extractHtmlResources({ html: new TextDecoder().decode(html),
        siblingFiles: siblings && new Map(siblings), portableData: true }).diagnostics
      for (const message of glxSourceIssues(entry, findings)) issues.add(message)
      const original = captureProgramOriginal(entry.replace(/\\/g, '/'), html, siblings ?? new Map())
      for (const file of original.files) add(file.path, file.bytes)
      pages.push({ path: original.entry, title, ...(native && { designSize: native.designSize }) })
    }
    if ('from' in manuscript) {
      const source = await gateway.workflowSource(runId, manuscript.from)
      const entry = resolveJobArtifactSource(manuscript.from)?.name ?? manuscript.from
      // A sealed group includes its own entry. Decode it once through the
      // source owner even when the original has a BOM or a legacy encoding.
      const siblings = new Map(source.siblingFiles)
      siblings.delete(posix.basename(entry.replace(/\\/g, '/')))
      await page(entry, source.text ?? source.bytes, siblings, undefined, source.diagnostics)
    } else if ('pagesFrom' in manuscript) {
      const sealed = resolveJobArtifactSource(manuscript.pagesFrom)
      const script = sealed
        ? { markdown: new TextDecoder('utf-8', { fatal: true }).decode((await gateway.workflowSource(runId, manuscript.pagesFrom)).bytes),
          directory: posix.dirname(sealed.name) }
        : await readers.presentationScript(runId, manuscript.pagesFrom)
      const parsed = parsePresentationScriptPages(script.markdown)
      for (const issue of parsed.issues ?? []) issues.add(issue.message)
      const base = manuscript.assetBase ?? script.directory
      const pageIds = parsed.pages.map((_, i) => glxPageId(i))
      for (const [i, draft] of parsed.pages.entries()) {
        if (draft.content === undefined) fail('workflow-source-invalid', parsed.issues?.find(issue => issue.pageIndex === i)?.message ?? '呈现稿缺少页面内容')
        const html = applyPageDraftStyle(bind(draft, i, pageIds), parsed.sharedCss)
        const input = await readers.inlinePage(runId, base, html)
        const entry = posix.join(base.replace(/\\/g, '/').replace(/^(?:[a-z]:)?\/+/i, ''), glxPagePath(i))
        await page(entry, html, input.siblingFiles, draft.title, input.diagnostics)
      }
    } else {
      const contents = 'slides' in manuscript ? manuscript.slides : [manuscript.content]
      const pageIds = contents.map((_, i) => glxPageId(i))
      for (const [i, source] of contents.entries()) {
        let html = source
        let title: string | undefined
        if ('slides' in manuscript) {
          const diagnostics: ScriptIssue[] = []
          const draft = pageFromHtml(source, '', i, contents.length, diagnostics, 'inline')
          for (const issue of diagnostics) issues.add(issue.message)
          html = bind(draft, i, pageIds)
          title = draft.title
        }
        await page(glxPagePath(i), html, await readers.inlineProgramFiles(runId, html), title)
      }
    }
    if (standalone) {
      const entry = pages[0]!.path
      const read = (path: string) => {
        const bytes = files.get(path)
        if (bytes) {
          try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
          catch { return undefined }
        }
      }
      const html = read(entry)
      const parts = html && independentPages(entry, html, [...files.keys()], read)
      if (parts) {
        const { designSize } = pages[0]!
        pages.length = 0
        for (const { path, title, html } of parts) {
          files.set(path, Buffer.from(html))
          pages.push({ path, title, ...(designSize && { designSize }) })
        }
      } else if (html) {
        const { designSize } = pages[0]
        const views = sharedPageImport({ id: glxPageId(0), title: '首页', path: entry,
          width: 1280, height: 720, ...designSize }, html, glxPageId)
        if (views) {
          pages.length = 0
          for (const { path, title, view } of views) pages.push({ path, title, view, designSize })
        }
      }
    }
    let bindings: ProjectData['bindings'] | undefined
    let liveWorkbook: GlxWorkflowSources['liveWorkbook']
    if (workbook) {
      // A live link follows a saved workspace file, never an attachment,
      // a job artifact, or another editor's uncommitted workbook.
      const workspaceRoot = workbook.live && gateway.runFileAccess(runId)?.workspaceRoot
      if (workbook.live && (!workspaceRoot || !workbook.from || resolveJobArtifactSource(workbook.from)))
        fail('workflow-workbook-external', '跟随保存需要已授权工作空间内的 XLSX 文件。')
      const source = workspaceRoot
        ? await readWorkflowSource({ from: workbook.from!, fileAccess: { workspaceRoot, permission: 'workspace' } })
        : workbook.attachmentId ? await readers.workbookAttachment(runId, workbook.attachmentId)
        : await gateway.workflowSource(runId, workbook.from!)
      const filename = 'name' in source ? source.name : source.filename
      const path = 'originals/' + posix.basename(filename.replace(/\\/g, '/'))
      add(path, source.bytes)
      if (workbook.live) liveWorkbook = { path, filename }
      const sheets = new Map<string, Set<string>>()
      for (const value of workbook.read) {
        const split = value.lastIndexOf('!')
        const sheet = split === -1 ? workbook.sheet : value.slice(0, split).trim()
        const cells = sheets.get(sheet) ?? new Set<string>()
        cells.add(value.slice(split + 1).trim().replaceAll('$', '').toUpperCase())
        sheets.set(sheet, cells)
      }
      bindings = { links: [], publicCells: [...sheets].map(([sheet, cells]) => ({ path, sheet, cells: [...cells] })) }
    }
    return { files: Object.fromEntries(files), pages, bindings, ...(liveWorkbook && { liveWorkbook }), ...(issues.size ? { sourceDiagnostics: [...issues] } : {}) }
  }
}

const glxPagePath = (i: number) => i ? 'page-' + (i + 1) + '.html' : 'index.html'
const glxPageId = (i: number) => i ? 'page-' + (i + 1) : 'start'

export async function prepareGlxWorkflowCreation(input: unknown, resolveSources?: ResolveGlxWorkflowSources) {
  const { destination, manuscript } = glxWorkflowCreateSchema.parse(input)
  if (!resolveSources) fail('workflow-source-unavailable', '当前宿主没有提供已授权的工程来源')
  const { files, pages, bindings, sourceDiagnostics, liveWorkbook } = await resolveSources(manuscript)
  if (!pages.length) fail('workflow-source-empty', '没有可装配的 HTML 页面')
  const resolve = sourceIndex(Object.keys(files))
  // A newly created deck starts with authored navigation. Keep that policy
  // when the original already supplies a route out of its first page.
  const connectsPages = (html: string) => /data-jump|reader/i.test(html) && inspectFlowHtml(html).some(item =>
    item.routes.some(route => !route.disabled && !route.inactive &&
      (route.relative === 1 || route.to && pages.some((_, i) => i > 0 && glxPageId(i) === route.to))))
  const operations: ProjectEditInput['operations'] = pages.map((page, i) => {
    const path = resolve(page.path)
    if (!/\.html?$/i.test(path)) fail('workflow-source-invalid', '页面入口需要 HTML 原件')
    // Shared views already have source-derived titles and authored navigation.
    // Avoid decoding the same potentially large source once per view.
    const content = page.view ? '' : new TextDecoder('utf-8', { fatal: true }).decode(files[path])
    const title = projectName.safeParse(page.title ?? pageFromHtml(content, '', i, pages.length, [], 'inline').title).data ?? '第 ' + (i + 1) + ' 页'
    const fields = { title, ...page.designSize, ...(page.view && { view: page.view }) }
    return i === 0 ? { op: 'page.update', pageId: 'start', patch: fields,
      ...(pages.length > 1 && !page.view && !connectsPages(content) && { navigation: 'linear' as const }) }
      : { op: 'page.add', page: { id: glxPageId(i), path, width: 1280, height: 720, ...fields } }
  })
  const title = destination.split(/[\\/]/).pop()!.slice(0, -4)
  const model = createGlxModel({ title, entry: resolve(pages[0].path), files })
  if (bindings) model.resources.assets['.guoling/bindings.json'] = Buffer.from(JSON.stringify(bindings))
  modelToProjectData(model)
  return { model, operations, destination, sourceDiagnostics, ...(liveWorkbook && { liveWorkbook }) }
}

/** The existing-project recipe is for a selected factory-empty page. Reuse
 * the source and page preparation from creation and preserve the owning
 * project's identity, canvas and unreferenced author files. */
export async function prepareExistingGlxSlides(snapshot: DocumentSnapshot, firstPage: string,
  manuscript: Extract<GlxWorkflowManuscript, { pagesFrom: string }>, resolveSources: ResolveGlxWorkflowSources) {
  const project = modelToProjectData(snapshot.model)
  const first = project.deck.pages[0]
  const blank = createGlxModel({ title: project.manifest.title })
  if (first.id !== 'start' || first.path !== firstPage || project.deck.pages.length !== 1
    || project.canvas.blocks.length || project.canvas.states.length || project.canvas.cameras.length
    || project.files[first.path] !== Buffer.from(blank.resources.assets['index.html']).toString())
    fail('workflow-target-not-empty', '讲演装配需要指定工程的首个空白页，未替换已有内容。')
  const draft = await prepareGlxWorkflowCreation({ mode: 'create', kind: 'glx-v2', destination: '讲演.glx', manuscript }, resolveSources)
  const { files, manifest } = modelToProjectData(draft.model)
  for (const path of Object.keys(files)) {
    if (path !== first.path && Object.hasOwn(project.files, path))
      fail('workflow-source-conflict', '讲演稿与工程内已有原件重名，未覆盖：' + path)
  }
  const operations = draft.operations
  // Existing projects own their chosen controls, including an explicit
  // authored-only setting on an otherwise empty first page.
  if (operations[0]?.op === 'page.update') delete operations[0].navigation
  if (first.path !== manifest.entry) {
    const update = operations[0]
    if (update.op !== 'page.update') fail('workflow-source-invalid', '讲演稿缺少首页。')
    operations.splice(0, 1, { op: 'page.remove', pageId: first.id },
      { op: 'page.add', page: { ...first, path: manifest.entry, title: update.patch.title ?? first.title } })
  }
  for (const operation of operations) if (operation.op === 'page.add') {
    operation.page.width = first.width
    operation.page.height = first.height
  }
  return { files, operations }
}

export interface CreationPreparedTarget {
  context: unknown
  sources: readonly PreparedTaskSource[]
  /** Frozen v2 author snapshot and its owning codec, never a key supplied by the graph. */
  glx?: { snapshot: DocumentSnapshot; driver: GlxV2Driver }
}
export interface CreationCandidateCapturePort {
  prepareTarget(target: DelegationTarget): Promise<CreationPreparedTarget>
  /** Existing Job artifact sealing; no provider request or candidate-specific filesystem owner. */
  seal(sources: readonly PreparedTaskSource[]): Promise<readonly Pick<CreationCandidateFile, 'name' | 'source' | 'digest' | 'byteLength' | 'moduleBindings'>[]>
  /** Only original snapshot observations/actions may supply evidence. Omission means unverified, not textual vision. */
  evidence?(scopes: readonly CreationCandidateScope[], checks: readonly CreationCheckKind[]): Promise<{
    sources: readonly PreparedTaskSource[]; evidence: readonly CreationCandidateEvidence[]
    observations?: readonly { scope: string; observation: ObservationResult }[]
  }>
  signal?: AbortSignal
}
export interface CreationCandidateInput { storage?: 'document'; handoff?: boolean; project: string; paths: string[]; producer: string; production: unknown;
  review?: CreationReviewIntent; reviewContext?: CreationReviewContext; requirements?: CreationRequirements }

function validName(name: string): string {
  if (!name || name.includes('\\') || name.includes(':') || name.includes('\0') || name.split('/').some(part => !part || part === '.' || part === '..'))
    fail('creation-candidate-protocol', '冻结来源的文件名称无效')
  return name
}

async function prepareScopes(input: Pick<CreationCandidateInput, 'project' | 'paths'>,
  prepareTarget: CreationCandidateCapturePort['prepareTarget'], signal?: AbortSignal, freezeRuntime = false) {
  if (!input.project || !input.paths.length || new Set(input.paths).size !== input.paths.length)
    fail('creation-candidate-protocol', '候选必须绑定非空且唯一的正式范围')
  const scopes: CreationCandidateScope[] = [], sources = new Map<string, PreparedTaskSource>(), hashes = new Map<string, string>()
  const sourceBindings = new Map<string, SealedTaskModuleBindings>()
  const runtimes: CreationCandidateRuntime[] = [], runtimeSources: PreparedTaskSource[] = []
  const snapshots = new Map<string, ViewObservationSnapshot>()
  const glxSnapshots = new Map<string, { snapshot: DocumentSnapshot, paths: Set<string> }>()
  for (const path of input.paths) {
    signal?.throwIfAborted()
    const captured = await prepareTarget({ project: input.project, path }), context = object(captured.context)
    const glx = captured.glx
    const container = object(object(context?.target)?.container)
    if (container?.kind === 'page' && !glx) fail('creation-production-scope', '缺少 GLX 正式页面快照')
    if (glx && (glx.snapshot.model.kind !== 'text' || !glx.snapshot.model.resources.glx
      || container?.kind !== 'page' || typeof container.pageId !== 'string'))
      fail('creation-production-scope', '候选页面与 GLX 原稿不符')
    const pageScope = glx && formalCreationScope(glx.snapshot.model, String(container?.pageId), path)
    if (glx) snapshots.set(path, glx.snapshot as ViewObservationSnapshot)
    if (glx && pageScope && !glx.snapshot.model.resources.assets[path]?.byteLength && !pageScope.rendering.blocks.length)
      fail('creation-candidate-empty', `正式候选范围仍为空：${path}`)
    // Frozen file inputs can originate from the same document-backed page
    // grant. Only the direct document capture has no serialized source set.
    if (context?.storage === 'document' && !captured.sources.length) {
      if (!glx || !pageScope) fail('creation-production-scope', '正式页候选缺少已核对的原始工程快照')
      const { documentId, epoch, revision } = glx.snapshot
      const stateId = object(context.editingContext)?.stateId
      if (documentId !== context.documentId || epoch !== context.epoch || revision !== context.revision
        || stateId != null && !pageScope.rendering.states.some(s => s.id === stateId))
        fail('creation-production-scope', '正式页面与原生产身份不符')
      scopes.push({ storage: 'document', path, documentId, epoch, revision, files: [],
        target: structuredClone(context.target) as WorkflowJsonValue,
        ...(typeof stateId === 'string' && { editingContext: { surfaceId: pageScope.page.id, stateId } }),
        version: pageScope.version })
      glxSnapshots.set(path, { snapshot: glx.snapshot, paths: pageScope.paths })
      continue
    }
    if (!context || typeof context.documentId !== 'string' || !context.documentId || typeof context.epoch !== 'string' || !context.epoch
      || !Number.isSafeInteger(context.revision) || Number(context.revision) < 0 || !object(context.target) || !captured.sources.length)
      fail('creation-candidate-protocol', '正式候选缺少完整范围、版本或来源闭包')
    const files: string[] = []
    const capturedSources = captured.sources.map(source => {
      const projectPath = source.source.split('#project:')[1]
      return { ...source, name: validName(`files/${digest(context.documentId + ':' + context.epoch).slice(0, 20)}/${projectPath ?? source.name}`) }
    })
    const capturedBindings = new Map(resolveTaskSourceBindings(capturedSources, digest).map(entry => [entry.name, entry.moduleBindings]))
    for (const source of capturedSources) {
      if (!(source.bytes instanceof Uint8Array) || !source.mimeType || !source.source)
        fail('creation-candidate-protocol', '冻结来源缺少完整字节或格式')
      const name = source.name
      const hash = digest(source.bytes), old = sources.get(name)
      if (old && (hashes.get(name) !== hash || old.source !== source.source
        || canonical(sourceBindings.get(name)) !== canonical(capturedBindings.get(name))))
        fail('stale-revision', '工作单元的共享依赖在捕获期间变化；未混合版本或以新内容替换旧候选')
      if (!old) {
        sources.set(name, { ...source, name, bytes: new Uint8Array(source.bytes) }); hashes.set(name, hash)
        const bindings = capturedBindings.get(name); if (bindings) sourceBindings.set(name, bindings)
      }
      files.push(name)
    }
    if (new Set(files).size !== files.length) fail('creation-candidate-protocol', '范围来源闭包重复，未猜测哪个版本有效')
    files.sort()
    // Shared bytes and interpretation were proved equal above. Retain the first
    // exact capture identity, rather than mixing later document revisions into it.
    for (const name of files) {
      const source = sources.get(name)!, bindings = sourceBindings.get(name)
      if (bindings) source.moduleBindings = Object.fromEntries(Object.entries(bindings).map(([specifier, bound]) => {
        const target = sources.get(bound.name)
        if (!target?.version) fail('creation-candidate-protocol', '模块绑定缺少已核对的冻结来源版本')
        return [specifier, { source: target.source, version: target.version }]
      }))
    }
    const frozen = glx?.snapshot
    if (frozen && (frozen.documentId !== context.documentId || frozen.epoch !== context.epoch || frozen.revision !== context.revision))
      fail('creation-candidate-protocol', '候选文字与绘制快照不属于同一次正式捕获')
    const page = pageScope?.page
    if (glx && !captured.sources.some(source =>
      (source.source.split('#project:')[1] ?? source.name) === path
      && Buffer.from(source.bytes).equals(glx.snapshot.model.resources.assets[path])))
      fail('creation-production-scope', '候选页面与 GLX 原稿不符')
    const rendering = pageScope?.rendering
    const version = 'sha256:' + digest(canonical({ documentId: context.documentId, epoch: context.epoch,
      target: context.target, ...(rendering ? { rendering } : {}),
      files: files.map(name => ({ name, digest: hashes.get(name), mimeType: sources.get(name)!.mimeType,
        ...(sourceBindings.has(name) ? { moduleBindings: sourceBindings.get(name) } : {}) })) }))
    scopes.push({ path, documentId: context.documentId, epoch: context.epoch, revision: Number(context.revision),
      target: structuredClone(context.target) as WorkflowJsonValue, version, files,
      ...(files.some(name => sourceBindings.has(name)) ? { moduleBindingsVersion: 1 as const } : {}) })
    if (freezeRuntime && frozen) {
      const locationId = page?.id
      const editingContext = object(context.editingContext), stateId = typeof editingContext?.stateId === 'string' ? editingContext.stateId : undefined
      if (!glx || !locationId || !pageScope || stateId && !pageScope.rendering.states.some(state => state.id === stateId))
        fail('creation-evidence-stale', '交互运行材料没有对应本范围的原冻结位置')
      const file = `__review_runtime/${scopes.length}.glx`
      const bytes = await glx.driver.serialize(glx.snapshot.model)
      runtimeSources.push({ name: file, source: `creation-runtime:${version}:${file}`, version: 'sha256:' + digest(bytes),
        mimeType: 'application/octet-stream', modelRole: 'asset', bytes })
      runtimes.push({ scope: path, scopeVersion: version, file, documentId: context.documentId, epoch: context.epoch,
        revision: Number(context.revision), locationId, ...(stateId ? { stateId } : {}) })
    }
  }
  signal?.throwIfAborted()
  return { scopes, sources: [...sources.values()], runtimes, runtimeSources, snapshots, glxSnapshots }
}

/** Recompute only actual local source identities/bytes. A sibling's global revision is irrelevant. */
export async function currentCreationScopes(input: Pick<CreationCandidateInput, 'project' | 'paths'>,
  prepareTarget: CreationCandidateCapturePort['prepareTarget'], signal?: AbortSignal): Promise<CreationCandidateScope[]> {
  return (await prepareScopes(input, prepareTarget, signal)).scopes
}

export async function captureCreationCandidate(input: CreationCandidateInput, port: CreationCandidateCapturePort): Promise<ToolResult> {
  const result = readData(input.production), production = object(result?.snapshot) ?? result, delivery = object(production?.documentDelivery)
  if (!production || production.status !== 'ready' || production.stopped === true || production.candidateComplete !== true
    || !delivery || delivery.status !== 'committed' || !Array.isArray(delivery.commits)
    || !delivery.commits.some(commit => object(commit)?.status === 'applied'))
    fail('creation-production-incomplete', '生产节点没有完整且实际提交的正式成果；未把结束、空页或无变化当作首版')
  const checks = input.review ? requiredChecks(input.review) : []
  const prepared = await prepareScopes(input, port.prepareTarget, port.signal, checks.includes('interaction'))
  const targets = Array.isArray(delivery.targets) ? delivery.targets : [delivery.target]
  for (const scope of prepared.scopes) {
    const scopeTarget = object(scope.target), container = object(scopeTarget?.container)
    if (scope.documentId !== delivery.documentId || scope.epoch !== delivery.epoch || !targets.some(value => {
      const target = object(value)
      return target?.kind === 'course-surface' && container?.kind === 'page' && target.surfaceId === container.pageId
    })) fail('creation-production-scope', '候选范围不属于原生产回执；未捕获其他页面替代成果')
  }
  const requirements = input.requirements && creationRequirementsSchema.parse(input.requirements)
  const id = 'candidate:' + digest(canonical({ producer: input.producer, scopes: prepared.scopes.map(({ path, version }) => ({ path, version })),
    ...(requirements ? { requirements } : {}) }))
  // A declared visual review covers its whole candidate. Mechanical conditions
  // add a render only for their own scopes; the full original contract remains
  // frozen above and must not turn an unrelated sibling into a screenshot task.
  const renderScopes = checks.includes('visual') && input.storage !== 'document' ? prepared.scopes : prepared.scopes.filter(scope =>
    requirements && conditionsForScope(requirements, scope.path).some(condition => condition.kind !== 'native-text'))
  const renderPaths = new Set(renderScopes.map(scope => scope.path))
  const otherScopes = prepared.scopes.filter(scope => !renderPaths.has(scope.path))
  const groups = [
    ...(renderScopes.length ? [{ scopes: renderScopes, checks: [...new Set([...checks, 'visual' as const])] }] : []),
    ...(otherScopes.length ? [{ scopes: otherScopes, checks }] : []),
  ]
  const observations = { sources: [] as PreparedTaskSource[], evidence: [] as CreationCandidateEvidence[],
    observations: [] as Array<{ scope: string; observation: ObservationResult }> }
  if (port.evidence) for (const group of groups) {
    const captured = await port.evidence(group.scopes, group.checks)
    observations.sources.push(...captured.sources); observations.evidence.push(...captured.evidence)
    observations.observations.push(...captured.observations ?? [])
  }
  const necessary = requirements ? evaluateNecessaryConditions(requirements, prepared.scopes, prepared.snapshots,
    new Map((observations.observations ?? []).map(entry => [entry.scope, entry.observation]))) : undefined
  if (input.storage === 'document') {
    const jobId = production.jobId ?? production.job ?? result?.job
    if (typeof jobId !== 'string' || !jobId || prepared.scopes.some(scope => scope.storage !== 'document'))
      fail('creation-production-scope', '正式成果缺少原生产Job身份')
    const runtimes = prepared.scopes.map(scope => {
      const container = object(object(scope.target)?.container)!
      return { scope: scope.path, scopeVersion: scope.version, file: '', documentId: scope.documentId, epoch: scope.epoch,
        revision: scope.revision, locationId: String(container.pageId),
        ...(scope.editingContext?.stateId ? { stateId: scope.editingContext.stateId } : {}) }
    })
    const candidate = creationCandidateValue({ schemaVersion: 1, storage: 'document', sourceJob: jobId, id,
      producer: input.producer, project: input.project, scopes: prepared.scopes, files: [], evidence: [], runtimes,
      mechanical: { status: 'passed', checks: ['formal-scope', 'producer-committed'] },
      ...(input.reviewContext ? { reviewContext: input.reviewContext } : {}), ...(necessary ? { necessary } : {}) })
    if (!input.handoff) return formalCandidateResult(candidate, input.review)
    // An after edge consumes this first version. Keep the formal checker and
    // write scope intact, and freeze only author files for the dependent worker.
    const first = runtimes[0]!.scope
    const glx = prepared.glxSnapshots.get(first)?.snapshot
    if (!glx || runtimes.some(runtime => runtime.revision !== glx.revision || !prepared.glxSnapshots.has(runtime.scope)))
      fail('stale-revision', '交接页面来自不同版本，未混合首稿')
    const paths = new Set([...prepared.glxSnapshots.values()].flatMap(scope => [...scope.paths]))
    const sources = [...paths].map(name => {
      const bytes = glx.model.resources.assets[name]
      if (!bytes) fail('creation-candidate-incomplete', '交接所需媒体应由宿主提供流式来源')
      return { name, source: glx.documentId + '#project:' + name, bytes, version: 'sha256:' + digest(bytes),
        mimeType: /\.html?$/i.test(name) ? 'text/html' : 'application/octet-stream' }
    })
    return sealCreationCandidate(candidate, sources, port, input.review)
  }
  const allSources = [...prepared.sources, ...observations.sources, ...prepared.runtimeSources]
  const names = new Set(allSources.map(source => source.name))
  if (names.size !== allSources.length) fail('creation-candidate-protocol', '候选与检查证据的来源名称重复')
  const evidence = observations.evidence.map(entry => {
    const scope = prepared.scopes.find(scope => scope.path === entry.scope)
    const source = allSources.find(source => source.name === entry.file)
    if (!scope || entry.scopeVersion !== scope.version || !source || entry.kind === 'visual' && !/^image\/(?:png|jpeg|webp|gif)$/i.test(source.mimeType))
      fail('creation-evidence-stale', '检查证据没有绑定本候选的实际范围版本')
    return structuredClone(entry)
  })
  const mechanical: CreationCandidate['mechanical'] = { status: 'passed', checks: ['formal-scope', 'complete-source-closure', 'json-format', 'sealed-bytes'] }
  return sealCreationCandidate({ id, producer: input.producer, project: input.project, scopes: prepared.scopes, mechanical, evidence,
    ...(prepared.runtimes.length ? { runtimes: prepared.runtimes } : {}),
    ...(input.reviewContext ? { reviewContext: input.reviewContext } : {}), ...(necessary ? { necessary } : {}) }, allSources, port, input.review)
}

function formalCandidateResult(candidate: CreationCandidate, review?: CreationReviewIntent): ToolResult {
  const necessary = candidate.necessary
  return { kind: 'read', data: { candidate, ...(review ? { reviewReady: requiredChecks(review).length > 0
    && (!necessary || necessary.verdict === 'pass' || navigationReviewCanResolve(candidate, review)) } : {}) } }
}

async function sealCreationCandidate(candidate: Omit<CreationCandidate, 'files' | 'schemaVersion'>, allSources: PreparedTaskSource[],
  port: CreationCandidateCapturePort, review?: CreationReviewIntent) {
  const { id, evidence } = candidate
  const manifestName = '__creation_candidate.json'
  if (allSources.some(source => source.name === manifestName)) fail('creation-candidate-protocol', '候选清单名称已占用')
  const bindings = new Map(resolveTaskSourceBindings(allSources, digest).map(entry => [entry.name, entry.moduleBindings]))
  const metadata = allSources.map(source => ({ name: source.name, mimeType: source.mimeType,
    modelRole: source.modelRole ?? (evidence.some(entry => entry.file === source.name) ? 'asset' : 'author-content'),
    digest: digest(source.bytes), byteLength: source.bytes.byteLength,
    ...(bindings.has(source.name) ? { moduleBindings: bindings.get(source.name) } : {}) }))
  const manifest = JSON.stringify({ schemaVersion: 1, candidateId: id, candidate, files: metadata })
  allSources.push({ source: `creation:${id}`, name: manifestName, mimeType: 'application/json',
    version: 'sha256:' + digest(manifest), bytes: new TextEncoder().encode(manifest) })
  port.signal?.throwIfAborted()
  const sealed = await port.seal(allSources)
  port.signal?.throwIfAborted()
  return recoverCreationCandidate(new TextEncoder().encode(manifest), sealed, review)
}

/** Cold recovery reads the original sealed Job group. It never recaptures a
 * document, generates pixels, invokes a checker or invents a newer candidate. */
export function recoverCreationCandidate(manifestBytes: Uint8Array,
  sealed: readonly Pick<CreationCandidateFile, 'name' | 'source' | 'digest' | 'byteLength' | 'moduleBindings'>[], review?: CreationReviewIntent): ToolResult {
  let manifest: Record<string, unknown> | undefined
  try { manifest = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes))) }
  catch { fail('creation-candidate-protocol', '原候选清单不是完整JSON；未重封新版本') }
  const captured = object(manifest?.candidate)
  if (!manifest || manifest.schemaVersion !== 1 || !captured || manifest.candidateId !== captured.id || !Array.isArray(manifest.files))
    fail('creation-candidate-protocol', '原候选清单缺少恢复所需的身份与来源事实')
  const metadata = manifest.files.map(raw => {
    const file = object(raw)
    if (!file || typeof file.name !== 'string' || file.name === '__creation_candidate.json' || typeof file.mimeType !== 'string' || !file.mimeType
      || typeof file.digest !== 'string' || !/^[a-f0-9]{64}$/.test(file.digest) || !Number.isSafeInteger(file.byteLength) || Number(file.byteLength) < 0)
      fail('creation-candidate-protocol', '原候选文件清单格式无效')
    if (file.modelRole !== undefined && !['standard-runtime', 'author-content', 'asset'].includes(String(file.modelRole)))
      fail('creation-candidate-protocol', '原候选文件的宿主检查用途无效')
    validName(file.name)
    return { name: file.name, mimeType: file.mimeType, digest: file.digest, byteLength: Number(file.byteLength),
      modelRole: (file.modelRole ?? 'author-content') as NonNullable<CreationCandidateFile['modelRole']>,
      ...(file.moduleBindings !== undefined ? { moduleBindings: file.moduleBindings } : {}) }
  })
  metadata.push({ name: '__creation_candidate.json', mimeType: 'application/json', digest: digest(manifestBytes),
    byteLength: manifestBytes.byteLength, modelRole: 'author-content' })
  const sealedByName = new Map(sealed.map(file => [file.name, file]))
  if (sealed.length !== metadata.length || sealedByName.size !== sealed.length
    || new Set(metadata.map(file => file.name)).size !== metadata.length || new Set(sealed.map(file => file.source)).size !== sealed.length)
    fail('creation-candidate-incomplete', '原Job未封存完整且唯一的候选文件组')
  const owners = new Set<string>()
  const files = metadata.map(expected => {
    const moduleBindings = validateSealedTaskModuleBindings(expected.moduleBindings, metadata)
    const file = sealedByName.get(expected.name), owner = file && resolveJobArtifactSource(file.source)
    if (!file || !owner || owner.kind !== 'delegation' || owner.name !== expected.name
      || file.digest !== expected.digest || file.byteLength !== expected.byteLength)
      fail('creation-candidate-protocol', '候选封存回执与原清单字节摘要不一致')
    if (canonical(file.moduleBindings) !== canonical(moduleBindings))
      fail('creation-candidate-protocol', '候选封存回执与原清单模块绑定不一致')
    owners.add(owner.job)
    return { ...file, mimeType: expected.mimeType, modelRole: expected.modelRole, ...(moduleBindings ? { moduleBindings } : {}) }
  })
  if (owners.size !== 1) fail('creation-candidate-protocol', '候选文件来自不同Job，未混合封存版本')
  const candidate = creationCandidateValue({ ...captured, schemaVersion: 1, files })
  if (candidate.storage === 'document') return formalCandidateResult(candidate, review)
  const checks = review ? requiredChecks(review) : [], interactive = checks.includes('interaction')
  const missing = checks.filter(check => check !== 'content' && candidate.scopes.some(scope => {
    const runtime = candidate.runtimes?.some(entry => entry.scope === scope.path && entry.scopeVersion === scope.version)
    return check === 'interaction' ? !runtime : !candidate.evidence.some(entry => entry.kind === check
      && entry.scope === scope.path && entry.scopeVersion === scope.version) && !(interactive && runtime)
  }))
  return { kind: 'read', data: { candidate, ...(review ? {
    reviewReady: checks.length > 0 && missing.length === 0 && (!candidate.necessary || candidate.necessary.verdict === 'pass'
      || navigationReviewCanResolve(candidate, review!)),
    ...(missing.length ? { reviewMissing: missing } : {}),
    reviewRequest: { goal: creationReviewGoal(candidate, review), sources: creationReviewSources(candidate, review) },
  } : {}) } }
}

/** Only an already declared interactive check can supply missing live
 * navigation evidence. Known defects and unrelated unknowns stay short-circuited. */
function navigationReviewCanResolve(candidate: CreationCandidate, review: CreationReviewIntent): boolean {
  const necessary = candidate.necessary
  return necessary?.verdict === 'unverified' && requiredChecks(review).includes('interaction')
    && necessary.assessments.filter(item => item.verdict === 'unverified').every(item =>
      necessary.requirements.conditions?.find(condition => condition.id === item.conditionId)?.kind === 'author-navigation')
}

/** Keep the original Job closure intact; the one-shot model only receives the
 * author material and actual evidence it was asked to judge. Unknown/custom
 * implementation stays visible, never classified by filename conventions. */
export function creationReviewSources(candidate: CreationCandidate, review: CreationReviewIntent): string[] {
  creationCandidateValue(candidate)
  if (candidate.storage === 'document') return []
  const checks = requiredChecks(review), evidence = new Set(candidate.evidence
    .filter(entry => checks.includes(entry.kind)).map(entry => entry.file))
  // This exact root entry is reserved and verified by capture/recovery. Its full
  // closure table remains in the sealed Job; the goal supplies its review facts.
  const runtimes = new Set(candidate.runtimes?.map(runtime => runtime.file))
  return candidate.files.filter(file => file.name !== '__creation_candidate.json' && !runtimes.has(file.name)
    && ((file.modelRole ?? 'author-content') === 'author-content' || evidence.has(file.name))).map(file => file.source)
}

export function creationReviewGoal(candidate: CreationCandidate, review: CreationReviewIntent,
  context: CreationReviewContext | undefined = candidate.reviewContext,
  priorIssues: readonly CreationReviewIssue[] = []): string {
  const checks = requiredChecks(review)
  const interactive = checks.includes('interaction')
  const observes = interactive || candidate.storage === 'document' && checks.includes('visual')
  const priorBlockers = priorIssues.filter(issue => issue.severity === 'blocking' && candidate.scopes.some(scope => scope.path === issue.scope))
  return (interactive
    ? '只检查这个冻结候选。在独立预览中按实际设计使用 view.check 检查单步或连续动作和结果，必要时用 view.observe 取得证据。动作后的画面和状态直接用于判断。不读取父历史、不编辑、不委派、不自行返修。\n'
    : observes ? '只检查这个正式候选，在独立预览使用 view.observe 取得声明的视觉证据；不扩大为交互检查，不读取父历史、不编辑、不委派、不自行返修。只报告阻断缺陷与必要建议；风格偏好不算阻断。\n'
    : '只判断这个冻结候选，不读取父历史，不编辑、不委派、不重复截图或开启返修循环。只报告阻断缺陷与必要建议；风格偏好不算阻断。\n')
    + JSON.stringify({ candidateId: candidate.id, ...(context ? { context } : {}), criteria: review.criteria, checks,
      uncovered: allChecks.filter(check => !checks.includes(check)),
      scopes: candidate.scopes.map(({ path, version }) => ({ path, version })),
      evidence: candidate.evidence.filter(entry => checks.includes(entry.kind)),
      ...(priorBlockers.length ? { priorBlockers } : {}),
      ...(candidate.necessary ? { necessary: { conditions: candidate.necessary.requirements.conditions?.filter(condition =>
        candidate.scopes.some(scope => conditionsForScope(candidate.necessary!.requirements, scope.path).includes(condition))),
      assessments: candidate.necessary.assessments } } : {}),
      output: { ...(interactive || candidate.storage === 'document' ? {} : { candidateId: candidate.id }),
        assessments: checks.map(check => ({ check, verdict: 'pass | blocking | unverified',
        issues: [{ severity: 'blocking | advisory', scope: '使用给定path', description: '证据显示的实际症状或操作结果及其影响',
          ...(context?.draft ? { defect: { kind: 'render | visual | interaction | requirement',
            target: '稳定对象名（同一问题沿用原 target）', expected: '修复后的可见结果（同一问题沿用原 expected）',
            evidence: '画面的 image.resourceId 或动作的 actionReceipt.operationId；内容维度的 requirement 写实际检查的内容位置' } } : {}) }] })) } })
    + '\n仅返回完整JSON。context是生产背景，criteria按checks逐项判断；未分配维度保持uncovered，不扩大本次必检范围。content检查内容、实现与绑定，不能宣称实际操作通过；visual只依据实际图片，interaction只依据原动作回执；任一必检维度证据不足须返回该项unverified。'
    + (context?.draft ? FIRST_DRAFT_REVIEW_GUIDANCE + '本检查者只报告判断。'
      + (interactive ? '利用必要交互已取得的画面判断渲染和主要入口可见性，严重问题可阻断该路径。' : '')
      + 'blocking 必须给出 defect 和该范围原始证据；证据不足给 unverified。' : '')
    + (priorBlockers.length ? '优先复验 priorBlockers 及修改实际影响的对象，沿用未变范围的原判断。仍失败的问题沿用原 kind、target、expected，更新症状和实际证据。' : '')
    + (observes ? '各scope使用view.observe的path选择自己的冻结版本；导航到另一scope不能替代该scope自身版本的观察。' : '')
    + (interactive ? '按实际功能选择必要动作，不预设每页按钮。必要导航尚未验证时，沿实际作者入口展开并取得动作和观察证据；不以当前折叠态的空绑定断言作者路径缺失，也不以配置或文字自报通过。完成声明判断即交回，动作结果unknown不重发或自称通过。' : '')
}

/** Validate only the original host candidate contract, never arbitrary nested tool content. */
export function creationCandidateValue(value: unknown): CreationCandidate {
  const candidate = object(value)
  if (!candidate || candidate.schemaVersion !== 1 || typeof candidate.id !== 'string' || !candidate.id.startsWith('candidate:')
    || typeof candidate.project !== 'string' || !candidate.project || typeof candidate.producer !== 'string' || !candidate.producer
    || !Array.isArray(candidate.scopes) || !candidate.scopes.length || !Array.isArray(candidate.files)
    || !Array.isArray(candidate.evidence) || object(candidate.mechanical)?.status !== 'passed')
    fail('creation-candidate-protocol', '缺少原始完整候选回执')
  const formal = candidate.storage === 'document'
  if (candidate.storage !== undefined && !formal || formal && (typeof candidate.sourceJob !== 'string' || !candidate.sourceJob
    || candidate.evidence.length)) fail('creation-candidate-protocol', '正式页面回执须绑定原生产作业，检查直接使用正式范围')
  if (candidate.reviewContext !== undefined) {
    const context = object(candidate.reviewContext), design = object(context?.design)
    if (!context || typeof context.task !== 'string' || !context.task.trim() || !design
      || !['designed', 'existing', 'open'].includes(String(design.mode)) || typeof design.summary !== 'string' || !design.summary.trim()
      || design.shared !== undefined && typeof design.shared !== 'string'
      || context.draft !== undefined && context.draft !== true
      || context.request !== undefined && (typeof context.request !== 'string' || !context.request.trim()))
      fail('creation-candidate-protocol', '原候选的生产背景格式无效')
  }
  const paths = new Set<string>(), sources = new Set<string>(), jobs = new Set<string>()
  const candidateFiles = new Map<string, Record<string, unknown>>()
  for (const raw of candidate.files) {
    const file = object(raw)
    if (!file || typeof file.name !== 'string' || typeof file.source !== 'string' || typeof file.mimeType !== 'string' || !file.mimeType
      || typeof file.digest !== 'string' || !/^[a-f0-9]{64}$/.test(file.digest) || !Number.isSafeInteger(file.byteLength) || Number(file.byteLength) < 0
      || file.modelRole !== undefined && !['standard-runtime', 'author-content', 'asset'].includes(String(file.modelRole)))
      fail('creation-candidate-protocol', '候选原文件回执缺少格式、摘要或完整长度')
    validName(file.name)
    let owner: ReturnType<typeof resolveJobArtifactSource>
    try { owner = resolveJobArtifactSource(file.source) } catch { fail('creation-candidate-protocol', '候选原文件来源格式无效') }
    if (!owner || owner.kind !== 'delegation' || owner.name !== file.name || candidateFiles.has(file.name) || sources.has(file.source))
      fail('creation-candidate-protocol', '候选原文件来源不属于唯一封存组')
    candidateFiles.set(file.name, file); sources.add(file.source); jobs.add(owner.job)
  }
  if ((!formal || candidate.files.length) && (jobs.size !== 1 || !candidateFiles.has('__creation_candidate.json'))) fail('creation-candidate-protocol', '候选缺少原封存清单或混合了不同Job')
  for (const raw of candidate.files) validateSealedTaskModuleBindings(object(raw)!.moduleBindings,
    candidate.files as Array<{ name: string; digest: string }>)
  for (const raw of candidate.scopes) {
    const scope = object(raw)
    if (!scope || typeof scope.path !== 'string' || !scope.path || paths.has(scope.path) || typeof scope.documentId !== 'string' || !scope.documentId
      || typeof scope.epoch !== 'string' || !scope.epoch || !Number.isSafeInteger(scope.revision) || Number(scope.revision) < 0 || !object(scope.target)
      || typeof scope.version !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(scope.version) || !Array.isArray(scope.files) || (!formal && !scope.files.length)
      || formal && (scope.storage !== 'document' || scope.files.length)
      || new Set(scope.files).size !== scope.files.length || scope.files.some(file => typeof file !== 'string' || !candidateFiles.has(file)))
      fail('creation-candidate-protocol', '候选正式范围或原来源闭包无效')
    const bound = scope.files.some(name => candidateFiles.get(name)?.moduleBindings !== undefined)
    if (bound ? scope.moduleBindingsVersion !== 1 : scope.moduleBindingsVersion !== undefined)
      fail('creation-candidate-protocol', '候选范围的模块解释版本与原文件清单不一致')
    paths.add(scope.path)
  }
  for (const raw of candidate.evidence) {
    const evidence = object(raw), scope = candidate.scopes.find(raw => object(raw)?.path === evidence?.scope)
    const file = typeof evidence?.file === 'string' && candidateFiles.get(evidence.file)
    if (!evidence || typeof evidence.kind !== 'string' || !['visual', 'interaction'].includes(evidence.kind) || !scope || object(scope)?.version !== evidence.scopeVersion || !file
      || evidence.kind === 'visual' && (typeof file.mimeType !== 'string' || !/^image\/(?:png|jpeg|webp|gif)$/i.test(file.mimeType)))
      fail('creation-evidence-stale', '原检查证据未绑定候选范围版本')
  }
  if (candidate.runtimes !== undefined) {
    if (!Array.isArray(candidate.runtimes) || !candidate.runtimes.length)
      fail('creation-candidate-protocol', '候选交互运行材料格式无效')
    const runtimeScopes = new Set<string>(), runtimeFiles = new Set<string>()
    for (const raw of candidate.runtimes) {
      const runtime = object(raw), scope = object(candidate.scopes.find(raw => object(raw)?.path === runtime?.scope))
      const file = typeof runtime?.file === 'string' && candidateFiles.get(runtime.file), container = object(object(scope?.target)?.container)
      if (!runtime || !scope || runtime.scopeVersion !== scope.version || runtime.documentId !== scope.documentId
        || runtime.epoch !== scope.epoch || runtime.revision !== scope.revision || typeof runtime.locationId !== 'string'
        || runtime.locationId !== (container?.kind === 'page' ? container.pageId : undefined)
        || runtime.stateId !== undefined && (typeof runtime.stateId !== 'string' || !runtime.stateId)
        || typeof runtime.file !== 'string' || (formal ? runtime.file !== '' : !/^__review_runtime\/[1-9]\d*\.glx$/.test(runtime.file))
        || !formal && (!file || file.mimeType !== 'application/octet-stream' || file.modelRole !== 'asset' || Number(file.byteLength) <= 0)
        || runtimeScopes.has(String(runtime.scope)) || !formal && runtimeFiles.has(runtime.file)
        || candidate.evidence.some(raw => object(raw)?.file === runtime.file))
        fail('creation-evidence-stale', '交互运行材料未绑定本候选的唯一原范围与封存文件')
      runtimeScopes.add(String(runtime.scope)); runtimeFiles.add(runtime.file)
    }
  }
  if (candidate.necessary !== undefined) {
    const necessary = object(candidate.necessary)
    if (!necessary || !reviewVerdict(necessary.verdict)
      || !Array.isArray(necessary.assessments) || !Array.isArray(necessary.issues))
      fail('creation-candidate-protocol', '必要交付条件缺少原始机械判断')
    const requirements = creationRequirementsSchema.parse(necessary.requirements)
    const assessments = necessary.assessments as unknown[]
    const expected = (candidate.scopes as unknown as CreationCandidateScope[]).flatMap(scope => conditionsForScope(requirements, scope.path)
      .map(condition => ({ conditionId: condition.id, scope: scope.path, scopeVersion: scope.version })))
    if (assessments.length !== expected.length || expected.some(entry => assessments.filter(raw => {
      const item = object(raw)
      return item?.conditionId === entry.conditionId && item.scope === entry.scope && item.scopeVersion === entry.scopeVersion
        && reviewVerdict(item.verdict) && typeof item.evidence === 'string'
    }).length !== 1)) fail('creation-candidate-protocol', '必要条件没有逐一绑定原候选范围版本')
    const actual = necessary.assessments.some(raw => object(raw)?.verdict === 'blocking') ? 'blocking'
      : necessary.assessments.some(raw => object(raw)?.verdict === 'unverified') ? 'unverified' : 'pass'
    if (actual !== necessary.verdict || necessary.issues.some(raw => { const issue = object(raw)
      return !issue || typeof issue.scope !== 'string' || !paths.has(issue.scope) || !reviewSeverity(issue.severity) || typeof issue.description !== 'string' }))
      fail('creation-candidate-protocol', '必要条件机械结论与原始证据不一致')
  }
  if (candidate.id !== 'candidate:' + digest(canonical({ producer: candidate.producer,
    scopes: candidate.scopes.map(raw => { const scope = object(raw)!; return { path: scope.path, version: scope.version } }),
    ...(candidate.necessary ? { requirements: object(candidate.necessary)!.requirements } : {}) })))
    fail('creation-candidate-protocol', '候选身份与原正式范围版本不一致')
  return candidate as unknown as CreationCandidate
}

export interface CreationInteractionReviewInput { candidate: CreationCandidate; review: CreationReviewIntent; previous?: CreationReviewGate }
/** Supplied only by Engine after reading the original Job's completed native
 * child journal. Neither graph input nor a model report may supply this proof. */
export interface CreationReviewHostEvidence {
  candidateId: string
  jobId: string
  childRunId: string
  childStatus: 'completed'
  receipts: Array<{ callId: string; tool: 'view.observe' | 'view.click' | 'view.input' | 'view.check'; result: ToolResult;
    purpose?: 'required' | 'diagnostic' }>
}

function readonlyVerdict(reply: unknown, candidate: CreationCandidate, hostEvidence?: CreationReviewHostEvidence): unknown {
  const data = readData(reply), snapshot = object(data?.snapshot) ?? data
  if (!snapshot || snapshot.status !== 'ready' || snapshot.terminal === false || snapshot.stopped === true || snapshot.candidateComplete !== true
    ) fail('creation-review-unverified', '独立检查没有完整原始Job结论')
  let text = snapshot.summary
  if (snapshot.executionKind === 'native' || hostEvidence) {
    const jobIds = [data?.job, data?.jobId, snapshot.job, snapshot.jobId].filter(value => value !== undefined)
    if (snapshot.executionKind !== 'native' || snapshot.terminal !== true || !hostEvidence
      || hostEvidence.candidateId !== candidate.id || hostEvidence.childStatus !== 'completed'
      || !hostEvidence.jobId || !hostEvidence.childRunId || snapshot.childRunId !== hostEvidence.childRunId
      || !jobIds.length || jobIds.some(value => value !== hostEvidence.jobId))
      fail('creation-review-unverified', '交互判断缺少原独立子运行与Job的可信身份')
    const delivered = object(snapshot.textDelivery)
    if (delivered) {
      if (delivered.complete !== true || typeof delivered.text !== 'string')
        fail('creation-review-unverified', '交互检查没有完整最终正文')
      text = delivered.text
    }
  }
  if (typeof text !== 'string') fail('creation-review-unverified', '独立检查没有完整原始Job结论')
  try { return JSON.parse(text) }
  catch { return fail('creation-review-protocol', '独立检查未返回声明的完整JSON判断；未自动重问') }
}

interface TrustedInteractionEvidence {
  observed: Set<string>
  afterActionObservations: Array<{ callId: string; scope: string; observation: ObservationResult }>
  images: Map<string, string>
  actions: Map<string, string>
}
type ReviewReceipt = CreationReviewHostEvidence['receipts'][number]
type ReviewStepReceipt = ReviewReceipt & { expectation?: 'matched' | 'mismatch' | 'unverified' }

function reviewStepReceipts(receipt: ReviewReceipt): ReviewStepReceipt[] {
  if (receipt.tool !== 'view.check' || receipt.result.kind === 'error') return [receipt]
  const batch = object(readData(receipt.result)?.check)
  if (!batch || (batch.initial !== undefined && !object(batch.initial)) || !Array.isArray(batch.steps))
    fail('creation-review-protocol', '顺序检查缺少原始观察和动作回执')
  return [
    ...(batch.initial ? [{ callId: `${receipt.callId}:observe`, tool: 'view.observe' as const, result: batch.initial as ToolResult,
      purpose: receipt.purpose }] : []),
    ...batch.steps.map((value, index): ReviewStepReceipt => {
      const step = object(value), expectation = object(step?.expectation)?.status
      if (!step || step.index !== index || (step.tool !== 'view.click' && step.tool !== 'view.input') || !object(step.result)
        || expectation !== undefined && expectation !== 'matched' && expectation !== 'mismatch' && expectation !== 'unverified')
        fail('creation-review-protocol', '顺序检查的原始动作回执无效')
      return { callId: `${receipt.callId}:${index}`, tool: step.tool, result: step.result as ToolResult, purpose: receipt.purpose,
        ...(expectation ? { expectation } : {}) }
    }),
  ]
}

function trustedInteractionEvidence(candidate: CreationCandidate, proof: CreationReviewHostEvidence | undefined,
  verdict: CreationReviewVerdict): TrustedInteractionEvidence {
  if (!proof || !Array.isArray(proof.receipts)) fail('creation-review-unverified', '交互检查缺少原子运行的实际动作回执')
  const observed = new Set<string>(), calls = new Set<string>(), appliedScopes = new Set<string>()
  const images = new Map<string, string>(), actions = new Map<string, string>()
  const afterActionObservations: TrustedInteractionEvidence['afterActionObservations'] = []
  let applied = 0, knownFailure = 0, requiredFailure = 0
  for (const receipt of proof.receipts.flatMap(reviewStepReceipts)) {
    if (!receipt.callId || calls.has(receipt.callId) || !['view.observe', 'view.click', 'view.input', 'view.check'].includes(receipt.tool))
      fail('creation-review-protocol', '交互检查原动作身份重复或无效')
    calls.add(receipt.callId)
    const result = object(receipt.result), facts = object(result?.data), action = object(facts?.actionReceipt)
    if (action?.application === 'unknown' || result?.kind === 'error' && /(?:^|-)outcome-unknown$/.test(String(result.code)))
      fail('creation-review-unverified', '原交互动作结果仍为unknown；未重发动作或把未知当通过')
    const binding = object(facts?.frozenCandidate)
    // A known rejected call without dispatch facts is not positive evidence.
    if (result?.kind === 'error' && !binding && !action) continue
    const runtime = candidate.runtimes?.find(runtime => runtime.scope === binding?.scope)
    if (!binding || binding.candidateId !== candidate.id || !runtime || binding.scopeVersion !== runtime.scopeVersion)
      fail('creation-review-unverified', '交互动作不属于当前候选的原冻结范围')
    const actionApplied = receipt.tool !== 'view.observe' && action?.dispatch === 'dispatched' && action.application === 'applied'
    const actionFailed = receipt.tool !== 'view.observe' && (isBlockingPreviewAction(action, receipt.expectation)
      || !candidate.reviewContext?.draft && result?.kind === 'error' && action?.dispatch === 'dispatched'
      && ['applied', 'not_applied'].includes(String(action.application)))
    if (actionFailed) {
      knownFailure++
      if (receipt.purpose !== 'diagnostic') requiredFailure++
    }
    if (result?.kind === 'read') {
      const identity = object(facts?.identity), image = object(facts?.image)
      if (facts?.source !== 'isolated-published' || identity?.documentId !== runtime.documentId || identity.epoch !== runtime.epoch
        || identity.revision !== runtime.revision || typeof identity.locationId !== 'string' || !identity.locationId
        || receipt.tool === 'view.observe' && runtime.stateId !== undefined && identity.stateId !== runtime.stateId)
        fail('creation-review-unverified', '交互观察与原冻结运行材料的身份不一致')
      if (actionApplied && action.observation === 'complete' && !actionFailed && receipt.expectation !== 'unverified') {
        applied++; appliedScopes.add(runtime.scope)
      }
      // Navigation after an action can show a destination from the origin's
      // snapshot. It does not establish that destination's own scope version.
      if (identity.locationId === runtime.locationId && typeof image?.resourceId === 'string' && image.resourceId) {
        images.set(image.resourceId, runtime.scope)
        if (runtime.stateId === undefined || identity.stateId === runtime.stateId) {
          observed.add(runtime.scope)
          if (appliedScopes.has(runtime.scope)) afterActionObservations.push({ callId: receipt.callId, scope: runtime.scope,
            observation: facts as unknown as ObservationResult })
        }
      }
    } else if (result?.kind !== 'error') fail('creation-review-protocol', '交互子任务返回了非观察动作回执')
    if ((actionFailed || actionApplied && action.observation === 'complete') && typeof action?.operationId === 'string')
      actions.set(action.operationId, runtime.scope)
  }
  if (candidate.scopes.some(scope => !observed.has(scope.path)))
    fail('creation-review-unverified', '交互检查没有逐范围观察各自原冻结版本')
  const interaction = verdict.assessments?.find(value => value.check === 'interaction')?.verdict ?? verdict.verdict
  if (requiredFailure && interaction !== 'blocking')
    fail('creation-review-unverified', '原交互存在已知失败；其他动作成功或文字自报不能将其消除')
  const visualBlock = verdict.issues.some(issue => issue.severity === 'blocking' && issue.defect
    && (issue.defect.kind === 'render' || issue.defect.kind === 'visual') && images.get(issue.defect.evidence) === issue.scope)
  if (verdict.checked.includes('interaction') && !applied && !(interaction === 'blocking' && (knownFailure || visualBlock)))
    fail('creation-review-unverified', '交互判断没有可核对的实际操作；文字自报不能替代动作')
  return { observed, afterActionObservations, images, actions }
}

/** Supplement only unknown navigation conditions using validated original
 * receipts. No candidate bytes, author configuration or other live revision is changed. */
function resolveNecessaryNavigation(candidate: CreationCandidate, evidence: TrustedInteractionEvidence): CreationNecessaryReviewResolution | undefined {
  const original = candidate.necessary
  if (!original || !original.assessments.some(item => item.verdict === 'unverified')) return undefined
  const observations: CreationNecessaryReviewResolution['observations'] = []
  const assessments = original.assessments.map(item => {
    const condition = original.requirements.conditions?.find(condition => condition.id === item.conditionId)
    const scope = candidate.scopes.find(scope => scope.path === item.scope && scope.version === item.scopeVersion)
    if (item.verdict !== 'unverified' || condition?.kind !== 'author-navigation' || !scope) return structuredClone(item)
    for (const receipt of evidence.afterActionObservations.filter(receipt => receipt.scope === item.scope)) {
      const checked = evaluateNecessaryConditions({ ...original.requirements, conditions: [condition] }, [scope],
        new Map(), new Map([[scope.path, receipt.observation]])).assessments[0]
      if (checked?.verdict !== 'pass') continue
      observations.push({ conditionId: item.conditionId, scope: item.scope, scopeVersion: item.scopeVersion, callId: receipt.callId })
      return checked
    }
    return structuredClone(item)
  })
  return { assessments, observations }
}

function reviewIssues(value: unknown, scopes: ReadonlySet<string>, structured: boolean): CreationReviewIssue[] {
  if (!Array.isArray(value)) fail('creation-review-protocol', '检查问题格式无效')
  return value.map(issue => {
    const item = object(issue)
    if (!item || !reviewSeverity(item.severity) || typeof item.scope !== 'string' || !scopes.has(item.scope)
      || typeof item.description !== 'string' || !item.description.trim())
      fail('creation-review-protocol', '检查问题必须指向本候选的明确范围')
    const defect = object(item.defect)
    if (item.defect !== undefined || structured && item.severity === 'blocking') {
      if (!defect || typeof defect.kind !== 'string' || !['render', 'visual', 'interaction', 'requirement'].includes(defect.kind)
        || [defect.target, defect.expected, defect.evidence].some(value => typeof value !== 'string' || !value.trim()))
        fail('creation-review-unverified', '首稿返修需要具体对象、预期结果和同范围原始证据')
    }
    return { severity: item.severity, scope: item.scope, description: item.description,
      ...(defect ? { defect: { kind: defect.kind, target: defect.target, expected: defect.expected, evidence: defect.evidence } } : {}) } as CreationReviewIssue
  })
}

function verifyReviewDefects(candidate: CreationCandidate, verdict: CreationReviewVerdict, evidence?: TrustedInteractionEvidence) {
  if (!candidate.reviewContext?.draft) return
  for (const issue of verdict.issues) {
    if (issue.severity !== 'blocking' || !issue.defect) continue
    const defect = issue.defect
    if (defect.kind === 'requirement' && (verdict.assessments
      ? verdict.assessments.some(assessment => assessment.check === 'content' && assessment.issues.includes(issue))
      : verdict.checked.includes('content'))) continue
    if (defect.kind === 'interaction' && evidence?.actions.get(defect.evidence) === issue.scope) continue
    if ((defect.kind === 'render' || defect.kind === 'visual') && (evidence?.images.get(defect.evidence) === issue.scope
      || candidate.evidence.some(item => item.kind === 'visual' && item.scope === issue.scope && item.file === defect.evidence))) continue
    fail('creation-review-unverified', '阻断问题缺少该范围的实际画面、动作或必要内容证据；未启动返修')
  }
}

function blockerIdentity({ scope, description, defect }: CreationReviewIssue): string {
  const normalized = (text: string) => text.normalize('NFC').trim().replace(/\s+/gu, ' ')
  return defect ? canonical([scope, defect.kind, normalized(defect.target), normalized(defect.expected)])
    : canonical([scope, description])
}

function reviewSeverity(value: unknown): value is CreationReviewIssue['severity'] {
  return value === 'blocking' || value === 'advisory'
}
function reviewVerdict(value: unknown): value is CreationReviewVerdict['verdict'] {
  return value === 'pass' || value === 'blocking' || value === 'unverified'
}
function consistentAssessment(verdict: unknown, issues: CreationReviewIssue[]): CreationReviewVerdict['verdict'] {
  if (!reviewVerdict(verdict)) fail('creation-review-protocol', '独立检查判断格式无效')
  if (verdict === 'pass' && issues.some(issue => issue.severity === 'blocking')
    || verdict === 'blocking' && !issues.some(issue => issue.severity === 'blocking'))
    fail('creation-review-protocol', '检查结论与阻断问题不一致')
  return verdict
}

/** Legacy global results remain authoritative as recorded. New results bind
 * each verdict to an assigned dimension; unassigned dimensions cannot gate it. */
function scopedReviewVerdict(parsed: Record<string, unknown>, candidate: CreationCandidate,
  review: CreationReviewIntent, scopes: ReadonlySet<string>): CreationReviewVerdict {
  const checks = requiredChecks(review)
  if (parsed.candidateId !== candidate.id) fail('creation-review-protocol', '独立检查身份无效')
  if (parsed.assessments === undefined) {
    if (!Array.isArray(parsed.checked) || parsed.checked.some(check => !allChecks.includes(check as CreationCheckKind)))
      fail('creation-review-protocol', '独立检查身份或判断格式无效')
    const issues = reviewIssues(parsed.issues, scopes, candidate.reviewContext?.draft === true)
    return { candidateId: candidate.id, verdict: consistentAssessment(parsed.verdict, issues),
      checked: parsed.checked as CreationCheckKind[], issues }
  }
  if (!Array.isArray(parsed.assessments) || parsed.verdict !== undefined
    || parsed.checked !== undefined || parsed.issues !== undefined)
    fail('creation-review-protocol', '逐项检查须使用明确维度判断，不能混入旧总判断')
  const assigned = new Map<CreationCheckKind, CreationReviewAssessment>()
  for (const raw of parsed.assessments) {
    const item = object(raw), check = item?.check as CreationCheckKind
    if (!item || !allChecks.includes(check)) fail('creation-review-protocol', '独立检查维度无效')
    if (!checks.includes(check)) continue
    if (assigned.has(check)) fail('creation-review-protocol', '同一必检维度有重复判断')
    const issues = reviewIssues(item.issues, scopes, candidate.reviewContext?.draft === true)
    assigned.set(check, { check, verdict: consistentAssessment(item.verdict, issues), issues })
  }
  if (checks.some(check => !assigned.has(check))) fail('creation-review-unverified', '独立检查缺少必检维度的完整判断')
  const assessments = checks.map(check => assigned.get(check)!)
  return { candidateId: candidate.id,
    verdict: assessments.some(item => item.verdict === 'unverified') ? 'unverified'
      : assessments.some(item => item.verdict === 'blocking') ? 'blocking' : 'pass',
    checked: checks, issues: assessments.flatMap(item => item.issues), assessments,
    uncovered: allChecks.filter(check => !checks.includes(check)) }
}

export interface CreationReviewGateInput { candidate: CreationCandidate; reply?: unknown; replyNode?: string; review: CreationReviewIntent;
  /** Current authorized handle after continuation; the immutable candidate retains its original handle. */
  project?: string
  attempt: number; previous?: CreationReviewGate }
export function evaluateCreationReview(input: CreationReviewGateInput, hostEvidence?: CreationReviewHostEvidence): ToolResult {
  const candidate = creationCandidateValue(input.candidate), scopes = new Set(candidate.scopes.map(scope => scope.path))
  if (candidate.necessary && ((candidate.necessary.requirements.checks ?? []).some(check => !requiredChecks(input.review).includes(check))
    || !input.review.criteria.includes(candidate.necessary.requirements.criteria)))
    fail('creation-review-protocol', '候选检查不得省略任务级必要判断条件')
  if (!Number.isSafeInteger(input.attempt) || input.attempt < 0 || !Number.isSafeInteger(input.review.maxRepairs ?? 1)
    || (input.review.maxRepairs ?? 1) < 0 || input.attempt > (input.review.maxRepairs ?? 1))
    fail('creation-review-protocol', '本项检查的有限返修声明无效')
  const scopeVersions = candidate.scopes.map(({ path, version }) => ({ path, version }))
  let verdict: CreationReviewVerdict
  let hostReview: CreationReviewGate['hostReview']
  let necessary: CreationReviewGate['necessary']
  try {
    if (candidate.necessary?.verdict !== undefined && (!requiredChecks(input.review).length
      || candidate.necessary.verdict !== 'pass' && !navigationReviewCanResolve(candidate, input.review))) {
      verdict = { candidateId: candidate.id, verdict: candidate.necessary.verdict, checked: [], issues: candidate.necessary.issues }
    } else {
    const parsed = object(readonlyVerdict(input.reply, candidate, hostEvidence))
    if (!parsed) fail('creation-review-protocol', '独立检查身份或判断格式无效')
    // readonlyVerdict has already matched the native job, child and frozen
    // candidate. Detached reports still need their own identity, and an
    // explicitly conflicting identity must never be silently replaced.
    verdict = scopedReviewVerdict(hostEvidence ? { candidateId: hostEvidence.candidateId, ...parsed } : parsed,
      candidate, input.review, scopes)
    if (hostEvidence) hostReview = { jobId: hostEvidence.jobId, childRunId: hostEvidence.childRunId, candidateId: candidate.id }
    const checks = requiredChecks(input.review)
    const trusted = checks.includes('interaction') || candidate.storage === 'document' && checks.includes('visual')
      ? trustedInteractionEvidence(candidate, hostEvidence, verdict) : undefined
    verifyReviewDefects(candidate, verdict, trusted)
    const observed = trusted?.observed ?? new Set<string>()
    if (checks.some(check => !verdict.checked.includes(check)) || checks.some(check => check === 'visual'
      && candidate.scopes.some(scope => !observed.has(scope.path) && !candidate.evidence.some(entry => entry.kind === 'visual'
        && entry.scope === scope.path && entry.scopeVersion === scope.version))))
      fail('creation-review-unverified', '检查缺少声明的实际画面或交互证据')
    if (trusted) necessary = resolveNecessaryNavigation(candidate, trusted)
    if (necessary) {
      const pending = necessary.assessments.filter(item => item.verdict !== 'pass')
      const issues: CreationReviewIssue[] = pending.map(item => {
        const expected = candidate.necessary!.requirements.conditions?.find(condition => condition.id === item.conditionId)?.description ?? item.conditionId
        return { severity: item.verdict === 'blocking' ? 'blocking' : 'advisory',
          scope: item.scope, description: `${expected}：${item.evidence}`,
          ...(item.verdict === 'blocking' ? { defect: { kind: 'requirement', target: item.conditionId, expected, evidence: item.evidence } } : {}) }
      })
      verdict = { ...verdict, verdict: pending.some(item => item.verdict === 'blocking') || verdict.verdict === 'blocking' ? 'blocking'
        : pending.length ? 'unverified' : verdict.verdict, issues: [...verdict.issues, ...issues] }
    }
    }
  } catch (error) {
    return { kind: 'read', data: { candidateId: candidate.id, verdict: 'unverified', checked: [], issues: [], scopeVersions,
      ...(hostReview ? { hostReview } : {}),
      ...(necessary ? { necessary } : {}),
      next: 'stop', reason: error instanceof Error ? error.message : String(error) } satisfies CreationReviewGate }
  }
  const blockers = verdict.issues.filter(issue => issue.severity === 'blocking')
  const previous = input.previous
  const unchanged = previous && scopeVersions.every(scope => previous.scopeVersions.some(old => old.path === scope.path && old.version === scope.version))
  const previousBlockers = new Set(previous?.issues.filter(issue => issue.severity === 'blocking').map(blockerIdentity))
  const repairable = blockers.filter(issue => !previousBlockers.has(blockerIdentity(issue)))
  const noProgress = previous && !repairable.length
  const limit = input.review.maxRepairs ?? 1
  const next = verdict.verdict === 'pass' ? 'accept' : verdict.verdict === 'blocking' && input.attempt < limit && !unchanged && !noProgress ? 'repair' : 'stop'
  const repairPaths = [...new Set(repairable.map(issue => issue.scope))]
  const gate: CreationReviewGate = { ...verdict, scopeVersions, next,
    ...(hostReview ? { hostReview } : {}),
    ...(necessary ? { necessary } : {}),
    ...(next === 'repair' ? { repairTarget: { project: input.project ?? candidate.project, path: repairPaths[0]!, paths: repairPaths },
      repair: { candidateId: candidate.id, criteria: input.review.criteria, issues: repairable } } : {}),
    ...(next === 'stop' ? { reason: verdict.verdict === 'unverified' ? '必要判断没有足够证据；停止并保留未验事实'
      : unchanged || noProgress ? '局部返修没有取得进展；保留阻断缺陷并停止' : '本项有限返修已用完；保留阻断缺陷并停止' } : {}) }
  return { kind: 'read', data: gate }
}

export interface CreationDeliveryGateInput { project: string; units: CreationDeliveryUnit[]; links?: CreationSceneLink[]; entryCheck?: CreationEntryCheck }
export interface CreationDeliveryGatePort {
  status(node: string): string | undefined
  output(node: string): unknown
  currentScopes(input: { project: string; paths: string[] }): Promise<readonly CreationCandidateScope[]>
  /** Host-owned original intent/request, never accepted from graph parameters. */
  taskContract?: CreationTaskContract
  signal?: AbortSignal
}
/** The delivery consumer reads a host gate's supplement against the unchanged
 * original condition table. It cannot turn an old defect or another scope into a pass. */
function reviewedNecessaryAssessments(candidate: CreationCandidate, gate: CreationReviewGate) {
  const original = candidate.necessary, resolved = gate.necessary
  if (!resolved) return original?.assessments
  if (!original || !Array.isArray(resolved.assessments) || !Array.isArray(resolved.observations)
    || gate.hostReview?.candidateId !== candidate.id || !gate.hostReview.jobId || !gate.hostReview.childRunId
    || gate.scopeVersions.length !== candidate.scopes.length
    || candidate.scopes.some(scope => !gate.scopeVersions.some(value => value.path === scope.path && value.version === scope.version)))
    fail('creation-review-protocol', '必要条件补证缺少原候选、范围版本或独立检查身份')
  const key = (item: { conditionId: string; scope: string; scopeVersion: string }) => canonical([item.conditionId, item.scope, item.scopeVersion])
  const resolvedByKey = new Map(resolved.assessments.map(item => [key(item), item]))
  const observationKeys = new Set(resolved.observations.map(item => key(item)))
  if (resolvedByKey.size !== original.assessments.length || resolved.assessments.length !== original.assessments.length
    || observationKeys.size !== resolved.observations.length || resolved.observations.some(item =>
      typeof item.callId !== 'string' || !item.callId.trim() || !resolvedByKey.has(key(item))))
    fail('creation-review-protocol', '必要条件补证的原范围或动作回执不完整')
  for (const before of original.assessments) {
    const after = resolvedByKey.get(key(before))
    if (!after) fail('creation-review-protocol', '必要条件补证省略了原条件')
    if (canonical(before) === canonical(after)) {
      if (observationKeys.has(key(before))) fail('creation-review-protocol', '未变化条件不能冒用补证回执')
      continue
    }
    if (before.verdict !== 'unverified' || after.verdict !== 'pass' || typeof after.evidence !== 'string' || !after.evidence.trim()
      || original.requirements.conditions?.find(condition => condition.id === before.conditionId)?.kind !== 'author-navigation'
      || !observationKeys.has(key(before)))
      fail('creation-review-protocol', '必要条件只能用原范围实际导航补证；既有阻断不能被自报通过')
  }
  if (gate.verdict === 'pass' && resolved.assessments.some(item => item.verdict !== 'pass'))
    fail('creation-review-unverified', '检查通过不能消除仍未完成的必要条件')
  return resolved.assessments
}
/** Consume only original settled receipts, then verify the exact local versions
 * about to be saved. Untouched scopes keep their prior review across a local repair. */
export async function validateCreationDelivery(input: CreationDeliveryGateInput, port: CreationDeliveryGatePort): Promise<ToolResult> {
  const accepted = new Map<string, CreationCandidateScope>(), selected: Array<{ unit: string; candidates: string[]; reviewed: boolean; necessary: boolean }> = []
  const checked = new Set<string>()
  const finalUnits = new Map<string, Map<string, CreationCandidateScope>>()
  let document: Pick<CreationCandidateScope, 'documentId' | 'epoch'> | undefined
  for (const unit of input.units) {
    if (finalUnits.has(unit.name)) fail('creation-candidate-protocol', '交付工作单元名称重复')
    const unitScopes = new Map<string, CreationCandidateScope>()
    const ids: string[] = [], unresolved = new Set<string>(), unverified = new Set<string>()
    let requirementContract: string | undefined
    const required = unit.attempts.some(attempt => !!attempt.check)
    let latest: CreationReviewGate | undefined
    let necessary = true
    for (const attempt of unit.attempts) {
      const status = port.status(attempt.candidate)
      if (status === 'skipped') continue
      if (status !== 'succeeded') fail('creation-delivery-incomplete', `工作单元“${unit.name}”没有完整候选`)
      const candidate = creationCandidateValue(readData(port.output(attempt.candidate))?.candidate)
      if (port.taskContract) validateTaskRequirements(candidate.necessary?.requirements, port.taskContract)
      if (!ids.length) requirementContract = candidate.necessary ? canonical(candidate.necessary.requirements) : undefined
      else if (requirementContract !== (candidate.necessary ? canonical(candidate.necessary.requirements) : undefined))
        fail('creation-review-protocol', '局部新候选不得省略或更换原任务必要条件')
      necessary &&= !!candidate.necessary && (!!candidate.necessary.requirements.conditions?.length
        || !!candidate.necessary.requirements.checks?.length)
      ids.push(candidate.id)
      for (const scope of candidate.scopes) {
        if (document && (scope.documentId !== document.documentId || scope.epoch !== document.epoch))
          fail('creation-candidate-protocol', '候选正式文档身份不一致')
        document ??= { documentId: scope.documentId, epoch: scope.epoch }
        accepted.set(scope.path, scope)
        unitScopes.set(scope.path, scope)
        if (attempt.check || candidate.necessary?.assessments.length) checked.add(scope.path)
        unverified.delete(scope.path)
        if (candidate.necessary?.assessments.some(item => item.scope === scope.path && item.verdict === 'unverified')) unverified.add(scope.path)
      }
      if ((required || candidate.necessary?.requirements.checks?.length || candidate.necessary?.assessments.length) && !attempt.check)
        fail('creation-review-unverified', `工作单元“${unit.name}”的新候选缺少同版本必要检查`)
      if (attempt.check) {
        if (port.status(attempt.check) !== 'succeeded') fail('creation-review-unverified', `工作单元“${unit.name}”的必要独立检查未完成`)
        latest = readData(port.output(attempt.check)) as unknown as CreationReviewGate
        if (!latest || latest.candidateId !== candidate.id) fail('creation-review-protocol', '检查结果未绑定当前候选')
        const necessaryAssessments = reviewedNecessaryAssessments(candidate, latest)
        if (latest.necessary) for (const scope of candidate.scopes) {
          if (!necessaryAssessments?.some(item => item.scope === scope.path && item.verdict === 'unverified')) unverified.delete(scope.path)
        }
        if (latest.verdict === 'unverified' || latest.assessments?.some(item => item.verdict === 'unverified'))
          for (const scope of candidate.scopes) unverified.add(scope.path)
        if (latest.verdict === 'pass' || latest.verdict === 'blocking') {
          for (const scope of candidate.scopes) unresolved.delete(scope.path)
          for (const issue of latest.issues) if (issue.severity === 'blocking') unresolved.add(issue.scope)
        }
      }
    }
    if (unverified.size) fail('creation-review-unverified', `工作单元“${unit.name}”的必要条件仍缺少证据：${[...unverified].join('、')}；其他范围的局部通过未解除该事实`)
    if (!ids.length || required && (latest?.next !== 'accept' || unresolved.size))
      fail('creation-delivery-blocked', latest?.reason ?? `工作单元“${unit.name}”仍有未解决的阻断范围：${[...unresolved].join('、')}`)
    finalUnits.set(unit.name, unitScopes)
    selected.push({ unit: unit.name, candidates: ids, reviewed: required, necessary })
  }
  if (port.taskContract) {
    const covered = new Set([...accepted.keys()].map(scopePathKey))
    const missing = port.taskContract.paths.filter(path => !covered.has(scopePathKey(path)))
    if (missing.length) fail('creation-delivery-incomplete', `交付候选缺少原任务必要范围：${missing.join('、')}；局部候选不能替代完整原任务`)
  }
  if (!accepted.size) fail('creation-delivery-incomplete', '没有可保存的正式候选')
  port.signal?.throwIfAborted()
  const actual = await port.currentScopes({ project: input.project, paths: [...accepted.keys()] })
  port.signal?.throwIfAborted()
  const current = actual[0], byPath = new Map(actual.map(scope => [scope.path, scope]))
  if (!current || actual.length !== accepted.size || byPath.size !== actual.length
    || actual.some(scope => scope.documentId !== current.documentId || scope.epoch !== current.epoch || scope.revision !== current.revision))
    fail('creation-candidate-stale', '交付范围未来自同一当前文档快照；未把混合版本交给保存')
  for (const unit of input.units) for (const dependency of unit.dependencies ?? []) {
    const upstream = input.units.find(value => value.name === dependency.unit), final = finalUnits.get(dependency.unit)
    if (!upstream || !final || upstream.attempts[0]?.candidate !== dependency.candidate || port.status(dependency.candidate) !== 'succeeded')
      fail('creation-candidate-protocol', '交付依赖未指向下游实际消费的原始候选')
    const original = creationCandidateValue(readData(port.output(dependency.candidate))?.candidate)
    // A user may have edited the source since production without a repair node.
    // Compare the consumed page with both the final candidate and the page being saved.
    const changed = original.scopes.filter(scope => [final.get(scope.path), byPath.get(scope.path)].some(page =>
      !page || page.documentId !== scope.documentId || page.epoch !== scope.epoch || page.version !== scope.version)).map(scope => scope.path)
    changed.push(...[...final.keys()].filter(path => !original.scopes.some(scope => scope.path === path)))
    if (changed.length) fail('creation-dependency-stale',
      `工作单元“${unit.name}”消费的上游“${dependency.unit}”候选已变化：${changed.join('、')}；需重新判断该下游，未自动重跑或扩大返修。`)
  }
  for (const [path, expected] of accepted) {
    const current = byPath.get(path)
    if (current?.documentId === expected.documentId && current.epoch === expected.epoch
      && expected.moduleBindingsVersion === undefined && current.moduleBindingsVersion === 1)
      fail('creation-candidate-interpretation-unverified', `旧候选范围“${path}”未封存模块绑定，无法证明原检查适用于当前解释；原候选仍可读取和复核，需显式重新封存当前范围，未重生产或自动调用模型`)
    // An unchecked formal draft has no old quality verdict to preserve. Resolve
    // the same nonempty formal page and save current content; reviewed/file
    // candidates still require their exact checked input version.
    const expectedContainer = object(object(expected.target)?.container)
    if (!current || current.documentId !== expected.documentId || current.epoch !== expected.epoch
      || expectedContainer?.kind === 'page' && object(object(current.target)?.container)?.pageId !== expectedContainer.pageId
      || (expected.storage !== 'document' || checked.has(path)) && current.version !== expected.version)
      fail('creation-candidate-stale', `候选范围“${path}”在检查后已变化；旧检查不适用于新版本，未重放或假称通过`)
  }
  return { kind: 'read', data: { status: 'ready-to-save', units: selected,
    currentDocument: { documentId: current.documentId, epoch: current.epoch, revision: current.revision },
    scopes: actual.map(({ path, version, documentId, epoch }) => ({ path, version, documentId, epoch })),
    quality: selected.every(unit => unit.necessary && unit.reviewed) ? 'necessary-conditions-passed'
      : selected.some(unit => !unit.reviewed) ? 'mechanical-only' : 'declared-checks-passed' } }
}

/** Internal receipt references are checked as graph edges, just like ordinary $ref. */
export function creationHostReferences(node: WorkflowNode): string[] {
  if (node.kind !== 'tool' || node.call.name !== 'workflow.review-gate') return []
  const input = object(node.call.input)
  if (input?.mode === 'review' && input.replyNode !== undefined) {
    if (typeof input.replyNode !== 'string' || !input.replyNode) fail('creation-review-protocol', '检查门缺少原检查节点身份')
    return [input.replyNode]
  }
  if (input?.mode !== 'delivery' || !Array.isArray(input.units)) return []
  return input.units.flatMap(raw => {
    const unit = object(raw)
    if (!Array.isArray(unit?.attempts)) fail('creation-candidate-protocol', '交付门缺少原始候选节点')
    const attempts = unit.attempts.flatMap(rawAttempt => {
      const attempt = object(rawAttempt)
      if (typeof attempt?.candidate !== 'string' || attempt.check !== undefined && typeof attempt.check !== 'string')
        fail('creation-candidate-protocol', '交付门候选节点身份无效')
      return [attempt.candidate, ...(typeof attempt.check === 'string' ? [attempt.check] : [])]
    })
    if (unit.dependencies !== undefined && !Array.isArray(unit.dependencies)) fail('creation-candidate-protocol', '交付依赖声明格式无效')
    const dependencies = ((unit.dependencies ?? []) as unknown[]).map(rawDependency => {
      const dependency = object(rawDependency)
      if (typeof dependency?.unit !== 'string' || !dependency.unit || typeof dependency.candidate !== 'string' || !dependency.candidate)
        fail('creation-candidate-protocol', '交付依赖缺少原工作单元与候选身份')
      return dependency.candidate
    })
    return [...attempts, ...dependencies]
  })
}

/** Internal operations are executable graph protocol, not model-supplied proof. */
export function validateCreationHostNode(node: WorkflowNode, nodes: ReadonlyMap<string, WorkflowNode>, purpose: 'execution' | 'history' = 'execution'): void {
  if (node.kind !== 'tool') return
  const linkTransaction = node.call.name === 'project.edit' || purpose === 'history' && node.call.name === 'batch'
  if (!linkTransaction && !['workflow.candidate', 'workflow.interaction-review', 'workflow.review-gate', 'file.save'].includes(node.call.name)) return
  const input = object(node.call.input)
  if ((node.call.name === 'file.save' || linkTransaction) && input?.expected === undefined) return
  if (!input) fail('creation-candidate-protocol', '内部创作节点参数无效')
  if (input.hostEvidence !== undefined || input.hostReview !== undefined)
    fail('creation-review-protocol', '内部检查不能从图参数接收宿主动作证明')
  const sourceNode = (raw: unknown, kind: string, path: string[] = []): WorkflowNode => {
    const reference = object(object(raw)?.$ref), id = reference?.node
    const source = typeof id === 'string' ? nodes.get(id) : undefined
    if (!source || canonical(reference?.path ?? []) !== canonical(path)
      || (kind === 'worker' ? source.kind !== 'worker' : source.kind !== 'tool' || source.call.name !== kind))
      fail('creation-candidate-protocol', '候选或检查须引用原图的相应完整回执')
    return source
  }
  if (linkTransaction) {
    const gate = sourceNode(input.expected, 'workflow.review-gate', ['data', 'currentDocument'])
    if (gate.kind !== 'tool' || !object(gate.call.input)?.links
      || sourceNode(input.operations, 'workflow.review-gate', ['data', 'linkOperations']).id !== gate.id)
      fail('creation-link-protocol', '接线批次须使用同一个交付核对的正式目标和版本')
    return
  }
  if (node.call.name === 'file.save') {
    const expected = object(input.expected)
    let gate: WorkflowNode
    if (expected?.revision !== undefined) {
      // The retired batch transaction returned result.revision. Only historical
      // receipts may use that exact pair. Both paths require the same review gate.
      const revisionPath = object(object(expected.revision)?.$ref)?.path
      const prior = Array.isArray(revisionPath) && revisionPath[0] === 'result'
      const links = prior ? sourceNode(expected.revision, 'batch', ['result', 'revision'])
        : sourceNode(expected.revision, 'project.edit', ['data', 'revision'])
      if (prior && purpose !== 'history')
        fail('creation-candidate-protocol', '旧版工作流仅供查看。请在当前版本新建工作流后运行。')
      gate = sourceNode(expected.documentId, 'workflow.review-gate', ['data', 'currentDocument', 'documentId'])
      if (links.kind !== 'tool' || sourceNode(object(links.call.input)?.expected, 'workflow.review-gate', ['data', 'currentDocument']).id !== gate.id
        || sourceNode(expected.epoch, 'workflow.review-gate', ['data', 'currentDocument', 'epoch']).id !== gate.id)
        fail('creation-link-protocol', '正式保存须使用原接线事务提交的版本')
    } else gate = sourceNode(input.expected, 'workflow.review-gate', ['data', 'currentDocument'])
    if (gate.kind !== 'tool' || object(gate.call.input)?.mode !== 'delivery')
      fail('creation-candidate-protocol', '创作保存只能使用原交付门的当前版本绑定')
    if (object(gate.call.input)?.links && expected?.revision === undefined)
      fail('creation-link-protocol', '声明的接线须在正式保存前提交')
    return
  }
  if (node.call.name === 'workflow.candidate') {
    const producer = sourceNode(input.production, 'worker')
    if (producer.id !== input.producer || producer.kind !== 'worker' || object(producer.delegation)?.delivery !== 'document')
      fail('creation-production-scope', '正式候选必须跟随原正式内容生产节点')
    return
  }
  if (node.call.name === 'workflow.interaction-review') {
    const candidate = sourceNode(input.candidate, 'workflow.candidate', ['data', 'candidate'])
    if (candidate.kind !== 'tool' || canonical(input.review) !== canonical(object(candidate.call.input)?.review)
      || !object(input.review))
      fail('creation-review-protocol', '独立检查须消费原候选与其明确检查要求')
    if (input.previous !== undefined) sourceNode(input.previous, 'workflow.review-gate', ['data'])
    return
  }
  if (input.mode === 'review') {
    const candidate = sourceNode(input.candidate, 'workflow.candidate', ['data', 'candidate'])
    const interactive = !!object(input.review) && requiredChecks(input.review as unknown as CreationReviewIntent).includes('interaction')
    const reply = input.replyNode === undefined ? input.reply : ref(String(input.replyNode))
    const replySource = nodes.get(String(object(object(reply)?.$ref)?.node))
    const formalReview = replySource?.kind === 'tool' && replySource.call.name === 'workflow.interaction-review'
    const checker = sourceNode(reply, formalReview ? 'workflow.interaction-review' : 'delegate.readonly')
    if (candidate.kind !== 'tool' || checker.kind !== 'tool'
      || interactive && !formalReview
      || (formalReview
        ? sourceNode(object(checker.call.input)?.candidate, 'workflow.candidate', ['data', 'candidate']).id !== candidate.id
          || canonical(object(checker.call.input)?.review) !== canonical(input.review)
        : sourceNode(checker.call.input, 'workflow.candidate', ['data', 'reviewRequest']).id !== candidate.id)
      || canonical(input.review) !== canonical(object(candidate.call.input)?.review))
      fail('creation-review-protocol', '独立检查必须消费同一候选的冻结材料与原判断条件')
    if (input.previous !== undefined) sourceNode(input.previous, 'workflow.review-gate', ['data'])
    return
  }
  if (input.mode !== 'delivery') fail('creation-candidate-protocol', '内部检查门模式无效')
  for (const id of creationHostReferences(node)) {
    const source = nodes.get(id)
    if (source?.kind !== 'tool' || !['workflow.candidate', 'workflow.review-gate'].includes(source.call.name))
      fail('creation-candidate-protocol', '交付只消费原候选与独立检查门回执')
  }
  for (const raw of input.units as unknown[]) {
    const unit = object(raw)!, first = object((unit.attempts as unknown[])[0])
    const candidate = typeof first?.candidate === 'string' ? nodes.get(first.candidate) : undefined
    if (candidate?.kind !== 'tool' || candidate.call.name !== 'workflow.candidate')
      fail('creation-candidate-protocol', '交付工作单元缺少首候选')
    const producer = sourceNode(object(candidate.call.input)?.production, 'worker')
    const consumed = (producer.needs ?? []).filter(id => {
      const source = nodes.get(id)
      return source?.kind === 'tool' && source.call.name === 'workflow.candidate'
    }).sort()
    const declared = ((unit.dependencies ?? []) as unknown[]).map(value => String(object(value)?.candidate)).sort()
    if (canonical(consumed) !== canonical(declared)) fail('creation-candidate-protocol', '交付门缺少工作单元实际消费的上游候选版本')
  }
}
