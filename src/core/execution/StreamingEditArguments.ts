import { textReplaceInputSchema } from '../tools/TextReplaceInput'
import { targetWrite } from '../tools/ordinaryInput'

export interface StreamingEditArgumentsSnapshot {
  readonly target?: string
  readonly content?: string
  /** Complete JSON and schema; only finish() authorizes returning final tool arguments. */
  readonly complete: boolean
}
export interface StreamingEditArgumentsIdentity {
  readonly toolCallId: string
  readonly toolName: 'text.replace' | 'file.write'
  /** Frozen by the host for content-only calls; never accepted from model metadata. */
  readonly defaultTarget?: string
}
export interface TextReplaceArguments { target?: string; content: string; format?: 'text' | 'html'; finish?: boolean }
type EditArguments = TextReplaceArguments | ReturnType<typeof targetWrite.parse>

export class StreamingEditArgumentsError extends Error {
  constructor(readonly toolCallId: string, readonly code: string, message: string) {
    super(message)
    this.name = 'StreamingEditArgumentsError'
  }
}

class ArgumentSyntaxError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}
const invalid = (code: string, message: string): never => { throw new ArgumentSyntaxError(code, message) }

function validateInput(input: unknown, fileWrite = false): EditArguments {
  const parsed = (fileWrite ? targetWrite : textReplaceInputSchema).safeParse(input)
  if (!parsed.success) return invalid('invalid-schema', fileWrite ? targetWriteUsage : '编辑参数不符合正式 text.replace 合同')
  return parsed.data
}

const targetWriteUsage = '替换当前稿需要 target、mode="replace" 和 content，可带 expectedVersion、kind="text"。请勿同时指定文件路径或其他写入方式。'

/** Emits only decoded, complete Unicode scalar values, including across transport chunks. */
class JsonString {
  value = ''
  private escaped = false
  private hex: string | null = null
  private high: number | null = null

  private unit(code: number): void {
    if (this.high !== null) {
      if (code < 0xdc00 || code > 0xdfff) return invalid('invalid-unicode', 'JSON 字符串含未配对的 Unicode 代理项')
      this.value += String.fromCharCode(this.high, code)
      this.high = null
    } else if (code >= 0xd800 && code <= 0xdbff) this.high = code
    else if (code >= 0xdc00 && code <= 0xdfff) invalid('invalid-unicode', 'JSON 字符串含孤立的 Unicode 低代理项')
    else this.value += String.fromCharCode(code)
  }

  /** Returns true only when the unescaped closing quote has arrived. */
  accept(character: string): boolean {
    if (this.hex !== null) {
      if (!/^[\da-f]$/i.test(character)) return invalid('invalid-escape', 'JSON Unicode 转义必须包含四位十六进制数字')
      this.hex += character
      if (this.hex.length === 4) { this.unit(Number.parseInt(this.hex, 16)); this.hex = null }
      return false
    }
    if (this.escaped) {
      this.escaped = false
      if (character === 'u') { this.hex = ''; return false }
      const escapes: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
      const decoded = escapes[character]
      if (decoded === undefined) return invalid('invalid-escape', '不支持的 JSON 字符串转义')
      this.unit(decoded.charCodeAt(0))
      return false
    }
    if (character === '"') {
      if (this.high !== null) return invalid('invalid-unicode', 'JSON 字符串在 Unicode 代理对完成前结束')
      return true
    }
    if (character === '\\') { this.escaped = true; return false }
    const code = character.charCodeAt(0)
    if (code < 0x20) return invalid('invalid-string', 'JSON 字符串中的控制字符必须转义')
    this.unit(code)
    return false
  }

  unfinished(): never {
    if (this.high !== null || this.hex !== null) return invalid('incomplete-unicode', '编辑参数以不完整的 Unicode 字符结束')
    if (this.escaped) return invalid('incomplete-escape', '编辑参数以不完整的转义结束')
    return invalid('incomplete-json', '编辑参数字符串尚未结束')
  }
}

