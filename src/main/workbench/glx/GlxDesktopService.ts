import { dialog, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { forgetRecentProject, listRecentProjects, rememberRecentProject } from '../../projectPersistence'
import { z } from 'zod'
import { createGlxModel } from '../../../core/drivers/GlxV2Driver'
import { readingAliases, trialReaderName, trialReadings } from '../../../core/delivery/workbook'
import { documentDigest } from '../../../core/documents/documentDigest'
import { bitmapEditSource, prepareGlxBitmap, prepareGlxImage, prepareGlxImageDisplay } from '../../../core/v2/glxImage'
import { modelToProjectData, projectDataToGlxModel } from '../../../core/v2/glxDocumentModel'
import { splitsSurrogate } from '../../../shared/document/sourceMerge'
import { editImageFile } from '../mediaFiles/imageFileEditing'
import { glxImageChangeSchema } from '../../../shared/workbench/glxImageDisplay'
import { prepareImageResource } from '../admittedImageResource'
import { GlxError, isGlxV2 } from '../../../core/glx/container'
import { UserFacingError } from '../../../shared/errors'
import { readSelectedPresentation } from '../../pptImportService'
import { binding, bindingsSchema, parseProject, sourcePath } from '../../../core/v2/guolingProject'
import { scheduleKeySchema } from '../../../shared/workbench/embeddedWorkbook'
import { prepareProjectEdit, projectEditInputSchema } from '../../../core/v2/projectEdit'
import { pathKey } from '../../../core/v2/projectPaths'
import { glxDeliveryRequestSchema } from '../../../shared/workbench/glxDelivery'
import { glxImageExtensions, glxImportExtensions, posterAssemblySchema } from '../../../shared/workbench/glxDesktop'
import { embeddedWorkbookOriginSchema } from '../../../shared/workbench/workbookStructureSchema'
import { fileArtifactBindingSchema, mediaFileDraftInputSchema } from '../../../shared/workbench/mediaFiles'
import type { DocumentHostService } from '../DocumentHostService'
import { saveDocumentWithDialog } from '../documentSaveDialog'
import { uiDocumentModel, uiDocumentSnapshot } from '../uiDocumentSnapshot'
import { applyProjectEditToSession, bindScheduleToProject, createGlxProjectSession, isBinaryAsset } from './GlxV2ProjectAdapter'
import { deliverGlxFile } from './GlxDelivery'
import { glxExternalCommandSchema } from '../../../shared/workbench/glxExternal'
import { operateGlxExternal } from './GlxExternal'
import { glxTransferSchema } from '../../../core/v2/glxTransfer'
import { readTransferSource, transferGlx, withTransferSource } from './GlxTransfer'
import { removeGlxMaterials } from './GlxMaterialCleanup'
import { executeGlxOffice, type GlxOfficeView } from './GlxOffice'
import { addGlxPage, importGlxOriginal, importGlxPptx, insertGlxFile, insertGlxMaterials, insertGlxOriginal } from './GlxInsert'
import { createGlxPreview } from './GlxPreview'
import { glxMediaUrl } from '../media/glxMedia'
import { editCopiedSources, editPlacedSource } from './GlxPlacedSource'
import { copyWorkbookViews } from './GlxFrozenReadings'
import { assemblePoster } from './posterAssembly'

const id = z.string().min(1)
const scope = { documentId: id, epoch: id, baseRevision: z.int().nonnegative() }
const placement = { ...scope, pageId: id }
const original = z.union([
  z.strictObject({ path: id, embedded: embeddedWorkbookOriginSchema.optional() }),
  z.strictObject({ documentId: id, epoch: id, embedded: embeddedWorkbookOriginSchema.optional() }),
  z.strictObject({ officeDraft: fileArtifactBindingSchema }),
  z.strictObject({ blankOffice: z.enum(['docx', 'xlsx', 'pptx']) }),
  z.strictObject({ mediaDraft: mediaFileDraftInputSchema }),
])
const authorize = async (path: string) => (await import('../workspaceFilesDesktopService.js')).assertAuthorizedWorkspacePath(path)
const command = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('recent-projects'), forget: id.optional() }),
  z.strictObject({ type: z.literal('new'), title: id.optional() }),
  z.strictObject({ type: z.literal('pick-original'), includeCaptions: z.boolean().optional() }),
  z.strictObject({ type: z.literal('import'), source: original }),
  z.strictObject({ type: z.literal('import-ppt'), name: id, bytes: z.instanceof(Uint8Array) }),
  z.strictObject({ type: z.literal('open'), path: id, passphrase: id.optional() }),
  z.strictObject({ type: z.literal('restore'), documentId: id, passphrase: id, unbound: z.boolean().optional() }),
  z.strictObject({ type: z.literal('project'), ...scope, operations: projectEditInputSchema.shape.operations, headOnly: z.boolean().optional() }),
  z.strictObject({ type: z.literal('bind-schedule'), ...scope, path: sourcePath, bytes: z.instanceof(Uint8Array),
    source: scheduleKeySchema, targets: z.array(binding.omit({ from: true }).extend({ valueColumn: id })).min(1) }),
  z.strictObject({ type: z.literal('assemble-poster'), ...scope, assembly: posterAssemblySchema }),
  z.strictObject({ type: z.literal('source'), ...scope, path: sourcePath, source: z.string(), headOnly: z.boolean().optional(),
    range: z.strictObject({ from: z.int().nonnegative(), to: z.int().nonnegative() }).optional(),
    edit: z.strictObject({ pageId: id, blockId: id.optional(), path: sourcePath, scope: z.enum(['one', 'all']) }).optional() }),
  z.strictObject({ type: z.literal('sources'), ...scope,
    changes: z.array(z.strictObject({ path: sourcePath, before: z.string().optional(), after: z.string(),
      trial: bindingsSchema.shape.trials.unwrap().element.optional(),
      copy: z.strictObject({ pageId: id, blockId: id.optional() }).optional() })).min(1),
    operations: projectEditInputSchema.shape.operations.optional() }),
  z.strictObject({ type: z.literal('bindings'), ...scope, bindings: bindingsSchema,
    change: z.strictObject({ path: sourcePath, before: z.string(), after: z.string() }).optional() }),
  z.strictObject({ type: z.literal('office'), ...scope, action: z.enum(['office.inspect', 'office.edit']), input: z.unknown() }),
  z.strictObject({ type: z.literal('add-page'), ...placement, importFile: z.boolean().optional(), keepTogether: z.boolean().optional() }),
  z.strictObject({ type: z.literal('transfer'), ...scope, request: glxTransferSchema }),
  z.strictObject({ type: z.literal('transfer-source'), ...scope, path: id }),
  z.strictObject({ type: z.literal('external'), ...scope, command: glxExternalCommandSchema }),
  z.strictObject({ type: z.literal('materials'), ...placement, remove: z.array(sourcePath).min(1).optional(),
    stateId: id.optional(), files: z.array(id).min(1).optional(), workspacePaths: z.array(id).min(1).optional(),
    point: z.strictObject({ x: z.number(), y: z.number() }).optional(), libraryOnly: z.boolean().optional() }),
  z.strictObject({ type: z.literal('insert'), ...placement, replaceMedia: z.boolean().optional(), pickCaptions: z.boolean().optional(), blockId: id.optional(), source: original.optional(),
    background: z.union([z.enum(['page', 'deck']), z.strictObject({ depth: z.int().positive() }),
      z.strictObject({ stateId: z.string().min(1) })]).optional() }),
  z.strictObject({ type: z.literal('image'), ...placement, blockId: id.optional(), change: glxImageChangeSchema,
    stateId: id.optional(), point: z.strictObject({ x: z.number(), y: z.number() }).optional(),
    autoPlace: z.boolean().optional(), replaceShared: z.boolean().optional() }),
  z.strictObject({ type: z.literal('preview'), ...placement, path: sourcePath.optional(), blockId: id.optional(), editing: z.boolean().optional() }),
  z.strictObject({ type: z.literal('media-source'), ...scope, path: sourcePath }),
  z.strictObject({ type: z.literal('media-chunk'), ...scope, path: sourcePath, index: z.int().nonnegative() }),
  z.strictObject({ type: z.literal('deliver'), ...scope, request: glxDeliveryRequestSchema }),
  z.strictObject({ type: z.literal('embed-office-links'), ...scope, selected: z.array(id).min(1),
    directory: z.string().min(1).max(32767).optional() }),
  z.strictObject({ type: z.literal('protection'), ...scope }),
])

