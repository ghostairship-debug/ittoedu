import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { documentDigest } from '../../../core/documents/documentDigest'
import { renderTextOriginal } from '../../../core/delivery/html'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { createGlxModel } from '../../../core/drivers/GlxV2Driver'
import { blockOnPage, id, parseProject, type BackgroundScope, type ProjectData } from '../../../core/v2/guolingProject'
import { assignedBackground, editBackground } from '../../../core/v2/glxBackground'
import { prepareProjectEdit, type ProjectEditInput } from '../../../core/v2/projectEdit'
import { pathKey } from '../../../core/v2/projectPaths'
import { fileResourceMime, originalImageExtension } from '../../../shared/document/fileResourceMime'
import { UserFacingError } from '../../../shared/errors'
import { decodeHtmlSource, encodePortableHtml } from '../../../shared/html/sourceEncoding'
import { attachmentMediaType } from '../../../shared/workbench/attachments'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { AttachmentService } from '../attachments/AttachmentService'
import { prepareImageResource } from '../admittedImageResource'
import { ImageDecoderUnavailableError } from '../imageDecoder'
import type { GlxImportSource } from '../../../shared/workbench/glxDesktop'
import { canImportGlx, glxImageExtensions } from '../../../shared/workbench/glxDesktop'
import { fitPptxCanvas } from '../../../shared/workbench/pptxImport'
import { createCourseFromPptx } from '../pptxImport/pptxCourseCreation'
import { applyOfficeContentOffThread, inspectOfficeContentOffThread } from '../office/officeContentWorker'
import { blankOfficeContent } from '../office/blankOfficeContent'
import type { DocumentHostService } from '../DocumentHostService'
import { readGlxWorkbook, savedWorkspaceProject } from '../workspaceEmbeddedReferences'
import { readHtmlClosure, resolveSourceInputPath } from '../htmlImport/readHtmlClosure'
import { compiledNativePage } from '../htmlImport/compiledNativePage'
import { independentPages } from '../../../core/v2/independentPages'
import { sharedPageImport } from '../../../core/v2/sharedPageImport'
import { sharedPageSource } from '../../../core/v2/sharedPageSource'
import { sourceResourceFiles } from '../documentSourceResources'
import { modelToProjectData, projectDataToGlxModel } from './GlxV2ProjectAdapter'

type Placement = {
  epoch: string; baseRevision: number; pageId: string; blockId?: string; stateId?: string
  replaceInitial?: boolean; replaceMedia?: boolean; background?: BackgroundScope
  libraryOnly?: boolean; point?: { x: number; y: number }; keepTogether?: boolean
}
type Member = Uint8Array | { mediaFile: string }
type Source = {
  kind: 'page' | 'block' | 'captions'
  name: string
  content: Member
  siblings?: Map<string, Member>
  designSize?: { width: number; height: number }
}

const playable = (name: string) => attachmentMediaType(fileResourceMime(name))

type OriginalDraft = {
  host?: DocumentHostService
  current?: Uint8Array
  virtual?: boolean
  assets?: Map<string, Uint8Array>
  keepTogether?: boolean
}

