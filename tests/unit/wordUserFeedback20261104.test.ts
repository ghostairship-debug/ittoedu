// @vitest-environment node
import { beforeAll, expect, it, vi } from 'vitest'
import { UserFacingError } from '../../src/shared/errors'
import { normalizeDesktopError } from '../../src/main/errors'
import type { OfficeContentRequest } from '../../src/shared/workbench/officeFiles'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeContentOffThread } from '../../src/main/workbench/office/officeContentWorker'

vi.mock('../../src/main/diagnosticLog', () => ({ diagnosticLog: { append: vi.fn(async () => undefined) } }))
let bytes: Uint8Array
beforeAll(async () => { bytes = (await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '原件正文保持不变' }] })).bytes })
const cases: Array<{ name: string; edits: Extract<OfficeContentRequest, { format: 'docx'; operation: 'edit' }>['edits']; message: string }> = [
  { name: 'invalid page margins', edits: [{ type: 'pageSetup', section: 0, margins: { left: 200, right: 200 } }], message: '页边距之和必须小于纸张尺寸。' },
  { name: 'unsupported image selection', edits: [{ type: 'imageSize', image: 0, width: 30, height: 20 }], message: '此图片不是可调整的行内图片，原有浮动或复合结构已保留。' },
  { name: 'list level without numbering', edits: [{ type: 'paragraphStyle', index: 0, style: { listLevel: 1 } }], message: '请先为段落应用项目符号或编号。' },
]
for (const sample of cases) it(`keeps actionable ${sample.name} feedback through a real Office worker and the IPC error envelope`, async () => {
  const original = Uint8Array.from(bytes)
  const outcome = await applyOfficeContentOffThread(bytes, { format: 'docx', operation: 'edit', edits: sample.edits }).then(value => ({ value }), error => ({ error }))
  expect(outcome).toHaveProperty('error')
  if (!('error' in outcome)) throw new Error('Expected a refusal without any committed output')
  expect(outcome.error).toBeInstanceOf(UserFacingError)
  const envelope = normalizeDesktopError(outcome.error, { code: 'OFFICE_EDIT_FAILED', title: 'Office 编辑未完成', message: '当前输入仍保留。', suggestion: '请核对原件版本和具体提示。' })
  expect(envelope).toMatchObject({ code: 'OFFICE_EDIT_FAILED', title: '无法完成文档编辑', message: sample.message, suggestion: '请按提示调整当前选择或设置后重试。' })
  expect(bytes).toEqual(original)
})
