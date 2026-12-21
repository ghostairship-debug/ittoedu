import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { workbookSheetHtml, type OfficeRenderer } from '../../../core/office/linkage'
import { officeContentSchemas, officeEditOperation } from '../../../core/tools/OfficeContentTools'
import { applyGuolingLinkage, commitGuolingOffice, type GuolingLinkageAdapters } from '../../../core/v2/guolingLinkage'
import { guolingFields } from '../../../core/v2/guolingLinkageFields'
import type { ProjectData, ProjectSessionPort } from '../../../core/v2/guolingProject'
import { sourceIndex } from '../../../core/v2/projectPaths'
import { resourceContentSha256 } from '../../../shared/resourceContent'
import type { EmbeddedOfficeSnapshot } from '../../../shared/workbench/embeddedOffice'
import type { EmbeddedWorkbookResult } from '../../../shared/workbench/embeddedWorkbook'
import { officeEditContentSchema, officeFormatSchema } from '../../../shared/workbench/officeFiles'
import type { GlxOfficeData } from '../../../shared/workbench/glxOffice'
import { findXlsxMatches } from '../../../shared/workbench/xlsxProductivity'
import { applyOfficeObjectEditOffThread, inspectOfficeObjectSourceOffThread, projectEmbeddedOfficeOffThread,
  projectEmbeddedWorkbookOffThread } from '../office/officeContentWorker'
import { rememberOfficeTargets, resolveOfficeEdit, resolveOfficeObjectEdit, type OfficeImageReader, type OfficeTargets } from '../office/resolveOfficeEdit'
import { trialXlsx } from '../office/xlsxTrial'

type Options = {
  nativeEditor?: boolean
  expectedRevision?: number
  expectedVersion?: string
  writable?: boolean
  signal?: AbortSignal
  readImage?: OfficeImageReader
  renderOffice?: (path: string, bytes: Uint8Array) => Promise<string>
}
type Snapshot = EmbeddedOfficeSnapshot | EmbeddedWorkbookResult['snapshot']
type Tool = 'office.inspect' | 'office.edit' | 'office.deepEdit'
type Proof = Awaited<ReturnType<typeof import('../office/officeProof').officePrintProof>>
interface GlxOfficeResult {
  data: GlxOfficeData
  proofImages?: Proof['proofImages']
}
export type { GlxOfficeData }

export function glxOfficePaths(data: ProjectData) {
  return Object.keys(data.files).filter(path => /\.(?:docx|xlsx|pptx)$/i.test(path) && data.files[path] instanceof Uint8Array)
}

const formatOf = (path: string) => officeFormatSchema.parse(path.split('.').at(-1)?.toLowerCase())
const original = (id: string, bytes: Uint8Array) => ({ id, name: id.split('/').at(-1), bytes })
const nativeOfficeEdit = z.strictObject({
  path: z.string().min(1), expectedVersion: z.string().min(1),
  content: z.union([officeEditContentSchema, z.strictObject({ format: z.literal('pptx'), replacement: z.instanceof(Uint8Array) })]),
})

/** Authorized document session only. No workspace lookup, standalone Office
 * draft, or secondary save. All dependent originals join the same CAS. */
