import type { originalImageExtensions } from '../shared/document/fileResourceMime'
import { publishSelectedExport, selectedExportStamp } from './workbench/selectedExport'
import { DocumentSaveFailure } from '../shared/workbench/documentSave'
import crypto from 'node:crypto'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { dialog, type BrowserWindow } from 'electron'
import type { BatchFileDigest, BatchFileRejection, OpenBinaryFileResult, SelectedFileBatch, SelectedImageResult, SelectedMediaResult } from '../shared/ipcTypes'
import type { WorkspaceMediaFile } from '../shared/workbench/workspaceFiles'
import {
  DesktopOperationError,
  normalizeDesktopError,
  type DesktopErrorPayload,
} from './errors'

const imageMimeTypes = new Map<string, string>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.svg', 'image/svg+xml'],
])

const audioMimeTypes = new Map<string, string>([
  ['.mp3', 'audio/mpeg'],
  ['.ogg', 'audio/ogg'],
  ['.wav', 'audio/wav'],
  ['.m4a', 'audio/mp4'],
])

const videoMimeTypes = new Map<string, string>([
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
])

function canonicalPath(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved
}

function sanitizeSuggestedName(value: string, extension: string): string {
  const fallback = `未命名 果铃工程${extension}`
  const baseName = path
    .basename(value)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 120)

  if (!baseName) return fallback
  return baseName.toLocaleLowerCase('en-US').endsWith(extension)
    ? baseName
    : `${baseName}${extension}`
}

function ensureExtension(filePath: string, extension: string): string {
  return filePath.toLocaleLowerCase('en-US').endsWith(extension)
    ? filePath
    : `${filePath}${extension}`
}

async function readSelectedFile(
  filePath: string,
  errorTitle: string,
  errorCode: string,
): Promise<Uint8Array> {
  let stats
  try {
    stats = await fs.stat(filePath)
  } catch (error) {
    throw new DesktopOperationError(
      errorCode,
      errorTitle,
      '无法读取所选文件。',
      '请确认文件仍然存在、未被其他程序占用，然后重试。',
      { cause: error },
    )
  }

  if (!stats.isFile()) {
    throw new DesktopOperationError(
      errorCode,
      errorTitle,
      '所选项目不是普通文件。',
      '请选择本机磁盘上的有效文件。',
    )
  }
  try {
    return new Uint8Array(await fs.readFile(filePath))
  } catch (error) {
    throw new DesktopOperationError(
      errorCode,
      errorTitle,
      '读取所选文件时发生错误。',
      '请确认文件可访问且没有损坏，然后重试。',
      { cause: error },
    )
  }
}

function hasZipSignature(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  )
}

function imageMatchesMime(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/png') {
    return (
      bytes.byteLength >= 8 &&
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
        (value, index) => bytes[index] === value,
      )
    )
  }
  if (mimeType === 'image/jpeg') {
    return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (mimeType === 'image/gif') {
    const signature = Buffer.from(bytes.subarray(0, 6)).toString('ascii')
    return signature === 'GIF87a' || signature === 'GIF89a'
  }
  if (mimeType === 'image/webp') {
    return (
      bytes.byteLength >= 12 &&
      Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'RIFF' &&
      Buffer.from(bytes.subarray(8, 12)).toString('ascii') === 'WEBP'
    )
  }
  if (mimeType === 'image/svg+xml') {
    const prefix = Buffer.from(bytes)
      .toString('utf8')
      .replace(/^\uFEFF/, '')
    return /<svg(?:\s|>)/i.test(prefix)
  }
  return false
}

function mediaMatchesMime(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'audio/mpeg') {
    return bytes.byteLength >= 3 && (
      Buffer.from(bytes.subarray(0, 3)).toString('ascii') === 'ID3' ||
      (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
    )
  }
  if (mimeType === 'audio/ogg') {
    return bytes.byteLength >= 4 && Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'OggS'
  }
  if (mimeType === 'audio/wav') {
    return bytes.byteLength >= 12 &&
      Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'RIFF' &&
      Buffer.from(bytes.subarray(8, 12)).toString('ascii') === 'WAVE'
  }
  if (mimeType === 'audio/mp4' || mimeType === 'video/mp4') {
    return bytes.byteLength >= 12 && Buffer.from(bytes.subarray(4, 8)).toString('ascii') === 'ftyp'
  }
  if (mimeType === 'video/webm') {
    return bytes.byteLength >= 4 &&
      bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
  }
  return false
}