async function webSource(filename: string, kind: 'page' | 'block', draft: OriginalDraft): Promise<Source> {
  const { host } = draft
  let { current, assets = new Map<string, Uint8Array>() } = draft
  // An open document is bound to its real path, even if the picker reached it
  // through a directory junction. Keep the selected name for the GLX original.
  const entry = !current && host ? (await resolveSourceInputPath(filename)).filename : filename
  const opened = !current && await host?.readOpenedSource(entry)
  if (opened && 'source' in opened.model) {
    current = /\.html?$/i.test(filename) ? encodePortableHtml(opened.model.source) : Buffer.from(opened.model.source)
    assets = sourceResourceFiles(opened.model.resources)
  }
  const bytes = current ?? await readFile(entry)
  const markdown = /\.(?:md|markdown)$/i.test(filename)
  const { text } = decodeHtmlSource(bytes, !markdown)
  const name = path.basename(filename)
  if (!markdown && kind === 'page' && !assets.size) {
    const page = await compiledNativePage(text)
    // Whole-page import retains continuous layout. For a multi-view program
    // the frame must address the living HTML, not an outer player document.
    if (page && (!draft.keepTogether || sharedPageSource(page.html)))
      return { kind, name, content: encodePortableHtml(page.html), siblings: page.siblings, designSize: page.designSize }
  }
  if (draft.virtual) return { kind, name, content: bytes, ...(assets.size && { siblings: assets }) }
  // The closure reader verifies the real path before asking for a draft.
  const drafts = new Set<string>()
  const currentSource = host && (async (target: string) => {
    const dependency = await host.readOpenedSource(target)
    if (!dependency || !('source' in dependency.model)) return
    drafts.add(target)
    return dependency.model.source
  })
  // Resolve precisely what the Markdown reader renders, while keeping the editable original.
  const sourceHtml = markdown ? await renderTextOriginal(text, filename) : text
  const streams = new Map<Uint8Array, string>()
  const resolved = new Map<string, string>()
  // Keep the author's original HTML, CSS and scripts. Only use closure analysis
  // to discover local members under its realpath root. Media are never buffered.
  const { siblingFiles } = await readHtmlClosure({ htmlPath: entry, sourceHtml, currentSource, portableData: true,
    onResolve(relative, file) {
      resolved.set(relative, file)
      if (drafts.has(file)) {
        const relativeKey = pathKey(relative)
        for (const key of assets.keys()) if (pathKey(key) === relativeKey) assets.delete(key)
      }
    },
    readFile: async file => {
      if (!playable(file)) return readFile(file)
      const marker = new Uint8Array()
      streams.set(marker, file)
      return marker
    },
  })
  const siblings = new Map<string, Member>()
  // GLX stores a single spelling per directory and file. Keep the logical
  // URL through junctions and merge file aliases only for the same real file.
  const folders = new Map<string, string>()
  const names = new Map<string, { relative: string; logical: string }>()
  function memberName(relative: string) {
    const key = pathKey(relative)
    const prior = names.get(key)
    if (prior) {
      if (prior.relative !== relative && (!resolved.has(relative) || resolved.get(relative) !== resolved.get(prior.relative)))
        throw new Error('同名引用指向不同的原件：' + prior.relative + '、' + relative)
      return prior.logical
    }
    const parts = relative.split('/')
    const leaf = parts.pop()!
    let directory = ''
    for (const part of parts) {
      const folder = directory + part + '/'
      const key = pathKey(folder)
      directory = folders.get(key) ?? folder
      folders.set(key, directory)
    }
    const logical = directory + leaf
    names.set(key, { relative, logical })
    return logical
  }
  for (const [relative, member] of siblingFiles) {
    if (pathKey(relative) === pathKey(name)) continue
    const mediaFile = streams.get(member)
    siblings.set(memberName(relative), mediaFile ? { mediaFile } : member)
  }
  for (const [asset, value] of assets) siblings.set(memberName(asset), value)
  // The editor and reader share a UTF-8 source. Keep a separately extractable
  // original when transcoding a legacy page, including UTF-16 with a BOM.
  let content: Uint8Array = bytes
  let utf8: string | undefined
  try { utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { /* transcode below */ }
  if (text !== utf8) {
    const used = new Set([...siblings.keys()].map(pathKey))
    let backup = name + '.bak'
    for (let n = 2; used.has(pathKey(backup)); n++) backup = name + '.' + n + '.bak'
    siblings.set(backup, bytes)
    content = encodePortableHtml(text)
  }
  return { kind, name, content, siblings }
}

function sourceName(source: Source, occupied: string[]) {
  // Each source with siblings gets its own directory, including repeated imports of index.html.
  if (source.siblings) return 'web/' + randomUUID() + '/' + source.name
  const directory = 'mediaFile' in source.content ? 'media' : source.kind === 'page' ? 'pages' : 'files'
  const { name, ext } = path.parse(source.name)
  const used = new Set(occupied.map(pathKey))
  let file = directory + '/' + source.name
  for (let n = 2; used.has(pathKey(file)); n++) file = directory + '/' + name + '-' + n + ext
  return file
}

function place(project: ProjectData, input: Placement, source: Source, file: string, operationId: string, index: number) {
  const page = project.deck.pages.find(p => p.id === input.pageId)
  if (!page) throw new Error('要插入的页面已不存在')
  if (input.replaceMedia || source.kind === 'captions') {
    const block = project.canvas.blocks.find(b => b.id === input.blockId && blockOnPage(b, page.id))
    if (!block || !playable(block.path)) throw new Error('请先选中本页的音视频')
    if (block.locked) throw new Error('请先解锁选中的音视频')
    if (input.replaceMedia) block.path = file
    else block.captions = file
    return parseProject(project)
  }
  const operations: ProjectEditInput['operations'] = []
  if (input.background) {
    operations.push(editBackground(page.id, input.background, {
      ...assignedBackground(project, page, input.background), image: file,
    }))
  } else if (source.kind === 'page') {
    const { chapter, chapterPath } = page
    const { width, height } = source.designSize ?? page
    const html = project.files[file]
    const parts = !input.keepTogether && typeof html === 'string' && /\.html?$/i.test(file)
      ? independentPages(file, html, [...Object.keys(project.files), ...project.manifest.media ?? []],
        name => typeof project.files[name] === 'string' ? project.files[name] : undefined)
      : undefined
    const first = project.deck.pages.indexOf(page) + (input.replaceInitial ? 0 : 1)
    const base = { id: input.replaceInitial ? page.id : randomUUID(), path: file,
      title: id.safeParse(path.parse(source.name).name).data ?? '新页面', width, height, chapter, chapterPath }
    // Physical pages own independent documents. A program keeps one adopted
    // original even when its pages are interleaved with other originals.
    const pages = parts?.map((part, i) => {
      project.files[part.path] = part.html
      return { ...base, id: i ? randomUUID() : base.id, path: part.path,
        title: id.safeParse(part.title).data ?? '新页面' }
    }) ?? (typeof html === 'string' ? sharedPageImport(base, html) : undefined) ?? [base]
    for (const [i, part] of pages.entries()) {
      if (!i && input.replaceInitial) {
        if (page.path !== file) delete project.files[page.path]
        Object.assign(page, part)
        project.manifest.entry = file
        continue
      }
      operations.push({ op: 'page.add', index: first + i, page: part })
    }
    // A standalone presentation must be navigable in the offline reader.
    // Do not replace the navigation policy of an existing authored course.
    if (parts && input.replaceInitial) project.deck.navigation = 'linear'
    if (!operations.length) return parseProject(project)
  } else {
    const blockId = randomUUID()
    const w = input.replaceInitial ? page.width : Math.min(page.width, 640)
    const h = Math.min(page.height, fileResourceMime(file).startsWith('audio/') ? 54 : input.replaceInitial ? page.height : w * 9 / 16)
    const offset = (position: number, span: number, extent: number) => {
      const value = position - span / 2 + 24 * index
      return input.point ? value : Math.max(0, Math.min(extent - span, value))
    }
    const x = offset(input.point?.x ?? page.width / 2, w, page.width)
    const y = offset(input.point?.y ?? page.height / 2, h, page.height)
    const z = project.canvas.blocks.reduce((z, b) => !b.global && b.pageId === page.id ? Math.max(z, b.frame.z) : z, 0) + 1
    operations.push({ op: 'block.place', block: {
      id: blockId, pageId: page.id, path: file, frame: { x, y, w, h, z },
    } })
    const state = project.canvas.states.find(s => s.pageId === page.id && (input.stateId ? s.id === input.stateId : s.initial))
    if (state?.visibleBlockIds) operations.push({ op: 'state.update', stateId: state.id,
      patch: { visibleBlockIds: [...state.visibleBlockIds, blockId] } })
  }
  return prepareProjectEdit(project, input.baseRevision, { operationId, expectedRevision: input.baseRevision, operations }).next
}

/** Stage encrypted streams outside the queue. Publish their handles, sibling files
 * and visual destination together in a single recoverable Session operation. */
async function insert(session: DocumentSession, originals: Source | Source[], input: Placement, skipped?: string[]): Promise<DocumentSnapshot> {
  const sources = Array.isArray(originals) ? originals : [originals]
  if (!sources.length) throw new Error('请先选择要导入的原件。')
  if (input.replaceMedia && (sources.length !== 1 || !playable(sources[0].name))) throw new Error('请选择音频或视频文件替换当前媒体。')
  if (input.background && !glxImageExtensions.includes(path.extname(sources[0].name).slice(1).toLowerCase()))
    throw new Error('请选择图片作为背景。')
  const driver = session.glx
  const before = session.readIdentity()
  if (!driver || before.epoch !== input.epoch || before.revision !== input.baseRevision)
    throw new Error('当前工程已改变，请重新选择插入位置')
  const key = driver.key
  const operationId = randomUUID()
  type StagedMedia = Awaited<ReturnType<typeof AttachmentService.importSelectedMedia>>
  const staged: StagedMedia[] = []
  let submitted = false
  try {
    const imports: Array<{ source: Source; members: Map<string, Uint8Array | StagedMedia> }> = []
    for (const source of sources) {
      const members = new Map<string, Uint8Array | StagedMedia>()
      const start = staged.length
      try {
        // GLX stores one stream per logical member. Separate web originals
        // can use the same disk file under their own relative paths.
        for (const [name, member] of new Map(source.siblings).set(source.name, source.content)) {
          if (!('mediaFile' in member)) { members.set(name, member); continue }
          const media = await AttachmentService.importSelectedMedia(member.mediaFile, { directory: driver.mediaDirectory, key })
          staged.push(media)
          members.set(name, media)
        }
        imports.push({ source, members })
      } catch (error) {
        if (!skipped) throw error
        // Only discard the skipped original's streams.
        for (const { ref, previous } of staged.splice(start)) {
          await driver.discardMediaImport(ref, previous).catch(() => undefined)
        }
        skipped.push(source.name + ' · ' + (error instanceof Error ? error.message : String(error)))
      }
    }
    if (!imports.length) throw new Error(skipped?.join('；') || '没有可放入的原件。')
    const result = await session.executeGlx({ documentId: session.documentId, epoch: input.epoch, actor: 'human', operationId,
      requestDigest: documentDigest({ operationId, input, originals: sources.map(({ name, kind }) => ({ name, kind })) }) }, ({ model, revision }) => {
      if (!isGlxV2Model(model) || revision !== input.baseRevision || key !== driver.key)
        throw new Error('导入期间工程已改变，请重新选择插入位置')
      const { assets, glx: { media } } = model.resources
      const files = imports.map(({ source, members }) => {
        const file = sourceName(source, [...Object.keys(assets), ...Object.keys(media)])
        const folder = path.posix.dirname(file) + '/'
        for (const [name, member] of members) {
          const logical = name === source.name ? file : folder + name
          if ('ref' in member) media[logical] = member.ref
          else assets[logical] = member
        }
        return file
      })
      let next = modelToProjectData(model)
      if (!input.libraryOnly) for (const [index, { source }] of imports.entries())
        next = place(next, input, source, files[index], operationId, index)
      const updated = projectDataToGlxModel(next, model)
      for (const { ref, stream, previous } of staged) driver.registerMedia(ref, stream, previous)
      submitted = true
      return updated
    })
    if ('code' in result || result.status === 'unchanged') {
      submitted = false
      throw new Error('code' in result ? result.message : '文件未插入')
    }
    return session.read()
  } finally {
    // If the durable write's outcome is unknown, leave its sources available for recovery.
    if (!submitted) for (const { ref, previous } of staged) await driver.discardMediaImport(ref, previous).catch(() => undefined)
  }
}

export async function importGlxMedia(session: DocumentSession, filename: string, input: Placement): Promise<DocumentSnapshot> {
  return insert(session, { kind: 'block', name: path.basename(filename), content: { mediaFile: filename } }, input)
}

/** Main-process picker paths already have a file grant. */
export async function insertGlxFile(session: DocumentSession, filename: string, input: Placement, host?: DocumentHostService): Promise<DocumentSnapshot> {
  return insert(session, await originalFile(filename, 'block', { host }), input)
}

export async function insertGlxMaterials(session: DocumentSession, filenames: string[], input: Placement, host?: DocumentHostService, skipped?: string[]) {
  const sources: Source[] = []
  for (const file of filenames) {
    try {
      if (!canImportGlx(file)) throw new Error('不支持此原件格式')
      sources.push(await originalFile(file, 'block', { host }))
    } catch (error) {
      if (!skipped) throw error
      skipped.push(path.basename(file) + ' · ' + (error instanceof Error ? error.message : String(error)))
    }
  }
  if (!sources.length && skipped?.length) throw new Error(skipped.join('；'))
  return insert(session, sources, input, skipped)
}

async function originalFile(filename: string, kind: 'page' | 'block', draft: OriginalDraft): Promise<Source> {
  const { current, virtual } = draft
  const name = path.basename(filename)
  if (kind === 'block' && /\.vtt$/i.test(name)) {
    const content = current ?? await readFile(filename)
    if (!/^\uFEFF?WEBVTT(?:\s|$)/.test(new TextDecoder().decode(content))) throw new Error('请选择 WebVTT 字幕文件')
    return { name, kind: 'captions', content }
  }
  if (!canImportGlx(name)) throw new Error('不支持此原件格式')
  if (/\.(?:html?|md|markdown)$/i.test(name) && (!virtual || kind === 'page' && current && /\.html?$/i.test(name)))
    return webSource(filename, kind, draft)
  // A picked raster bypasses the media editor. Decode it before committing,
  // retaining the original bytes, including transparency and animation.
  const image = originalImageExtension(name)
  if (!current && image && image !== 'svg') {
    const content = await readFile(filename)
    try {
      await prepareImageResource({ filename: name, mimeType: fileResourceMime(name), bytes: content }, randomUUID)
    } catch (error) {
      if (error instanceof ImageDecoderUnavailableError || error instanceof UserFacingError) throw error
      throw new UserFacingError('图片读取失败', '无法完整解码所选图片，文件可能已损坏或扩展名不正确。',
        '请确认图片格式，或用图片软件重新保存后再导入。', { cause: error })
    }
    return { name, kind, content }
  }
  return { name, kind, ...(draft.assets?.size && { siblings: draft.assets }), content: current ?? (playable(name) ? { mediaFile: filename } : await readFile(filename)) }
}

export async function addGlxPage(session: DocumentSession, input: Placement & { filename?: string }, host?: DocumentHostService): Promise<DocumentSnapshot> {
  if (!input.filename) return insert(session, { kind: 'page', name: '新页面.html',
    content: Buffer.from('<!doctype html><meta charset="utf-8">') }, input)
  if (!/\.html?$/i.test(input.filename)) throw new Error('请选择 HTML 页面')
  return insert(session, await webSource(input.filename, 'page', { host, keepTogether: input.keepTogether }), input)
}

async function readOriginal(host: DocumentHostService, input: GlxImportSource, authorize: (path: string) => Promise<string>,
  standalone: boolean, keepTogether = false) {
  let filename: string
  let current: Uint8Array | undefined
  let assets = new Map<string, Uint8Array>()
  let virtual = false
  if ('blankOffice' in input) {
    const format = input.blankOffice
    const label = { xlsx: '工作簿', docx: '文档', pptx: '演示文稿' }[format]
    const { bytes } = await applyOfficeContentOffThread(undefined, blankOfficeContent(format))
    return { kind: 'block', name: label + '.' + format, content: bytes } satisfies Source
  } else if ('mediaDraft' in input) {
    const { binding, operations } = input.mediaDraft
    const { content } = await host.artifacts.media.preview(binding, operations)
    if (content.kind !== 'image') throw new Error('当前媒体稿无法作为图片导入。')
    filename = binding.path
    current = content.bytes
  } else if ('officeDraft' in input) {
    const { OfficeFileService } = await import('../office/OfficeFileService.js')
    const office = new OfficeFileService(host)
    filename = office.verifyDraftTarget(input.officeDraft)
    current = await office.readWorking(input.officeDraft)
    office.verifyDraftTarget(input.officeDraft)
  } else if ('documentId' in input) {
    const { epoch, binding, model } = await host.registry.get(input.documentId).drain()
    if (input.epoch !== epoch) throw new Error('原件已关闭或重新打开。')
    if (input.embedded && model.resources.glx) {
      const book = readGlxWorkbook({ snapshot: () => modelToProjectData(model) }, input.embedded)
      return originalFile(book.name, 'block', { current: book.bytes, virtual: true })
    }
    if (model.resources.glx || !('source' in model)) throw new Error('当前文件无法作为原件导入。')
    virtual = binding.kind !== 'file'
    filename = binding.kind === 'file' ? binding.path : binding.suggestedName
    current = /\.html?$/i.test(filename) ? encodePortableHtml(model.source) : Buffer.from(model.source)
    assets = sourceResourceFiles(model.resources)
  } else {
    filename = await authorize(input.path)
    if (input.embedded) {
      const book = readGlxWorkbook(await savedWorkspaceProject(filename), input.embedded)
      return originalFile(book.name, 'block', { current: book.bytes, virtual: true })
    }
  }
  const page = standalone && /\.(?:html?|md|markdown|txt)$/i.test(filename)
  const kind = page ? 'page' : 'block'
  const source = await originalFile(filename, kind, { host, current, virtual, assets, keepTogether })
  if (standalone && source.kind === 'captions') throw new Error('请先选中音视频，再插入字幕文件。')
  return source
}

export async function insertGlxOriginal(host: DocumentHostService, session: DocumentSession, input: GlxImportSource,
  placement: Placement, authorize: (path: string) => Promise<string>) {
  return insert(session, await readOriginal(host, input, authorize, false), placement)
}

export async function importGlxPptx(host: DocumentHostService, filename: string, bytes: Uint8Array) {
  const name = path.basename(filename)
  if (!/\.pptx$/i.test(name)) throw new Error('请选择已转换的 PPTX 演示文稿。')
  const inspection = await inspectOfficeContentOffThread(bytes, 'pptx')
  if (inspection.format !== 'pptx') throw new Error('请选择演示文稿')
  const course = createCourseFromPptx(bytes, name, fitPptxCanvas(inspection.width, inspection.height))
  return host.createGlx(course.model)
}

/** The selected file stays bound to its own editor. Only the new, untitled project is changed. */
export async function importGlxOriginal(host: DocumentHostService, input: GlxImportSource, authorize: (path: string) => Promise<string>,
  keepTogether = false) {
  const source = await readOriginal(host, input, authorize, true, keepTogether)
  const { name, content } = source
  if (/\.pptx$/i.test(name) && content instanceof Uint8Array) return importGlxPptx(host, name, content)
  const title = id.safeParse(path.parse(name).name)
  const initial = await host.createGlx(createGlxModel({ title: title.success ? title.data : '未命名' }))
  try {
    return await insert(host.registry.get(initial.documentId), source, {
      epoch: initial.epoch, baseRevision: initial.revision, pageId: 'start', replaceInitial: true, keepTogether,
    })
  } catch (error) {
    await host.closeIdleDocument(initial.documentId, initial, true, () => false)
    throw error
  }
}