/** The optional completion flag can straddle transport chunks just like the text. */
class ArgumentParser {
  constructor(private readonly fileWrite: boolean) {}
  target: string | undefined
  private mode?: string
  private kind?: string
  private expectedVersion?: string
  private otherWrite = false
  private contentValue: string | undefined
  private formatValue: string | undefined
  private phase: 'root' | 'first-key' | 'key' | 'colon' | 'value' | 'separator' | 'done' = 'root'
  private field: 'target' | 'content' | 'format' | 'finish' | 'mode' | 'kind' | 'expectedVersion' | undefined
  private flag = ''
  private string: JsonString | undefined
  private purpose: 'key' | 'target' | 'content' | 'format' | 'mode' | 'kind' | 'expectedVersion' | undefined
  private seen = new Set<string>()

  get complete(): boolean { return this.phase === 'done' }
  get previewable(): boolean { return !this.fileWrite || !this.otherWrite && this.mode === 'replace' && !!this.target }
  get content(): string | undefined { return this.purpose === 'content' && this.string ? this.string.value : this.contentValue }

  feed(fragment: string): void {
    if (this.otherWrite) return
    // Iterate UTF-16 code units; a literal emoji can itself be split across delta strings.
    for (let index = 0; index < fragment.length; index += 1) {
      const character = fragment[index]!
      if (this.string) {
        if (!this.string.accept(character)) continue
        const value = this.string.value, purpose = this.purpose
        this.string = undefined; this.purpose = undefined
        if (purpose === 'key') {
          if (this.seen.has(value)) return invalid('duplicate-key', `编辑参数重复定义 ${value}`)
          if (value !== 'target' && value !== 'content' && value !== 'finish') {
            if (this.fileWrite) {
              // A file path, project entry or new draft belongs to its own writer.
              // Leave the entire call to ordinary input validation.
              if (value !== 'mode' && value !== 'kind' && value !== 'expectedVersion') { this.otherWrite = true; return }
            } else if (value !== 'format') return invalid('unexpected-field', '不支持的文字编辑参数')
          }
          this.seen.add(value); this.field = value; this.phase = 'colon'
        } else {
          if (purpose === 'target') {
            if (!this.fileWrite) validateInput({ target: value, content: '' })
            this.target = value
          } else if (purpose === 'mode') {
            if (value !== 'replace') { this.otherWrite = true; return }
            this.mode = value
          } else if (purpose === 'kind') {
            if (value !== 'text') { this.otherWrite = true; return }
            this.kind = value
          } else if (purpose === 'expectedVersion') {
            this.expectedVersion = value
          } else if (purpose === 'format') this.formatValue = value
          else this.contentValue = value
          this.phase = 'separator'
        }
        continue
      }
      const whitespace = character === ' ' || character === '\t' || character === '\r' || character === '\n'
      if (whitespace && !(this.phase === 'value' && this.field === 'finish' && this.flag)) continue
      if (this.phase === 'root') {
        if (character !== '{') return invalid('invalid-root', '编辑参数必须是 JSON 对象')
        this.phase = 'first-key'
      } else if (this.phase === 'first-key' || this.phase === 'key') {
        if (character !== '"') return invalid('invalid-key', '编辑参数必须包含 target 与 content 字符串字段')
        this.string = new JsonString(); this.purpose = 'key'
      } else if (this.phase === 'colon') {
        if (character !== ':') return invalid('invalid-json', '编辑参数字段缺少冒号')
        this.phase = 'value'
      } else if (this.phase === 'value') {
        if (this.field === 'finish') {
          this.flag += character
          if (this.flag === 'true' || this.flag === 'false') this.phase = 'separator'
          else if (!'true'.startsWith(this.flag) && !'false'.startsWith(this.flag)) return invalid('invalid-type', 'finish 需要布尔值')
          continue
        }
        if (character !== '"') return invalid('invalid-type', 'target 与 content 必须是字符串')
        this.string = new JsonString(); this.purpose = this.field
      } else if (this.phase === 'separator') {
        if (character === ',') this.phase = 'key'
        else if (character === '}') {
          if (this.fileWrite) {
            if (!this.target) { this.otherWrite = true; return }
            validateInput({ target: this.target, content: this.contentValue, mode: this.mode, kind: this.kind, expectedVersion: this.expectedVersion }, true)
          } else validateInput({ target: this.target, content: this.contentValue, format: this.formatValue })
          this.phase = 'done'
        } else return invalid('invalid-json', '编辑参数字段后需要逗号或对象结束符')
      } else return invalid('trailing-json', '编辑参数对象后存在多余内容')
    }
  }

