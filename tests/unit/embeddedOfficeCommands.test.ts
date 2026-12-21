// @vitest-environment node
import { expect, it } from 'vitest'
import { prepareProjectEdit } from '../../src/core/v2/projectEdit'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

it.each(['docx', 'pptx'] as const)('shares a %s across blocks but isolates the private copy and rejects a stale save', async format => {
  const file = '原稿.' + format, copyPath = '配套/独立版.' + format
  const original = format === 'docx'
    ? await applyOfficeContent(undefined, { format, operation: 'create', blocks: [{ type: 'paragraph', text: '旧稿' }] })
    : await applyOfficeContent(undefined, { format, operation: 'create', slides: [{ title: '旧稿' }] })
  const scope = await glxOfficeSession({ [file]: original.bytes })
  const current = scope.session.revision
  const { next } = prepareProjectEdit(scope.snapshot(), current, { expectedRevision: current, operationId: 'copies',
    operations: [
      { op: 'block.place', block: { id: 'first', pageId: 'start', path: file, shared: true,
        frame: { x: 0, y: 0, w: 320, h: 180, z: 1 } } },
      { op: 'block.duplicate', blockId: 'first', newBlockId: 'shared' },
      { op: 'block.duplicate', blockId: 'first', newBlockId: 'private', copyPath },
    ] })
  await scope.session.commit(next, current)
  const check = (project: ProjectData, original: string, copy: string) => {
    expect(project.canvas.blocks.map(b => b.path)).toEqual([file, file, copyPath])
    for (const [path, text] of [[file, original], [copyPath, copy]]) {
      const info = inspectOfficeContent(project.files[path] as Uint8Array, format)
      if (info.format === 'docx') expect(info.paragraphs[0].text).toBe(text)
      else if (info.format === 'pptx') expect(info.slides[0].shapes.some(s => s.text === text)).toBe(true)
      else throw new Error('格式错误')
    }
  }
  const revision = scope.session.revision
  const content = async (path: string, text: string) => {
    const inspection = (await scope.read(path)).inspection
    if (inspection?.format === 'docx') return { edits: [{ type: 'replaceText', oldText: '旧稿', text }] }
    if (inspection?.format !== 'pptx') throw new Error('未读到 PPT')
    const slide = inspection.slides[0]
    return { edits: [{ type: 'text', slide: 0, part: slide.part, partVersion: slide.partVersion,
      shapeId: slide.shapes.find(s => s.text === '旧稿')!.shapeId, text }] }
  }
  const stale = await content(file, '迟到的旧稿')
  await scope.write(file, await content(file, '共享新版'))
  await expect(scope.write(file, stale, revision)).rejects.toThrow('工程版本已变化')
  await scope.write(copyPath, await content(copyPath, '独立新版'))
  check(await scope.save(), '共享新版', '独立新版')
  check(await scope.history('undo'), '共享新版', '旧稿')
  check(await scope.history('undo'), '旧稿', '旧稿')
}, 30000)
