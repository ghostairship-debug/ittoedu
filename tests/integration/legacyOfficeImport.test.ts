// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { Document, Packer, Paragraph } from 'docx'
import PptxGenJS from 'pptxgenjs'
import { convertLegacyOffice } from '../../src/main/workbench/office/legacyImport'
import { WordLayoutRuntime } from '../../src/main/workbench/office/WordLayoutRuntime'
import { runPythonProcess } from '../../src/main/workbench/compute/nativePythonProcess'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { inspectWord } from '../helpers/nativeWordFixture'
import { pathToFileURL } from 'node:url'

const roots: string[] = []
async function temporary() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-office-'))
  roots.push(dir)
  return dir
}
afterEach(async () => { for (const dir of roots.splice(0)) await fs.rm(dir, { recursive: true, force: true }) })

it('rejects mislabeled content before invoking an engine and preserves the source on cancellation', async () => {
  const dir = await temporary(), source = path.join(dir, '报告.doc'), controller = new AbortController()
  const runtime = { ensure: vi.fn(async () => ({ executable: 'engine', version: '1' })) }
  await fs.writeFile(source, 'not a doc')
  await expect(convertLegacyOffice(source, 'doc', dir, runtime, controller.signal)).rejects.toThrow('二进制文档')
  expect(runtime.ensure).not.toHaveBeenCalled()
  const bytes = Buffer.alloc(512)
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(bytes)
  await fs.writeFile(source, bytes)
  await expect(convertLegacyOffice(source, 'doc', dir, runtime, controller.signal, { native: false, run: async (_, args) => {
    expect(args).not.toContain(source)
    expect(await fs.readFile(args.at(-1)!)).toEqual(bytes)
    controller.abort(new Error('取消转换'))
    return { code: 0, stdout: '', stderr: '' }
  } })).rejects.toThrow('取消转换')
  expect(await fs.readdir(dir)).toEqual(['报告.doc'])
  expect(await fs.readFile(source)).toEqual(bytes)
})

it.runIf(process.env.GUOLING_TEST_SOFFICE).each(['doc', 'ppt'] as const)(
  'converts a real binary %s into readable OOXML without touching its source', async format => {
    const dir = await temporary(), scratch = path.join(dir, 'scratch')
    const runtime = new WordLayoutRuntime({ candidates: [process.env.GUOLING_TEST_SOFFICE!] })
    const token = 'Guoling roundtrip 42'
    if (format === 'ppt') {
      const presentation = new PptxGenJS()
      presentation.addSlide().addText(token, { x: 1, y: 1, w: 5, h: 1 })
      await presentation.writeFile({ fileName: path.join(dir, 'slides.pptx') })
    } else {
      await fs.writeFile(path.join(dir, 'paper.docx'), await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(token)] }] })))
    }
    const source = path.join(dir, format === 'doc' ? 'paper.doc' : 'slides.ppt')
    const result = await runPythonProcess(process.env.GUOLING_TEST_SOFFICE!, [
      '-env:UserInstallation=' + pathToFileURL(path.join(dir, 'test-profile')).href,
      '--headless', '--convert-to', format, '--outdir', dir, source + 'x',
    ], { cwd: dir })
    expect(result.code, result.stderr).toBe(0)
    const before = await fs.readFile(source)
    const converted = await convertLegacyOffice(source, format, scratch, runtime, new AbortController().signal, { native: false })
    expect(await fs.readFile(source)).toEqual(before)
    expect(await fs.readdir(scratch)).toEqual([])
    expect(strFromU8(unzipSync(converted)[format === 'doc' ? 'word/document.xml' : 'ppt/slides/slide1.xml'])).toContain(token)
    if (format === 'doc') {
      const paragraph = inspectWord(converted).paragraphs.find(p => p.text === token)!
      const edited = await applyOfficeContent(converted, { format: 'docx', operation: 'edit',
        edits: [{ type: 'paragraph', index: paragraph.index, text: '更新内容' }] })
      expect(inspectWord(edited.bytes).paragraphs[paragraph.index].text).toBe('更新内容')
      expect(await fs.readFile(source)).toEqual(before)
    }
  }, 90_000)
