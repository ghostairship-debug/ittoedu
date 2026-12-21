import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileArchive, Files, FolderOpen, RotateCw, X } from 'lucide-react'
import { usedOriginalIds } from '../../core/course/embeddedSourceLink'
import { capturedCourseViewIsCurrent } from './CourseV10DocumentBridge'
import { planProgramView } from '../../core/course/programView'
import { isLinkableProgram } from '../../core/course/embeddedProgram'
import { editProgramRecords, planProgramMemberEdit, planSharedProgramImport, programCanvasEntry, programMemberPath, programMemberText } from '../../core/course/embeddedProgramFiles'
import { componentIsLocked } from '../../shared/contracts/component-platform/project'
import type { ComponentAuthorField } from '../../shared/contracts/component-platform/runtime'
import { workbookProjectionPath } from '../../shared/workbench/workbookRuntime'
import type { WorkspaceEmbeddedSource } from '../../shared/workbench/workspaceLinks'
import type { DocumentHostAPI } from '../../shared/workbench/desktop'
import { selectSelectedNodeIds, useEditorStore } from '../store/editorStore'
import { captureOfficePlacement, useCourseTableSources } from '../composition/XlsxCourseTables'
import type { WorkspaceSourcePanel } from '../composition/embeddedWorkbookLinks'
import { EmbeddedOfficeSource } from '../ui/properties/EmbeddedWorkbookPropertiesSource'
import { OfficeSession, originalWordTarget, originalWorkbookTarget, type OriginalOfficeTarget } from '../ui/workspaces/EmbeddedOfficeEditor'
import { checkLinkTarget } from '../composition/workspaceLinkTarget'
import { extractExistingOriginal, placeExistingOriginal } from '../composition/placeExistingOriginal'
import { expandProgramOriginal, packProgramOriginal, packProgramWithCanvas, programFilesWithCanvas, standaloneProgramHtml } from '../composition/programOriginal'
import { commitEmbeddedEdits, editEmbeddedOffice, inspectEmbeddedOffice, mergePresentationCopy, readEmbeddedOffice } from '../composition/embeddedOffice'
import { mergeWorkbookCopy } from '../composition/embeddedWorkbook'
import { ProgramFilesDialog } from './ProgramFilesDialog'
import { ProgramCopyMerge } from './ProgramCopyMerge'
import type { CopyEdit } from './programCopyFiles'
import { programCopyOrigin, rememberProgramCopy, officeCopyBase, officeCopyOrigin } from './programCopyHistory'
import { wordCopyEdits } from './wordCopyMerge'
import { ProgramWorkbookSettings } from './ProgramWorkbookSettings'
import { programOffsets, removeProgramOffset } from './programOffsets'
import type { ProgramOffsetTarget } from './CourseEditorActionsContext'
import { equalComponentValue } from '../../shared/componentValue'
import type { JsonValue } from '../../shared/contracts/component-platform/project'
import { originalImageExtension } from '../../shared/document/fileResourceMime'
import { EmbeddedSources, matchesSource } from '../lessonWorkspace/view/WorkspaceLinksDialog'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { dispatchRevealInExplorer } from '../workbench/revealInExplorer'
import { proEditorRailController } from '../ui/proEditorRailController'
import { revealCourseObject } from './revealCourseObject'
import { storyboardArchiveMime } from '../../shared/document/fileResourceMime'
import { CourseStoryboardOriginals } from './CourseStoryboardOriginals'
import { OfficeBundleDialog, type OfficeBundleStart } from './OfficeBundleDialog'

type Inspect = NonNullable<DocumentHostAPI['inspectCourseSources']>
type Inventory = Awaited<ReturnType<Inspect>>

