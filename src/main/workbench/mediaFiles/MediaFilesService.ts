import path from 'node:path'
import { mediaFileOperationSchema, type FileArtifactBinding, type MediaFileContent, type MediaFileOperation, type MediaFileSnapshot } from '../../../shared/workbench/mediaFiles'
import { editImageFile, inspectImageFile, ImageFileEditSession } from './imageFileEditing'
import { editPdfFile, inspectPdfFile } from './pdfFileEditing'
import { isGlb, prepareGlbFile } from './glbFileEditing'

/** The existing file owner supplies authorization, binding/version checks, stopped-run checks and atomic publication. */
export interface MediaFileOwner {
  read(binding: FileArtifactBinding, signal?: AbortSignal): Promise<Uint8Array>
  replace(binding: FileArtifactBinding, bytes: Uint8Array, signal?: AbortSignal): Promise<FileArtifactBinding>
}
function isRecognizedImage(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 12))
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true
  if (head.length >= 8 && head.toString('hex', 0, 8) === '89504e470d0a1a0a') return true
  if (head.length >= 6 && ['GIF87a', 'GIF89a'].includes(head.toString('ascii', 0, 6))) return true
  if (head.length >= 12 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP') return true
  if (head.length >= 8 && head.toString('ascii', 4, 8) === 'ftyp') return true
  if (head.length >= 2 && head.toString('ascii', 0, 2) === 'BM') return true
  if (head.length >= 4 && ['49492a00', '4d4d002a'].includes(head.toString('hex', 0, 4))) return true
  return false
}
function isPdf(bytes: Uint8Array): boolean {
  return !isRecognizedImage(bytes) && Buffer.from(bytes.subarray(0, 1024)).includes(Buffer.from('%PDF-'))
}
export async function prepareMediaFileContent(bytes: Uint8Array, operations: readonly MediaFileOperation[], signal?: AbortSignal,
  imageSession?: () => ImageFileEditSession): Promise<MediaFileContent> {
  signal?.throwIfAborted()
  const parsed = operations.map(operation => mediaFileOperationSchema.parse(operation))
  if (isGlb(bytes)) return prepareGlbFile(bytes, parsed)
  if (parsed.some(op => op.type === 'glb.move')) throw new Error('只有 GLB 模型可以移动三维节点。')
  let content: MediaFileContent
  if (isPdf(bytes)) content = parsed.length ? await editPdfFile(bytes, parsed, signal) : await inspectPdfFile(bytes)
  else if (!parsed.length) content = await inspectImageFile(bytes)
  else content = imageSession ? await imageSession().prepare(parsed, signal) : await editImageFile(bytes, parsed, signal)
  signal?.throwIfAborted()
  return content
}

/** Format mechanics have no filesystem writer and do not own another document history. */
export class MediaFilesService {
  private readonly images = new Map<string, ImageFileEditSession>()
  private readonly versions = new Map<string, number>()
  constructor(private readonly owner: MediaFileOwner) {}
  private key(binding: FileArtifactBinding) {
    const resolved = path.resolve(binding.path)
    return JSON.stringify([process.platform === 'win32' ? resolved.toLowerCase() : resolved, binding.fileVersion, binding.bindingVersion])
  }
  /** The workspace has already verified that the moved file is the same version. */
  relocate(before: FileArtifactBinding, binding: FileArtifactBinding) {
    const previous = this.key(before), editor = this.images.get(previous)
    if (!editor) return
    this.images.delete(previous)
    this.images.set(this.key(binding), editor)
  }
  hasImage(binding: FileArtifactBinding) {
    return this.images.has(this.key(binding))
  }
  release(binding: FileArtifactBinding): void {
    const key = this.key(binding)
    this.versions.set(key, (this.versions.get(key) ?? 0) + 1)
    this.images.get(key)?.dispose()
    this.images.delete(key)
  }
  preparedImage(binding: FileArtifactBinding, operations: readonly MediaFileOperation[]) {
    return this.images.get(this.key(binding))?.preparedBytes(operations)
  }
  async open(binding: FileArtifactBinding, signal?: AbortSignal): Promise<MediaFileSnapshot> {
    return this.preview(binding, [], signal)
  }
  async preview(binding: FileArtifactBinding, operations: readonly MediaFileOperation[], signal?: AbortSignal): Promise<MediaFileSnapshot> {
    signal?.throwIfAborted()
    const key = this.key(binding)
    // Undo, redo and subsequent gestures operate on the opened pixels. A
    // fresh open and an in-place save still check the physical source.
    const held = operations.length && this.images.get(key)
    if (held) {
      const content = await held.prepare(operations.map(op => mediaFileOperationSchema.parse(op)), signal)
      signal?.throwIfAborted()
      return { binding, content }
    }
    const version = this.versions.get(key) ?? 0
    const bytes = await this.owner.read(binding, signal)
    let transient: ImageFileEditSession | undefined
    try {
      const content = await prepareMediaFileContent(bytes, operations, signal, () => {
        // Never install a cached editor if this binding was released while reading.
        if (signal?.aborted || (this.versions.get(key) ?? 0) !== version) {
          transient ??= new ImageFileEditSession(bytes)
          return transient
        }
        let editor = this.images.get(key)
        if (!editor) { editor = new ImageFileEditSession(bytes); this.images.set(key, editor) }
        return editor
      })
      signal?.throwIfAborted()
      return { binding, content }
    } finally {
      transient?.dispose()
    }
  }
  async save(binding: FileArtifactBinding, operations: readonly MediaFileOperation[], signal?: AbortSignal): Promise<MediaFileSnapshot> {
    const prepared = await this.preview(binding, operations, signal)
    if (!operations.length) return prepared
    signal?.throwIfAborted()
    const saved = await this.owner.replace(prepared.binding, prepared.content.bytes, signal)
    // Reopen the actual published file. Preview bytes alone never count as a save.
    const snapshot = await this.open(saved, signal)
    this.release(binding)
    return snapshot
  }
}
