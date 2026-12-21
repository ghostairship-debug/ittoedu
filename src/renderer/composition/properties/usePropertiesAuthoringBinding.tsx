import { componentSurfaces, componentContainers, componentIsLocked, excelReferences, hasEmbeddedDocumentView, programWorkbooks } from '../../../shared/contracts/component-platform/project'
import { useMemo, useRef } from 'react'
import { backgroundImportHandler } from '../../ui/properties/SharedBackgroundProperties'
import type { ComponentEdit } from '../../../shared/contracts/component-platform/operations'
import type { ComponentInstance, JsonValue } from '../../../shared/contracts/component-platform/project'
import { resolveComponentPresentation } from '../../../shared/contracts/component-platform'
import { mergeComponentBackground } from '../../../shared/componentBackgroundPaint'
import type { CapturedCourseTarget } from '../../documents/CourseV10DocumentBridge'
import { capturedCourseViewIsCurrent, isCourseComponentInputFailure, settleCourseComponentInput } from '../../documents/CourseV10DocumentBridge'
import type { TextRunEdit } from '../../../shared/textRuns'
import { formatTextComponentRange, replaceTextComponentRange, textComponentDataSchema, type TextComponentData } from '../../../components/text/data'
import { parseTableData, tableCellContent, tableTrialCellIds } from '../../../components/table/data'
import type { TableEdit } from '../../../components/table/edit'
import { createChartPropertiesCommands } from '../../ui/properties/chartPropertiesCommands'
import type { AssetMeta } from '../../../shared/contracts/media-v1'
import { useEditorStore } from '../../store/editorStore'
import { projectWithSlideContentDraft } from '../../store/slices/slideAuthoringSlice'
import { selectPropertiesAuthoringReadModel } from './PropertiesAuthoringReadModel'
import { componentInstanceDisplayName } from '../../ui/properties/componentDefinitionPresentation'
import { componentPropertiesEdits, propertiesEffectiveBackground, propertiesFeedbackTargets, propertiesText } from '../../ui/properties/componentProperties'
import type { PropertiesContext } from '../../ui/properties/PropertiesContext'
import type { SlideNativeTextCommands, PropertiesPatch, SlideNativePropertiesContext } from '../../ui/properties/SlideNativePropertiesPanel'
import { buildFlowPropertiesOwner } from '../../ui/properties/FlowPropertiesContextBuilder'
import { buildSpatialPropertiesOwner } from '../../ui/properties/SpatialPropertiesContextBuilder'
import type { BackgroundPreviewTarget } from '../../authoring/backgroundPreview'
import { buildCourseGlobalPropertiesOwner } from '../../ui/properties/CourseGlobalPropertiesContextBuilder'
import { buildRuntimePropertiesContexts } from '../../ui/properties/RuntimePropertiesContextBuilder'
import { applyValidatedComponentOperation, beginComponentOperationPlanning, captureComponentOperation } from '../../../core/drivers/courseV10Operations'
import { surfaceSettingsEdits } from '../../../core/course/courseSemanticEdits'
import { coursePresentationEdits } from '../../../core/tools/coursePresentationEdits'
import { componentDataEdits, componentTableDataEdits } from '../../../core/course/componentDataEdits'
import { planTableLinkInsertion } from '../../../core/course/insertTableLink'
import { setTableTrial } from '../../../core/course/tableTrial'
import { useCourseTableSources } from '../XlsxCourseTables'
import { bindWorkbookProgram, extractEmbeddedWorkbook, readEmbeddedWorkbook, setWorkbookView } from '../embeddedWorkbook'
import { commitEmbeddedEdits, editOfficeField, extractEmbeddedOffice, fieldWorkbook, inspectFieldWord, inspectFieldWorkbook, readEmbeddedOffice, setOfficeView } from '../embeddedOffice'
import { planProgramCell } from '../../../core/course/embeddedWorkbook'
import { writeProgramCell } from '../../../shared/html/programDataRows'
import { canBindWebText, planWebTextField } from '../../../core/course/webWorkbookFields'
import { equalComponentValue } from '../../../shared/componentValue'
import { designJumpPages } from '../../../core/course/embeddedDesign'
import { editDesignField, extractEmbeddedDesign, readEmbeddedDesign, setDesignLayerJump } from '../embeddedDesign'
import { isContentProgramImplementation } from '../../../shared/contentProgramImplementation'
import { isLinkableProgram } from '../embeddedProgram'
import { imageSourceAssetId, openEmbeddedSvg } from '../embeddedImage'
import { readGlxTrialFigure, editGlxTrialFigure, refreshGlxTrialFigure } from '../../documentFiles/html/glxTrialFigure'
import { workbookScale } from '../../../core/course/workbookScale'
import { linkedWorkbookCells, matchingWorkbookCells, workbookCellContext } from '../../course/programCellReadings'
import { webTextChoice } from './webTextChoice'
import { editTrialText } from '../../../core/course/trialFigureText'
import { readTrialDataSource, refreshTrialDataSource } from '../../../core/course/trialDataSource'
import { rebaseTrialPatch, trialFieldId } from '../../../core/course/trialAuthorField'
import { planXlsxTableRefresh, refreshTableTrial } from '../xlsxTableRefresh'
import { inspectComponentInputRules, configureComponentInputRules } from '../../../components/input/authoring'
import { chartDataSchema } from '../../../components/chart/data'
import { useCourseEditorActions } from '../../documents/CourseEditorActionsContext'
import { resolveWorkspaceRoute } from '../../ui/workspaces/WorkspaceRouteContext'
import { componentClickNavigationEdits, componentClickNavigationView } from '../../../shared/componentInteractionData'
import { authorInlineGraphic } from '../../../shared/html/inlineGraphic'
import { authorSpotStyleEdits } from '../../../core/components/authoring/componentAuthorEdits'
import { planProgramMemberEdit, programCanvasEntry, programMemberText } from '../../../core/course/embeddedProgramFiles'
import { programFieldCandidates } from '../../documents/programFieldSource'
import { programScriptEntries } from '../../../core/course/programTextSource'
import type { WebData } from '../../../components/web/data'
import { readRuntimeAuthorSpots } from '../runtime/runtimeLightEditCommands'
import { componentWorkNavigationScenes } from '../../interactions/componentInteractionAuthoring'
import { componentEntranceMotionEdits, componentExitMotionEdits, componentMotionPropertiesView } from '../../../shared/componentMotionAuthoring'
import { previewComponentMotion } from '../../interactions/componentMotionPreview'
import { interactionSelectionIdentity, selectedTextNeighbors, selectionMatchesSpot } from '../../documents/interactionSelection'
import { requestAuthorFieldAction } from '../../editing/commands/objectContextMenu'
import { lessonProjection } from '../../../components/web/lessonPages'
import { prepareWebReadoutScopeEdits } from '../../../components/web/authoringRecords'

const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue
const STALE = '属性草稿对应的编辑目标已经改变，请按 Esc 放弃草稿后重试。'

function programHtml(instance?: ComponentInstance | null) {
  const data = instance?.data
  return data && typeof data === 'object' && !Array.isArray(data) && typeof data.html === 'string' ? data.html : undefined
}

function linkedTableSource(table: ComponentInstance, link: NonNullable<ComponentInstance['tableLink']>): string {
  const data = parseTableData(table.data)
  const cellId = link.kind === 'readout' ? link.cellId : Object.values(link.points)[0]
  const row = data.rows.findIndex(item => item.cells.some(cell => cell.id === cellId))
  const cell = data.rows[row]?.cells.find(item => item.id === cellId)
  const column = data.columns.findIndex(item => item.id === cell?.columnId)
  const name = `「${table.name || '表格'}」`
  if (column < 0) return name
  return name + (link.kind === 'readout' ? `第 ${row + 1} 行，第 ${column + 1} 列` : `第 ${column + 1} 列`)
}

interface TextPropertySession {
  key: string
  target: CapturedCourseTarget
  instanceId: string
  initial: TextComponentData
  current: TextComponentData
  group: string
  composing: boolean
  sharedDraft: boolean
  pending?: Promise<void>
}

function rangeReplacement(before: string, after: string): TextRunEdit {
  const old = Array.from(before), next = Array.from(after)
  let start = 0, end = old.length, tail = next.length
  while (start < end && start < tail && old[start] === next[start]) ++start
  while (end > start && tail > start && old[end - 1] === next[tail - 1]) { --end; --tail }
  return { start, end, original: old.slice(start, end).join(''), replacement: next.slice(start, tail).join('') }
}