  finish(): void {
    // Only target replacements reach finish. A different route stopped the
    // preview parser intentionally, regardless of how many bytes followed.
    if (this.otherWrite) return invalid('invalid-schema', targetWriteUsage)
    if (this.string) return this.string.unfinished()
    if (!this.complete) return invalid('incomplete-json', '编辑参数 JSON 尚未完整结束')
  }
}

type Fragment = { kind: 'delta' | 'snapshot'; text: string }

/** One instance belongs to one host-identified tool call, never to chat/reasoning text. */
export class StreamingEditArguments {
  readonly identity: StreamingEditArgumentsIdentity
  private parser: ArgumentParser
  private buffer = ''
  private nextSequence: number
  private snapshotSequence = -1
  private events = new Map<number, Fragment>()
  private target: string | undefined
  private failure: StreamingEditArgumentsError | undefined
  private final: EditArguments | undefined

  constructor(identity: StreamingEditArgumentsIdentity, firstSequence = 0,
    /** Host-owned semantic comparison; model strings never establish target equivalence. */
    private readonly sameTarget?: (original: string, candidate: string) => boolean) {
    this.identity = Object.freeze({ ...identity })
    if (typeof identity.toolCallId !== 'string' || !identity.toolCallId || !['text.replace', 'file.write'].includes(identity.toolName)) throw new StreamingEditArgumentsError(identity.toolCallId, 'invalid-tool', '正文参数解析器需要稳定的编辑调用身份')
    this.parser = new ArgumentParser(identity.toolName === 'file.write')
    if (!Number.isSafeInteger(firstSequence) || firstSequence < 0) throw new StreamingEditArgumentsError(identity.toolCallId, 'invalid-sequence', '工具分片起始序号必须为非负整数')
    if (identity.toolName === 'text.replace' && identity.defaultTarget !== undefined) {
      validateInput({ target: identity.defaultTarget, content: '' })
      this.target = identity.defaultTarget
    }
    this.nextSequence = firstSequence
  }

  private reject(code: string, message: string): never {
    this.failure = new StreamingEditArgumentsError(this.identity.toolCallId, code, message)
    throw this.failure
  }
  private protect<T>(action: () => T): T {
    try { return action() } catch (error) {
      if (error instanceof StreamingEditArgumentsError) throw error
      return this.reject(error instanceof ArgumentSyntaxError ? error.code : 'invalid-json', error instanceof Error ? error.message : '编辑参数解析失败')
    }
  }
  private read(): StreamingEditArgumentsSnapshot {
    if (!this.parser.previewable) return { complete: false }
    // Even snapshot recovery must first reconfirm its target before exposing the new buffer.
    const target = this.parser.target ?? this.identity.defaultTarget
    if (this.parser.complete && target === undefined) this.reject('invalid-schema', '编辑调用没有明确目标或宿主默认目标')
    return target === undefined ? { complete: false } : {
      target,
      ...(this.parser.content === undefined ? {} : { content: this.parser.content }),
      complete: this.parser.complete,
    }
  }
  private fixedTarget(parser: ArgumentParser): void {
    if (parser.target === undefined) return
    if (this.target !== undefined && parser.target !== this.target && !this.sameTarget?.(this.target, parser.target))
      this.reject('target-changed', '工具调用的编辑目标已改变')
    this.target = parser.target
  }
  private sequence(seq: number, fragment: Fragment): boolean {
    if (!Number.isSafeInteger(seq) || seq < 0) this.reject('invalid-sequence', '工具分片序号必须为非负整数')
    const previous = this.events.get(seq)
    if (previous) {
      if (previous.kind !== fragment.kind || previous.text !== fragment.text) this.reject('sequence-conflict', '同一工具分片序号收到不同内容')
      return false
    }
    if (seq <= this.snapshotSequence) {
      // An authoritative snapshot supersedes missing old deltas; remember late arrivals for dedup.
      this.events.set(seq, fragment)
      return false
    }
    if (this.final) this.reject('already-finished', '完整工具参数确认后不能继续接收分片')
    if (seq < this.nextSequence) this.reject('out-of-order', '工具分片乱序到达')
    if (fragment.kind === 'delta' && seq !== this.nextSequence) this.reject('sequence-gap', '工具分片存在缺口，需要完整参数前缀快照恢复')
    return true
  }

