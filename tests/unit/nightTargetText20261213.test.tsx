// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { componentSurfaces, type ComponentAuthorSpot } from '../../src/shared/contracts/component-platform'
import type { FlowTextContent } from '../../src/shared/document/content'
import type { ComponentPlatformRuntime } from '../../src/player/components/ComponentPlatformRuntime'
import type { CapturedCourseTarget, CourseV10DocumentBridge } from '../../src/renderer/documents/CourseV10DocumentBridge'
import { registerRuntimeLightEditDocument } from '../../src/renderer/composition/runtime/runtimeLightEditCommands'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { BufferedInput, discardPropertiesDrafts } from '../../src/renderer/ui/properties/PropertyControls'
import { RuntimePageTextList } from '../../src/renderer/workbench/RuntimePageText'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const documentId = 'night-target-text'
const previousView = useEditorStore.getState().courseView
let stop = () => {}
afterEach(() => {
  cleanup()
  stop()
  discardPropertiesDrafts(documentId)
  useEditorStore.setState({ courseView: previousView })
})

function openPageText(content: string | FlowTextContent) {
  const project = createBlankCourseProjectV10(), surface = componentSurfaces(project)[0]
  const data = JSON.parse(JSON.stringify(createTextComponentData(content)))
  project.definitions.text = { ...TEXT_DEFINITION, id: 'text' }
  project.instances.body = { id: 'body', definitionId: 'text', data }
  testContainerInstance(project, 0).childIds = ['body']
  const target: CapturedCourseTarget = { documentId, epoch: 'epoch', project, editingProject: project, resources: { assets: {}, components: {} },
    surfaceId: surface.id, activeStateId: null, instanceId: 'body', instanceIds: ['body'] }
  const spot: ComponentAuthorSpot = { id: 'body-field', instanceId: 'body', kind: 'text', mountGeneration: 1,
    dataPath: ['content'], initialValue: data.content, localBounds: { width: 100, height: 80, transform: [1, 0, 0, 1, 0, 0] } }
  const write = vi.fn(async () => {}), error = vi.fn()
  const bridge = { captureOwnedTarget: () => target, captureTarget: () => structuredClone(target),
    capture: (edits: unknown) => edits, editCaptured: write } as unknown as CourseV10DocumentBridge
  stop = registerRuntimeLightEditDocument(documentId, {
    authorSpots: () => [spot], subscribeAuthorSpots: () => () => {},
  } as unknown as ComponentPlatformRuntime, bridge)
  useEditorStore.setState({ courseView: { ...previousView, activeDocumentId: documentId, surfaceId: surface.id } })
  render(<RuntimePageTextList itemId="body" onError={error} />)
  return { field: screen.getByRole('textbox'), write, error }
}
const edit = (value: FlowTextContent) => [{ type: 'data.set', instanceId: 'body', path: ['content'], value }]

it('preserves whitespace and CRLF through Enter and commits only the final IME value after blur', async () => {
  const { field, write } = openPageText('  甲\r\n乙  ')
  expect(field).toBeInstanceOf(HTMLTextAreaElement)
  expect(field).toHaveValue('  甲\n乙  ')
  fireEvent.focus(field)
  fireEvent.change(field, { target: { value: '  甲\n乙改  ' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(write).not.toHaveBeenCalled()
  fireEvent.change(field, { target: { value: '  甲\n乙改\n  ' } })
  fireEvent.compositionStart(field)
  fireEvent.change(field, { target: { value: '  甲\n乙改\nbing  ' } })
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  fireEvent.blur(field)
  expect(write).not.toHaveBeenCalled()
  await act(async () => { fireEvent.compositionEnd(field, { data: '丙', target: { value: '  甲\n乙改\n丙  ' } }) })
  expect(write).toHaveBeenCalledExactlyOnceWith(edit({ inlines: [{ type: 'text', text: '  甲\r\n乙改\r\n丙  ' }] }))
})

it('keeps single-line Enter and preserves the original links, code and emphasis between two changes', async () => {
  const first = { type: 'text' as const, text: '旧题', style: { bold: true }, link: { href: 'https://example.org' } }
  const middle = { type: 'text' as const, text: '📝注释', code: true }
  const last = { type: 'text' as const, text: '尾声', style: { italic: true } }
  const { field, write } = openPageText({ inlines: [first, middle, last] })
  expect(field).toBeInstanceOf(HTMLTextAreaElement)
  expect(field).toHaveProperty('rows', 1)
  fireEvent.change(field, { target: { value: ' 新题📝注释尾音 ' } })
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
  expect(write).toHaveBeenCalledExactlyOnceWith(edit({ inlines: [{ ...first, text: ' 新题' }, middle, { ...last, text: '尾音 ' }] }))
})

it('preserves a multi-character formula projection when editing both sides of it', async () => {
  const formula = { type: 'math' as const, formulaId: 'f1', latex: 'x^2', accessibleText: 'x 的平方' }
  const { field, write } = openPageText({ inlines: [{ type: 'text', text: '甲' }, formula, { type: 'text', text: '\n乙', code: true }] })
  fireEvent.change(field, { target: { value: '甲📝x 的平方\n丙' } })
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true }) })
  expect(write).toHaveBeenCalledExactlyOnceWith(edit({ inlines: [{ type: 'text', text: '甲📝' }, formula, { type: 'text', text: '\n丙', code: true }] }))
})

