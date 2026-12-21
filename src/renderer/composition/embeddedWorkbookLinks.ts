import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { nanoid } from 'nanoid'
import { embeddedSourceIds, embeddedSourceVersion as sourceVersion, type ComponentAsset, type ComponentInstance,
  type EmbeddedWorkbookOrigin, type WorkspaceSourceLink } from '../../shared/contracts/component-platform/project'
import { workspaceFormatMatches, type WorkspaceSourceFormat as SourceFormat } from '../../shared/workbench/workspaceLinks'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { WorkspaceVersion } from '../../shared/workbench/workspaceVersions'
import { sameWorkbookMoves, type WorkbookChanges, type WorkbookStructureEdit } from '../../shared/workbench/workbookStructure'
import { movedWorkspaceSourcePath, type WorkspaceSourceMove } from '../../shared/workbench/workspaceFiles'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../shared/workspaceIdentity'
import { resourceContentSha256Async } from '../../shared/resourceContent'
import { usedOriginalIds, WorkspaceViewConflict } from '../../core/course/embeddedSourceLink'
import type { WorkbookLinkInput } from '../../core/course/embeddedWorkbook'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { linkedPresentationBase } from '../documents/programCopyHistory'
import { useRestoredRoots, useWorkspaceSources } from '../lessonWorkspace/useWorkspaceSources'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore, type EditorState } from '../store/editorStore'
import { changeWorkbookLink } from './embeddedWorkbook'
import { changeOfficeLink } from './embeddedOffice'
import { changeDesignLink } from './embeddedDesign'
import { changeImageLink, imageSourceAssetId, localImageVersion } from './embeddedImage'
import { changeProgramLink, isLinkableProgram, localProgramVersion, readProgram } from './embeddedProgram'
import { programAdoptedVersion } from '../../core/course/embeddedProgram'
import type { WorkspaceSourceComparison } from './workspaceSourceComparison'

export type SourceSelection = { path: string; embedded?: EmbeddedWorkbookOrigin; commit?: string; overwrite?: boolean }
type LinkChoice =
  | { action: 'unlink' }
  | { action: 'relocate'; to: string }
  | { action: 'pause' }
  | { action: 'refresh'; overwrite?: boolean; confirmView?: string; expectedSourceVersion?: string }
  | ({ action: 'link'; mode: WorkspaceSourceLink['mode']; confirmView?: string; expectedSourceVersion?: string; matchCurrentProgram?: boolean } & SourceSelection)

export interface WorkspaceSourcePanel {
  key: string
  format: SourceFormat
  version?: string
  link?: WorkspaceSourceLink
  locallyEdited: boolean
  notice?: string
  movedTo?: string
  dependencies?: readonly string[]
  workspaceId?: string
  unavailable?: string
  list(): Promise<string[]>
  listProjectWorkbooks?(commit?: string): Promise<Array<{ path: string; embedded: EmbeddedWorkbookOrigin; hint?: string }>>
  history(): Promise<WorkspaceVersion[]>
  comparisonKey?(): string | undefined
  compare?(input: SourceSelection): Promise<WorkspaceSourceComparison>
  apply(choice: LinkChoice): Promise<boolean | { version: string; message: string }>
}

export type WorkbookSourcePanel = WorkspaceSourcePanel

const sourceKey = (documentId: string, epoch: string, assetId: string) => JSON.stringify([documentId, epoch, assetId])
const sourceAddress = ({ path, embedded }: SourceSelection) => JSON.stringify([path, embedded?.projectId, embedded?.assetId])
const officeDocument = (format: SourceFormat) => format === 'docx' || format === 'pptx'
const matchesSource = (path: string, format: SourceFormat, embedded?: EmbeddedWorkbookOrigin) =>
  embedded ? format === 'xlsx' && /\.glx$/i.test(path) : workspaceFormatMatches(path, format)
const ownProject = (directory: string | null | undefined, filename: string | undefined, path: string) =>
  !!directory && sameWorkspacePath(filename, directory.replace(/[\\/]+$/, '') + '/' + path)
