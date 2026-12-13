// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { PDFDocument } from 'pdf-lib'
import { afterEach, expect, it, vi } from 'vitest'
import { runPythonProcess } from '../../src/main/workbench/compute/nativePythonProcess'
import { NS } from '../../src/main/workbench/office/officePackage'
import { tryNativeWordPreview } from '../../src/main/workbench/office/nativeWordPreview'
import { renderOfficePdf } from '../../src/main/workbench/office/officeProofPdf'
import { WordLayoutRuntime } from '../../src/main/workbench/office/WordLayoutRuntime'

vi.mock(import('../../src/main/workbench/compute/nativePythonProcess'), async original => ({
  ...await original(), runPythonProcess: vi.fn(),
}))
vi.mock(import('../../src/main/workbench/office/nativeWordPreview'), async original => ({
  ...await original(), tryNativeWordPreview: vi.fn(async () => null),
}))
const run = vi.mocked(runPythonProcess)
const probe = { code: 0, stdout: 'LibreOffice 26.2.4.2', stderr: '' }
const snapshot = (name: string, ns: string) => zipSync({
  '_rels/.rels': strToU8(`<Relationships xmlns="${NS.relationship}"><Relationship Type="${NS.officeRelationship}/officeDocument" Target="main.xml"/></Relationships>`),
  'main.xml': strToU8(`<${name} xmlns="${ns}"/>`),
})
afterEach(() => { run.mockReset(); vi.mocked(tryNativeWordPreview).mockClear() })

it('prefers the desktop Word converter when available and returns its actual engine', async () => {
  const engine = { name: 'Microsoft Word', version: '16.0' }
  vi.mocked(tryNativeWordPreview).mockImplementationOnce(async ({ outputDirectory }) => {
    const pdf = await PDFDocument.create()
    pdf.addPage(); pdf.addPage()
    await fs.writeFile(path.join(outputDirectory, 'document.pdf'), await pdf.save())
    return { engine }
  })
  expect(await renderOfficePdf(snapshot('document', NS.word), 'docx')).toMatchObject({ engine, pageCount: 2 })
  expect(run).not.toHaveBeenCalled()
})

it.runIf(process.platform === 'win32')('reports the failed native stage and prints a fresh compatible PDF without leaking the reason', async () => {
  const native = await vi.importActual<typeof import('../../src/main/workbench/office/nativeWordPreview')>('../../src/main/workbench/office/nativeWordPreview')
  vi.mocked(tryNativeWordPreview).mockImplementationOnce(native.tryNativeWordPreview)
  run.mockImplementation(async (_file, args) => {
    if (args.includes('-StateFile')) {
      await fs.writeFile(args[args.indexOf('-StateFile') + 1]!, JSON.stringify({
        status: 'failed', reason: 'private path', failurePhase: 'export', settled: true,
        owner: { confirmed: true, pid: 999, startedTicks: '123' }, priorPids: [],
      }))
      await fs.writeFile(args[args.indexOf('-OutputFile') + 1]!, 'incomplete')
    } else if (args.includes('--convert-to')) {
      const output = path.join(args[args.indexOf('--outdir') + 1]!, 'document.pdf')
      await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
      const pdf = await PDFDocument.create()
      pdf.addPage()
      await fs.writeFile(output, await pdf.save())
    }
    return probe
  })
  const result = await renderOfficePdf(snapshot('document', NS.word), 'docx')
  expect(result.engine.name).toBe('LibreOffice')
  expect(result.notices[0]).toContain('打印导出')
  expect(result.notices.join('')).not.toContain('private path')
})

it.each([
  ['docx', 'document', NS.word, 'writer', 'Microsoft Word'],
  ['pptx', 'presentation', NS.slide, 'impress', 'PowerPoint'],
  ['xlsx', 'workbook', NS.sheet, 'calc', 'Excel'],
] as const)('prints an isolated %s snapshot with the matching filter and clears its profile', async (format, name, ns, filter, application) => {
  let directory = ''
  const signal = new AbortController().signal
  run.mockImplementation(async (_file, args, options) => {
    if (args.includes('--version')) return probe
    const source = args.at(-1)!
    directory = path.dirname(source)
    expect(path.basename(source)).toBe(`document.${format}`)
    expect(args[args.indexOf('--convert-to') + 1]).toBe(`pdf:${filter}_pdf_Export`)
    expect(options?.signal).toBe(signal)
    const profile = fileURLToPath(args[0]!.slice('-env:UserInstallation='.length))
    expect(path.dirname(profile)).toBe(directory)
    expect(options?.env).toMatchObject({ TMP: profile, TEMP: profile, TMPDIR: profile })
    expect(await fs.readFile(path.join(profile, 'user', 'registrymodifications.xcu'), 'utf8')).toContain('BlockUntrustedRefererLinks')
    const pdf = await PDFDocument.create()
    pdf.addPage([612, 792])
    await fs.writeFile(path.join(args[args.indexOf('--outdir') + 1]!, 'document.pdf'), await pdf.save())
    return { code: 0, stdout: '', stderr: '' }
  })
  const result = await renderOfficePdf(snapshot(name, ns), format, { signal })
  expect(tryNativeWordPreview).toHaveBeenCalledTimes(format === 'docx' ? 1 : 0)
  expect(result).toMatchObject({ engine: { name: 'LibreOffice', version: '26.2.4.2' }, pages: [{ width: 612, height: 792 }] })
  expect(result.notices[0]).toContain(application)
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects a mismatched input before starting a renderer and surfaces cancellation unchanged', async () => {
  const bytes = snapshot('presentation', NS.slide)
  await expect(renderOfficePdf(bytes, 'xlsx')).rejects.toThrow('无法读取 XLSX')
  const reason = new Error('stop proof')
  await expect(renderOfficePdf(bytes, 'pptx', { signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
  expect(run).not.toHaveBeenCalled()
})

it('never downloads a runtime for a proof, even with a desktop extractor available', async () => {
  const download = vi.fn()
  const runtime = new WordLayoutRuntime({ directory: __dirname, extractorPath: process.execPath, download, candidates: [] })
  await expect(runtime.ensure(new AbortController().signal, undefined, true)).rejects.toMatchObject({ code: 'component' })
  expect(download).not.toHaveBeenCalled()
  await expect(renderOfficePdf(snapshot('workbook', NS.sheet), 'xlsx')).rejects.toThrow('本机没有可用的 LibreOffice')
})
