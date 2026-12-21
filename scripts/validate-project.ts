import path from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { ZodError } from 'zod'
import { decodeGlxModel } from '../src/core/drivers/GlxV2Driver'
import { GlxError, openGlx, openGlxBytes, type GlxContainer } from '../src/core/glx/container'
import { modelToProjectData } from '../src/core/v2/glxDocumentModel'

export const COURSE_PROJECT_VALIDATION_REPORT_VERSION = 3 as const
export type CourseProjectValidationStatus = 'valid' | 'invalid' | 'unreadable'
export interface CourseProjectValidationReport {
  reportVersion: typeof COURSE_PROJECT_VALIDATION_REPORT_VERSION
  status: CourseProjectValidationStatus
  input: { filename: string }
  schema: { valid: boolean; schemaVersion: number | null; issues: Array<{ path: Array<string | number>; code: string; message: string }> }
  project: null | { id: string; title: string; revision: number; entry: string; pageCount: number; blockCount: number
    fileCount: number; mediaCount: number; bindingCount: number }
  protocols: { project: 2 }
  summary: { error: number; warning: number; info: number; total: number; canOpen: boolean }
  fatal: null | { code: string; title: string; message: string }
}
interface ValidationCliIo {
  stdout(value: string): void
  stderr(value: string): void
  read?(filename: string): Promise<Uint8Array>
  passwordLine?(): Promise<string>
}
const defaultIo: ValidationCliIo = {
  stdout: value => process.stdout.write(value), stderr: value => process.stderr.write(value),
  async passwordLine() {
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })
    try { for await (const line of input) return line }
    finally { input.close() }
    return ''
  },
}
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Use the same container, source and reference checks as the workspace.
 * Opening a reader alone creates neither an editing session nor a recovery directory. */
async function validate(filename: string, open: () => Promise<GlxContainer>): Promise<CourseProjectValidationReport> {
  const report: CourseProjectValidationReport = {
    reportVersion: COURSE_PROJECT_VALIDATION_REPORT_VERSION, status: 'unreadable', input: { filename },
    schema: { valid: false, schemaVersion: null, issues: [] }, project: null,
    protocols: { project: 2 }, summary: { error: 1, warning: 0, info: 0, total: 1, canOpen: false }, fatal: null,
  }
  let container: GlxContainer
  try {
    container = await open()
  } catch (error) {
    report.fatal = { code: error instanceof GlxError ? error.code : 'unreadable-project', title: '无法读取工程', message: messageOf(error) }
    return report
  }
  try {
    const model = await decodeGlxModel(container)
    report.schema.schemaVersion = 2
    const { manifest, deck, canvas, bindings, files } = modelToProjectData(model)
    report.project = {
      id: manifest.projectId, title: manifest.title, revision: container.meta?.revision ?? 0,
      entry: manifest.entry, pageCount: deck.pages.length, blockCount: canvas.blocks.length,
      fileCount: Object.keys(files).length, mediaCount: Object.keys(model.resources.glx.media).length, bindingCount: bindings.links.length,
    }
    report.schema.valid = true
    report.status = 'valid'
    report.summary = { error: 0, warning: 0, info: 0, total: 0, canOpen: true }
  } catch (error) {
    report.status = 'invalid'
    if (error instanceof ZodError) {
      report.schema.issues = error.issues.map(issue => ({
        path: issue.path.map(segment => typeof segment === 'number' ? segment : String(segment)), code: issue.code, message: issue.message,
      }))
      report.summary.error = report.summary.total = report.schema.issues.length
    } else {
      report.fatal = { code: error instanceof GlxError ? error.code : 'invalid-project-content', title: '工程内容无效', message: messageOf(error) }
    }
  } finally { await container.close() }
  return report
}

export function validateCourseProjectArchiveBytes(bytes: Uint8Array, filename: string, passphrase?: string) {
  return validate(filename, () => openGlxBytes(bytes, passphrase))
}
export function courseProjectValidationExitCode(report: CourseProjectValidationReport): number {
  return report.status === 'valid' ? 0 : report.status === 'invalid' ? 1 : 2
}
export function serializeCourseProjectValidationReport(report: CourseProjectValidationReport): string {
  return JSON.stringify(report, null, 2) + '\n'
}
export async function runValidateProjectCli(argv: readonly string[], io: ValidationCliIo = defaultIo): Promise<number> {
  const password = argv.includes('--password-stdin')
  const files = argv.filter(arg => arg !== '--password-stdin')
  if (argv.length !== (password ? 2 : 1) || files.length !== 1 || !files[0] || files[0].startsWith('-')) {
    io.stderr('用法：npm run --silent validate:project -- [--password-stdin] <project.glx>\n')
    return 2
  }
  const filename = path.resolve(files[0])
  const report = await validate(filename, async () => {
    const passphrase = password ? await io.passwordLine?.() : undefined
    return io.read ? openGlxBytes(await io.read(filename), passphrase) : openGlx(filename, passphrase)
  })
  io.stdout(serializeCourseProjectValidationReport(report))
  return courseProjectValidationExitCode(report)
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void runValidateProjectCli(process.argv.slice(2)).then(code => { process.exitCode = code }, error => {
    process.stderr.write(messageOf(error) + '\n'); process.exitCode = 2
  })
}