const comparedVersion = (version: string, moves?: WorkbookStructureEdit[]) => moves?.length ? JSON.stringify([version, moves]) : version
const describe = (e: unknown) => e instanceof Error ? e.message : String(e)
const checkComparedSource = (expected: string | undefined, actual: string) => {
  if (expected !== undefined && expected !== actual) throw new Error('来源在对比后又有变化，请重新查看差异。')
}
// Author overrides are reconciled against the incoming page. They do not
// change its link baseline, but an edit invalidates an open comparison.
const pageComparisonKey = (instance: ComponentInstance, version: string) =>
  instance.authoring?.records ? JSON.stringify([version, instance.authoring.records]) : version
const sourceFormat = (asset: ComponentAsset): Exclude<SourceFormat, 'html'> =>
  asset.designVersion ? 'design.json' : asset.workbookVersion ? 'xlsx' : !asset.officeVersion ? 'image' :
    /\.pptx$/i.test(asset.path) ? 'pptx' : 'docx'
const changeSource = (format: Exclude<SourceFormat, 'html' | 'xlsx'>) =>
  format === 'design.json' ? changeDesignLink : format === 'image' ? changeImageLink : changeOfficeLink

function inWorkspace(binding: DocumentSnapshot['binding'] | undefined, directory?: string | null) {
  return !!directory && !!binding && (binding.kind === 'untitled' ||
    normalizeWorkspacePath(binding.path).startsWith(normalizeWorkspacePath(directory).replace(/\/$/, '') + '/'))
}

function sources(documents: readonly DocumentSnapshot[], directory?: string | null) {
  const filenames: string[] = []
  const linked = documents.flatMap(({ documentId, epoch, model, binding, humanEditingBlocked }) => {
    if (model.kind !== 'course-v10' || humanEditingBlocked || !inWorkspace(binding, directory)) return []
    const filename = binding.kind === 'file' ? binding.path : undefined
    const assets = Object.values(model.project.assets)
    const instances = Object.values(model.project.instances)
    const programs = instances.filter(item => isLinkableProgram(model.project, item))
    const images = new Set<string>()
    for (const item of instances) {
      const assetId = imageSourceAssetId(model.project, item)
      if (assetId) images.add(assetId)
    }
    if (filename && (assets.some(sourceVersion) || programs.length || images.size)) filenames.push(filename)
    let used: Set<string> | undefined
    const sources = assets.flatMap(asset => {
      const { id, workspaceLink: link } = asset
      if (!link || link.mode === 'pinned' || (!sourceVersion(asset) && !images.has(id))) return []
      if (!images.has(id) && !(used ??= usedOriginalIds(model.project)).has(id)) return []
      const format = sourceFormat(asset)
      if (!matchesSource(link.path, format, link.embedded) || (link.embedded && ownProject(directory, filename, link.path))) return []
      return [{ key: sourceKey(documentId, epoch, id), documentId, epoch, id, filename, format, paths: [] as string[],
        workbookMoves: link.workbookBase?.moves, ...link }]
    })
    const pages = programs.flatMap(({ id, authoring }) => {
      const link = authoring?.programLink
      if (!link || link.mode === 'pinned' || !workspaceFormatMatches(link.path, 'html')) return []
      return [{ key: sourceKey(documentId, epoch, 'html:' + id), documentId, epoch, id, filename, format: 'html' as const, ...link }]
    })
    return [...sources, ...pages]
  })
  return { linked, filenames }
}

// A selection or a drag changes the view, but should not re-render the whole
// workspace host or acquire new file reads unless its linked sources changed.
function sourceSelector(directory: string | null) {
  let seen: readonly DocumentSnapshot[] | undefined, links = sources([])
  return (state: EditorState) => {
    if (seen !== state.courseView.documents) {
      seen = state.courseView.documents
      const next = sources(seen, directory)
      if (JSON.stringify(next) !== JSON.stringify(links)) links = next
    }
    return links
  }
}

/** One subscription covers all open GLX documents, independent of the selected
 * object. Only the accepted original and its link are persistent. A different
 * file at the same relative path must be accepted on reopen before following. */
