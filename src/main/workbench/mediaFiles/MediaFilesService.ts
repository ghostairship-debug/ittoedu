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
function isPdf(bytes: Uint8Array): boolean { return Buffer.from(bytes.subarray(0, 1024)).includes(Buffer.from('%PDF-')) }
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
  constructor(private readonly owner: MediaFileOwner) {}
  private key(binding: FileArtifactBinding) {
    const resolved = path.resolve(binding.path)
    return JSON.stringify([process.platform === 'win32' ? resolved.toLowerCase() : resolved, binding.fileVersion, binding.bindingVersion])
  }
  release(binding: FileArtifactBinding): void {
    const key = this.key(binding)
    this.images.get(key)?.dispose()
    this.images.delete(key)
  }
  async open(binding: FileArtifactBinding, signal?: AbortSignal): Promise<MediaFileSnapshot> {
    return this.preview(binding, [], signal)
  }
  async preview(binding: FileArtifactBinding, operations: readonly MediaFileOperation[], signal?: AbortSignal): Promise<MediaFileSnapshot> {
    signal?.throwIfAborted()
    const bytes = await this.owner.read(binding, signal)
    const content = await prepareMediaFileContent(bytes, operations, signal, () => {
      const key = this.key(binding)
      let editor = this.images.get(key)
      if (!editor) { editor = new ImageFileEditSession(bytes); this.images.set(key, editor) }
      return editor
    })
    signal?.throwIfAborted()
    return { binding, content }
  }
  async save(binding: FileArtifactBinding, operations: readonly MediaFileOperation[], signal?: AbortSignal): Promise<MediaFileSnapshot> {
    const prepared = await this.preview(binding, operations, signal)
    if (!operations.length) return prepared
    signal?.throwIfAborted()
    const saved = await this.owner.replace(prepared.binding, prepared.content.bytes, signal)
    this.release(binding)
    // Reopen the actual published file. Preview bytes alone never count as a save.
    return this.open(saved, signal)
  }
}