export async function executeGlxOffice(session: ProjectSessionPort, name: Tool, input: unknown,
  options: Options = {}): Promise<GlxOfficeResult> {
  const { signal, writable = true, expectedRevision, expectedVersion } = options
  signal?.throwIfAborted()
  const read = name === 'office.inspect' ? officeContentSchemas[name].parse(input) : undefined
  const nativeEdit = name === 'office.edit' && options.nativeEditor ? nativeOfficeEdit.safeParse(input).data : undefined
  const write = read ? undefined : nativeEdit ?? officeContentSchemas[name === 'office.deepEdit' ? name : officeEditOperation(input)].parse(input)
  const revision = session.revision
  if (expectedRevision !== undefined && expectedRevision !== revision) throw new Error('工程版本已变化，请重新读取。')
  if (write) {
    if (!writable) throw new Error('当前工程为只读，不能编辑 Office 原件。')
    if (expectedRevision === undefined && !expectedVersion && !write.expectedVersion) throw new Error('请先读取工程原件版本再修改。')
    if ('onlySelection' in write && write.onlySelection) throw new Error('未绑定 Office 选区，没有修改原件。')
  }
  const base = session.snapshot()
  const path = sourceIndex(Object.keys(base.files))(read?.path ?? write!.path)
  const bytes = base.files[path], format = formatOf(path)
  if (!(bytes instanceof Uint8Array)) throw new Error('工程内缺少 Office 原件。')
  if (write && write.content.format !== format || read?.object && read.object.format !== format)
    throw new Error('编辑或读取类型与工程原件格式不一致。')
  const fileVersion = resourceContentSha256(bytes)
  if ([expectedVersion, write?.expectedVersion].some(version => version !== undefined && version !== fileVersion))
    throw new Error('Office 原件已改变，请重新读取。')
  const source = original(path, bytes)
  const adapters: GuolingLinkageAdapters = {
    workbook: request => projectEmbeddedWorkbookOffThread(request, signal),
    office: request => projectEmbeddedOfficeOffThread(request, signal),
  }
  const data: GlxOfficeResult['data'] = { path, revision, writable, binding: { path, fileVersion, bindingVersion: 1 } }
  const preview = read?.preview ?? (write && 'preview' in write && write.preview)
  let snapshot: Snapshot | undefined
  if (read) {
    if ((read.find || read.trial) && format !== 'xlsx') throw new Error('查找和试算仅用于 Excel 工作表。')
    if (read.object) data.object = await inspectOfficeObjectSourceOffThread(bytes, read.object, signal)
    if (!read.object || read.trial || preview) {
      if (format === 'xlsx') {
        if (read.links) throw new Error('请从 Word 或 PPT 读取字段关联。')
        const book = (await adapters.workbook(source)).snapshot
        snapshot = book
        if (read.find) data.matches = findXlsxMatches(book.inspection.sheets, read.find)
        if (read.trial) data.trial = await trialXlsx(bytes, read.trial, book.inspection, signal)
      } else {
        const doc = await adapters.office({ ...source, format })
        snapshot = doc
        if (read.links) data.links = await guolingFields(base, path, format, adapters).inspect(doc, read.links)
      }
      if (!read.object && !read.find && !read.links) data.inspection = snapshot.inspection
    }
  } else if (write) {
    const { content } = write
    const targets: OfficeTargets = {}
    if ('packagePart' in content) {
      if (!content.packagePart.partVersion) rememberOfficeTargets(targets,
        await inspectOfficeObjectSourceOffThread(bytes, { format, packagePart: content.packagePart.part }, signal))
    } else if (format === 'pptx' && !('field' in content || 'replacement' in content)) {
      rememberOfficeTargets(targets, (await adapters.office({ ...source, format })).inspection)
    }
    const native = 'target' in content || 'packagePart' in content
      ? await applyOfficeObjectEditOffThread(bytes, resolveOfficeObjectEdit(content, targets), signal) : undefined
    if (native) data.diagnostics = native.diagnostics
    if (content.format === 'xlsx') {
      const change = { path, expectedRevision: revision }
      const result = await applyGuolingLinkage(session, 'edits' in content ? { ...change, content }
        : { ...change, prepared: await adapters.workbook(original(path, native!.bytes)) }, adapters)
      snapshot = result.snapshot
      data.revision = result.revision
      data.notices = result.notices
    } else {
      const project = { ...base, files: { ...base.files }, bindings: structuredClone(base.bindings) }
      const fields = guolingFields(project, path, content.format, adapters)
      if ('replacement' in content) {
        if (expectedRevision === undefined) throw new Error('请先读取演示文稿所在工程的版本。')
        snapshot = await adapters.office({ ...source, format: 'pptx', expectedVersion: fileVersion, replacement: content.replacement })
      } else if ('field' in content) {
        snapshot = await fields.edit(content.field)
        data.links = fields.summary(snapshot)
        data.notices = data.links.notices
      } else if ('edits' in content) {
        const resolved = await resolveOfficeEdit(content, targets.slides, options.readImage)
        snapshot = await adapters.office({ ...source, format: content.format, expectedVersion: fileVersion, content: resolved })
      } else snapshot = await adapters.office({ ...original(path, native!.bytes), format: content.format })
      signal?.throwIfAborted()
      data.revision = await commitGuolingOffice(session, project, revision, path, snapshot, adapters.office)
    }
    data.binding.fileVersion = snapshot.binding.fileVersion
    data.applied = data.revision !== revision
    data.saved = false
    data.status = 'draft'
    data.inspection = snapshot.inspection
  }
  if (snapshot?.diagnostics?.length) data.diagnostics = [...data.diagnostics ?? [], ...snapshot.diagnostics]
  if (snapshot?.inspection.format === 'pptx' && snapshot.inspection.missingSlides?.length) {
    data.notices = [...data.notices ?? [], '原件第 ' + snapshot.inspection.missingSlides.join('、') + ' 页缺失，已保留其余页面。']
  }
  const result: GlxOfficeResult = { data }
  if (preview && snapshot) {
    try {
      const { officePrintProof } = await import('../office/officeProof.js')
      const pdf = await printGlxView(path, snapshot, options)
      const proof = await officePrintProof(snapshot.bytes, format, preview, snapshot.inspection, signal, { pdf })
      data.preview = proof.preview
      if (proof.proofImages?.length) result.proofImages = proof.proofImages
    } catch (error) {
      if (read) signal?.throwIfAborted()
      data.preview = { unavailable: error instanceof Error ? error.message : '无法生成印样。' }
    }
  }
  if (read && session.revision !== revision) throw new Error('读取期间工程已改变，请重新读取。')
  return result
}

/** Standalone Word/LibreOffice conversion writes a temporary OOXML package.
 * Print the actual GLX reader projection in a memory-only Chromium partition
 * instead. Only this PDF is passed to the common page/anchor extractor. */
