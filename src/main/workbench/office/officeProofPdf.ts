import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OfficeFormat } from '../../../shared/workbench/officeFiles'
import { createWordPreviewConverter, WordLayoutRuntime } from './WordLayoutRuntime'
import { WordPreviewError } from './WordPreviewError'
import { WordPreviewService, type WordPreviewConverter, type WordPreviewPdf } from './WordPreviewService'
import { NativeWordPreviewFailure } from './nativeWordPreview'

const installed = new WordLayoutRuntime({})

function runtimeForProof() {
  // Electron runs CommonJS both with tsx/cjs in source and with compiled JS.
  return process.versions.electron && process.type === 'browser'
    ? (require('../officePreviewDesktopService') as typeof import('../officePreviewDesktopService')).wordLayoutRuntime()
    : installed
}

/** Print a disposable copy. Proofing never installs software or opens the original file. */
export async function renderOfficePdf(bytes: Uint8Array, format: OfficeFormat,
  options: { signal?: AbortSignal } = {}): Promise<WordPreviewPdf> {
  let nativeFailure = ''
  const convert: WordPreviewConverter = async input => {
    const runtime = runtimeForProof()
    try {
      return await createWordPreviewConverter(runtime, { localOnly: true })(input)
    } catch (error) {
      input.signal?.throwIfAborted()
      if (!(error instanceof NativeWordPreviewFailure)) throw error
      nativeFailure = `Microsoft Word 在“${error.step}”时失败。`
      // A failed export may already have left a partial PDF. Only publish the
      // compatible renderer's result, from the same private source snapshot.
      await fs.rm(path.join(input.outputDirectory, 'document.pdf'), { force: true })
      return createWordPreviewConverter(runtime, { localOnly: true, nativeConverter: null })(input)
    }
  }
  const service = new WordPreviewService(path.join(os.tmpdir(), 'guoling-office-proof'), convert, format)
  try {
    const result = await service.render(bytes, options)
    if (nativeFailure) result.notices.unshift(nativeFailure + '已使用 LibreOffice 兼容排版，请用 Word 复核分页。')
    return result
  } catch (error) {
    options.signal?.throwIfAborted()
    if (error instanceof WordPreviewError) {
      if (error.code === 'component') throw new Error(nativeFailure + '本机没有可用的 LibreOffice 排版环境，无法生成 Office 打印预览。')
      if (error.code === 'invalid_document') throw new Error(`无法读取 ${format.toUpperCase()} 文稿，请检查文件格式和内容。`)
    }
    throw new Error(nativeFailure + `${format.toUpperCase()} 打印预览失败，请检查文稿能否在本机打开并打印。`)
  }
}