/** Original controls bind to a captured V10 document/selection. Session remains the only writer/history owner. */
export function usePropertiesAuthoringBinding({ onReplaceImage }: { readonly onReplaceImage: () => void }): PropertiesContext {
  const read = useEditorStore(selectPropertiesAuthoringReadModel)
  const kernel = useEditorStore(state => state.courseKernel)
  const actions = useCourseEditorActions()
  const sources = useCourseTableSources()
  const fieldPath = read.selectedField?.field.scope?.['document:path']
  const fieldId = trialFieldId(read.selectedField?.field)
  const trialOwner = read.selectedField ? (fieldPath || fieldId?.startsWith('trial-')) && read.project?.instances[read.selectedField.instanceId] : read.selectedInstance
  const html = trialOwner ? programHtml(trialOwner) : undefined
  const figure = useMemo(() => html ? readGlxTrialFigure(html, fieldPath ?? '') : undefined, [html, fieldPath])
  const dataSource = useMemo(() => html && !figure && !read.selectedField ? readTrialDataSource(html) : undefined,
    [html, figure, read.selectedField])
  const scaleOwner = read.selectedField ? read.project?.instances[read.selectedField.instanceId] : read.selectedInstance
  const scaleHtml = scaleOwner?.authoring?.workbookProgram && !fieldPath && !figure && !dataSource ? programHtml(scaleOwner) : undefined
  const scale = useMemo(() => scaleHtml ? workbookScale(scaleHtml) : undefined, [scaleHtml])
  const staticCaption = useMemo(() => read.selectedField && scaleOwner && !hasEmbeddedDocumentView(scaleOwner)
    && canBindWebText(read.selectedField.field, scaleOwner), [read.selectedField, scaleOwner])
  const textSession = useRef<TextPropertySession | null>(null)
  const cellSession = useRef<{ key: string; cellId: string; baseline: string; baselineContent: ReturnType<typeof tableCellContent>;
    group: string; composing: boolean; sharedDraft: boolean; pending?: { text: string; ack: Promise<void> } } | null>(null)
  const key = JSON.stringify([read.documentId, read.epoch, read.rootInstanceId, read.surface?.id, read.activeStateId, read.selectedInstanceIds, read.editingGlobal,
    interactionSelectionIdentity(read.selectedField)])
  const feedback = (value: { kind: 'error' | 'status'; message: string }) => kernel.setFeedback(value.kind === 'error'
    ? { errorMessage: value.message, statusMessage: null } : { errorMessage: null, statusMessage: value.message })
  const report = async (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    if (typeof window !== 'undefined') void window.desktopAPI?.reportDiagnostic?.({ source: 'renderer', message,
      ...(error instanceof Error && error.stack ? { stack: error.stack } : {}) }).catch(() => {})
    if (isCourseComponentInputFailure(error)) {
      try {
        const outcome = await settleCourseComponentInput(error)
        if (outcome === 'applied') return
        try { requireLiveSelection() } catch { return }
        feedback(outcome === 'pending' ? { kind: 'error', message: '这次属性修改的回执尚未确认，输入已保留；请稍后重试查证。' }
          : { kind: 'status', message: '本次属性修改未应用，可在对应位置重新操作。' })
      } catch (failure) {
        try { requireLiveSelection() } catch { return }
        feedback({ kind: 'error', message: failure instanceof Error ? failure.message : String(failure) })
      }
      return
    }
    try { requireLiveSelection() } catch { return }
    feedback({ kind: 'error', message })
  }
  const requireLiveSelection = (): void => {
    const current = selectPropertiesAuthoringReadModel(useEditorStore.getState())
    if (JSON.stringify([current.documentId, current.epoch, current.rootInstanceId, current.surface?.id, current.activeStateId, current.selectedInstanceIds, current.editingGlobal,
      interactionSelectionIdentity(current.selectedField)]) !== key) throw new Error(STALE)
  }
  const liveTarget = (): CapturedCourseTarget => {
    requireLiveSelection()
    const id = read.documentId ?? undefined
    const target = kernel.captureOwnedTarget?.(id) ?? kernel.captureTarget(id)
    return { ...target, surfaceId: read.surface?.id ?? null, activeStateId: read.activeStateId }
  }
  const sharedDraftFor = (target: CapturedCourseTarget) => {
    const draft = useEditorStore.getState().slideContentEdit
    return draft && draft.target.documentId === target.documentId && draft.target.epoch === target.epoch
      && draft.target.surfaceId === target.surfaceId && draft.target.activeStateId === target.activeStateId ? draft : null
  }
  const editingInstance = (target: CapturedCourseTarget, instanceId: string): ComponentInstance | null => {
    const base = target.editingProject.instances[instanceId]
    if (!base) return null
    const draft = sharedDraftFor(target)
    if (draft?.instanceId !== instanceId) return base
    return projectWithSlideContentDraft(target.editingProject, draft, { documentId: target.documentId, epoch: target.epoch,
      surfaceId: target.surfaceId, activeStateId: target.activeStateId }).instances[instanceId]
  }
  const submit = (edits: ComponentEdit[], target = liveTarget(), group?: string): Promise<void> => {
    if (!edits.length) return Promise.resolve()
    const activePreview = useEditorStore.getState().previewBackgroundColor
    if (activePreview && activePreview.target.documentId === target.documentId && activePreview.target.epoch === target.epoch
      && activePreview.target.surfaceId === target.surfaceId && activePreview.target.stateId === target.activeStateId
      && (activePreview.target.owner !== 'instance' || activePreview.target.instanceId === target.instanceId))
      useEditorStore.getState().setPreviewBackgroundColor(null, activePreview.target)
    const shared = sharedDraftFor(target)
    const draftEdits = shared ? edits.filter(edit => (edit.type === 'data.set' || edit.type === 'frame.set') && edit.instanceId === shared.instanceId) : []
    if (shared && draftEdits.length) {
      const project = { ...target.editingProject, instances: { ...target.editingProject.instances,
        [shared.instanceId]: editingInstance(target, shared.instanceId)! } }
      // These are provisional changes to one shared draft. Its owner validates
      // the final command on commit, including presentation-state overrides.
      const next = beginComponentOperationPlanning(project).apply(captureComponentOperation(project, draftEdits), target.resources)
      useEditorStore.getState().updateSlideDataDraft(next.instances[shared.instanceId].data)
      const frameEdits = draftEdits.filter((edit): edit is Extract<ComponentEdit, { type: 'frame.set' }> => edit.type === 'frame.set')
      if (frameEdits.length) useEditorStore.getState().updateSlideFrameDraft(frameEdits.at(-1)!.frame)
      edits = edits.filter(edit => !draftEdits.includes(edit))
      if (!edits.length) return Promise.resolve()
    }
    const data = new Map<string, Array<{ path: string[]; value: JsonValue }>>()
    for (const edit of edits) if (edit.type === 'data.set') data.set(edit.instanceId, [...data.get(edit.instanceId) ?? [], { path: edit.path, value: edit.value }])
    if (data.size) edits = [...edits.filter(edit => edit.type !== 'data.set'), ...[...data].flatMap(([instanceId, fields]) =>
      componentDataEdits(target.project, { surfaceId: target.surfaceId, instanceId, stateId: target.activeStateId }, { kind: 'fields', fields }))]
    const pending = kernel.editCaptured(kernel.capture(edits, target), group).then(() => undefined)
    // Event-only consumers still report failures; buffered consumers receive the original ACK.
    void pending.catch(report)
    return pending
  }
  const run = (action: () => unknown) => { try { void Promise.resolve(action()).catch(report) } catch (error) { report(error) } }
  const commit = (action: () => Promise<void>): Promise<void> => {
    try { return action() } catch (error) {
      report(error)
      const pending = Promise.reject<void>(error)
      void pending.catch(() => {})
      return pending
    }
  }
  const preview = (edits: ComponentEdit[] | null, owner: BackgroundPreviewTarget['owner'] = 'instance') => {
    if (!edits) {
      const current = useEditorStore.getState().previewBackgroundColor
      if (current && current.target.documentId === read.documentId && current.target.epoch === read.epoch
        && current.target.surfaceId === read.surface?.id && current.target.stateId === read.activeStateId
        && current.target.owner === owner && (owner !== 'instance' || current.target.instanceId === read.selectedInstance?.id))
        useEditorStore.getState().setPreviewBackgroundColor(null, current.target)
      return
    }
    const target = liveTarget()
    const captured: BackgroundPreviewTarget = { documentId: target.documentId, epoch: target.epoch, surfaceId: target.surfaceId,
      stateId: target.activeStateId, owner, ...(owner === 'instance' && target.instanceId ? { instanceId: target.instanceId } : {}) }
    useEditorStore.getState().setPreviewBackgroundColor(edits ? { target: captured, edits } : null, captured)
  }
  const patch = (value: PropertiesPatch) => commit(() => {
    const target = liveTarget(), instance = target.instanceId ? editingInstance(target, target.instanceId) : null
    if (!instance) throw new Error('所选组件已不存在。')
    return submit(componentPropertiesEdits(instance, target.project.definitions[instance.definitionId], value), target)
  })
  const bookContext = async (assetId: string, version: string) => {
    const snapshot = await inspectFieldWorkbook(liveTarget(), assetId)
    if (snapshot.binding.fileVersion === version) return workbookCellContext(snapshot.inspection.sheets)
  }
  // The selected child and its whole program share a single editable source and history.
  const trialContext = (): SlideNativePropertiesContext['trialFigure'] => {
    if (scale && scaleHtml && scaleOwner && read.project && !read.error && !componentIsLocked(read.project, scaleOwner.id)) {
      const apply = (value: () => string) => commit(() => {
        const target = liveTarget(), instanceId = scaleOwner.id
        if (programHtml(editingInstance(target, instanceId)) !== scaleHtml || componentIsLocked(target.editingProject, instanceId))
          throw new Error(STALE)
        return submit([{ type: 'data.set', instanceId, path: ['html'], value: value() }], target)
      })
      return { onStale: () => report(STALE),
        workbook: !read.selectedField && read.documentId ? {
          documentId: read.documentId, instance: scaleOwner, plotMark: read.plotMark, cells: linkedWorkbookCells(read.project, scaleOwner), context: bookContext,
          source: { html: scaleHtml, apply: html => apply(() => html) },
        } : undefined,
        scale: {
          maximum: scale.maximum, divisions: scale.divisions,
          change: maximum => apply(() => scale.change(maximum)),
        },
      }
    }
    const source = figure ?? dataSource
    if (!source || !trialOwner || !read.project || read.error || componentIsLocked(read.project, trialOwner.id)) return
    const shared = {
      id: source.id, input: source.input, source: source.source, onStale: () => report(STALE),
      workspace: sources?.workspace, sources: sources?.excel.sources,
      refresh: sources && (figure?.chart || dataSource) ? async (id: string) => {
        const before = liveTarget()
        const incoming = sources.excel.read(id)
        const calculation = sources.excel.trials(id).find(item => item.input === source.input)
        if (!calculation) throw new Error('工作簿中已找不到可试算的 ' + source.input + '，原试算已保留。')
        const series = await calculation.calculate()
        // Read the document again after recalculation. Preserve any intervening
        // chart styling, opening value, feedback and changes outside the frame.
        await useEditorStore.getState().drainCourseDocument(before.documentId)
        const target = liveTarget(), instanceId = trialOwner.id
        const current = programHtml(editingInstance(target, instanceId))
        if (!current || componentIsLocked(target.editingProject, instanceId)) throw new Error(STALE)
        const next = dataSource ? refreshTrialDataSource(current, source.id, incoming, series, dataSource.snapshot)
          : refreshGlxTrialFigure(current, fieldPath ?? '', source.id, incoming, series)
        if (current !== next.html)
          await submit([{ type: 'data.set', instanceId, path: ['html'], value: next.html }], target)
        return { changed: current !== next.html, review: next.review }
      } : undefined,
    }
    if (!figure) return { ...shared, dataOnly: true }
    return {
      ...figure, ...shared, selectedId: fieldId,
      pageText: html && figure.readings ? {
        html, readings: figure.readings,
        apply: edits => commit(() => {
          const target = liveTarget(), instanceId = trialOwner.id
          const current = programHtml(editingInstance(target, instanceId))
          // Text locations refer to this exact source, never to a later same-looking cell.
          if (current !== html || componentIsLocked(target.editingProject, instanceId)) throw new Error(STALE)
          const value = editTrialText(current, figure.id, figure.readings!, edits)
          if (value === current) return Promise.resolve()
          return submit([{ type: 'data.set', instanceId, path: ['html'], value }], target)
        }),
      } : undefined,
      change: fields => commit(() => {
        const target = liveTarget(), instanceId = trialOwner.id
        const current = programHtml(editingInstance(target, instanceId))
        if (!current || componentIsLocked(target.editingProject, instanceId)) throw new Error(STALE)
        const path = fieldPath ?? ''
        const patch = current === html ? fields : rebaseTrialPatch(figure, readGlxTrialFigure(current, path), fields)
        const value = editGlxTrialFigure(current, path, figure.id, patch)
        if (value === current) return Promise.resolve()
        return submit([{ type: 'data.set', instanceId, path: ['html'], value }], target)
      }),
    }
  }
  const trialFigure = trialContext()
  const design = read.selectedInstance?.authoring?.designView
  const designId = design && read.selectedInstance?.id
  const getDesign = useMemo(() => designId ? () => {
    requireLiveSelection()
    return readEmbeddedDesign(kernel, designId)
  } : undefined, [key, kernel, designId, design && read.project?.assets[design.assetId]?.designVersion])
  const office = read.selectedInstance?.authoring?.officeView
  const officeId = office && read.selectedInstance?.id
  const getOffice = useMemo(() => officeId ? () => {
    requireLiveSelection()
    return readEmbeddedOffice(kernel, officeId)
  } : undefined, [key, kernel, officeId, office && read.project?.assets[office.assetId]?.officeVersion])
  const book = read.selectedInstance?.authoring?.workbook
  const bookId = book && read.selectedInstance?.id
  const getWorkbook = useMemo(() => bookId ? () => {
    requireLiveSelection()
    return readEmbeddedWorkbook(kernel, bookId)
  } : undefined, [key, kernel, bookId, book && read.resources.assets[book.assetId]])
  const lesson = read.project && lessonProjection(read.project)
  const page = lesson?.pages.find(p => p.rootId === read.rootInstanceId)
  const ownerId = read.selectedField?.instanceId ?? read.selectedInstance?.id
  const lessonHtml = ownerId && programHtml(read.project?.instances[ownerId])
  const independent = !lesson && !!read.selectedField && !!read.surface && read.surface.id === read.rootInstanceId
    && !!lessonHtml && /\bdata-guoling-nav\s*=/i.test(lessonHtml)
  const lessonPath: SlideNativePropertiesContext['lessonPath'] = read.project && ownerId && lessonHtml
    && !read.error && (independent || page && ownerId === lesson?.id) && !componentIsLocked(read.project, ownerId) ? {
    html: lessonHtml, independent, current: page?.pageId ?? read.rootInstanceId!, field: read.selectedField?.field, followCards: !!lesson?.followCards,
    recorded: Boolean(read.selectedField?.field.authorKey && read.project.instances[ownerId].authoring?.records?.[read.selectedField.field.authorKey]),
    pages: read.project.rootIds.flatMap((root, i) => {
      const item = independent ? { pageId: root } : lesson?.pages.find(p => p.rootId === root)
      return item ? [{ id: item.pageId, name: (i + 1) + ' · ' + (read.project!.instances[root]?.name || item.pageId) }] : []
    }),
    change: value => commit(() => {
      const target = liveTarget(), instanceId = ownerId
      const current = editingInstance(target, instanceId)
      if (programHtml(current) !== lessonHtml || componentIsLocked(target.editingProject, instanceId)
        || JSON.stringify(lessonProjection(target.editingProject)) !== JSON.stringify(lesson)) throw new Error(STALE)
      return submit([{ type: 'data.set', instanceId, path: typeof value === 'string' ? ['html'] : ['lessonPages', 'followCards'], value }], target)
    }),
  } : undefined
  const fieldBooks = () => ({
    books: Object.values(read.project?.assets ?? {}).flatMap(asset => asset.workbookVersion
      ? [{ assetId: asset.id, name: asset.filename ?? '工作簿.xlsx' }] : []),
    workbook: (assetId: string) => inspectFieldWorkbook(liveTarget(), assetId),
  })
  if (read.selectedField) {
    const selected = read.selectedField
    const instance = read.project?.instances[selected.instanceId]
    const disabledReason = read.error ?? (instance && read.project && componentIsLocked(read.project, instance.id) ? '所选内容已锁定，请先选择整体解锁。' : null)
    const authorKey = selected.field.authorKey
    const binding = (authorKey ? instance?.authoring?.records?.[authorKey]?.binding : undefined) ?? selected.field.binding
    const graphic = authorInlineGraphic(selected.field)
    const modules = lessonHtml && instance && !instance.authoring?.programLink
      ? programScriptEntries(instance.data as WebData) : []
    const { documentId, project } = read
    const directory = !instance?.authoring?.programLink && instance?.authoring?.programOriginal
    const record = authorKey ? instance?.authoring?.records?.[authorKey] : undefined
    const caption = record?.overrides.text ?? binding?.baseline
    return { kind: 'author-field', draftBindingKey: key, fieldKind: graphic ? 'graphic' : selected.field.kind, trialFigure, lessonPath,
      cellField: documentId && instance && project && lessonHtml && !hasEmbeddedDocumentView(instance) && !graphic
        && !read.activeStateId && authorKey && caption && (record?.workbookField || staticCaption) ? {
        ...fieldBooks(), text: caption, link: record?.workbookField,
        async apply(change, version) {
          const target = liveTarget(), id = instance.id
          const current = target.project.instances[id]
          const spot = readRuntimeAuthorSpots(documentId, id).find(s => selectionMatchesSpot(selected, s))
          if (!spot || spot.initialValue !== caption || programHtml(current) !== lessonHtml ||
            !equalComponentValue(current?.authoring?.records?.[authorKey], record)) throw new Error(STALE)
          const edits = await planWebTextField(target, spot, change, fieldWorkbook, version)
          const reads = [['instances', id, 'data'], ['instances', id, 'authoring', 'records']]
          if (change.type === 'bind') reads.push(['assets', change.assetId])
          await commitEmbeddedEdits(kernel, target, edits, reads)
        },
      } : undefined,
      fill: graphic === 'SVG' && documentId && !disabledReason ? {
        documentId, selection: selected, onStale: () => report(STALE),
        change: color => commit(() => {
          const target = liveTarget()
          const spot = readRuntimeAuthorSpots(documentId, selected.instanceId).find(s => selectionMatchesSpot(selected, s) && s.bindingStatus === 'bound')
          if (!spot?.textStyle?.fill || componentIsLocked(target.editingProject, selected.instanceId)) throw new Error(STALE)
          return submit(authorSpotStyleEdits(target.editingProject, spot, { fill: color }), target)
        }),
      } : undefined,
      program: !disabledReason && !graphic && lessonHtml && selected.field.kind === 'text' && binding?.baseline.trim()
        && !selected.field.scope?.['document:path'] && !selected.field.scope?.['html:frame'] ? {
        html: lessonHtml, modules, field: { ...selected.field, binding }, onStale: () => report(STALE),
        cell: instance && !read.activeStateId && !instance.authoring?.programLink && !hasEmbeddedDocumentView(instance)
          ? (location, path) => ({
            ...fieldBooks(), program: { label: location.label, value: location.value },
            async apply(cell, version) {
              const target = liveTarget(), id = instance.id, current = target.project.instances[id]
              const source = path ? modules.find(file => file.path === path)?.text : lessonHtml
              if (!source || !location.canReadCell || !current || current.authoring?.programLink || target.activeStateId ||
                componentIsLocked(target.project, id) || programHtml(current) !== lessonHtml ||
                path && (current.data as WebData).modules?.[path] !== source) throw new Error(STALE)
              const { edits, value, reading } = await planProgramCell(target, id, cell, version, fieldWorkbook)
              if (typeof value !== typeof location.value) throw new Error('请选取与源码值类型一致的单元格。')
              edits.push({ type: 'data.set', instanceId: id, path: path ? ['modules', path] : ['html'],
                value: writeProgramCell(source, location, reading, value) })
              await commitEmbeddedEdits(kernel, target, edits, [['instances', id, 'data'], ['instances', id, 'authoring'], ['assets', cell.assetId]])
            },
          }) : undefined,
        original: directory && instance && documentId && !read.activeStateId && window.desktopAPI?.embeddedProgram ? {
          version: directory.version,
          contains: path => directory.files.some(f => f.path === path),
          find() {
            const spots = readRuntimeAuthorSpots(documentId, instance.id)
            const spot = spots.find(s => selectionMatchesSpot(selected, s) && s.bindingStatus === 'bound')
            const tag = binding.path.at(-1)?.tag
            return tag && spot ? programFieldCandidates(selected, instance, read.resources.assets, tag,
              binding.baseline, selectedTextNeighbors(spot, spots)) : []
          },
          async change(file, source) {
            const target = liveTarget(), id = instance.id
            const current = target.project.instances[id]
            const original = current?.authoring?.programOriginal
            const member = original?.files.find(f => f.path === file.path)
            const bytes = member && target.resources.assets[member.assetId]
            if (!current || !bytes || current.authoring?.programLink || original?.version !== directory.version
              || target.activeStateId || componentIsLocked(target.project, id)) throw new Error(STALE)
            const canvas = programCanvasEntry(current, target.resources.assets)
            if (!canvas || (canvas.changed.get(file.path) ?? programMemberText(file.path, bytes)) !== file.text)
              throw new Error(STALE)
            const plan = await planProgramMemberEdit(target, id, { [file.path]: source }, window.desktopAPI!.embeddedProgram!)
            await commitEmbeddedEdits(kernel, target, plan.edits, plan.readPaths)
            if (plan.notices.length) feedback({ kind: 'status', message: plan.notices.join(' ') })
          },
        } : undefined,
        workbook: documentId && instance?.authoring?.workbookProgram && project ? {
          documentId, selection: selected, find: text => matchingWorkbookCells(project, instance, text),
          context: bookContext,
        } : undefined,
        change: (html, path) => commit(() => {
          const target = liveTarget(), instanceId = selected.instanceId
          const current = editingInstance(target, instanceId)
          if (!current || programHtml(current) !== lessonHtml || componentIsLocked(target.editingProject, instanceId))
            throw new Error(STALE)
          if (path) {
            const base = modules.find(file => file.path === path)
            if (!base || current.authoring?.programLink || (current.data as WebData).modules?.[path] !== base.text)
              throw new Error(STALE)
          }
          return submit([{ type: 'data.set', instanceId, path: path ? ['modules', path] : ['html'], value: html }], target)
        }),
      } : undefined,
      textChoice: webTextChoice(instance, selected.field, prepare => run(() => {
        const target = liveTarget()
        if (disabledReason || componentIsLocked(target.editingProject, selected.instanceId)) throw new Error(disabledReason ?? STALE)
        return submit(prepare(editingInstance(target, selected.instanceId)), target)
      })),
      readout: binding?.textSlot && selected.field.bindingStatus === 'bound' ? {
        allStates: Boolean(binding.textSlot.allStates),
        change: allStates => run(() => {
          const target = liveTarget(), instanceId = selected.instanceId
          if (disabledReason || componentIsLocked(target.editingProject, instanceId)) throw new Error(disabledReason ?? STALE)
          return submit(prepareWebReadoutScopeEdits(target.editingProject, { ...selected.field, binding, instanceId }, allStates), target)
        }),
      } : undefined,
      label: graphic ? `所选 ${graphic} 图形` : selected.field.kind === 'image' ? '所选内部图片' : '所选内部文字',
      ownerName: instance?.name ?? (instance ? read.project?.definitions[instance.definitionId]?.title : undefined) ?? '包含它的组件',
      disabledReason,
      commands: {
        edit: () => run(() => {
          requireLiveSelection()
          if (disabledReason) throw new Error(disabledReason)
          if (graphic) throw new Error('请在画布上拖动或缩放图形。')
          if (!read.documentId || !read.epoch || !requestAuthorFieldAction({ documentId: read.documentId, epoch: read.epoch,
            selectionIdentity: interactionSelectionIdentity(selected), action: selected.field.kind === 'image' ? 'replace-image' : 'edit' }))
            throw new Error('当前画面无法定位所选内部内容，请回到作品中重新选择。')
        }),
        selectOwner: () => run(() => { requireLiveSelection(); useEditorStore.getState().selectNode(selected.instanceId) }),
      },
    }
  }
  const assets: Record<string, AssetMeta> = Object.fromEntries(Object.values(read.project?.assets ?? {}).map(asset => [asset.id, {
    ...asset, filename: asset.filename ?? asset.path.split(/[\\/]/u).at(-1) ?? asset.id,
    mimeType: asset.mimeType ?? 'application/octet-stream', byteLength: asset.byteLength ?? read.resources.assets[asset.id]?.byteLength ?? 0,
    kind: asset.kind ?? (asset.mimeType?.startsWith('audio/') ? 'audio' : asset.mimeType?.startsWith('video/') ? 'video' : asset.mimeType?.startsWith('font/') ? 'font' : 'image'),
  }]))
  const openAutomation = () => useEditorStore.getState().setActiveTab('automation')
  const textCommands: SlideNativeTextCommands = {
    beginEdit: source => {
      try {
        const target = liveTarget(), instanceId = target.instanceId
        if (!instanceId) throw new Error('请先选择文字。')
        if (source === 'canvas') { useEditorStore.getState().beginTextEdit(instanceId, 'canvas'); return }
        const shared = read.surface?.kind !== 'flow' ? useEditorStore.getState().beginSlideDataEdit(instanceId, 'properties') : null
        if (read.surface?.kind !== 'flow' && !shared) throw new Error('请先完成当前内容编辑。')
        const data = textComponentDataSchema.parse(shared?.data ?? target.editingProject.instances[instanceId].data)
        if (textSession.current?.key !== key) textSession.current = { key, target, instanceId,
          initial: structuredClone(data), current: data, group: `properties-text:${crypto.randomUUID()}`, composing: false, sharedDraft: Boolean(shared) }
      } catch (error) { report(error) }
    },
    updateDraft: (nextText, suppliedEdit) => run(() => {
      let session = textSession.current
      if (!session || session.key !== key) { textCommands.beginEdit('properties'); session = textSession.current }
      if (!session || session.key !== key) throw new Error(STALE)
      const target = liveTarget()
      const before = propertiesText(session.current)
      const edit = suppliedEdit && Array.from(before).slice(suppliedEdit.start, suppliedEdit.end).join('') === suppliedEdit.original
        ? suppliedEdit : rangeReplacement(before, nextText)
      if (edit.replacement.includes('\uFFFC')) throw new Error('行内公式保持为原子；新增公式请使用正文公式控件。')
      const inlines = session.current.content.inlines
      let offset = 0
      const inherited = inlines.find(inline => {
        offset += inline.type === 'text' ? Array.from(inline.text).length : 1
        return offset >= edit.start
      })?.style
      session.current = replaceTextComponentRange(session.current, edit.start, edit.end,
        { inlines: edit.replacement ? [{ type: 'text', text: edit.replacement, ...(inherited ? { style: inherited } : {}) }] : [] })
      if (session.composing && !session.sharedDraft) return kernel.bridge.updateComposition(json(session.current.content), session.target.documentId)
      const edits: ComponentEdit[] = [{ type: 'data.set', instanceId: session.instanceId, path: ['content'], value: json(session.current.content) }]
      // Canvas drafts own their own baseline and cancellation. Only the direct
      // Flow writer needs the accepted project for a later conditional revert.
      if (session.sharedDraft && sharedDraftFor(target)?.instanceId === session.instanceId) {
        session.pending = submit(edits, target, session.group)
        return session.pending
      }
      const command = kernel.capture(edits, target), owner = session
      const { documentId: _documentId, epoch: _epoch, ...operation } = command
      const acceptedProject = applyValidatedComponentOperation(target.project, operation)
      owner.pending = submit(edits, target, owner.group).then(() => {
        owner.target = { ...target, project: acceptedProject,
          editingProject: resolveComponentPresentation(acceptedProject, target.surfaceId, target.activeStateId) }
      })
      return owner.pending
    }),
    setComposing: composing => run(() => {
      const session = textSession.current
      if (!session || session.key !== key) throw new Error(STALE)
      if (session.composing === composing) return
      session.composing = composing
      if (session.sharedDraft) { useEditorStore.getState().setSlideTextEditComposing(composing); return }
      if (composing) kernel.bridge.beginComposition(session.instanceId, ['content'], session.target.documentId)
      else return kernel.bridge.endComposition(session.target.documentId)
    }),
    commitEdit: text => commit(() => {
      const session = textSession.current
      if (!session || session.key !== key || session.composing) throw new Error(STALE)
      requireLiveSelection()
      // A field may retain raw after its begin/update was refused. Only the
      // exact text admitted by this captured owner can acknowledge that raw.
      if (text !== undefined && propertiesText(session.current) !== text) throw new Error('请先完成当前内容编辑。')
      const submitted = session.current
      let pending = session.pending ?? Promise.resolve()
      if (session.sharedDraft) {
        const shared = sharedDraftFor(session.target)
        if (shared && shared.instanceId !== session.instanceId) throw new Error(STALE)
        if (shared) pending = useEditorStore.getState().commitSlideContentEdit()
        else {
          const current = textComponentDataSchema.parse(liveTarget().editingProject.instances[session.instanceId].data)
          if (propertiesText(current) !== propertiesText(submitted)) throw new Error(STALE)
        }
      }
      return pending.then(() => {
        // Newer input during the ACK is separate work for this same owner.
        if (textSession.current === session && session.current === submitted && !session.composing) textSession.current = null
      })
    }),
    cancelEdit: () => run(async () => {
      const session = textSession.current
      if (!session || session.key !== key) return
      if (session.sharedDraft) {
        const shared = useEditorStore.getState().slideContentEdit
        if (shared?.instanceId === session.instanceId && shared.target.documentId === session.target.documentId && shared.target.epoch === session.target.epoch)
          useEditorStore.getState().cancelTextEdit()
        textSession.current = null; return
      }
      await session.pending
      await submit([{ type: 'data.set', instanceId: session.instanceId, path: ['content'], value: json(session.initial.content) }], session.target, session.group)
      textSession.current = null
    }),
    toggleStyle: (field, range) => run(() => {
      const target = liveTarget(), instanceId = target.instanceId
      if (!instanceId) return
      const data = textComponentDataSchema.parse(editingInstance(target, instanceId)!.data)
      const display = propertiesText(data), from = Array.from(display.slice(0, range.start)).length, to = Array.from(display.slice(0, range.end)).length
      if (from === to) { patch({ style: { [field]: !data.appearance[field] } } as PropertiesPatch); return }
      let offset = 0
      const selected = data.content.inlines.filter(inline => {
        const start = offset; offset += inline.type === 'text' ? Array.from(inline.text).length : 1
        return inline.type === 'text' && start < to && offset > from
      })
      const allOn = selected.length > 0 && selected.every(inline => inline.type === 'text' && (inline.style?.[field] ?? data.appearance[field]))
      const styled = formatTextComponentRange(data, from, to, { [field]: !allOn })
      submit([{ type: 'data.set', instanceId, path: ['content'], value: json(styled.content) }], target)
      if (textSession.current?.key === key) textSession.current.current = styled
    }),
  }
  const node = read.selectedView, selected = read.selectedInstance
  const tableChange = (edit: TableEdit) => commit(() => {
    const target = liveTarget(), instanceId = target.instanceId
    if (!instanceId) throw new Error('表格已不存在。')
    return submit(componentTableDataEdits(target.project, { surfaceId: target.surfaceId, instanceId, stateId: target.activeStateId }, edit), target)
  })
  const tableCell = (cellId: string) => {
    const target = liveTarget(), instanceId = target.instanceId
    if (!instanceId) throw new Error('表格已不存在。')
    const table = parseTableData(read.project!.instances[instanceId].data)
    for (const [row, item] of table.rows.entries()) for (const [column, cell] of item.cells.entries()) {
      if (cell.id === cellId) { const content = tableCellContent(cell); return { target, instanceId,
        path: ['rows', String(row), 'cells', String(column), cell.content ? 'content' : 'text'], content, rich: Boolean(cell.content),
        value: content.inlines.map(inline => inline.type === 'text' ? inline.text : '\uFFFC').join('') } }
    }
    throw new Error('单元格已不存在。')
  }
  const nextCellContent = (content: ReturnType<typeof tableCellContent>, text: string) => {
    const data = textComponentDataSchema.parse({ content }), edit = rangeReplacement(propertiesText(data), text)
    if (edit.replacement.includes('\uFFFC')) throw new Error('表格公式保持为原子；新增公式请使用正文专业编辑器。')
    let offset = 0
    const style = content.inlines.find(inline => {
      offset += inline.type === 'text' ? Array.from(inline.text).length : 1
      // Insertions inherit the left run. Replacements start with the first selected character.
      return edit.start === edit.end ? offset >= edit.start : offset > edit.start
    })?.style
    return replaceTextComponentRange(data, edit.start, edit.end, { inlines: edit.replacement ? [{ type: 'text', text: edit.replacement, ...(style ? { style } : {}) }] : [] }).content
  }
  const origin = node?.type === 'table' && read.documentId && read.epoch
    ? sources?.get(read.documentId, read.epoch, node.id) : undefined
  const tableData = node?.type === 'table' && selected ? parseTableData(selected.data) : undefined
  const trial = tableData?.trial
  const table: SlideNativePropertiesContext['commands']['table'] = node?.type === 'table' ? {
    readerFill: {
      cellIds: new Set(tableData?.rows.flatMap(row => row.cells.filter(cell => cell.readerFill).map(cell => cell.id))),
      set: (cellId, enabled) => tableChange({ kind: 'reader-fill', cellId, enabled }),
    },
    trial: trial && {
      input: trial.input, minimum: trial.minimum, maximum: trial.maximum, original: trial.original, value: trial.value,
      cellIds: tableTrialCellIds(trial),
      readerLabel: trial.readerLabel,
      setReaderLabel: label => run(() => {
        const target = liveTarget(), instance = editingInstance(target, node.id)
        const current = instance && parseTableData(instance.data).trial
        if (!current || current.input !== trial.input) throw new Error(STALE)
        const { readerLabel: _old, ...rest } = current
        return submit([{ type: 'data.set', instanceId: node.id, path: ['trial'], value: json(label ? { ...rest, readerLabel: label } : rest) }], target)
      }),
      change: value => run(() => {
        const target = liveTarget(), instance = editingInstance(target, node.id)
        if (!instance) throw new Error(STALE)
        const current = parseTableData(instance.data)
        if (current.trial?.input !== trial.input) throw new Error(STALE)
        return submit([{ type: 'data.set', instanceId: node.id, path: [], value: json(setTableTrial(current, value)) }], target)
      }),
    },
    xlsxSource: origin && sources ? {
      label: origin.label,
      replacements: sources.excel.replacements(origin.id),
      async forget() {
        const target = liveTarget()
        await sources.forget(target.documentId, target.epoch, node.id)
      },
      async refresh(id = origin.id) {
        const before = liveTarget()
        if (before.activeStateId) throw new Error('请切回母版再刷新表格。')
        const incoming = sources.excel.read(id)
        const calculation = trial && sources.excel.trials(id).find(item => item.input === trial.input)
        if (trial && !calculation) throw new Error('工作簿试算输入已变化，原试算已保留。')
        const series = await calculation?.calculate()
        await useEditorStore.getState().drainCourseDocument(before.documentId)
        const target = liveTarget()
        const current = parseTableData(target.project.instances[node.id].data)
        if (current.trial?.input !== trial?.input) throw new Error(STALE)
        if (series) {
          const next = refreshTableTrial(current, origin, incoming, series)
          await submit([{ type: 'data.set', instanceId: node.id, path: [], value: json(next) }], target)
          sources.remember(target.documentId, target.epoch, node.id, { ...origin, id, label: incoming.label, rows: incoming.rows })
          return '已按当前工作簿重新计算。'
        }
        const { edits, rows, conflicts } = planXlsxTableRefresh(node.id, current, origin, incoming.rows, incoming.coordinates)
        if (id !== origin.id && !edits.length && conflicts.length)
          throw new Error('没有可同步的单元格，已保留原关联。' + conflicts.join('、'))
        await submit(edits, target)
        sources.remember(target.documentId, target.epoch, node.id, { ...origin, id, label: incoming.label, rows })
        const summary = edits.length ? `已更新 ${edits.length} 个单元格。` : '没有更新单元格。'
        return conflicts.length ? summary + '已保留未匹配或手改的内容。' + conflicts.join('、') : summary
      },
    } : undefined,
    insertLinked: read.selectedIsGlobal || !read.surface ? undefined : choice => run(async () => {
      let target = liveTarget()
      if (target.activeStateId) throw new Error('请切回母版后从表格生成柱图或读数。')
      if (sharedDraftFor(target)?.instanceId === node.id) {
        await useEditorStore.getState().commitSlideContentEdit()
        target = liveTarget()
      }
      const { edits, instanceIds } = planTableLinkInsertion(target.project, target.surfaceId, node.id, choice)
      await kernel.editCaptured(kernel.capture(edits, target, [['instances', node.id, 'data']]))
      if (capturedCourseViewIsCurrent(kernel.readView(), target)) kernel.selectInstances(instanceIds, target.surfaceId, target.documentId)
    }),
    beginCellEdit: cellId => run(() => {
      const cell = tableCell(cellId)
      if (cellSession.current?.key !== key || cellSession.current.cellId !== cellId) cellSession.current = {
        key, cellId, baseline: cell.value, baselineContent: structuredClone(cell.content), group: `properties-cell:${crypto.randomUUID()}`, composing: false,
        sharedDraft: useEditorStore.getState().slideContentEdit?.instanceId === cell.instanceId }
    }),
    updateCellDraft: (cellId, text, composing) => run(() => {
      const cell = tableCell(cellId)
      if (cellSession.current?.key !== key || cellSession.current.cellId !== cellId) table!.beginCellEdit(cellId)
      const session = cellSession.current!
      const value = cell.rich ? json(nextCellContent(cell.content, text)) : text
      if (session.sharedDraft) {
        useEditorStore.getState().setSlideTextEditComposing(composing)
        session.composing = composing
      } else if (composing && !session.composing) {
        kernel.bridge.beginComposition(cell.instanceId, cell.path, cell.target.documentId)
        session.composing = true
      }
      if (!session.sharedDraft && session.composing) {
        const ack = kernel.bridge.updateComposition(value, cell.target.documentId).then(() => {
          if (!composing) { session.composing = false; return kernel.bridge.endComposition(cell.target.documentId) }
        })
        void ack.catch(report)
        session.pending = { text, ack }
      } else session.pending = { text, ack: commit(() => submit([
        { type: 'data.set', instanceId: cell.instanceId, path: cell.path, value },
      ], cell.target, session.group)) }
    }),
    cancelCellEdit: cellId => run(() => {
      const session = cellSession.current
      if (session?.key === key && session.cellId === cellId) {
        const cell = tableCell(cellId)
        if (cell.value !== session.baseline) submit([{ type: 'data.set', instanceId: cell.instanceId, path: cell.path,
          value: cell.rich ? json(session.baselineContent) : session.baseline }], cell.target, session.group)
        cellSession.current = null
      }
    }),
    commitCellText: (cellId, text) => commit(() => {
      const cell = tableCell(cellId)
      const session = cellSession.current
      const same = session?.key === key && session.cellId === cellId
      if (same) cellSession.current = null
      // The live edit already owns this submission, including a rejected value.
      if (same && session.pending?.text === text) return session.pending.ack
      if (cell.value === text) return Promise.resolve()
      return submit([{ type: 'data.set', instanceId: cell.instanceId, path: cell.path,
        value: cell.rich ? json(nextCellContent(cell.content, text)) : text }], cell.target, same ? session.group : undefined)
    }),
    commitLastCellAndAppendRow: (cellId, text) => commit(() => {
      cellSession.current = null
      return tableChange({ kind: 'last-cell-append', cellId, content: nextCellContent(tableCell(cellId).content, text) })
    }),
    mergeCells: region => tableChange({ kind: 'merge', region }),
    splitCells: (rowId, columnId) => tableChange({ kind: 'split', rowId, columnId }),
    patchStyle: stylePatch => tableChange({ kind: 'table-style', stylePatch }),
    patchCellStyle: (cellId, stylePatch) => tableChange({ kind: 'cell-style', cellId, stylePatch }),
    setRowHeight: (rowId, height) => tableChange({ kind: 'row-height', rowId, height }),
    setColumnWidth: (columnId, width) => tableChange({ kind: 'column-width', columnId, width }),
    insertRow: (referenceRowId, position) => tableChange({ kind: 'insert-row', referenceRowId, position }),
    deleteRow: rowId => tableChange({ kind: 'delete-row', rowId }),
    moveRow: (rowId, direction) => tableChange({ kind: 'move-row', rowId, direction: direction === -1 ? 'up' : 'down' }),
    insertColumn: (referenceColumnId, position) => tableChange({ kind: 'insert-column', referenceColumnId, position }),
    deleteColumn: columnId => tableChange({ kind: 'delete-column', columnId }),
    moveColumn: (columnId, direction) => tableChange({ kind: 'move-column', columnId, direction: direction === -1 ? 'left' : 'right' }),
  } : null
  const chartData = node?.type === 'chart' && selected ? chartDataSchema.parse(selected.data) : null
  const chart = node?.type === 'chart' && chartData ? createChartPropertiesCommands(chartData, next => {
    try {
      const target = liveTarget(), current = chartDataSchema.parse(target.editingProject.instances[node.id].data), edits: ComponentEdit[] = []
      for (const field of ['title', 'chartType', 'categories', 'series'] as const) if (JSON.stringify(chartData[field]) !== JSON.stringify(next[field]))
        edits.push({ type: 'data.set', instanceId: node.id, path: [field], value: json(next[field]) })
      if (JSON.stringify(chartData.style) !== JSON.stringify(next.style)) {
        const style: Record<string, unknown> = next.chartType !== current.chartType ? { ...next.style } : { ...current.style }
        if (next.chartType === current.chartType) for (const field of new Set([...Object.keys(chartData.style), ...Object.keys(next.style)])) {
          const before = Reflect.get(chartData.style, field), after = Reflect.get(next.style, field)
          if (JSON.stringify(before) === JSON.stringify(after)) continue
          if (after === undefined) delete style[field]; else style[field] = after
        }
        edits.push({ type: 'data.set', instanceId: node.id, path: ['style'], value: json(style) })
      }
      return submit(edits, target).then(() => null)
    }
    catch (error) { if (isCourseComponentInputFailure(error)) throw error; return error instanceof Error ? error.message : String(error) }
  }, report) : null
  // A state-specific frame suppresses the link in the editing projection only.
  const frameLink = selected && (read.baseProject?.instances[selected.id]?.frameLink ?? selected.frameLink)
  const anchor = frameLink && read.project?.instances[frameLink.anchorId]
  const tableLink = selected?.tableLink
  const linkedTable = tableLink && read.project?.instances[tableLink.tableId]
  const statePlacement = read.activeStateId && !read.selectedIsGlobal
  const imageSource = selected && read.project && node?.type === 'image' ? imageSourceAssetId(read.project, selected) : undefined
  const sourceId = office?.assetId ?? book?.assetId ?? design?.assetId ?? imageSource
  const source = sourceId && read.project?.assets[sourceId]
  const sourcePanel = source && selected && read.documentId && read.epoch
    ? sources?.workbooks.panel(read.documentId, read.epoch, source, selected.id, liveTarget) : undefined
  const sourcesForFields = read.project && (office || design) ? {
    ...fieldBooks(),
    links: source && source.officeCells || {},
  } : undefined
  const selectedContext: SlideNativePropertiesContext | null = node && selected ? {
    kind: 'slide-native', draftBindingKey: key, view: node, target: { layerItemId: selected.id }, trialFigure, lessonPath,
    fileSource: read.project && read.documentId && read.epoch && !node.locked && !read.activeStateId
      ? imageSource ? sourcePanel : isLinkableProgram(read.project, selected)
        ? sources?.workbooks.panel(read.documentId, read.epoch, selected, selected.id, liveTarget) : undefined
      : undefined,
    design: design && read.project && getDesign ? {
      source: sourcePanel,
      jumps: {
        inspect: getDesign, pages: designJumpPages(read.project), layerJumps: design.layerJumps ?? {},
        apply: (layerId, pageId, version) => setDesignLayerJump(kernel, liveTarget(), selected.id, layerId, pageId, version),
      },
      fields: sourcesForFields && {
        ...sourcesForFields, links: excelReferences(sourcesForFields.links), inspect: getDesign,
        apply: (input, version, bookVersion) => editDesignField(kernel, liveTarget(), selected.id, input, version, bookVersion),
      },
      name: read.project.assets[design.assetId]?.filename || node.name,
      count: Object.values(read.project.instances).filter(item => item.authoring?.designView?.assetId === design.assetId).length,
      extract: () => { requireLiveSelection(); return extractEmbeddedDesign(kernel, selected.id) },
      readOnly: node.locked || !!read.activeStateId,
    } : undefined,
    office: office && getOffice && read.project ? {
      name: read.project.assets[office.assetId]?.filename || node.name,
      view: office, inspect: getOffice, source: sourcePanel,
      fields: sourcesForFields && {
        ...sourcesForFields, inspect: getOffice,
        slidePart: office.format === 'pptx' ? office.slidePart : undefined,
        word: office.format === 'pptx' ? {
          documents: Object.values(read.project.assets).flatMap(asset => asset.officeVersion && /\.docx$/i.test(asset.path)
            ? [{ assetId: asset.id, name: asset.filename ?? '文档.docx' }] : []),
          inspect: assetId => inspectFieldWord(liveTarget(), assetId),
        } : undefined,
        apply: (input, version, sourceVersion) => editOfficeField(kernel, liveTarget(), selected.id, input, version, sourceVersion),
      },
      count: Object.values(read.project.instances).filter(item => item.authoring?.officeView?.assetId === office.assetId).length,
      extract: () => { requireLiveSelection(); return extractEmbeddedOffice(kernel, selected.id) },
      readOnly: node.locked || !!read.activeStateId,
      display: range => { requireLiveSelection(); return setOfficeView(kernel, selected.id, range) },
    } : undefined,
    workbook: book && getWorkbook && read.project ? {
      name: read.project.assets[book.assetId]?.filename || node.name,
      view: book, inspect: getWorkbook, source: sourcePanel,
      extract: () => { requireLiveSelection(); return extractEmbeddedWorkbook(kernel, selected.id) },
      readOnly: node.locked || !!read.activeStateId,
      programs: Object.values(read.project.instances).flatMap(item => {
        const project = read.project!, definition = project.definitions[item.definitionId]
        if (hasEmbeddedDocumentView(item) || programHtml(item) === undefined ||
          !isContentProgramImplementation(item.implementationOverride ?? definition?.implementation)) return []
        return [{ id: item.id, name: item.name || definition?.title || item.id,
          bindings: programWorkbooks(item.authoring), snapshot: !!item.authoring?.workbookSnapshot,
          locked: componentIsLocked(project, item.id) }]
      }),
      display: view => { requireLiveSelection(); return setWorkbookView(kernel, selected.id, view) },
      bind: (program, selection, cells, append) => {
        requireLiveSelection()
        return bindWorkbookProgram(kernel, selected.id, program, selection, cells, append)
      },
    } : undefined,
    tableLink: tableLink ? {
      source: linkedTable ? linkedTableSource(linkedTable, tableLink) : '已移除的表格',
      detach: statePlacement ? undefined : () => run(() => {
        submit([{ type: 'instance.patch', instanceId: selected.id, patch: { tableLink: null } }], liveTarget())
      }),
    } : undefined,
    frameLink: frameLink ? {
      anchorName: anchor ? componentInstanceDisplayName(anchor, read.project?.definitions[anchor.definitionId]) : '已移除的对象',
      relation: frameLink.relation,
      overridden: Boolean(statePlacement && !selected.frameLink),
      detach: statePlacement ? undefined : () => run(() => {
        const target = liveTarget()
        submit([{ type: 'instance.patch', instanceId: selected.id, patch: { frameLink: null } }], target)
      }),
    } : undefined,
    disabledReason: read.error, contentEditingEnabled: true, spatialMode: read.surface?.kind === 'spatial',
    frameEditingEnabled: Boolean(selected.frame), flowOrSpatial: read.surface?.kind !== 'slide', editingScopeGlobal: read.selectedIsGlobal,
    notices: { surfaceBaseEditing: false, sceneOwner: Boolean(read.surface) && !read.selectedIsGlobal,
      presentationStateName: read.surface?.presentation?.states.find(state => state.id === read.activeStateId)?.title ?? null,
      stateOverrideApplied: Boolean(read.activeStateId && read.surface?.presentation?.states.find(state => state.id === read.activeStateId)?.overrides[selected.id]) },
    videoDiagnostics: [],
    animation: read.project && read.surface ? {
      ...componentMotionPropertiesView({ project: read.project, surfaceId: read.surface.id,
        instanceId: selected.id, activeStateId: read.activeStateId }),
      instanceId: selected.id, disabled: node.locked,
      onChangeEntrance: (config, enabled) => commit(() => { const target = liveTarget(); return submit(componentEntranceMotionEdits({ ...target, project: target.editingProject }, config, enabled), target) }),
      onChangeExit: (reference, config) => commit(() => { const target = liveTarget(); return submit(componentExitMotionEdits({ ...target, project: target.editingProject }, reference, config), target) }),
      onPreview: (action, delayMs) => run(() => previewComponentMotion({ target: liveTarget(), action, delayMs })),
      onOpenProfessional: openAutomation,
      onOpenSource: () => run(() => { liveTarget(); useEditorStore.getState().setActiveTab('developer') }),
    } : null,
    interaction: null, globalInteraction: null,
    clickNavigation: read.project && (read.surface || read.rootInstanceId) ? {
      ...componentClickNavigationView({ project: read.baseProject ?? read.project, surfaceId: read.surface?.id ?? null,
        instanceId: selected.id, activeStateId: read.activeStateId }),
      surfaceId: read.surface?.id ?? read.rootInstanceId!, scenes: componentWorkNavigationScenes(read.project),
      onChange: action => commit(() => { const target = liveTarget(); return submit(componentClickNavigationEdits(target, action), target) }),
      onOpenProfessional: openAutomation,
    } : null,
    component: read.project?.definitions[selected.definitionId] ? { definition: read.project.definitions[selected.definitionId], instance: selected, assets: read.project.assets,
      onChange: data => commit(() => submit([{ type: 'data.set', instanceId: selected.id, path: [], value: data }])),
      onPreview: data => run(() => preview(data===null?null:[{type:'data.set',instanceId:selected.id,path:[],value:data}])) } : null,
    runtime: read.project?.definitions[selected.definitionId] ? buildRuntimePropertiesContexts({ scope: read.selectedIsGlobal ? 'global' : 'scene',
      definition: read.project.definitions[selected.definitionId], instance: selected, assetCount: Object.keys(read.project.assets).length,
      components: read.resources?.components,
      setEnabled: visible => patch({ visible }), editSource: () => run(() => { liveTarget(); useEditorStore.getState().setActiveTab('developer') }) }) : null,
    commands: { patch, preview: value => run(() => { if (value === null) return preview(null)
      const target = liveTarget(); const instance = target.instanceId ? editingInstance(target, target.instanceId) : null
      preview(instance ? componentPropertiesEdits(instance, target.project.definitions[instance.definitionId], value) : null) }),
      replaceImage: () => run(() => { liveTarget(); onReplaceImage() }),
      openSvg: () => openEmbeddedSvg(kernel, liveTarget),
      transformImage: actions?.transformImage ? async operations => { liveTarget(); await actions.transformImage!(operations) } : undefined,
      clearPresentationOverride: () => run(() => {
        const target = liveTarget(), surface = componentContainers(target.project).find(value => value.id === target.surfaceId)
        if (!surface?.presentation || !target.activeStateId || !target.instanceId) return
        submit(coursePresentationEdits(target.project, { kind: 'course-surface', surfaceId: surface.id }, {
          action: 'clear-object-overrides', state: target.activeStateId, objects: [target.instanceId] }), target)
      }),
      openAutomation, openProfessionalAutomation: openAutomation, text: textCommands, table, chart,
      input: node.type === 'input' && read.project && read.surface ? {
        inspection: inspectComponentInputRules(read.project, read.surface.id, selected.id),
        feedbackTargets: propertiesFeedbackTargets(read.project, read.surface.id, selected.id),
        configure: request => { try { return configureComponentInputRules(kernel, liveTarget(), request) } catch (error) { return error instanceof Error ? error.message : String(error) } },
      } : null }, onFeedback: feedback,
  } : null
  const global = buildCourseGlobalPropertiesOwner({ read, selectedContext, assets, key, liveTarget, submit, preview,
    ensureTeacherController: async () => { await useEditorStore.getState().ensureTeacherController() },
    editSource: () => run(() => { liveTarget(); useEditorStore.getState().setActiveTab('developer') }), openAutomation, report })
  if (global) return global
  const flow = buildFlowPropertiesOwner({ read, kernel, actions: useEditorStore.getState(), documentSelection: useEditorStore.getState().flowContextSelection ?? null,
    selectedContext, assets, liveTarget, submit, preview, report })
  const spatial = buildSpatialPropertiesOwner({ read, kernel, actions: useEditorStore.getState(), assets, liveTarget, submit, preview, report })
  if (flow) return flow
  if (read.selectedInstanceIds.length === 0 && spatial) return spatial
  if (read.selectedInstanceIds.length > 1) return {
    kind: 'multi-selection', items: read.selectedViews, spatialMode: read.surface?.kind === 'spatial', presentation: null, unavailableReason: null,
    commands: { setVisible: visible => run(() => submit(read.selectedInstanceIds.map(instanceId => ({ type: 'instance.patch', instanceId, patch: { visible } })))),
      setLocked: locked => run(() => submit(read.selectedInstanceIds.map(instanceId => ({ type: 'instance.patch', instanceId, patch: { locked } })))),
      align: mode => run(() => { liveTarget(); return useEditorStore.getState().alignSelectedNodes(mode) }),
      distribute: axis => run(() => { liveTarget(); return useEditorStore.getState().distributeSelectedNodes(axis) }),
      duplicate: () => run(() => { liveTarget(); return useEditorStore.getState().duplicateSelectedNodes() }), remove: read.selectedViews.some(view => view.locked) ? null : () => run(() => { liveTarget(); return useEditorStore.getState().deleteSelectedNodes() }) },
  }
  if (selectedContext) return selectedContext
  if (read.selectedInstanceIds.length) return { kind: 'stale-target', reason: read.error ?? '所选组件已不存在。' }
  const surface = read.surface
  if (!read.project || !read.documentId) return { kind: 'stale-target', reason: read.error ?? '当前没有打开的课件。' }
  if (!surface) {
    const route = resolveWorkspaceRoute(useEditorStore.getState().courseView)
    return route.kind === 'program' ? { kind: 'program-root', rootInstanceId: route.rootInstanceId }
      : { kind: 'stale-target', reason: read.error ?? '请重新选择当前页面。' }
  }
  const baseSurface = (read.baseProject == null ? undefined : componentContainers(read.baseProject).find(value => value.id === surface.id)) ?? surface
  const background = baseSurface.background
  const activeState = baseSurface.presentation?.states.find(value => value.id === read.activeStateId) ?? null
  const backgroundFields = { backgroundMode: background?.mode ?? 'inherit' as const, backgroundColor: background?.color, backgroundAssetId: background?.assetId }
  const updateBackground = (value: { backgroundMode?: 'inherit' | 'own'; backgroundColor?: string; backgroundAssetId?: string | null }) => run(() => {
    const target = liveTarget()
    submit(surfaceSettingsEdits(target.project, surface.id, { background: {
      ...(value.backgroundMode === undefined ? {} : { mode: value.backgroundMode }),
      ...(value.backgroundColor === undefined ? {} : { color: value.backgroundColor, mode: 'own' }),
      ...(value.backgroundAssetId === undefined ? {} : { assetId: value.backgroundAssetId, mode: 'own' }),
    } }), target)
  })
  const importBackground = backgroundImportHandler(liveTarget, (target, file) => {
    const id = crypto.randomUUID()
    return submit([{ type: 'asset.add', asset: { id, path: `assets/${id}/${file.name}`, mimeType: file.mimeType }, bytes: file.bytes },
      ...surfaceSettingsEdits(target.project, surface.id, { background: { mode: 'own', assetId: id } })], target)
  })
  const changeStateBackground = (value: { backgroundColor?: string; backgroundAssetId?: string | null }, inherit?: 'color' | 'assetId') => run(() => {
    const target = liveTarget(), current = componentContainers(target.project).find(value => value.id === surface.id)
    if (!current?.presentation || !target.activeStateId) throw new Error('请先选择展示状态。')
    submit(coursePresentationEdits(target.project, { kind: 'course-surface', surfaceId: surface.id }, {
      action: 'background', state: target.activeStateId,
      background: { ...(value.backgroundColor === undefined ? {} : { color: value.backgroundColor, mode: 'own' as const }),
        ...(value.backgroundAssetId === undefined ? {} : { assetId: value.backgroundAssetId, mode: 'own' as const }) },
      ...(inherit ? { inherit: [inherit] } : {}) }), target)
  })
  const previewSurface = (value: { backgroundColor?: string | null }) => run(() => preview(value.backgroundColor == null ? null : [
    { type: 'surface.background.set', surfaceId: surface.id, background: mergeComponentBackground(background, { mode: 'own', color: value.backgroundColor }) }], 'surface'))
  return { kind: 'empty-scene', draftBindingKey: key, surfaceOnly: true, assets, slideSurface: null,
    state: activeState ? { id: activeState.id, name: activeState.title, backgroundColor: activeState.background?.color, backgroundAssetId: activeState.background?.assetId,
      effective: propertiesEffectiveBackground(read.project, baseSurface, activeState) } : null,
    scene: { id: surface.id, name: surface.title, ...backgroundFields, backgroundColor: background?.color ?? '#ffffff',
      effective: propertiesEffectiveBackground(read.project, baseSurface),
      interactionCount: Object.values(read.project.instances).flatMap(instance => instance.attachments ?? []).filter(value => value.target.kind === 'surface' && value.target.surfaceId === surface.id).length,
      stateName: activeState?.title ?? null,
      canvas: { effective: surface.designSize ?? { width: 1280, height: 720 }, inherited: !surface.designSize,
        ...(surface.kind === 'slide' ? { scope: { currentSurfaceId: surface.id,
          pages: componentSurfaces(read.project).filter(value => value.kind === 'slide').map(value => ({ id: value.id, label: value.title })) } } : {}) } }, runtime: null,
    commands: { updateName: title => run(() => { const target = liveTarget(); submit(surfaceSettingsEdits(target.project, surface.id, { title }), target) }),
      resizeCanvas: (designSize, options = {}) => run(() => {
        const captured = liveTarget(), target = { ...captured, activeStateId: null, editingProject: captured.project }
        return submit(surfaceSettingsEdits(target.project, surface.id, { resize: { ...options, designSize } }), target)
      }),
      updateSceneBackground: updateBackground, updateSlideSurfaceBackground: updateBackground,
      previewSceneBackground: previewSurface, previewSlideSurfaceBackground: previewSurface,
      importSceneBackgroundAsset: importBackground, importSlideSurfaceBackgroundAsset: importBackground,
      updateStateBackground: changeStateBackground, inheritStateColor: () => changeStateBackground({}, 'color'), inheritStateAsset: () => changeStateBackground({}, 'assetId'),
      previewStateBackground: value => run(() => preview(value.backgroundColor == null ? null : [
        { type: 'surface.background.set', surfaceId: surface.id, background: mergeComponentBackground(surface.background, { mode: 'own', color: value.backgroundColor }) }], 'state')),
      openAutomation, openProfessionalAutomation: openAutomation }, onStale: () => report(STALE) }
}