  push(seq: number, argumentsDelta: string): StreamingEditArgumentsSnapshot {
    if (this.failure) throw this.failure
    return this.protect(() => {
      if (typeof argumentsDelta !== 'string') this.reject('invalid-fragment', '工具参数分片必须是字符串')
      const fragment: Fragment = { kind: 'delta', text: argumentsDelta }
      if (!this.sequence(seq, fragment)) return this.read()
      this.parser.feed(argumentsDelta)
      this.fixedTarget(this.parser)
      this.buffer += argumentsDelta
      this.events.set(seq, fragment); this.nextSequence = seq + 1
      return this.read()
    })
  }

  /** Replaces the raw prefix and parser state; it never appends a final snapshot as a delta. */
  snapshot(seq: number, fullArgumentsPrefix: string): StreamingEditArgumentsSnapshot {
    if (this.failure && this.failure.code !== 'sequence-gap') throw this.failure
    return this.protect(() => {
      if (typeof fullArgumentsPrefix !== 'string') this.reject('invalid-fragment', '工具参数快照必须是字符串')
      const fragment: Fragment = { kind: 'snapshot', text: fullArgumentsPrefix }
      if (!this.sequence(seq, fragment)) {
        if (this.failure) throw this.failure
        return this.read()
      }
      const parser = new ArgumentParser(this.identity.toolName === 'file.write')
      parser.feed(fullArgumentsPrefix)
      this.fixedTarget(parser)
      this.parser = parser; this.buffer = fullArgumentsPrefix; this.snapshotSequence = seq
      this.events.set(seq, fragment); this.nextSequence = seq + 1; this.failure = undefined
      return this.read()
    })
  }

  /** Final arguments must extend the latest raw prefix, including any unfinished escape. */
  finish(completeArguments: string): EditArguments {
    if (this.failure) throw this.failure
    return this.protect(() => {
      if (typeof completeArguments !== 'string') this.reject('invalid-fragment', '完整工具参数必须是 JSON 字符串')
      const fileWrite = this.identity.toolName === 'file.write'
      const parser = new ArgumentParser(fileWrite)
      parser.feed(completeArguments)
      parser.finish()
      if (parser.target === undefined && this.identity.defaultTarget === undefined) this.reject('invalid-schema', '编辑调用没有明确目标或宿主默认目标')
      const args = JSON.parse(completeArguments)
      if (fileWrite) delete args.finish // Page delivery never finalizes a target replacement.
      const input = validateInput(args, fileWrite)
      if (!completeArguments.startsWith(this.buffer) || input.target !== parser.target || input.content !== parser.content) this.reject('final-mismatch', '完整工具参数与已接收的编辑分片不一致')
      this.fixedTarget(parser)
      this.final = input; this.parser = parser; this.buffer = completeArguments
      return { ...input }
    })
  }
}