function fileDigest(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function rejectedFile(
  filePath: string,
  error: unknown,
  fallback: DesktopErrorPayload,
): BatchFileRejection {
  const normalized = normalizeDesktopError(error, fallback)
  return {
    path: filePath,
    name: path.basename(filePath),
    ...normalized,
  }
}

interface SelectFileBatchOptions<T extends OpenBinaryFileResult> {
  title: string
  filters: Array<{ name: string; extensions: string[] }>
  fallback: DesktopErrorPayload
  read(filePath: string): Promise<T>
}

async function selectFileBatch<T extends OpenBinaryFileResult>(
  window: BrowserWindow,
  options: SelectFileBatchOptions<T>,
): Promise<SelectedFileBatch<T & BatchFileDigest> | null> {
  const result = await dialog.showOpenDialog(window, {
    title: options.title,
    filters: options.filters,
    properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
  })
  if (result.canceled || result.filePaths.length === 0) return null

  const accepted: Array<T & BatchFileDigest> = []
  const rejected: BatchFileRejection[] = []
  let acceptedByteLength = 0
  for (const filePath of result.filePaths) {
    try {
      const file = await options.read(filePath)
      acceptedByteLength += file.bytes.byteLength
      accepted.push({ ...file, sha256: fileDigest(file.bytes) })
    } catch (error) {
      rejected.push(rejectedFile(filePath, error, options.fallback))
    }
  }

  return {
    selectedCount: result.filePaths.length,
    acceptedByteLength,
    accepted,
    rejected,
  }
}

async function atomicWrite(filePath: string, data: Uint8Array | string, selected: string | undefined, signal?: AbortSignal): Promise<void> {
  const directory = path.dirname(filePath)
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`,
  )

  try {
    signal?.throwIfAborted()
    await fs.writeFile(temporaryPath, data, { flag: 'wx' })
    await publishSelectedExport(temporaryPath, filePath, selected, signal)
    if (selected === undefined) await fs.unlink(temporaryPath).catch(() => undefined)
  } catch (error) {
    if (!(error instanceof DocumentSaveFailure && error.publication === 'unknown')) await fs.unlink(temporaryPath).catch(() => undefined)
    throw error
  }
}

async function readImageSelection(filePath: string): Promise<SelectedImageResult> {
  const mimeType = imageMimeTypes.get(path.extname(filePath).toLocaleLowerCase('en-US'))
  if (!mimeType) {
    throw new DesktopOperationError(
      'IMAGE_TYPE_UNSUPPORTED',
      '图片导入失败',
      '所选图片类型不受支持。',
      '请选择 PNG、JPEG、WebP、GIF 或 SVG 图片。',
    )
  }

  const bytes = await readSelectedFile(
    filePath,
    '图片读取失败',
    'IMAGE_READ_FAILED',
  )
  if (!imageMatchesMime(bytes, mimeType)) {
    throw new DesktopOperationError(
      'IMAGE_CONTENT_INVALID',
      '图片导入失败',
      '图片内容与文件扩展名不匹配，或文件已经损坏。',
      '请使用图片软件重新导出后再试。',
    )
  }

  return { path: filePath, name: path.basename(filePath), mimeType, bytes }
}

export async function selectImageFile(
  window: BrowserWindow,
): Promise<SelectedImageResult | null> {
  const result = await dialog.showOpenDialog(window, {
    title: '选择图片',
    filters: [
      { name: '支持的图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] },
    ],
    properties: ['openFile', 'dontAddToRecent'],
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return readImageSelection(result.filePaths[0])
}

export function selectImageFiles(
  window: BrowserWindow,
): Promise<SelectedFileBatch<SelectedImageResult & BatchFileDigest> | null> {
  return selectFileBatch(window, {
    title: '批量选择图片',
    filters: [
      { name: '支持的图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] },
    ],
    fallback: {
      code: 'IMAGE_READ_FAILED',
      title: '图片导入失败',
      message: '无法读取所选图片。',
      suggestion: '请确认图片格式正确并重试。',
    },
    read: readImageSelection,
  })
}

async function readMediaSelection(
  filePath: string,
  kind: 'audio' | 'video',
): Promise<SelectedMediaResult> {
  const audio = kind === 'audio'
  const mimeTypes = audio ? audioMimeTypes : videoMimeTypes
  const label = audio ? '声音' : '视频'
  const mimeType = mimeTypes.get(path.extname(filePath).toLocaleLowerCase('en-US'))
  if (!mimeType) {
    throw new DesktopOperationError(
      `${kind.toUpperCase()}_TYPE_UNSUPPORTED`,
      `${label}导入失败`,
      `所选${label}类型不受支持。`,
      audio ? '请选择 MP3、OGG、WAV 或 M4A。' : '请选择 MP4 或 WebM。',
    )
  }
  const bytes = await readSelectedFile(
    filePath,
    `${label}读取失败`,
    `${kind.toUpperCase()}_READ_FAILED`,
  )
  if (!mediaMatchesMime(bytes, mimeType)) {
    throw new DesktopOperationError(
      `${kind.toUpperCase()}_CONTENT_INVALID`,
      `${label}导入失败`,
      `${label}内容与扩展名不匹配，或文件已经损坏。`,
      `请重新编码为受支持的${label}格式后再试。`,
    )
  }
  return { path: filePath, name: path.basename(filePath), mimeType, bytes }
}

/** Reuses the same format and content checks as the native media picker. */
export async function readWorkspaceMediaSelection(filePath: string): Promise<Pick<WorkspaceMediaFile, 'name' | 'mimeType' | 'bytes' | 'mediaKind'>> {
  const extension = path.extname(filePath).toLocaleLowerCase('en-US')
  if (imageMimeTypes.has(extension)) {
    const selected = await readImageSelection(filePath)
    return { name: selected.name, mimeType: selected.mimeType, bytes: selected.bytes, mediaKind: 'image' }
  }
  if (audioMimeTypes.has(extension)) {
    const selected = await readMediaSelection(filePath, 'audio')
    return { name: selected.name, mimeType: selected.mimeType, bytes: selected.bytes, mediaKind: 'audio' }
  }
  if (videoMimeTypes.has(extension)) {
    const selected = await readMediaSelection(filePath, 'video')
    return { name: selected.name, mimeType: selected.mimeType, bytes: selected.bytes, mediaKind: 'video' }
  }
  throw new DesktopOperationError('MEDIA_TYPE_UNSUPPORTED', '媒体导入失败', '该文件不是受支持的图片、视频或音频。', '请从资源管理器选择受支持的媒体文件。')
}

async function selectMediaFile(
  window: BrowserWindow,
  kind: 'audio' | 'video',
): Promise<SelectedMediaResult | null> {
  const audio = kind === 'audio'
  const extensions = audio ? ['mp3', 'ogg', 'wav', 'm4a'] : ['mp4', 'webm']
  const label = audio ? '声音' : '视频'
  const result = await dialog.showOpenDialog(window, {
    title: `选择${label}`,
    filters: [{ name: `支持的${label}`, extensions }],
    properties: ['openFile', 'dontAddToRecent'],
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return readMediaSelection(result.filePaths[0], kind)
}

export function selectAudioFile(window: BrowserWindow): Promise<SelectedMediaResult | null> {
  return selectMediaFile(window, 'audio')
}

export function selectVideoFile(window: BrowserWindow): Promise<SelectedMediaResult | null> {
  return selectMediaFile(window, 'video')
}

function selectMediaFiles(
  window: BrowserWindow,
  kind: 'audio' | 'video',
): Promise<SelectedFileBatch<SelectedMediaResult & BatchFileDigest> | null> {
  const audio = kind === 'audio'
  const label = audio ? '声音' : '视频'
  return selectFileBatch(window, {
    title: `批量选择${label}`,
    filters: [{
      name: `支持的${label}`,
      extensions: audio ? ['mp3', 'ogg', 'wav', 'm4a'] : ['mp4', 'webm'],
    }],
    fallback: {
      code: `${kind.toUpperCase()}_READ_FAILED`,
      title: `${label}导入失败`,
      message: `无法读取所选${label}。`,
      suggestion: audio
        ? '请确认声音格式正确并重试。'
        : '请确认视频格式正确并重试。',
    },
    read: (filePath) => readMediaSelection(filePath, kind),
  })
}

export function selectAudioFiles(
  window: BrowserWindow,
): Promise<SelectedFileBatch<SelectedMediaResult & BatchFileDigest> | null> {
  return selectMediaFiles(window, 'audio')
}

export function selectVideoFiles(
  window: BrowserWindow,
): Promise<SelectedFileBatch<SelectedMediaResult & BatchFileDigest> | null> {
  return selectMediaFiles(window, 'video')
}

function suggestedExportPath(suggestedName: string, extension: string, projectPath?: string): string {
  const filename = sanitizeSuggestedName(suggestedName, extension)
  return projectPath ? path.join(path.dirname(projectPath), filename) : filename
}

async function matchesHtmlSource(target: string, sources: string[], replacing: boolean) {
  const key = canonicalPath(target)
  if (sources.some(source => canonicalPath(source) === key)) return true
  // References retain their URL spelling, including directory junctions.
  // A new file is published without replacement and needs no extra lookups.
  if (!replacing) return false
  for (let i = 0; i < sources.length; i += 32) {
    const paths = await Promise.all(sources.slice(i, i + 32).map(source => fs.realpath(source).catch(() => undefined)))
    if (paths.some(source => source && canonicalPath(source) === key)) return true
  }
  return false
}

export async function writeHtmlFile(
  window: BrowserWindow,
  suggestedName: string,
  html: string | { bytes: Uint8Array; sourcePaths: string[]; existingBuildRoot?: string; signal?: AbortSignal },
  projectPath?: string,
): Promise<{ path: string } | null> {
  const offline = typeof html !== 'string'
  const signal = offline ? html.signal : undefined
  const result = await dialog.showSaveDialog(window, {
    title: offline ? '导出离线网页' : '导出单 HTML',
    defaultPath: suggestedExportPath(suggestedName, '.html', projectPath),
    filters: [{ name: 'HTML 文件', extensions: offline ? ['html', 'htm'] : ['html'] }],
    properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
  })
  if (result.canceled || !result.filePath || signal?.aborted) return null

  try {
    const targetPath = offline && /\.htm$/i.test(result.filePath) ? result.filePath : ensureExtension(result.filePath, '.html')
    const selected = await selectedExportStamp(targetPath, result.filePath)
    if (offline) {
      const target = await fs.realpath(targetPath).catch(async error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        return path.join(await fs.realpath(path.dirname(targetPath)), path.basename(targetPath))
      })
      if (html.existingBuildRoot && canonicalPath(target).startsWith(canonicalPath(html.existingBuildRoot) + path.sep)
        && await fs.stat(target).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false }))
        throw new DesktopOperationError('HTML_EXPORT_SOURCE', '未能导出离线网页',
          '不能覆盖原构建目录中的文件。', '请另选文件名或保存到其他位置。')
      if (await matchesHtmlSource(target, html.sourcePaths, selected !== undefined))
        throw new DesktopOperationError('HTML_EXPORT_SOURCE', '未能导出离线网页',
          '导出文件不能覆盖原网页、它引用的文件或正在编辑的文档。', '请选择其他文件名。')
    }
    await atomicWrite(targetPath, offline ? html.bytes : html, selected, signal)
    return { path: targetPath }
  } catch (error) {
    if (signal?.aborted && error === signal.reason) return null
    if (error instanceof DesktopOperationError) throw error
    if (error instanceof DocumentSaveFailure && error.publication === 'unknown')
      throw new DesktopOperationError('HTML_EXPORT_UNCONFIRMED', '网页导出结果待确认', '未能确认目标网页是否已写入。',
        '请先检查目标网页和同目录下的临时文件。', { cause: error })
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new DesktopOperationError(
      'HTML_EXPORT_TARGET_EXISTS', '未能导出网页', '目标文件已存在或发生变化，未覆盖。', '请重新选择要覆盖的文件或使用新文件名。')
    throw new DesktopOperationError(
      'HTML_EXPORT_FAILED',
      'HTML 导出失败',
      '文件未能写入所选位置。',
      '请确认文件未被占用，并选择有足够空间的位置后重试。',
      { cause: error },
    )
  }
}

export async function extractWorkbookFile(window: BrowserWindow, name: string, bytes: Uint8Array): Promise<boolean> {
  return extractOfficeFile(window, 'xlsx', name, bytes)
}

export async function extractOfficeFile(window: BrowserWindow, format: 'docx' | 'pptx' | 'xlsx', name: string, bytes: Uint8Array): Promise<boolean> {
  const label = { xlsx: 'Excel 工作簿', docx: 'Word 文档', pptx: 'PowerPoint 演示文稿' }[format]
  if (!hasZipSignature(bytes)) throw new Error(label + '原件数据无效。')
  const extension = '.' + format
  const filename = path.basename(name)
  const stem = filename.toLowerCase().endsWith(extension) ? filename.slice(0, -extension.length) : filename
  const result = await dialog.showSaveDialog(window, {
    title: format === 'xlsx' ? '取出工作簿' : '取出 ' + label, defaultPath: (stem || label) + ' - 副本' + extension,
    filters: [{ name: label, extensions: [format] }], properties: ['showOverwriteConfirmation'],
  })
  if (result.canceled || !result.filePath) return false
  const target = ensureExtension(result.filePath, extension)
  await atomicWrite(target, bytes, await selectedExportStamp(target, result.filePath))
  return true
}

export async function writeWebPackageFile(
  window: BrowserWindow,
  suggestedName: string,
  bytes: Uint8Array,
  projectPath?: string,
): Promise<{ path: string } | null> {
  if (bytes.byteLength === 0) {
    throw new DesktopOperationError(
      'WEB_PACKAGE_SIZE_INVALID',
      '网页包导出失败',
      '导出的网页包为空。',
      '请重新执行导出；如果问题持续出现，请重新启动编辑器。',
    )
  }
  if (!hasZipSignature(bytes)) {
    throw new DesktopOperationError(
      'WEB_PACKAGE_ARCHIVE_INVALID',
      '网页包导出失败',
      '待保存的数据不是有效的 ZIP 网页包。',
      '请重新执行导出；如果问题持续出现，请重新启动编辑器。',
    )
  }

  const result = await dialog.showSaveDialog(window, {
    title: '导出网页包',
    defaultPath: suggestedExportPath(suggestedName, '.zip', projectPath),
    filters: [{ name: '网页包', extensions: ['zip'] }],
    properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
  })
  if (result.canceled || !result.filePath) return null

  const targetPath = ensureExtension(result.filePath, '.zip')
  try {
    await atomicWrite(targetPath, bytes, await selectedExportStamp(targetPath, result.filePath))
    return { path: targetPath }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new DesktopOperationError(
      'WEB_PACKAGE_TARGET_EXISTS', '网页包导出失败', '目标文件已存在或发生变化，未覆盖。', '请重新选择要覆盖的文件或使用新文件名。')
    throw new DesktopOperationError(
      'WEB_PACKAGE_EXPORT_FAILED',
      '网页包导出失败',
      '网页包未能写入所选位置。',
      '请确认文件未被占用，并选择有足够空间的位置后重试。',
      { cause: error },
    )
  }
}

export async function writeBinaryExportFile(
  window: BrowserWindow,
  suggestedName: string,
  extension: 'pptx' | 'pdf' | 'json' | 'docx' | 'webm' | 'vtt' | 'csv' | 'zip' | typeof originalImageExtensions[number],
  bytes: Uint8Array,
  projectPath?: string,
  signal?: AbortSignal,
): Promise<{ path: string } | null> {
  signal?.throwIfAborted()
  if (bytes.byteLength === 0) {
    throw new DesktopOperationError(
      'EXPORT_SIZE_INVALID',
      '文件导出失败',
      '导出文件为空。',
      '请重新执行导出；如果问题持续出现，请重新启动编辑器。',
    )
  }
  const labels = {
    pptx: 'PowerPoint 演示文稿',
    pdf: 'PDF 文档',
    json: suggestedName.toLowerCase().endsWith('.design.json') ? '果铃可编辑设计' : 'JSON 报告',
    docx: 'Word 讲义',
    png: 'PNG 图片',
    jpg: 'JPEG 图片',
    jpeg: 'JPEG 图片',
    gif: 'GIF 图片',
    webp: 'WebP 图片',
    svg: 'SVG 图片',
    webm: 'WebM 视频',
    vtt: 'WebVTT 字幕',
    csv: 'CSV 剪辑表',
    zip: 'ZIP 压缩包',
  } as const
  const result = await dialog.showSaveDialog(window, {
    title: `导出${labels[extension]}`,
    defaultPath: suggestedExportPath(suggestedName, `.${extension}`, projectPath),
    filters: [{ name: labels[extension], extensions: [extension] }],
    properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
  })
  if (result.canceled || !result.filePath) return null
  // Cancellation before publication is safe. Once atomicWrite starts, finish it
  // and report the actual written path rather than claiming it was cancelled.
  signal?.throwIfAborted()
  const targetPath = ensureExtension(result.filePath, `.${extension}`)
  try {
    const selected = await selectedExportStamp(targetPath, result.filePath)
    if (signal?.aborted) return null
    await atomicWrite(targetPath, bytes, selected)
    return { path: targetPath }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new DesktopOperationError(
      'BINARY_EXPORT_TARGET_EXISTS', '文件导出失败', '目标文件已存在或发生变化，未覆盖。', '请重新选择要覆盖的文件或使用新文件名。')
    throw new DesktopOperationError(
      'BINARY_EXPORT_FAILED',
      '文件导出失败',
      `${labels[extension]}未能写入所选位置。`,
      '请确认文件未被占用，并选择有足够空间的位置后重试。',
      { cause: error },
    )
  }
}
