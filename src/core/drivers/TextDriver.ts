import type { DocumentCommand, DocumentDriver, DocumentModel } from '../../shared/workbench/document'
import { splitsSurrogate } from '../../shared/document/sourceMerge'
import { cloneDocumentResources, emptyDocumentResources, validateDocumentResources } from './resources'

/** Decode failure is recognizable before the host wraps it for IPC. */
export class TextEncodingError extends Error {
  readonly code = 'TEXT_ENCODING_UNSUPPORTED'
  constructor(message = '不是 UTF-8 编码的文本文件') {
    super(message)
    this.name = 'TextEncodingError'
  }
}

const wellFormed = (String.prototype as { isWellFormed?(): boolean }).isWellFormed
function sourceIsValid(source: string): void {
  if (typeof source === 'string' && source.includes(String.fromCharCode(0))) throw new TextEncodingError('文件含二进制零字节，不能作为 UTF-8 源文编辑')
  if (typeof source !== 'string' || (wellFormed ? !wellFormed.call(source) : /[\uD800-\uDFFF]/u.test(source)))
    throw new TypeError('纯文本必须是有效 Unicode 源文')
}

export const createTextDriver = (): DocumentDriver => new TextDriver()

function text(model: DocumentModel): asserts model is Extract<DocumentModel, { kind: 'text' }> {
  if (model.kind !== 'text') throw new TypeError('纯文本 Driver 不接受其他文档格式')
}

/** Plain text source is authoritative. The saved bytes are the UTF-8 text itself. */
export class TextDriver implements DocumentDriver {
  readonly kind = 'text' as const
  validate(model: DocumentModel): void {
    text(model)
    sourceIsValid(model.source)
    validateDocumentResources(model.resources)
  }
  apply(model: DocumentModel, command: DocumentCommand): DocumentModel {
    return this.applySource(model, command, true)
  }
  applyValidated(model: DocumentModel, command: DocumentCommand): DocumentModel {
    return this.applySource(model, command, false)
  }
  private applySource(model: DocumentModel, command: DocumentCommand, detached: boolean): DocumentModel {
    if (detached) this.validate(model)
    text(model)
    let source: string
    if (command.type === 'markdown.replace') {
      source = command.source
      sourceIsValid(source)
    } else if (command.type === 'markdown.splice') {
      const { from, to, text: insert } = command
      sourceIsValid(insert)
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > model.source.length) {
        throw new RangeError('纯文本修改范围已失效')
      }
      // The current model and inserted text are already valid. Only the
      // actual cut positions can introduce an unpaired surrogate.
      if (splitsSurrogate(model.source, from) || splitsSurrogate(model.source, to))
        throw new TypeError('纯文本必须是有效 Unicode 源文')
      source = model.source.slice(0, from) + insert + model.source.slice(to)
    } else throw new TypeError('纯文本 Driver 不支持该操作')
    const resources = command.resources ?? model.resources
    if (command.resources) validateDocumentResources(resources)
    return { kind: 'text', source, resources: detached ? cloneDocumentResources(resources) : resources }
  }
  withRevision(model: DocumentModel, revision: number): DocumentModel {
    // Session calls this only with a validated command result or history.
    text(model)
    if (!Number.isSafeInteger(revision) || revision < 0) throw new RangeError('文档版本无效')
    return model
  }
  load(bytes: Uint8Array): DocumentModel {
    let source: string
    try {
      // ignoreBOM preserves a literal UTF-8 BOM, as well as CRLF and final newlines.
      source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch (error) {
      if (error instanceof TypeError) throw new TextEncodingError()
      throw error
    }
    sourceIsValid(source)
    return { kind: 'text', source, resources: emptyDocumentResources() }
  }
  serialize(model: DocumentModel): Uint8Array {
    this.validate(model)
    text(model)
    return new TextEncoder().encode(model.source)
  }
}