async function printGlxView(path: string, snapshot: Snapshot, { renderOffice: render = renderOffice, signal }: Options) {
  signal?.throwIfAborted()
  const { inspection, bytes, binding } = snapshot
  const html = await render(path, bytes)
  const { BrowserWindow, session } = await import('electron')
  const { PDFDocument } = await import('pdf-lib')
  signal?.throwIfAborted()
  const partition = session.fromPartition('glx-office-' + randomUUID(), { cache: false })
  const entry = 'https://glx-office.invalid/'
  const paper = inspection.format === 'pptx' ? inspection.width + 'pt ' + inspection.height + 'pt'
    : inspection.format === 'xlsx' ? 'A4 landscape' : 'A4'
  partition.webRequest.onBeforeRequest(({ url }, callback) =>
    callback({ cancel: url !== entry && !/^(?:data|about|blob):/.test(url) }))
  partition.protocol.handle('https', () => new Response(html + '<style>@page{size:' + paper + ';margin:0}</style>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } }))
  let win: Electron.BrowserWindow | undefined
  const close = () => { if (win && !win.isDestroyed()) win.destroy() }
  try {
    win = new BrowserWindow({ show: false, skipTaskbar: true, webPreferences: { session: partition,
      sandbox: true, javascript: false, nodeIntegration: false, contextIsolation: true } })
    signal?.addEventListener('abort', close, { once: true })
    await win.loadURL(entry)
    const pdfBytes = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
    signal?.throwIfAborted()
    const pages = (await PDFDocument.load(pdfBytes)).getPages().map(page => ({
      width: page.getWidth(), height: page.getHeight(), rotation: page.getRotation().angle,
    }))
    return { pdfBytes, sourceSha256: binding.fileVersion, pageCount: pages.length, pages,
      engine: { name: 'Chromium', version: process.versions.chrome ?? '' },
      notices: ['印样采用工程读者视图，分页可能与桌面 Office 不同。'] }
  } finally {
    signal?.removeEventListener('abort', close)
    close()
    partition.protocol.unhandle('https')
    partition.webRequest.onBeforeRequest(null)
  }
}

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** Each slide keeps its renderer-owned SVG and click sequence in a separate
 * document. This wrapper also gives access to every visible worksheet. */
function pages(views: { label: string; html: string }[]) {
  if (!views.length) throw new Error('原件中没有可显示的页面。')
  if (views.length === 1) return views[0].html
  // Fragment links inside srcdoc resolve against the outer reader URL.
  // Native radio groups keep navigation inside this document, even offline.
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>' +
    'body{margin:0;font:14px system-ui;color:#203f39;background:white}nav{display:flex;overflow:auto;white-space:nowrap;height:36px;align-items:center;gap:1em;padding:0 1em}' +
    'label{cursor:pointer}input{accent-color:#126753}iframe{display:none;position:fixed;inset:36px 0 0;width:100%;height:calc(100vh - 36px);border:0}' +
    'input:checked+label{font-weight:bold}input:checked+label+iframe{display:block}' +
    '@media print{nav{display:block;height:auto;padding:0;overflow:visible}input,label{display:none}' +
    'iframe{display:block;position:static;height:100vh;break-after:page}}</style><nav>' +
    views.map(({ label, html }, i) => '<input name="view" type="radio" id="tab-' + i + '"' + (!i ? ' checked' : '') +
      '><label for="tab-' + i + '">' + escape(label) + '</label><iframe id="view-' + i + '" title="' + escape(label) +
      '" srcdoc="' + escape(html) + '"></iframe>').join('') + '</nav>' +
    (views.some(view => view.html.includes('data-slide=')) ? `<script>
      addEventListener('message',e=>{
        const active=document.querySelector('input:checked+label+iframe');
        if(!active||active.contentWindow!==e.source||!Number.isInteger(e.data?.glxSlide))return;
        const tab=document.getElementById('tab-'+(e.data.glxSlide-1));
        if(tab){tab.checked=true;tab.scrollIntoView({block:'nearest',inline:'nearest'})}
      })
    </script>` : '') + '</html>'
}

export async function renderOffice(path: string, bytes: Uint8Array, renderer?: OfficeRenderer): Promise<string> {
  const format = formatOf(path), source = original(path, bytes)
  if (format === 'xlsx') {
    const { snapshot } = await projectEmbeddedWorkbookOffThread(source)
    return pages(snapshot.inspection.sheets.filter(sheet => !sheet.state)
      .map(sheet => ({ label: sheet.name, html: workbookSheetHtml(snapshot, sheet) })))
  }
  if (!renderer) throw new Error('未连接 Word 与 PPT 渲染界面，无法生成原件视图。')
  const snapshot = await projectEmbeddedOfficeOffThread({ ...source, format })
  if (snapshot.inspection.format === 'docx') return renderer(snapshot, { assetId: path, format: 'docx' })
  const views = []
  for (const slide of snapshot.inspection.slides) {
    const html = await renderer(snapshot, { assetId: path, format: 'pptx', slidePart: slide.part,
      linkedDeck: snapshot.inspection.slides.length > 1 })
    views.push({ label: '第 ' + ((slide.sourceIndex ?? slide.index) + 1) + ' 页', html })
  }
  return pages(views)
}
