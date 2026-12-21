// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

it('uses only an authorized run image and returns Word metadata without serializing its bytes', async () => {
  const word = await projectEmbeddedOffice({ id: 'notice', format: 'docx' })
  const file = '通知.docx', path = 'project:' + file
  const scope = await glxOfficeSession({ [file]: word.bytes })
  const { host, documentId, initial } = scope
  const { runId, call, tool } = await scope.gateway()
  const insert = (source: string) => tool('office.edit', { path, content: { format: 'docx',
    edits: [{ type: 'insertImage', source, after: 0, width: 20, alt: '站点图' }] } })
  expect((await call(file)).inspection).toMatchObject({ format: 'docx' })
  expect(await insert('not-a-run-image')).toMatchObject({ kind: 'error' })
  expect(scope.session.revision).toBe(initial.revision)
  const bytes = await readFile('tests/fixtures/g20M17/local-media.png')
  const source = await host.tools.provideImage(runId, documentId, { filename: 'station.png', mimeType: 'image/png', bytes })
  const inserted = await insert(source)
  expect(inserted).toMatchObject({ kind: 'read', data: { applied: true } })
  expect(JSON.stringify(inserted)).not.toContain('data:image')
  expect(scope.owner.read().undoDepth).toBe(initial.undoDepth + 1)
  const content = inspectOfficeContent(scope.bytes(file), 'docx')
  if (content.format !== 'docx') throw new Error('expected DOCX')
  expect(content.paragraphs.flatMap(p => p.images ?? [])).toMatchObject([{ width: 20, height: 20, alt: '站点图' }])
  expect(JSON.stringify((await scope.read(file)).inspection)).toContain('data:image')
  const result = await call(file)
  expect(JSON.stringify(result)).toContain('站点图')
  expect(JSON.stringify(result)).not.toContain('data:image')
}, 30_000)