export async function operateGlx(host: DocumentHostService, window: BrowserWindow, raw: unknown) {
  const input = command.parse(raw)
  if (input.type === 'recent-projects') return input.forget ? forgetRecentProject(input.forget) : listRecentProjects()
  if (input.type === 'pick-original') {
    const choice = await dialog.showOpenDialog(window, { title: input.includeCaptions ? '导入原件' : '用已有文件新建果铃工程', properties: ['openFile'],
      filters: [{ name: '支持的文件', extensions: [...glxImportExtensions, input.includeCaptions ? 'vtt' : 'ppt'] }] })
    if (choice.canceled || !choice.filePaths[0]) return null
    return (await import('../workspaceFilesDesktopService.js')).authorizeSelectedFile(choice.filePaths[0])
  }
  if (input.type === 'import' || input.type === 'import-ppt') {
    let result
    if (input.type === 'import-ppt') result = await importGlxPptx(host, input.name, input.bytes)
    else if ('path' in input.source && /\.ppt$/i.test(input.source.path)) {
      const { path } = input.source
      const converted = await readSelectedPresentation(window, () => authorize(path)).catch(cause => {
        throw new UserFacingError('演示文稿转换失败', '无法将这份 PPT 转成可编辑的演示文稿，原文件已保留。',
          '请用 PowerPoint 或 LibreOffice 将它另存为 .pptx 后重试。', { cause })
      })
      if (!converted) return null
      result = await importGlxPptx(host, converted.name, converted.bytes)
    } else result = await importGlxOriginal(host, input.source, authorize)
    host.attachTab(result.documentId)
    return uiDocumentSnapshot(result)
  }
  if (input.type === 'open' || input.type === 'new' || input.type === 'restore') {
    if (input.type === 'open' && !await isGlxV2(input.path)) {
      // The format probe also returns false when a recent file has been moved.
      await access(input.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        throw new UserFacingError('无法打开工程', '在原位置找不到工程文件。', '如果文件已移动或重命名，请用“打开文件”重新选择。')
      })
      throw new UserFacingError('无法打开工程', '文件不是可识别的 GLX v2 工程。', '请检查文件版本和完整性。')
    }
    try {
      const snapshot = input.type === 'new' ? await host.createGlx(createGlxModel({ title: input.title ?? '未命名' }))
        : input.type === 'open' ? await host.open(input.path, input.passphrase ?? true)
        : await host.restoreGlx(input.documentId, input.passphrase, input.unbound)
      host.attachTab(snapshot.documentId)
      if (input.type === 'open' && snapshot.binding.kind === 'file') rememberRecentProject(snapshot.binding.path)
      return uiDocumentSnapshot(snapshot)
    } catch (error) {
      if (input.type === 'open' && error instanceof GlxError && error.code === 'passphrase-required') return 'locked'
      if (input.type !== 'new' && error instanceof GlxError && error.code === 'authentication-failed') {
        throw new UserFacingError(input.type === 'restore' ? '无法恢复工程' : '无法打开工程',
          '工程验证未通过。', '请核对口令，或检查文件是否完整。')
      }
      throw error
    }
  }
  const { documentId, epoch, baseRevision } = input
  const session = host.registry.get(documentId)
  if (input.type === 'media-source' || input.type === 'media-chunk') {
    // No document clone per seek. Resolve the handle from this revision, never
    // a client-supplied storage reference or a path on disk.
    const current = await session.drainIdentity()
    if (current.epoch !== epoch || current.revision !== baseRevision) throw new Error('工程已更新，请重新选择片段。')
    const ref = session.readMediaRef(input.path)
    if (!ref || !/^(video|audio)\//.test(ref.mime)) throw new Error('找不到当前工程的音视频原件。')
    if (input.type === 'media-source') return {
      url: glxMediaUrl(session, input.path), mimeType: ref.mime, size: ref.size, chunkSize: ref.chunkSize,
    }
    const reader = session.glx?.mediaSource(ref)
    if (!reader || input.index * ref.chunkSize >= ref.size) throw new Error('媒体片段不可用。')
    const bytes = await reader.readChunk(ref.storageRef, input.index)
    if (session.readIdentity().revision !== baseRevision || !session.readMediaRef(input.path))
      throw new Error('工程已更新，请重新选择片段。')
    return bytes
  }
  // Resolve the edit on the Session queue against the exact revision used by
  // the editor. No detached project round trip is needed for a text command.
  if (input.type === 'source') {
    const result = await session.executeGlx({ documentId, epoch, actor: 'human', operationId: randomUUID(),
      requestDigest: documentDigest(input) }, ({ model, revision }) => {
      if (revision !== baseRevision) throw new Error('工程已更新，请在当前稿上重试。')
      const data = modelToProjectData(model), before = data.files[input.path]
      if (typeof before !== 'string') throw new Error('该原件不能以文本形式修改。')
      let source = input.source
      if (input.range) {
        const { from, to } = input.range
        if (from > to || to > before.length || splitsSurrogate(before, from) || splitsSurrogate(before, to))
          throw new Error('原件修改范围已失效，请重新选择。')
        source = before.slice(0, from) + source + before.slice(to)
      }
      if (before === source) return model
      if (input.edit) editPlacedSource(data, input.path, source, input.edit)
      else data.files[input.path] = source
      return projectDataToGlxModel(parseProject(data), model)
    })
    if ('code' in result) throw Object.assign(new Error(result.message), { code: result.code, status: result.status })
    return input.headOnly ? session.drainHead() : uiDocumentSnapshot(session.read())
  }
  if (input.type === 'project') {
    // The edit takes its own detached snapshot. Check the requested view
    // without first copying every embedded file just to read the revision.
    const current = await session.drainIdentity()
    if (!session.glx || current.epoch !== epoch) throw new Error('工程已关闭或重新打开。')
    if (current.revision !== baseRevision) throw new Error('工程已更新，请在当前稿上重试。')
    const request = { operationId: randomUUID(), expectedRevision: baseRevision, operations: input.operations }
    if (input.operations.some(op => op.op === 'block.copy')) {
      const project = createGlxProjectSession(session, { actor: 'human' })
      const base = project.snapshot()
      const { next } = prepareProjectEdit(base, baseRevision, request)
      await copyWorkbookViews(base, next, input.operations)
      await project.commit(next, baseRevision)
    } else {
      await applyProjectEditToSession(session, request, { actor: 'human', expectedRevision: baseRevision })
    }
    return input.headOnly ? session.drainHead() : uiDocumentSnapshot(session.read())
  }
  const snapshot = await session.drain()
  if (!session.glx || snapshot.epoch !== epoch) throw new Error('工程已关闭或重新打开。')
  if (input.type === 'protection') return session.glx.encryption === 'passphrase'
  // Dismissing a pin preview must clear state.pin even if the document revision
  // advanced before unpin arrived; epoch identity was already verified above.
  if (input.type === 'external' && input.command.action === 'unpin')
    return operateGlxExternal(window, host, session, snapshot, input.command)
  if (snapshot.revision !== baseRevision) throw new Error('工程已更新，请在当前稿上重试。')
  if (input.type === 'bind-schedule')
    return bindScheduleToProject(session, { ...input, expectedRevision: baseRevision }, { actor: 'human' })
  if (input.type === 'assemble-poster')
    return { receipt: await assemblePoster(session, input.assembly, { actor: 'human', expectedRevision: baseRevision }) }
  const renderOffice = (path: string, bytes: Uint8Array, view?: GlxOfficeView) => host.renderGlxOffice(path, bytes, view)
  if (input.type === 'preview') return createGlxPreview(session, snapshot, {
    pageId: input.pageId, path: input.path, blockId: input.blockId, editing: input.editing,
    webContentsId: window.webContents.id, renderOffice,
  })
  if (input.type === 'deliver') {
    const request = input.request
    if (request.type === 'project') {
      const saved = await saveDocumentWithDialog(window, host, documentId, true, undefined, request.passphrase)
      return saved?.binding.kind === 'file' ? { path: saved.binding.path } : null
    }
    return deliverGlxFile(window, session, snapshot, request, renderOffice)
  }
  if (input.type === 'external') return operateGlxExternal(window, host, session, snapshot, input.command)
  if (input.type === 'transfer-source') {
    const source = await readTransferSource(host, input.path)
    return { ...source, model: uiDocumentModel(source.model) }
  }
  if (input.type === 'transfer') {
    if (input.request.sourceFile) return withTransferSource(host, input.request.sourceFile, async source =>
      uiDocumentSnapshot(await transferGlx(source, session, input, input.request)))
    const source = host.registry.get(input.request.source.documentId)
    await host.prepareDocumentInput(source.documentId)
    return uiDocumentSnapshot(await transferGlx(source, session, input, input.request))
  }
  if (input.type === 'materials') {
    if (input.remove) return uiDocumentSnapshot(await removeGlxMaterials(session, input.remove, input))
    const skipped: string[] = []
    const filenames = input.files ?? []
    if (input.workspacePaths) for (const path of input.workspacePaths) {
      try { filenames.push(await authorize(path)) }
      catch (error) { skipped.push(path.split(/[\\/]/).at(-1) + ' · ' + (error instanceof Error ? error.message : String(error))) }
    }
    const choice = input.files || input.workspacePaths ? { canceled: false, filePaths: filenames } : await dialog.showOpenDialog(window, {
      title: input.libraryOnly ? '选取原件入库' : '将原件放入当前页', properties: ['openFile', 'multiSelections'],
      filters: [{ name: '原件', extensions: glxImportExtensions }],
    })
    if (choice.canceled) return null
    const result = uiDocumentSnapshot(await insertGlxMaterials(session, choice.filePaths, input, host, skipped))
    return skipped.length ? { ...result, skipped } : result
  }
  if (input.type === 'insert' || input.type === 'add-page') {
    if (input.type === 'insert' && input.source)
      return uiDocumentSnapshot(await insertGlxOriginal(host, session, input.source, input, authorize))
    const page = input.type === 'add-page'
    const background = !page && input.background
    let filename: string | undefined
    if (!page || input.importFile) {
      const choice = await dialog.showOpenDialog(window, {
        title: !page && input.replaceMedia ? '替换音视频' : !page && input.pickCaptions ? '添加字幕' : background ? '导入背景图片' : page ? '将网页添加为新页' : '将原件放入当前页', properties: ['openFile'],
        filters: [!page && input.pickCaptions ? { name: '字幕', extensions: ['vtt'] }
          : !page && input.replaceMedia ? { name: '音视频', extensions: ['mp4','webm','mp3','m4a','wav','ogg'] }
          : background ? { name: '图片', extensions: glxImageExtensions }
          : { name: page ? '网页' : '原件', extensions: page ? ['html', 'htm'] : [...glxImportExtensions, 'vtt'] }],
      })
      filename = choice.filePaths[0]
      if (choice.canceled || !filename) return null
    }
    return uiDocumentSnapshot(page ? await addGlxPage(session, { ...input, filename }, host) : await insertGlxFile(session, filename!, input, host))
  }
  if (input.type === 'image') {
    const { change } = input
    const image = change.kind === 'replace' ? await prepareImageResource(change, randomUUID) : undefined
    let edited: Uint8Array | undefined
    let png: Parameters<typeof prepareGlxImage>[2] | undefined
    if (change.kind === 'pixels') {
      const project = modelToProjectData(snapshot.model)
      const block = project.canvas.blocks.find(item => item.id === input.blockId)
      if (!block) throw new Error('当前位图原件已不存在。')
      const original = bitmapEditSource(project, block.path, change.operations)
      const result = await editImageFile(original, change.operations, undefined, 'allow-png')
      edited = result.bytes
      if (result.kind === 'image' && result.mimeType === 'image/png' && /\.jpe?g$/i.test(block.path)) png = result
    }
    const operationId = randomUUID()
    const result = await session.executeGlx({ documentId, epoch, actor: 'human', operationId,
      requestDigest: documentDigest({ ...input, change: image?.meta ?? change }) }, ({ model, revision }) => {
      if (revision !== baseRevision) throw new Error('工程已更新，请重新选择图片。')
      if (png) return prepareGlxImage(model, input, png, operationId)
      if (change.kind === 'pixels') return prepareGlxBitmap(model, input.pageId, input.blockId!, !!input.replaceShared, edited!, operationId,
        change.operations.at(-1)?.type === 'image.restore')
      if (change.kind !== 'replace') {
        if (!input.blockId) throw new Error('请在当前页选择要调整的图片')
        return prepareGlxImageDisplay(model, { pageId: input.pageId, blockId: input.blockId }, change)
      }
      const { bytes, meta } = image!
      return prepareGlxImage(model, input, { bytes, mimeType: meta.mimeType, width: meta.width!, height: meta.height! }, operationId)
    })
    if ('code' in result) throw new Error(result.message)
    return uiDocumentSnapshot(session.read())
  }
  const project = createGlxProjectSession(session, { actor: 'human' })
  if (input.type === 'office') {
    const result = await executeGlxOffice(project, input.action, input.input, { expectedRevision: baseRevision, renderOffice, nativeEditor: true })
    return result.data
  }
  if (input.type === 'embed-office-links') {
    const data = project.snapshot()
    const { officeSourceReader } = await import('../independentCourseCopy.js')
    const { transferOfficeLinks } = await import('../portableOfficeCopy.js')
    await transferOfficeLinks(data, officeSourceReader(snapshot.binding, input.directory), input.selected)
    await project.commit(data, baseRevision)
  } else {
    let data = project.snapshot()
    if (input.type === 'sources') {
      // Stage every file and placement on one detached snapshot. A missing before only creates a file.
      const changed = new Set<string>()
      for (const { path, before, after, copy, trial } of input.changes) {
        if (/\.glx$/i.test(path) || isBinaryAsset(path, Buffer.from(after))) throw new Error('不能以文本形式写入：' + path)
        if (copy) continue
        const key = pathKey(path)
        if (changed.has(key)) throw new Error('同一原件不能重复提交：' + path)
        changed.add(key)
        if (before === undefined) {
          if (Object.hasOwn(data.files, path) || data.manifest.media?.includes(path)) throw new Error('已有同名原件：' + path)
        } else if (!Object.hasOwn(data.files, path) || data.files[path] !== before) throw new Error('原件已变化，请重新读取：' + path)
        data.files[path] = after
        if (trial) {
          const trials = data.bindings.trials ??= []
          const active = trials.find(row => pathKey(row.path) === pathKey(trial.path) && row.sheet.toUpperCase() === trial.sheet.toUpperCase())
          if (!active) trials.push({ ...trial, pages: [path] })
          else if (active.id !== trial.id) throw new Error('此工作表已有试算，请从数据联动中修改原配置。')
          else {
            // An older manual trial may lack the script keys resolved by the
            // chart. Keep the user's range, initial value and existing keys.
            if (!active.frozen) {
              if (trial.aliases) active.aliases = { ...trial.aliases, ...active.aliases }
              if (trial.sheetAlias && !active.sheetAlias) active.sheetAlias = trial.sheetAlias
            }
            if (active.pages && !active.pages.includes(path)) active.pages.push(path)
          }
        }
      }
      if (input.operations) data = prepareProjectEdit(data, baseRevision, {
        operationId: randomUUID(), expectedRevision: baseRevision, operations: input.operations,
      }).next
      editCopiedSources(data, input.operations ?? [], input.changes)
    } else {
      const change = input.change
      if (change) {
        if (!Object.hasOwn(data.files, change.path) || data.files[change.path] !== change.before) throw new Error('绑定的原件已变化，请重新读取。')
        data.files[change.path] = change.after
      }
      // The binding dialog selects physical cells. Match the names already
      // published to scripts, just as when placing a chart directly.
      for (const trial of input.bindings.trials ?? []) {
        if (trial.frozen) continue
        const previous = data.bindings.trials?.find(row => row.id === trial.id)
        if (previous?.frozen || previous && previous.path === trial.path && previous.sheet === trial.sheet &&
          previous.pages?.length === trial.pages?.length && (!previous.pages || previous.pages.every(page => trial.pages?.includes(page))) &&
          previous.input === trial.input && previous.outputs.length === trial.outputs.length &&
          previous.outputs.every((key, i) => key === trial.outputs[i])) continue
        const rows = trialReadings(input.bindings, trial)
        if (!rows.length) continue
        const name = trialReaderName(input.bindings, trial)
        if (name !== trial.sheet) trial.sheetAlias = name
        const aliases = readingAliases(rows, [trial.input, ...trial.outputs], trial)
        if (Object.keys(aliases).length) trial.aliases = aliases
        if (!trial.readingOrigin) {
          // Several renamed sheets may share a script name. Follow the
          // published input's unique owner, never its range group.
          const key = aliases[trial.input] ?? trial.input
          const origins = new Set(rows.filter(row => (row.sheetAlias ?? row.sheet) === name && row.cells.includes(trial.input)
            && (row.aliases?.[trial.input] ?? trial.input) === key).map(row => row.readingOrigin?.sheet))
          const [sheet] = origins
          if (sheet && origins.size === 1) trial.readingOrigin = { sheet }
        }
      }
      data.bindings = input.bindings
    }
    await project.commit(data, baseRevision)
  }
  return uiDocumentSnapshot(session.read())
}