export function CourseOriginalsDialog({ documentId, epoch, inspect, place, close, offsetTarget }: {
  documentId: string; epoch: string; inspect: Inspect; place: boolean; close(): void
  offsetTarget?: ProgramOffsetTarget
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [inventory, setInventory] = useState<Inventory>()
  const [reload, setReload] = useState<{ notice?: string; documentId?: string; epoch?: string }>({})
  const [issue, setIssue] = useState('')
  const [pending, setPending] = useState('')
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [bundle, setBundle] = useState<OfficeBundleStart>()
  const [office, setOffice] = useState<OriginalOfficeTarget>()
  const [officeReturn, setOfficeReturn] = useState<{ id: string; file: File }>()
  const [programFiles, setProgramFiles] = useState<{ target: OfficeBundleStart['target']; instanceId: string; field?: ComponentAuthorField }>()
  const [incoming, setIncoming] = useState<{ id: string; workspaceId: string; paths: string[]; path: string }>()
  const { directory, files } = useWorkspaceMediaSource()
  const links = useCourseTableSources()?.workbooks
  const project = useEditorStore(state => state.courseView.project)
  const selected = useEditorStore(selectSelectedNodeIds)
  const used = useMemo(() => project && usedOriginalIds(project), [project])
  const revision = useEditorStore(state => state.courseView.snapshot?.revision)
  const stale = !!inventory && inventory.revision !== revision

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    let active = true
    setInventory(undefined); setIssue('')
    setNotice(reload.documentId === documentId && reload.epoch === epoch ? reload.notice ?? '' : '')
    void useEditorStore.getState().flushAllCourseDocuments([documentId])
      .then(() => inspect(documentId, epoch))
      .then(data => { if (active) setInventory(data) })
      .catch(reason => { if (active) setIssue(reason instanceof Error ? reason.message : String(reason)) })
    return () => { active = false }
  }, [documentId, epoch, inspect, reload])

  function capture() {
    const current = captureOfficePlacement()
    const { target } = current
    if (target.documentId !== documentId || target.epoch !== epoch || target.project.id !== inventory?.projectId || stale)
      throw new Error('当前稿已变化，请刷新原件列表。')
    return current
  }

  async function act(source: WorkspaceEmbeddedSource, action: 'share' | 'place' | 'extract' | 'reveal' | 'expand' | 'edit' | 'canvas' | 'page' | 'workbook' | 'word' | 'choose' | 'import') {
    if (pending || !inventory) return
    setIssue(''); setNotice('')
    setPending(action === 'place' || action === 'share' ? '正在放置原件…' : action === 'extract' || action === 'canvas' || action === 'page' ? '正在取出原件…'
      : action === 'expand' ? '正在展开网页源码…' : action === 'import' ? '正在导入共享源码…' : '正在查找来源…')
    try {
      const { kernel, target, placement } = capture()
      const snapshot = useEditorStore.getState().courseView.snapshot
      if (action === 'share') {
        if (target.activeStateId) throw new Error('请回到基础画布放置共享展示。')
        const plan = planProgramView(target, source.id, placement)
        await commitEmbeddedEdits(kernel, target, plan.edits, plan.readPaths)
        if (capturedCourseViewIsCurrent(kernel.readView(), target)) kernel.selectInstances([plan.instanceId], target.surfaceId, target.documentId)
        close()
      } else if (action === 'workbook') {
        const area = source.readers.find(reader => reader.areas)?.areas ?? source.views[0]?.areas
        setOffice(originalWorkbookTarget({ assetId: source.id, sheet: area?.sheet ?? '', cell: area?.ranges[0]?.split(':')[0] || 'A1' }))
      } else if (action === 'word') {
        setOffice(originalWordTarget(source.id))
      } else if (action === 'edit') {
        const selection = kernel.readView().interactionSelection
        const field = selection?.kind === 'author-field' && source.views.some(view => view.instanceId === selection.instanceId)
          ? selection.field : undefined
        setProgramFiles({ target, instanceId: source.id, field })
      } else if (action === 'choose' || action === 'import') {
        if (!directory || !files) throw new Error('请先打开源码所在的工作空间。')
        const { workspaceId } = await files({ type: 'root', directory })
        if (action === 'choose') {
          const paths = await files({ type: 'workspace-links', workspaceId, request: { action: 'sources', format: 'html' } })
          if (!paths.length) throw new Error('工作空间中没有可用的 HTML 入口。')
          setIncoming({ id: source.id, workspaceId, paths, path: '' })
          return
        }
        if (!incoming?.path || incoming.id !== source.id || incoming.workspaceId !== workspaceId)
          throw new Error('请重新选择工作空间中的网页入口。')
        const { path } = incoming
        const plan = await planSharedProgramImport(target, source.id, ({ instance, priorFiles, assetVersions }) =>
          files({ type: 'workspace-links', workspaceId, request: { action: 'program', path, instance, priorFiles, assetVersions } }))
        await commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, plan.edits, plan.readPaths)
        setIncoming(undefined)
        setNotice(['已从「' + path + '」更新共享源码，可在画布一次撤销。', ...plan.notices].join(' '))
        try { setInventory(await inspect(documentId, epoch)) }
        catch { setIssue('网页已更新。请刷新原件列表查看最新内容。') }
      } else if (action === 'expand') {
        const panel = panels.get(source.id), folder = target.project.instances[source.id]?.authoring?.programOriginal
        if (!directory || !files || !panel?.workspaceId || !folder || panel.link)
          throw new Error('请在当前工作空间选择一份未关联的网页源码。')
        const root = await files({ type: 'root', directory })
        await checkLinkTarget(kernel, target, files, root, panel.workspaceId)
        const { path, count, projected } = await expandProgramOriginal(target, source.id, files, root)
        dispatchRevealInExplorer({ workspaceId: root.workspaceId, path, kind: 'file' })
        try {
          const changed = await panel.apply({ action: 'link', mode: 'live', path,
            ...(projected ? { matchCurrentProgram: true } : { expectedSourceVersion: folder.version }) })
          if (changed !== true) throw new Error('请在工作空间关联中确认来源。')
          setNotice('已展开 ' + count + ' 个文件并实时关联「' + path + '」。请保存工程。撤销关联会保留目录。')
        } catch (reason) {
          throw new Error('源码已展开至「' + path + '」，工程保留原稿。' + (reason instanceof Error ? reason.message : String(reason)))
        }
      } else if (action === 'page') {
        const { html, notices } = await standaloneProgramHtml(target, source.id)
        if (await window.desktopAPI.exportHtml({ suggestedName: '独立网页.html', html }))
          setNotice(['已另存此网页，按网页自身布局显示，不含课件播放器。',
            await rememberProgramCopy(target, source.id, snapshot, html), ...notices].join(' '))
      } else if (action === 'canvas') {
        const { notices, ...data } = await packProgramWithCanvas(target, source.id)
        if (await window.desktopAPI.exportBinary({ extension: 'zip', ...data }))
          setNotice(['已取出含画布修改的源码。',
            await rememberProgramCopy(target, source.id, snapshot, data.bytes), ...notices].join(' '))
      } else if (action === 'extract' && source.format === 'html') {
        const data = await packProgramOriginal(target, source.id)
        if (await window.desktopAPI.exportBinary({ extension: 'zip', ...data }))
          setNotice('已取出采用时的网页源码。画布内的修改保留在工程中。' +
            await rememberProgramCopy(target, source.id, snapshot, data.bytes))
      } else if (action === 'extract' && source.format === 'image') {
        const asset = target.project.assets[source.id], bytes = target.resources.assets[source.id]
        const extension = originalImageExtension(source.name, asset?.mimeType)
        if (!extension || !bytes) throw new Error('当前图片没有可取出的内嵌原文件。')
        const suggestedName = (source.name.split(/[\\/]/).at(-1)?.replace(/\.[^.]+$/, '') || '图片') + '.' + extension
        if (await window.desktopAPI.exportBinary({ extension, suggestedName, bytes }))
          setNotice('已取出「' + suggestedName + '」原图，画框和裁切保留在工程中。')
      } else if (action === 'extract') {
        if (await extractExistingOriginal(kernel, target, source.id)) setNotice('已取出「' + source.name + '」。工程内原件保持不变。')
      } else if (action === 'place') {
        await placeExistingOriginal(kernel, target, source.id, placement)
        close()
        proEditorRailController.open('properties')
      } else {
        if (!directory || !files || !source.origin) throw new Error('请打开来源所在的工作空间。')
        const root = await files({ type: 'root', directory })
        await checkLinkTarget(kernel, target, files, root, root.workspaceId)
        dispatchRevealInExplorer({ workspaceId: root.workspaceId, path: source.origin.path, kind: 'file' })
        close()
      }
    } catch (reason) { setIssue(reason instanceof Error ? reason.message : String(reason)) }
    finally { setPending('') }
  }

  async function editProgramFiles(changes: Record<string, string>, newFiles: Record<string, string>, removeText?: readonly string[]) {
    if (!programFiles || !window.desktopAPI?.embeddedProgram) throw new Error('当前环境无法编辑网页原件。')
    const { target, instanceId } = programFiles
    const { courseKernel } = useEditorStore.getState()
    const result = await planProgramMemberEdit(target, instanceId, changes, window.desktopAPI.embeddedProgram, newFiles, removeText)
    if (!result.edits.length) return
    await commitEmbeddedEdits(courseKernel, { ...target, activeStateId: null }, result.edits, result.readPaths)
    setNotice(['已更新工程内的网页和源码。可在画布一次撤销。', ...result.notices].join(' '))
    try { setInventory(await inspect(documentId, epoch)) }
    catch { setIssue('网页已更新。请刷新原件列表查看最新内容。') }
  }

  function copyTarget(id: string) {
    const { kernel, target } = capture()
    const instance = target.project.instances[id]
    if (!instance || instance.authoring?.programView || instance.authoring?.programLink || !isLinkableProgram(target.project, instance))
      throw new Error('网页来源已变化，请重新选择。')
    const folder = instance.authoring?.programOriginal
    const canvas = folder && programCanvasEntry(instance, target.resources.assets)
    const read = (path: string) => {
      const member = folder?.files.find(file => file.path === path)
      const bytes = member && target.resources.assets[member.assetId]
      const text = !folder ? (instance.data as { html?: string }).html
        : path === folder.entry ? canvas?.text
          : canvas && bytes && (canvas.changed.get(path) ?? programMemberText(path, bytes))
      if (typeof text !== 'string') throw new Error('当前改动无法对应到「' + path + '」，请在源码中核对。')
      return text
    }
    return { kernel, target, folder, read, records: instance.authoring?.records,
      projected: async (single: boolean) => (await programFilesWithCanvas(target, id, single)).files,
      origin: () => programCopyOrigin(target, id, useEditorStore.getState().courseView.snapshot) }
  }

  async function mergeOfficeCopy(id: string, file: File, format: 'docx' | 'xlsx' | 'pptx') {
    if (pending || stale) return
    const name = format === 'xlsx' ? 'Excel' : format === 'pptx' ? 'PPT' : 'Word'
    setIssue(''); setNotice(''); setPending('正在合回 ' + name + ' 改动…')
    try {
      const { kernel, target } = capture()
      const waiting = officeReturn?.id === id ? officeReturn.file : undefined
      const base = waiting ? new Uint8Array(await file.arrayBuffer())
        : await officeCopyBase(officeCopyOrigin(target, id, useEditorStore.getState().courseView.snapshot))
      if (!base) {
        setOfficeReturn({ id, file })
        setIssue('未找到唯一的本机取出稿。请补选交给对方时的 ' + name + ' 文件。')
        return
      }
      const owner = { documentId, epoch, assetId: id }, address = { assetId: id }
      const incoming = new Uint8Array(await (waiting ?? file).arrayBuffer())
      if (format === 'pptx') {
        const applied = await mergePresentationCopy(kernel, target, id, base, incoming)
        setOfficeReturn(undefined)
        if (applied) {
          setNotice('已合回 PPT 改动。可在画布一次撤销。')
          setInventory(await inspect(documentId, epoch))
        } else setNotice('当前演示文稿无需更新。')
        return
      }
      if (format === 'xlsx') {
        const { count, notices } = await mergeWorkbookCopy(kernel, target, id, base, incoming)
        setOfficeReturn(undefined)
        if (count) {
          setNotice('已合回 ' + count + ' 个单元格，保留工程格式和关联。可在画布一次撤销。')
          setInventory(await inspect(documentId, epoch))
        } else if (!notices.length) setNotice('当前单元格值无需更新。')
        if (notices.length) setIssue(notices.join(' '))
        return
      }
      const [before, returned, current] = await Promise.all([
        inspectEmbeddedOffice('docx', undefined, base), inspectEmbeddedOffice('docx', undefined, incoming),
        readEmbeddedOffice(kernel, address, owner),
      ])
      if (current.binding.fileVersion !== target.project.assets[id]?.officeVersion)
        throw new Error('工程内 Word 已变化，请重新选择回件。')
      const { edits, notices } = wordCopyEdits(before, returned, current)
      if (edits.length) {
        await editEmbeddedOffice(kernel, address, current.binding, { format: 'docx', edits }, owner)
        setNotice('已合回 Word 正文改动，保留工程格式。可在画布一次撤销。')
        setInventory(await inspect(documentId, epoch))
      } else if (!notices.length) setNotice('当前正文无需更新。')
      setOfficeReturn(undefined)
      if (notices.length) setIssue(notices.join(' '))
    } catch (reason) { setIssue(reason instanceof Error ? reason.message : String(reason)) }
    finally { setPending('') }
  }

  async function mergeCopy(id: string, edits: CopyEdit[]) {
    const { kernel, target, folder, read } = copyTarget(id)
    const changes: Record<string, string | null> = Object.create(null), additions: Record<string, string> = Object.create(null)
    for (const { path, before, next } of edits) {
      if (before === undefined && next !== null) additions[path] = next
      else {
        if (before !== read(path)) throw new Error('「' + path + '」已更新，请重新对比改动。')
        changes[path] = next
      }
    }
    setPending('正在合回网页改动…')
    setIssue(''); setNotice('')
    try {
      const result = folder
        ? await planProgramMemberEdit(target, id, changes, window.desktopAPI.embeddedProgram!, additions)
        : { edits: [{ type: 'data.set' as const, instanceId: id, path: ['html'], value: edits[0]!.next }],
            readPaths: [['instances', id, 'authoring']], notices: [] }
      const rebindings = edits.flatMap(edit => edit.rebindings ?? [])
      const unplaced = edits.flatMap(edit => edit.unplaced ?? [])
      const instance = target.project.instances[id]!
      if (rebindings.length || unplaced.length) editProgramRecords(result.edits, instance, records => {
        for (const { key, from, to } of rebindings) {
          const record = records[key]
          if (!record || record.binding.baseline === to) continue
          if (record.kind !== 'text' || record.binding.baseline !== from)
            throw new Error('画布文字的原文已变化，请核对当前稿。')
          records[key] = { ...record, binding: { ...record.binding, baseline: to } }
        }
        if (unplaced.length) {
          const waiting = { ...instance.authoring?.unplacedCaptions }
          for (const { key, from } of unplaced) {
            const prior = instance.authoring?.records?.[key]
            if (!prior || prior.binding.baseline !== from) throw new Error('画布文字的原文已变化，请核对当前稿。')
            waiting[key] = prior
            delete records[key]
          }
          result.edits.push({ type: 'authoring.set', instanceId: id, path: ['unplacedCaptions'], value: waiting as unknown as JsonValue })
        }
      })
      await commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, result.edits, result.readPaths)
      setNotice(['已合回网页改动。可在画布一次撤销。', ...result.notices].join(' '))
      try { setInventory(await inspect(documentId, epoch)) }
      catch { setIssue('网页已更新，请刷新原件列表。') }
    } finally { setPending('') }
  }

  function sourcePanel(source: WorkspaceEmbeddedSource): WorkspaceSourcePanel | undefined {
    if (!links || !inventory || !project || project.id !== inventory.projectId) return
    // The first image link changes only one placement. Leave this choice
    // to the author when a single unlinked image has more than one view.
    if (source.format === 'image' && !source.origin && source.views.length > 1) return
    const view = source.views[0]?.instanceId
    if (!view && (!(source.format === 'docx' || source.format === 'xlsx') || !used?.has(source.id))) return
    const page = source.format === 'html' ? project.instances[source.id] : undefined
    if (source.format === 'html' && (page?.authoring?.programView || !page || !isLinkableProgram(project, page))) return
    const owner = page ?? project.assets[source.id]
    if (!owner) return
    const panel = links.panel(documentId, epoch, owner, view, () => {
      const { courseKernel, courseView } = useEditorStore.getState()
      const target = courseKernel.captureOwnedTarget?.() ?? courseKernel.captureTarget()
      if (target.documentId !== documentId || target.epoch !== epoch || target.project.id !== inventory.projectId ||
        courseView.snapshot?.revision !== inventory.revision) throw new Error('当前稿已变化，请刷新原件列表。')
      return target
    })
    return { ...panel, async apply(choice) {
      setIssue(''); setNotice(''); setPending('正在更新原件关联…')
      try {
        const changed = await panel.apply(choice)
        // Keep the source picker open and refresh downstream field labels
        // after this dialog's own edit. Unrelated revisions still require review.
        if (changed === true) {
          try { setInventory(await inspect(documentId, epoch)) }
          catch { setIssue('关联已更新，未能读取最新使用位置，请刷新原件列表。') }
          setNotice('已更新「' + source.name + '」的关联。可撤销，保存后写入工程。')
        }
        return changed
      } finally { setPending('') }
    } }
  }

  const sources = inventory?.internal ?? []
  const storyboards = Object.values(project?.assets ?? {}).filter(asset => asset.mimeType === storyboardArchiveMime)
  const total = sources.length + storyboards.length
  const linkedDocuments = sources.filter(source => (source.format === 'docx' || source.format === 'pptx')
    && Object.keys(project?.assets[source.id]?.officeCells ?? {}).length)
  function openBundle() {
    if (!inventory || stale || pending) return
    try {
      const { target } = capture()
      setIssue(''); setNotice('')
      setBundle({ target, documents: linkedDocuments, snapshot: useEditorStore.getState().courseView.snapshot })
    } catch (reason) { setIssue(reason instanceof Error ? reason.message : String(reason)) }
  }
  const panels = new Map(sources.map(item => [item.id, sourcePanel(item)]))
  const status = (item: WorkspaceEmbeddedSource) => {
    const panel = panels.get(item.id)
    return panel?.movedTo ? '已移动' : panel?.notice ? '待核对' : panel?.locallyEdited ? '工程内已修改' : ''
  }
  const keyword = query.trim().toLowerCase()
  const matchingStoryboards = filter === 'all' ? storyboards.filter(asset =>
    ('分镜 ' + asset.filename).toLowerCase().includes(keyword)) : []
  const filtered = sources.filter(item => {
    if (filter === 'linked' && !item.origin || filter === 'review' && !status(item)) return false
    return matchesSource(item, keyword, panels.get(item.id)?.dependencies)
  })
  async function resetOffset(instanceId: string, offset: ReturnType<typeof programOffsets>[number]) {
    setIssue(''); setNotice(''); setPending('正在更新网页位置…')
    try {
      const { kernel, target } = capture()
      const records = target.project.instances[instanceId]?.authoring?.records
      if (!records || !equalComponentValue(records[offset.key], offset.record)) throw new Error('网页已变化，请刷新原件列表。')
      const next = removeProgramOffset(records, offset.key, offset.axis)
      await commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, [
        { type: 'authoring.set', instanceId, path: ['records'], value: next as unknown as JsonValue },
      ])
      setNotice('已取消「' + offset.label + '」的' + (offset.axis === 'X' ? '横向' : '纵向') + '位移。可在画布撤销。')
      setInventory(await inspect(documentId, epoch))
    } catch (reason) { setIssue(reason instanceof Error ? reason.message : String(reason)) }
    finally { setPending('') }
  }

  function offsetControls(id: string, location: string, recordKey?: string) {
    const offsets = programOffsets(project?.instances[id]?.authoring?.records)
      .filter(offset => recordKey === undefined || offset.key === recordKey)
    if (!offsets.length) return null
    const locked = project && componentIsLocked(project, id)
    return <fieldset key={id} disabled={!!pending || stale || !!locked}>
      <legend>{location} · 网页手动位移</legend>
      <span>{locked ? '程序已锁定。' : '手动位移会叠加在网页计算的位置上。改表或改源码后若位置不对，可单独取消。'}</span>
      {offsets.map((offset, index) => <div key={offset.key + offset.axis}>
        <span>{index + 1}. {offset.label}</span>{' '}
        <button type="button" onClick={() => void resetOffset(id, offset)}>
          取消{offset.axis === 'X' ? '横向' : '纵向'}位移（{offset.amount}）
        </button>
      </div>)}
    </fieldset>
  }

  function actions(source: WorkspaceEmbeddedSource) {
    const original = source.format !== 'html' && source.format !== 'image'
    const office = source.format === 'xlsx' || source.format === 'pptx' || source.format === 'docx' ? source.format : undefined
    const program = source.format === 'html' && project?.instances[source.id]
    const shared = program && program.authoring?.programView
    const folder = shared ? project?.assets[shared.assetId]?.programDirectory : program && program.authoring?.programOriginal
    const entry = folder ? folder.entry : 'index.html'
    const panel = panels.get(source.id)
    const disabled = !!pending || stale
    const pages = source.format === 'xlsx' ? source.readers.filter(reader => reader.format === 'html')
      : source.format === 'html' ? source.views.map(view => ({ id: view.instanceId, location: view.location })) : []
    return <div className="workspace-links__actions">
      {pages.map(({ id, location }) => offsetControls(id, location))}
      {source.origin && <div>
        <span>{source.origin.path}{source.origin.embedded && ' · ' + source.origin.embedded.name}
          {source.origin.commit && ' · ' + source.origin.commit.slice(0, 8)}</span>
        {files && directory && source.origin.mode !== 'pinned' &&
          <button type="button" disabled={disabled} onClick={() => void act(source, 'reveal')}><FolderOpen size={14} />在文件树定位</button>}
      </div>}
      {original && <div>
        {source.format === 'xlsx' && used?.has(source.id) && window.desktopAPI?.embeddedWorkbook &&
          <button type="button" disabled={disabled} title="编辑工程里的原表，已关联的读数一起更新。"
            onClick={() => void act(source, 'workbook')}>编辑工作簿</button>}
        {source.format === 'docx' && used?.has(source.id) && window.desktopAPI?.embeddedOffice &&
          <button type="button" disabled={disabled} onClick={() => void act(source, 'word')}>编辑 Word 文档</button>}
        {place && <button type="button" disabled={disabled} title={source.format === 'pptx' ? '从第一页开始，可在属性中切换' : '新视图共用这一份原件'}
          onClick={() => void act(source, 'place')}>放到当前页</button>}
        <button type="button" disabled={disabled} onClick={() => void act(source, 'extract')}>取出原件</button>
        {office && used?.has(source.id) && (office === 'xlsx' ? window.desktopAPI?.embeddedWorkbook :
          !source.origin && window.desktopAPI?.embeddedOffice) &&
          <span>
            <button type="button" disabled={disabled} title={office === 'xlsx'
              ? '选择改后的 XLSX，按首列行名和首行标题合回直接填写的值，保留工程公式、格式与关联。'
              : office === 'pptx' ? '选择改后的 PPTX，按原幻灯片和对象合回改动，保留工程内的其他修改。'
              : '选择改后的 DOCX，只合回可定位的正文，保留工程内的格式与原件关联。'}
              onClick={event => (event.currentTarget.nextElementSibling as HTMLInputElement).click()}>
              {officeReturn?.id === source.id ? '补选取出稿' : office === 'xlsx' ? '合回独立 Excel 单元格改动'
                : office === 'pptx' ? '合回独立 PPT 改动' : '合回独立 Word 正文改动'}
            </button>
            <input type="file" accept={'.' + office} hidden onChange={event => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file) void mergeOfficeCopy(source.id, file, office)
            }} />
            {officeReturn?.id === source.id && <button type="button" disabled={disabled}
              onClick={() => { setOfficeReturn(undefined); setIssue('') }}>取消合回</button>}
          </span>}
      </div>}
      {program && project && (folder || isLinkableProgram(project, program)) && <div>
        {folder ? <span>入口 {folder.entry}，共 {folder.files.length} 个文件</span> : <span>当前网页程序，入口 index.html</span>}
        {folder && !source.origin && place && <button type="button" disabled={disabled}
          title="新展示共用源码，各处画布手改分别保留。普通复制粘贴仍为独立副本。"
          onClick={() => void act(source, 'share')}>共享展示到当前页</button>}
        {folder && !source.origin && window.desktopAPI?.embeddedProgram && <button type="button" disabled={disabled}
          onClick={() => void act(source, 'edit')}>{shared ? '编辑共享源码' : '编辑内嵌源码'}</button>}
        {shared && directory && files && (incoming?.id === source.id ? <fieldset disabled={disabled}>
          <legend>用已保存的入口和所需文件替换共享源码，不自动跟随。独立副本不变。</legend>
          <select aria-label="共享源码入口" className="form-input" value={incoming.path}
            onChange={event => setIncoming({ ...incoming, path: event.target.value })}>
            <option value="">选择工作空间中的网页入口</option>
            {incoming.paths.map(path => <option key={path} value={path}>{path}</option>)}
          </select>
          <button type="button" disabled={!incoming.path} onClick={() => void act(source, 'import')}>更新 {source.views.length} 处共享展示</button>
          <button type="button" onClick={() => setIncoming(undefined)}>取消导入</button>
        </fieldset> : <button type="button" disabled={disabled} onClick={() => void act(source, 'choose')}>从工作空间更新共享源码</button>)}
        {folder && <button type="button" disabled={disabled} onClick={() => void act(source, 'extract')}>取出采用时源码</button>}
        {shared ? source.views.map((view, index) => <button key={view.instanceId} type="button" disabled={disabled}
          onClick={() => void act({ ...source, id: view.instanceId }, 'canvas')}>取出展示 {index + 1} 含画布修改的源码（{view.location}{selected.includes(view.instanceId) ? ' · 画布已选' : ''}）</button>)
          : <button type="button" disabled={disabled} onClick={() => void act(source, 'canvas')}
          title="取出独立副本，包含网页内部改字、拖动等修改。工作簿联动请交付 GLX 或读者网页。">取出含画布修改的源码</button>}
        {!shared && (!folder || folder.files.length === 1) && <button type="button" disabled={disabled}
          title="仅保存这个网页，按网页自己的布局显示。包含画布修改及开放的表格读数快照，不包含其他页面、课件镜头或工作簿原件。"
          onClick={() => void act(source, 'page')}>另存此网页（HTML）</button>}
        {!shared && !source.origin && (!folder || window.desktopAPI?.embeddedProgram) &&
          <ProgramCopyMerge key={source.id} entry={entry} disabled={disabled}
            members={folder ? folder.files.map(file => file.path).filter(path => path !== entry && programMemberPath(path)) : undefined}
            protectedPath={program.authoring?.workbookProgram || program.authoring?.workbookSnapshot
              ? workbookProjectionPath(entry, folder ? folder.files.map(file => file.path) : []) : undefined}
            current={() => copyTarget(source.id)} apply={edits => mergeCopy(source.id, edits)} />}
        {folder && panel?.workspaceId && !panel.link && <button type="button" disabled={disabled}
          title="在工作空间展开当前可对应的源码。画布局部覆盖与工作簿联动保留在工程中。保存源码会重载网页，互动进度可能重置。撤销关联不会删除目录。"
          onClick={() => void act(source, 'expand')}>展开并实时关联</button>}
      </div>}
      {program && project && isLinkableProgram(project, program) && window.desktopAPI?.embeddedWorkbook &&
        <ProgramWorkbookSettings instance={program} project={project} disabled={disabled} capture={capture} pending={setPending}
          onApplied={async text => {
            setNotice(text)
            try { setInventory(await inspect(documentId, epoch)) }
            catch { setIssue('联动已更新，请刷新原件列表。') }
          }} />}
      {source.format === 'image' && <div>
        <button type="button" disabled={disabled} onClick={() => void act(source, 'extract')}>取出原图</button>
        {!source.origin && source.views.length > 1 && <span>多处共用原图。先定位到要关联的图片，再在属性中选择来源。</span>}
      </div>}
      {panel && <fieldset disabled={disabled} aria-label={source.name + '的来源'} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <EmbeddedOfficeSource key={panel.key} source={panel} name={source.name} />
      </fieldset>}
    </div>
  }
  return createPortal(<dialog ref={dialog} className="workspace-links course-originals" aria-label="工程原件与关联"
    onKeyDown={event => event.stopPropagation()} onCancel={event => {
      if (event.target !== event.currentTarget) return
      event.preventDefault()
      if (!pending && !office) close()
    }}>
    <header>
      <Files size={18} aria-hidden="true" /><h2>{offsetTarget ? '位置调整' : '工程原件与关联'}</h2>
      {!offsetTarget && !!linkedDocuments.length && <button type="button" disabled={!!pending || stale} onClick={openBundle}>
        <FileArchive size={16} aria-hidden="true" />取出联动 Office 文件</button>}
      <button type="button" title="刷新原件列表" aria-label="刷新原件列表" disabled={!!pending} onClick={() => setReload({})}><RotateCw size={16} /></button>
      <button type="button" aria-label="关闭工程原件" disabled={!!pending} onClick={close}><X size={17} /></button>
    </header>
    {!offsetTarget && <p>这里按当前稿显示引用关系。展开原件可管理来源或定位使用处。</p>}
    {!offsetTarget && total > 0 && <div className="course-originals__filter">
      <input type="search" className="form-input" aria-label="查找工程原件" placeholder="搜索名称、来源路径、页名或单元格"
        value={query} disabled={!!pending} onChange={e => setQuery(e.target.value)} />
      <select className="form-input" aria-label="筛选工程原件" value={filter} disabled={!!pending}
        onChange={e => setFilter(e.target.value)}>
        <option value="all">全部原件 · {total}</option>
        <option value="linked">已关联来源 · {sources.filter(item => item.origin).length}</option>
        <option value="review">待核对或有手改 · {sources.filter(status).length}</option>
      </select>
    </div>}
    {inventory && !offsetTarget && <CourseStoryboardOriginals originals={matchingStoryboards}
      capture={capture} directory={directory}
      disabled={!!pending || stale} onChange={() => setReload({})} />}
    {inventory && offsetTarget ? <div className="workspace-links__actions">
      {offsetControls(offsetTarget.instanceId, project?.instances[offsetTarget.instanceId]?.name || '当前程序', offsetTarget.recordKey)
        ?? <p>这处内容已没有手动位移。</p>}
    </div> : matchingStoryboards.length && !filtered.length ? null
      : inventory?.internal.length ? <EmbeddedSources sources={inventory.internal} actions={actions}
      filtered={filtered} status={status} selected={project?.id === inventory.projectId ? selected : undefined}
      locate={pending ? undefined : instanceId => { close(); void revealCourseObject({ projectId: inventory.projectId, instanceId }) }} />
      : inventory ? <p>{total ? '没有匹配的原件。可以更换关键词或筛选条件。'
        : '当前没有内嵌文稿、设计、程序或原图。可从元素面板或工作空间文件树放入。'}</p>
        : !issue && <p role="status">正在读取原件…</p>}
    <footer>
      {issue && <span role="alert">{issue}</span>}
      {pending || stale || notice ? <span role="status">{pending || (stale ? '当前稿已变化，请刷新原件列表。' : notice)}</span>
        : !issue && <span>{offsetTarget ? '关闭窗口可保留现有位移。' : '重新放置使用同一份原件。取出的文件可单独编辑。'}</span>}
    </footer>
    {programFiles && <ProgramFilesDialog {...programFiles} apply={editProgramFiles} close={() => setProgramFiles(undefined)} />}
    {office && <OfficeSession target={office} close={notice => {
      setOffice(undefined)
      if (inventory?.revision !== useEditorStore.getState().courseView.snapshot?.revision) setReload({ notice, documentId, epoch })
    }} />}
    {bundle && <OfficeBundleDialog start={bundle} changed={stale} close={path => {
      setBundle(undefined)
      if (path) setNotice('已取出至「' + path + '」。解压到空文件夹，再将该文件夹作为工作空间打开。')
    }} />}
  </dialog>, document.body)
}