export function useEmbeddedWorkbookLinks() {
  const { directory } = useWorkspaceMediaSource()
  const files = window.desktopAPI?.workspaceFiles
  const kernel = useEditorStore(state => state.courseKernel)
  const candidates = useEditorStore(useMemo(() => sourceSelector(directory), [directory]))
  const outsideWorkspace = useEditorStore(state => !!directory && !inWorkspace(state.courseView.snapshot?.binding, directory))
  const [notices, setNotices] = useState<Record<string, string>>({})
  const editing = useRef(new Set<string>())
  const session = useMemo(() => ({
    active: true, checks: new Map<string, symbol>(),
    mismatch: null as { key: string; statusMessage: string } | null,
    trusted: new Map<string, { address: string; version: string; moves?: WorkbookStructureEdit[] }>(),
    officeBases: new Map<string, Map<string, Uint8Array>>(),
    observed: new Map<string, string>(),
    moved: new Map<string, WorkspaceSourceMove>(),
    missing: new Map<string, string[]>(),
    pending: new Map<string, Promise<void>>(),
  }), [directory, kernel, files])
  const root = useWorkspaceSources(directory, candidates.linked.flatMap(item =>
    [item.path, ...item.paths, ...session.missing.get(item.key) ?? []]), changed,
    message => kernel.setFeedback({ statusMessage: message }), moved)
  const workspaceId = root?.workspaceId
  const restored = useRestoredRoots(root, candidates.filenames)
  const latestRoots = useRef(restored)
  latestRoots.current = restored
  // A path in a restored group is scoped to that group. Do not start a read
  // against the parent while the owning directory is still being resolved.
  const linked = useMemo(() => candidates.linked.filter(item =>
    !item.filename || restored.get(item.filename) === null), [candidates, restored])
  // Undo restores the earlier link revision alongside a locally edited asset.
  // Keep both actual inputs to the last merge, not a growing copy of history.
  function rememberOffice(key: string, version: string, bytes: Uint8Array, priorVersion?: string, prior?: Uint8Array) {
    if (!prior && session.officeBases.get(key)?.has(version)) return
    const bases = new Map([[version, bytes]])
    if (priorVersion && prior) bases.set(priorVersion, prior)
    session.officeBases.set(key, bases)
  }
  function canFollow(documentId: string, epoch: string, origin?: SourceSelection) {
    return kernel.readView().documents.some(doc => doc.documentId === documentId && doc.epoch === epoch &&
      !doc.humanEditingBlocked && inWorkspace(doc.binding, directory) &&
      (doc.binding.kind === 'untitled' || (latestRoots.current.get(doc.binding.path) === null &&
        !(origin?.embedded && ownProject(directory, doc.binding.path, origin.path)))))
  }
  function notice(key: string, message: string) {
    // Two originals in the same GLX can produce identical status text. Only
    // retire this original's own warning if it is still on the status bar.
    if (!message && session.mismatch?.key === key) {
      const { statusMessage } = session.mismatch
      session.mismatch = null
      if (useEditorStore.getState().statusMessage === statusMessage) kernel.setFeedback({ statusMessage: null })
    }
    setNotices(current => current[key] === message || (!message && !current[key]) ? current : { ...current, [key]: message })
  }

  function moved(moves: readonly WorkspaceSourceMove[]) {
    for (const item of linked) {
      const { key, path } = item
      const previous = session.moved.get(key)
      const next = movedWorkspaceSourcePath(previous?.from === path ? previous.to : path, moves)
      if (!next || !canFollow(item.documentId, item.epoch)) continue
      // An old filename can be reused before the author chooses the new
      // location. Invalidate reads already started against the old name.
      session.checks.delete(key)
      session.trusted.delete(key)
      if (next === path) {
        session.moved.delete(key)
        notice(key, '')
      } else {
        session.moved.set(key, { from: path, to: next })
        notice(key, '来源已移到「' + next + '」，正在等待确认。')
        kernel.setFeedback({ statusMessage: path + ' 已移动。请在原件属性中确认新位置，当前内容已保留。' })
      }
    }
  }

  async function check(path: string, only?: Set<string>) {
    if (!files || !workspaceId || !session.active) return
    const targets = linked.filter(item => item.path === path && (!only || only.has(item.key)) && session.moved.get(item.key)?.from !== path &&
      canFollow(item.documentId, item.epoch))
    if (!targets.length) return
    const ticket = Symbol()
    const documents = new Map<string, typeof targets>()
    for (const item of targets) {
      session.checks.set(item.key, ticket)
      const group = documents.get(item.documentId)
      if (group) group.push(item)
      else documents.set(item.documentId, [item])
    }
    const program = workspaceFormatMatches(path, 'html')
    // Independent copies can be following the same file from different revisions.
    const workbookFrom = workspaceFormatMatches(path, 'xlsx') ? [...new Set(targets.map(item => item.version))] : undefined
    // A GLX save can affect several different originals, including workbooks
    // that share a display name. Share each read only with its own consumers.
    const origins = new Map(targets.map(item => [sourceAddress(item), item.embedded]))
    const reads = new Map(await Promise.all([...origins].map(async ([address, embedded]) => {
      const read = await (program ? readProgram(files, workspaceId, path)
        : files({ type: 'workspace-links', workspaceId, request: { action: 'read', path,
          ...(embedded && { embedded }), ...(workbookFrom && { workbookFrom }) } }))
        .then(source => ({ source }), error => ({ error }))
      return [address, read] as const
    })))
    // Read files concurrently. Once ready, apply changes to a given document
    // in sequence. Even two different paths may feed the very same paragraph.
    await Promise.all([...documents].map(async ([documentId, group]) => {
      const prior = session.pending.get(documentId) ?? Promise.resolve()
      const work = prior.then(async () => {
        const historyGroup = group.length > 1 ? 'source-' + nanoid() : undefined
        for (const item of group) await update(item, historyGroup)
      })
      session.pending.set(documentId, work)
      try { await work }
      finally { if (session.pending.get(documentId) === work) session.pending.delete(documentId) }
    }))
    async function update(item: typeof targets[number], historyGroup?: string) {
      const { documentId, epoch, id, key, mode, version, format, embedded } = item
      const current = () => session.active && session.checks.get(key) === ticket
      try {
        if (!current() || !canFollow(documentId, epoch, item)) return
        const address = sourceAddress(item), read = reads.get(address)!
        if ('error' in read) {
          // A background check of a manual link only compares the source.
          // The recipient may have just the GLX and its embedded original.
          if (mode === 'manual') {
            notice(key, '暂时无法核对外部来源，仍使用工程内原件。')
            return
          }
          throw read.error
        }
        const { source } = read
        const target = kernel.captureOwnedTarget?.(documentId) ?? kernel.captureTarget(documentId)
        const page = format === 'html' ? target.project.instances[id] : undefined
        const link = page ? page.authoring?.programLink : target.project.assets[id]?.workspaceLink
        if (target.epoch !== epoch || !link || sourceAddress(link) !== address || link.mode !== mode || link.version !== version) return
        if ('unavailable' in source && source.unavailable) {
          session.missing.set(key, source.paths)
          throw new Error(source.unavailable)
        }
        session.missing.delete(key)
        const moves = embedded && 'bytes' in source ? source.workbookMoves : undefined
        const asset = target.project.assets[id]
        if (source.version === version && (!embedded || asset.workbookVersion !== version || sameWorkbookMoves(link.workbookBase?.moves, moves))) {
          if (officeDocument(format) && 'bytes' in source) rememberOffice(key, version, source.bytes)
          session.trusted.set(key, { address, version, moves })
          notice(key, '')
          return
        }
        // Undo restores the embedded copy. Suppress repeated notifications for
        // the undone revision, but keep following the next save of this file.
        const accepted = session.trusted.get(key)
        if (mode === 'manual' || accepted?.address !== address ||
          (accepted.version === source.version && sameWorkbookMoves(accepted.moves, moves))) {
          const message = '来源与工程中采用的版本不同，请核对后刷新' + (format === 'xlsx' ? '工作簿。' :
            format === 'html' ? '网页。' : format === 'design.json' ? '设计稿。' : format === 'image' ? '图片。' : '文档。')
          notice(key, message)
          const statusMessage = path + ' · ' + message
          session.mismatch = { key, statusMessage }
          kernel.setFeedback({ statusMessage })
          return
        }
        if (editing.current.has(key)) {
          notice(key, '来源已更新，完成编辑后再检查。')
          return
        }
        const applicable = () => current() && !editing.current.has(key) &&
          !useEditorStore.getState().courseInputs.isSuspended(documentId) && canFollow(documentId, epoch, item)
        const officeBase = session.officeBases.get(key)?.get(version)
        let applied: boolean, report = ''
        if (format === 'html') {
          if (!page || !files || !workspaceId) return
          const prepared = await readProgram(files, workspaceId, path, page, target.resources.assets)
          if (prepared.version !== source.version) {
            if (current()) void check(path)
            return
          }
          applied = await changeProgramLink(kernel, target, id, { action: 'adopt', input: link, source: prepared }, applicable, historyGroup)
          report = prepared.notices.join(' ')
        } else if ('bytes' in source) {
          const input = { action: 'refresh' as const, bytes: source.bytes, version: source.version,
            ...(officeBase && { officeBase }),
            workbookChanges: source.workbookChanges, workbookMoves: source.workbookMoves }
          // A program can read several workbooks. Its instance alone cannot
          // identify the original whose external source just changed.
          if (format === 'xlsx') applied = await changeWorkbookLink(kernel, target, { assetId: id }, input, applicable, historyGroup,
            message => { report = message })
          else {
            const instance = Object.values(target.project.instances).find(item => format === 'image'
              ? imageSourceAssetId(target.project, item) === id : embeddedSourceIds(item.authoring).includes(id))
            if (officeDocument(format) && (instance || format === 'docx'))
              applied = await changeOfficeLink(kernel, target, instance?.id ?? { assetId: id }, input, applicable, historyGroup,
                message => { report = message })
            else if (instance) applied = await changeSource(format)(kernel, target, instance.id, input, applicable, historyGroup)
            else return
          }
        } else return
        if (applied && session.active) {
          if (officeDocument(format) && 'bytes' in source) rememberOffice(key, source.version, source.bytes, version, officeBase)
          session.trusted.set(key, { address, version: source.version, moves })
          notice(key, '')
          kernel.setFeedback({ statusMessage: path + ' 已更新到工程，可撤销。' + report })
        }
      } catch (error) {
        if (!current()) return
        notice(key, describe(error))
        kernel.setFeedback({ statusMessage: path + ' 未更新，已保留当前稿。' + describe(error) })
      }
    }
  }
  function changed(paths: string[]) {
    const affected = linked.filter(item => paths.includes(item.path) || item.paths.some(name => paths.includes(name)) ||
      session.missing.get(item.key)?.some(name => paths.includes(name)))
    for (const path of new Set(affected.map(item => item.path))) void check(path)
  }
  useLayoutEffect(() => {
    session.active = true
    setNotices(current => Object.keys(current).length ? {} : current)
    return () => { session.active = false }
  }, [session])
  useEffect(() => {
    if (!workspaceId) return
    const paths = new Set<string>(), keys = new Set<string>()
    for (const [key] of session.observed) {
      if (linked.some(item => item.key === key)) continue
      session.trusted.delete(key)
      session.officeBases.delete(key)
      session.moved.delete(key)
      session.missing.delete(key)
      session.checks.delete(key)
      session.observed.delete(key)
      notice(key, '')
    }
    for (const item of linked) {
      const { key, path, mode, version } = item
      if (session.moved.get(key)?.from !== path) session.moved.delete(key)
      const identity = JSON.stringify([sourceAddress(item), mode, version, item.format === 'xlsx' && item.workbookMoves])
      if (session.observed.get(key) === identity) continue
      if (officeDocument(item.format)) {
        const doc = kernel.readView().documents.find(d => d.documentId === item.documentId && d.epoch === item.epoch)
        if (doc?.model.kind === 'course-v10' && doc.model.project.assets[item.id]?.officeVersion === version)
          rememberOffice(key, version, doc.model.resources.assets[item.id])
      }
      session.observed.set(key, identity)
      paths.add(path)
      keys.add(key)
    }
    for (const path of paths) void check(path, keys)
  }, [session, workspaceId, linked])

  // Never replace the source underneath a pending native editor input.
  const onExit = useRef((key: string) => {})
  onExit.current = key => {
    const source = linked.find(item => item.key === key)
    if (source) void check(source.path, new Set([key]))
  }
  const enterEditor = useCallback((documentId: string, epoch: string, assetId: string) => {
    const key = sourceKey(documentId, epoch, assetId)
    editing.current.add(key)
    return () => { editing.current.delete(key); onExit.current(key) }
  }, [])

  function panel(documentId: string, epoch: string, owner: ComponentAsset | ComponentInstance, instanceId: string | undefined,
    capture: () => CapturedCourseTarget): WorkspaceSourcePanel {
    const page = 'definitionId' in owner ? owner : undefined
    const asset = 'definitionId' in owner ? undefined : owner
    const program = page?.authoring?.programLink
    const key = sourceKey(documentId, epoch, page ? 'html:' + page.id : owner.id), link = program ?? asset?.workspaceLink
    const pending = session.moved.get(key)
    const format = asset ? sourceFormat(asset) : 'html'
    const current = kernel.readView().documents.find(doc => doc.documentId === documentId)
    const baseline = page ? programAdoptedVersion(page) : link?.version
    const version = page && (program || page.authoring?.programOriginal) && current?.model.kind === 'course-v10'
      ? localProgramVersion(page, current.model.resources.assets)
      : format === 'image' && asset && link && current?.model.kind === 'course-v10'
        ? localImageVersion(current.model.resources.assets[asset.id]) : sourceVersion(asset)
    const binding = current?.binding
    const folder = binding?.kind === 'file' ? restored.get(binding.path) : null
    const unavailable = outsideWorkspace ? '工程位于当前工作空间外。请打开工程所在的工作空间后再关联或刷新。'
      : !workspaceId ? '打开工作空间后可关联其中的' + (format === 'image' ? '图片。' : ' ' + format.toUpperCase() + ' 文件。')
      : folder === undefined ? '正在确认工程所在的工作空间…'
      : folder === '无法核实副本目录' ? '无法核实副本目录，已暂停文件关联。'
      : folder ? '这是取出的历史副本。请将“' + folder + '”作为工作空间打开后再关联或刷新。' : undefined
    function workspace() {
      if (!files || !workspaceId || !session.active) throw new Error('请先打开工作空间。')
      if (!canFollow(documentId, epoch)) throw new Error('请在当前工作空间中打开可编辑的工程。')
      return { files, workspaceId }
    }
    function currentFilename() {
      const file = kernel.readView().documents.find(doc => doc.documentId === documentId)?.binding
      return file?.kind === 'file' ? file.path : undefined
    }
    function comparisonKey() {
      if (current?.model.kind !== 'course-v10') return version
      const assets = current.model.resources.assets
      if (page) return pageComparisonKey(page, version ?? localProgramVersion(page, assets))
      if (format === 'xlsx' && version) return comparedVersion(version, asset?.workbookMoves)
      return version ?? (format === 'image' && asset ? localImageVersion(assets[asset.id]) : undefined)
    }
    function currentPage(target: CapturedCourseTarget, comparing: boolean) {
      const instance = instanceId && target.project.instances[instanceId]
      if (!instance) throw new Error('网页程序已经移除。')
      if (JSON.stringify(instance.authoring?.programLink) !== JSON.stringify(program) ||
        (comparing ? pageComparisonKey(instance, localProgramVersion(instance, target.resources.assets)) !== comparisonKey()
          : version && localProgramVersion(instance, target.resources.assets) !== version))
        throw new Error('网页程序已经改变，请重新确认。')
      return instance
    }
    function currentAsset(target: CapturedCourseTarget, comparing: boolean) {
      // A hidden original has no instance of its own. Its last reader may
      // have been removed while this panel was open.
      const id = instanceId
        ? format === 'image' ? imageSourceAssetId(target.project, target.project.instances[instanceId])
          : asset && embeddedSourceIds(target.project.instances[instanceId]?.authoring).includes(asset.id) ? asset.id : undefined
        : asset && (format === 'xlsx' || format === 'docx') && usedOriginalIds(target.project).has(asset.id)
          ? asset.id : undefined
      if (!asset || id !== asset.id ||
        (format === 'image' && (link || comparing)
          ? localImageVersion(target.resources.assets[id]) !== (comparing ? comparisonKey() : version)
          : sourceVersion(target.project.assets[id]) !== version) ||
        (format === 'xlsx' && !sameWorkbookMoves(asset.workbookMoves, target.project.assets[id]?.workbookMoves)) ||
        JSON.stringify(target.project.assets[id]?.workspaceLink) !== JSON.stringify(link))
        throw new Error('内嵌原件已改变，请重新确认。')
      return id
    }
    async function readPage(target: CapturedCourseTarget, instance: ComponentInstance, { path, commit, overwrite }: SourceSelection) {
      const { files, workspaceId } = workspace()
      const source = await readProgram(files, workspaceId, path, instance, target.resources.assets, { commit, overwrite })
      if (source.unavailable) throw new Error(source.unavailable)
      return source
    }
    async function readFile({ path, embedded, commit }: SourceSelection): Promise<{
      bytes: Uint8Array; version?: string; workbookChanges?: WorkbookChanges; workbookMoves?: WorkbookStructureEdit[]
    }> {
      const { files, workspaceId } = workspace()
      if (!matchesSource(path, format, embedded)) throw new Error(format === 'image' ? '请选择图片文件。' : '请选择 ' + format.toUpperCase() + ' 文件。')
      if (embedded) {
        if (ownProject(directory, currentFilename(), path)) throw new Error('不能关联当前工程自身，请选择其他 GLX 工程中的工作簿。')
        return files({ type: 'workspace-links', workspaceId, request: { action: 'read', path, embedded, commit } })
      }
      return commit !== undefined
        ? files({ type: 'workspace-versions', workspaceId, request: { action: 'read', path, commit } })
        : files({ type: 'workspace-links', workspaceId, request: { action: 'read', path,
          ...(format === 'xlsx' && link?.path === path && link.mode !== 'pinned' && { workbookFrom: [link.version] }) } })
    }
    return {
      key, version, format, workspaceId: unavailable ? undefined : workspaceId, unavailable, link,
      notice: notices[key], movedTo: pending?.from === link?.path ? pending?.to : undefined,
      dependencies: program?.paths,
      locallyEdited: Boolean(baseline && baseline !== version),
      async list() {
        const { files, workspaceId } = workspace()
        return files({ type: 'workspace-links', workspaceId, request: { action: 'sources', format } })
      },
      ...(format === 'xlsx' && { async listProjectWorkbooks(commit?: string) {
        const { files, workspaceId } = workspace()
        const books = await files({ type: 'workspace-links', workspaceId, request: { action: 'project-workbooks', ...(commit && { commit }) } })
        const filename = currentFilename()
        return books.filter(book => !ownProject(directory, filename, book.path))
      } }),
      async history() {
        const { files, workspaceId } = workspace()
        return (await files({ type: 'workspace-versions', workspaceId, request: { action: 'list' } })).versions
      },
      comparisonKey,
      async compare(input) {
        const target = capture()
        const { path } = input
        if (format === 'html') {
          const instance = currentPage(target, true)
          const incoming = await readPage(target, instance, input)
          return { format, path, version: incoming.version, current: instance, assets: target.resources.assets, incoming }
        }
        const id = currentAsset(target, true)
        const original = target.resources.assets[id]
        if (!original) throw new Error('工程缺少内嵌原件。')
        const source = await readFile(input)
        return { format, path, version: comparedVersion(source.version ?? await resourceContentSha256Async(source.bytes), source.workbookMoves),
          current: original, incoming: source.bytes }
      },
      async apply(choice) {
        const target = capture()
        const expected = 'expectedSourceVersion' in choice ? choice.expectedSourceVersion : undefined
        if (format === 'html') {
          const checkout = choice.action === 'link' && choice.matchCurrentProgram
          const instance = currentPage(target, checkout || expected !== undefined)
          const apply = (change: Parameters<typeof changeProgramLink>[3]) =>
            changeProgramLink(kernel, target, instance.id, change, () => session.active &&
              (choice.action === 'unlink' || canFollow(documentId, epoch)))
          if (choice.action === 'unlink' || choice.action === 'pause') return apply(choice)
          if (choice.action === 'relocate') {
            const { files, workspaceId } = workspace()
            if (!pending || pending.from !== program?.path || pending.to !== choice.to) throw new Error('请重新核对来源路径。')
            const result = await readProgram(files, workspaceId, choice.to)
            if (result.unavailable) throw new Error(result.unavailable)
            if (session.moved.get(key) !== pending) throw new Error('网页已再次移动，请核对新位置。')
            return apply({ ...choice, paths: result.paths })
          }
          const input = choice.action === 'link' ? choice : program
          if (!input) throw new Error('网页关联已解除。')
          const source = await readPage(target, instance, { path: input.path, commit: input.commit, overwrite: choice.overwrite })
          checkComparedSource(expected, source.version)
          // A checkout may include unsaved code. Its former import version is
          // stale by design. Only link if the files just read from disk produce
          // the current program with no data, asset or author-record changes.
          if (checkout && source.edits?.length !== 0)
            throw new Error('展开后的源码与当前网页不同。请查看差异后再关联，工程内的修改已保留。')
          const changed = await apply({ action: 'adopt', input, source, overwrite: checkout || choice.overwrite })
          session.moved.delete(key)
          if (source.notices.length) kernel.setFeedback({ statusMessage: source.notices.join(' ') })
          notice(key, '')
          return changed
        }
        const assetId = currentAsset(target, expected !== undefined)
        let input: WorkbookLinkInput & { officeBase?: Uint8Array }
        let origin: SourceSelection | undefined
        if (choice.action === 'unlink') input = { action: 'unlink' }
        else if (choice.action === 'pause') input = { action: 'mode', mode: 'manual' }
        else if (choice.action === 'relocate') {
          if (!pending || pending.from !== link?.path || pending.to !== choice.to) throw new Error('请重新选择同格式的来源文件。')
          origin = { path: choice.to, embedded: link.embedded }
          await readFile(origin)
          if (session.moved.get(key) !== pending) throw new Error('来源已再次移动，请核对新位置。')
          input = { action: 'relocate', from: pending.from, to: pending.to }
        }
        else {
          const selected = choice.action === 'link' ? choice : link
          if (!selected) throw new Error('文件关联已解除。')
          origin = { path: selected.path, embedded: selected.embedded, commit: selected.mode === 'pinned' ? selected.commit : undefined }
          const { bytes, version, workbookChanges, workbookMoves } = await readFile(origin)
          if (expected !== undefined) checkComparedSource(expected, comparedVersion(version ?? await resourceContentSha256Async(bytes), workbookMoves))
          input = { ...choice, bytes, version, workbookChanges, workbookMoves }
          if (officeDocument(format) && choice.action === 'refresh' && !choice.overwrite && link &&
            link.version !== asset?.officeVersion && link.version !== version) {
            // Only an explicit refresh searches local history. A missing
            // ancestor keeps the normal whole-document conflict.
            const { files, workspaceId } = workspace()
            input.officeBase = session.officeBases.get(key)?.get(link.version) ??
              (format === 'pptx' ? await linkedPresentationBase(target, assetId, current, link) : undefined) ??
              await files({ type: 'workspace-versions', workspaceId,
              request: { action: 'office-base', path: link.path, version: link.version } }) ?? undefined
          }
        }
        try {
          const applicable = () => session.active && !editing.current.has(key) && (choice.action === 'unlink' || canFollow(documentId, epoch, origin))
          const applied = instanceId && format !== 'xlsx'
            ? await changeSource(format)(kernel, target, instanceId, input, applicable)
            : await (format === 'xlsx' ? changeWorkbookLink : changeOfficeLink)(kernel, target, { assetId }, input, applicable)
          if (session.active && choice.action !== 'pause') {
            if (officeDocument(format) && applied && 'bytes' in input && input.version)
              rememberOffice(key, input.version, input.bytes, link?.version, input.officeBase)
            session.moved.delete(key)
            notice(key, '')
          }
          return applied
        } catch (error) {
          if (error instanceof WorkspaceViewConflict) return { version: error.version, message: error.message }
          throw error
        }
      },
    }
  }
  return { enterEditor, panel }
}