const square = { type: 'math' as const, formulaId: 'f1', latex: 'x^2', accessibleText: 'x 的平方' }
it.each([
  { atom: square, prefix: 'x=' },
  { atom: { type: 'component' as const, instanceId: 'answer', accessibleText: '填写答案' }, prefix: '填' },
])('accepts a prefix sharing the first character of a $atom.type label', async ({ atom, prefix }) => {
  const { field, write } = openPageText({ inlines: [atom] })
  fireEvent.change(field, { target: { value: prefix + atom.accessibleText } })
  await act(async () => { fireEvent.blur(field) })
  expect(write).toHaveBeenCalledExactlyOnceWith(edit({ inlines: [{ type: 'text', text: prefix }, atom] }))
})

it('keeps the order of two formulas with the same label when inserting between them', async () => {
  const second = { ...square, formulaId: 'f2' }
  const { field, write } = openPageText({ inlines: [square, second] })
  fireEvent.change(field, { target: { value: 'x 的平方x=x 的平方' } })
  await act(async () => { fireEvent.blur(field) })
  expect(write).toHaveBeenCalledExactlyOnceWith(edit({ inlines: [square, { type: 'text', text: 'x=' }, second] }))
})

it('accepts punctuation after an unchanged field with a repeated plain label', async () => {
  const prefix = { type: 'text' as const, text: 'x 的平方是' }
  const { field, write } = openPageText({ inlines: [prefix, square] })
  fireEvent.change(field, { target: { value: 'x 的平方是x 的平方。' } })
  await act(async () => { fireEvent.blur(field) })
  expect(write).toHaveBeenCalledExactlyOnceWith(edit({ inlines: [prefix, square, { type: 'text', text: '。' }] }))
})

it.each([
  { prefix: '', value: 'x 的平方和x 的平方' },
  { prefix: 'x 的平方是', value: 'x 的平方是x 的立方' },
])('retains the draft instead of moving an ambiguous formula in $value', async ({ prefix, value }) => {
  const { field, write, error } = openPageText({ inlines: [{ type: 'text', text: prefix }, square] })
  fireEvent.change(field, { target: { value } })
  await act(async () => { fireEvent.blur(field) })
  expect(write).not.toHaveBeenCalled()
  expect(error).toHaveBeenCalledWith(expect.stringContaining('公式'))
  expect(field).toHaveValue(value)
})

it('keeps the draft without flattening a formula when its label is edited', async () => {
  const { field, write, error } = openPageText({ inlines: [{ type: 'math', formulaId: 'f1', latex: 'x^2', accessibleText: 'x 的平方' }] })
  fireEvent.change(field, { target: { value: 'x 的立方' } })
  await act(async () => { fireEvent.blur(field) })
  expect(error).toHaveBeenCalledWith(expect.stringContaining('公式'))
  expect(field).toHaveValue('x 的立方')
  expect(write).not.toHaveBeenCalled()
})

it('keeps the default trimming and Enter shortcut for ordinary properties', () => {
  const commit = vi.fn()
  render(<BufferedInput label="名称" value="原名" onCommit={commit} />)
  const field = screen.getByRole('textbox')
  fireEvent.change(field, { target: { value: ' 新名 ' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(commit).toHaveBeenCalledExactlyOnceWith('新名')
})
