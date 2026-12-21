// @vitest-environment node

import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { expect, it } from 'vitest'

// GLX encryption and Office ZIP timestamps vary across independent saves.
// Compare the reopened canvas state, rendered reader and editable document.
const program = `
  import { createGlxModel, createGlxBytes, readGlxModel } from './src/core/drivers/GlxV2Driver.ts'
  import { modelToProjectData } from './src/core/v2/glxDocumentModel.ts'
  import { compileDelivery } from './src/core/delivery/index.ts'
  import { applyOfficeContent, inspectOfficeContent } from './src/main/workbench/office/OfficeContentService.ts'

  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', text: '报名日期 2026-10-01' },
    { type: 'table', rows: [['班级', '人数'], ['乙班', '25']] },
  ] })
  const pageId = 'start', id = 'calendar'
  const project = createGlxModel({ title: '校历', files: {
    'index.html': Buffer.from('<h1>校历</h1>'), 'card.html': Buffer.from('<time>2026-10-01</time>'),
    '通知.docx': bytes, '.guoling/canvas.json': Buffer.from(JSON.stringify({
      blocks: [{ id, pageId, shared: true, path: 'card.html', frame: { x: 10, y: 20, z: 1, w: 310, h: 100 } }],
      cameras: [], states: [
        { id: 'closed', pageId, name: '关闭', initial: false, visibleBlockIds: [] },
        { id: 'open', pageId, name: '展示', initial: true, visibleBlockIds: [id] },
      ],
    })),
  } })
  const saved = modelToProjectData(await readGlxModel(await createGlxBytes(project)))
  const doc = inspectOfficeContent(saved.files['通知.docx'], 'docx')
  const reader = await compileDelivery(saved, {})
  console.log(JSON.stringify({ states: saved.canvas.states, html: reader.html,
    paragraphs: doc.paragraphs.map(p => p.text), tables: doc.tables }))
`

function reopen(timezone: string) {
  const stdout = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', program], {
    cwd: path.resolve(__dirname, '..', '..'), env: { ...process.env, TZ: timezone }, encoding: 'utf8', windowsHide: true,
  })
  return JSON.parse(stdout.trim().split('\n').at(-1)!)
}

it('keeps a cold GLX initial state, editable DOCX and the delivered calendar stable across timezones', () => {
  const utc = reopen('UTC')
  expect(utc.states).toContainEqual(expect.objectContaining({ id: 'open', initial: true, visibleBlockIds: ['calendar'] }))
  expect(utc.html).toContain('2026-10-01')
  expect(utc.paragraphs[0]).toBe('报名日期 2026-10-01')
  expect(utc.tables).toEqual([[['班级', '人数'], ['乙班', '25']]])
  expect(reopen('Asia/Shanghai')).toEqual(utc)
  expect(reopen('America/Los_Angeles')).toEqual(utc)
}, 120_000)
