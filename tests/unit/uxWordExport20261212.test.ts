// @vitest-environment node
import { expect, it } from 'vitest'
import { importFlowDocument } from '../../src/main/workbench/office/flowDocumentImport'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { buildComponentDocx } from '../../src/renderer/export/componentPlatform/document'
import { buildFlowDocxFromPlan } from '../../src/renderer/export/course/flowDocx'
import { plainDocumentText } from '../../src/shared/document/content'
import { createTestProjectFromLegacy } from '../helpers/glxWorkFixture'

const code = 'if (a < b) {\r\n\tlog("甲 & 乙")\r\n\r\n}\n// 下一行\r// 末行'

async function checkReopenedCode(bytes: Uint8Array) {
  const reopened = await importFlowDocument('code.docx', bytes)
  expect(reopened.blocks.map(block => block.type === 'paragraph' && plainDocumentText(block.content)))
    .toEqual(['if (a < b) {\n\tlog("甲 & 乙")\n\n}\n// 下一行\n// 末行'])
  const pkg = new OfficePackage(bytes), xml = pkg.xml(pkg.main())
  expect(descendants(xml, NS.word, 'br')).toHaveLength(5)
  expect(descendants(xml, NS.word, 'tab')).toHaveLength(1)
}

it('reopens a Word export of Windows code with one native line break per source newline and intact indentation', async () => {
  const key = 'guoling.document-block'
  const project = createTestProjectFromLegacy({
    schemaVersion: 10, id: 'code-example', revision: 0, title: '代码示例',
    definitions: { [key]: { id: key, role: 'content', implementation: { kind: 'builtin', key } } },
    instances: { example: { id: 'example', definitionId: key, data: { type: 'code', code } } },
    surfaces: [{ id: 'flow', kind: 'flow', title: '代码', childIds: ['example'] }],
    global: { underlay: [], overlay: [] }, assets: {},
  })
  const { bytes } = await buildComponentDocx(project, { surfaceId: 'flow' })
  await checkReopenedCode(bytes)
  expect(project.instances.example!.data).toMatchObject({ code })
})

it('keeps the same line breaks and tabs in a Flow print plan exported to Word', async () => {
  const { bytes } = buildFlowDocxFromPlan({
    surfaceId: 'flow', title: '代码', backgroundColor: '#ffffff', pageSize: 'A4', orientation: 'portrait',
    nodes: [{ type: 'code', blockId: 'example', code }],
    includesRuntimeToc: false, includesFloatingLayers: false, omittedFloatingLayerCount: 0,
  })
  await checkReopenedCode(bytes)
})
