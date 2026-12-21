// @vitest-environment node
import { expect, it } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { insertGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('keeps an inserted webpage on its chosen page and rejects an expired, missing or foreign anchor', async () => {
  const f = await htmlGlxFixture('<button>互动</button>')
  const opened = await f.workflow({ slides: ['<main>开场</main>', '<main>第二页</main>'] })
  const session = f.host.registry.get(opened.documentId)
  const place = (pageId: string, epoch = opened.epoch) => insertGlxOriginal(f.host, session, { path: f.sourcePath },
    { pageId, epoch, baseRevision: opened.revision }, async path => path)
  for (const target of ['unknown', '../index.html', 'other:start']) {
    await expect(place(target)).rejects.toThrow('页面')
  }
  await expect(place('page-2', 'prior')).rejects.toThrow('已改变')
  expect(session.read().revision).toBe(opened.revision)
  await place('page-2')
  const project = modelToProjectData(session.read().model)
  expect(project.canvas.blocks.map(block => block.pageId)).toEqual(['page-2'])
  expect(project.files[project.canvas.blocks[0].path]).toBe('<button>互动</button>')
  await expect(place('start')).rejects.toThrow('已改变')
})
