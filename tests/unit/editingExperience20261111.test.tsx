import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { freeSurfaceTargets, freeTargetBounds, freeTargetFrame } from '../../src/renderer/componentPlatform/surfaces/slide/targets'
import { FreeTransformGesture } from '../../src/renderer/componentPlatform/surfaces/slide/freeTransformGesture'
import { frameCorners, IDENTITY_MATRIX } from '../../src/core/components/geometry'
import { CanvasEditableOutlines } from '../../src/renderer/ui/workspaces/CanvasEditableOutlines'
import { resolveGroupSelectionIntent } from '../../src/renderer/documents/containerEditingContext'
import { hideNativeInputGlyphs } from '../../src/renderer/ui/workspaces/nativeInputPresentation'
import { authorSpotEditCapabilities } from '../../src/core/components/authoring/componentAuthorEdits'
import type { ComponentAuthorSpot } from '../../src/shared/contracts/component-platform'
import { createTableData, TABLE_DEFINITION } from '../../src/components/table'
import { useSlideNativeTextEditor } from '../../src/renderer/ui/workspaces/useSlideNativeTextEditor'
import type { SlideContentEdit } from '../../src/renderer/store/slices/slideAuthoringSlice'

afterEach(cleanup)
function fixture() {
  let n = 0
  const p = createBlankCourseProjectV10('Editable', () => ['project', 'slide'][n++])
  p.definitions.group = { id: 'group', role: 'content', implementation: { kind: 'builtin', key: 'guoling.group' } }
  p.definitions.text = { id: 'text', role: 'content', implementation: { kind: 'builtin', key: 'guoling.text' } }
  const frame = (x: number, y: number, width: number, height: number) => ({ width, height, transform: [1, 0, 0, 1, x, y] as [number, number, number, number, number, number] })
  p.instances.slide.childIds = ['outer']
  p.instances.outer = { id: 'outer', definitionId: 'group', data: {}, childIds: ['inner', 'sibling', 'hidden'], frame: frame(40, 30, 800, 600) }
  p.instances.inner = { id: 'inner', definitionId: 'group', data: {}, childIds: ['text'], frame: frame(20, 20, 400, 300) }
  p.instances.text = { id: 'text', definitionId: 'text', data: {}, frame: frame(10, 10, 100, 40) }
  p.instances.sibling = { id: 'sibling', definitionId: 'text', data: {}, frame: frame(260, 20, 100, 40) }
  p.instances.hidden = { id: 'hidden', definitionId: 'text', data: {}, visible: false, frame: frame(900, 800, 100, 100) }
  return p
}

it('uses visible member bounds for the group outline and the same resize anchor without rewriting its author box', () => {
  const project = fixture(), original = structuredClone(project), target = freeSurfaceTargets(project, 'slide').find(value => value.instanceId === 'outer')!
  expect(freeTargetBounds(target)).toEqual({ left: 70, top: 50, right: 400, bottom: 100, width: 330, height: 50 })
  const gesture = new FreeTransformGesture({ targets: [target], mode: 'resize', handle: 'se', pointer: { x: 400, y: 100 }, surfaceToPointer: IDENTITY_MATRIX })
  const edit = gesture.update({ x: 730, y: 150 }).edits[0]
  expect(edit.type).toBe('frame.set')
  if (edit.type !== 'frame.set' || !edit.frame) throw new Error('Expected frame edit')
  expect(edit.frame.width).toBe(800); expect(edit.frame.height).toBe(600)
  const corners = frameCorners(freeTargetFrame({ ...target, frame: edit.frame }))
  expect(corners[0]).toEqual({ x: 70, y: 50 }); expect(corners[2]).toEqual({ x: 730, y: 150 })
  expect(project).toEqual(original)
})

it('preserves a group background or clip as a real boundary and includes overflow of its visible children', () => {
  const p = fixture()
  p.instances.outer.style = { backgroundColor: '#112244' }
  expect(freeTargetBounds(freeSurfaceTargets(p, 'slide')[0]).width).toBe(800)
  delete p.instances.outer.style
  p.instances.sibling.frame!.transform[4] = 900
  expect(freeTargetBounds(freeSurfaceTargets(p, 'slide')[0]).right).toBe(1040)
})

it('preserves a direct canvas hit for both nested members and the nested group itself', () => {
  const p = fixture()
  expect(resolveGroupSelectionIntent(p, 'slide', 'text')).toEqual({ instanceId: 'text', groupId: 'outer' })
  expect(resolveGroupSelectionIntent(p, 'slide', 'sibling')).toEqual({ instanceId: 'sibling', groupId: 'outer' })
  expect(resolveGroupSelectionIntent(p, 'slide', 'inner')).toEqual({ instanceId: 'inner', groupId: 'outer' })
})

it('draws passive hints for nested and locked objects while the selected object has only its formal selection outline', () => {
  const p = fixture(); p.instances.text.locked = true
  const makeHost = (x: number, y: number, width: number, height: number) => {
    const node = document.createElement('div')
    node.style.width = `${width}px`; node.style.height = `${height}px`
    node.getBoundingClientRect = () => new DOMRect(x, y, width, height)
    return node
  }
  const surface = makeHost(0, 0, 1100, 800), targets = freeSurfaceTargets(p, 'slide')
  const hosts = new Map(targets.map(target => {
    const bounds = freeTargetBounds(target), el = makeHost(bounds.left, bounds.top, bounds.width, bounds.height)
    surface.append(el)
    return [target.instanceId, el]
  }))
  const ui = render(<CanvasEditableOutlines project={p} surfaceId="slide" targets={targets} outlineHost={id => hosts.get(id)}
    surfaceElement={{ current: surface }} selection={{ kind: 'objects', instanceIds: ['outer'] }} />)
  expect(hosts.get('outer')?.querySelector('[data-editable-target="object:outer"]')).toBeNull()
  expect(hosts.get('text')?.querySelector('[data-editable-target="object:text"]')).toHaveAttribute('data-restricted', 'true')
  expect(hosts.get('sibling')?.querySelector('[data-editable-target="object:sibling"]')).not.toBeNull()
  expect(hosts.get('hidden')?.querySelector('[data-editable-target="object:hidden"]')).toBeNull()
  ui.unmount()
  expect(surface.querySelector('[data-editable-outline]')).toBeNull()
})

it('retains exact source-editable text even when its runtime binding is unresolved, and rejects a stale source range', () => {
  const p = fixture(); p.instances.text.data = { html: '<p>hello</p>' }
  const spot: ComponentAuthorSpot = { id: 'field', instanceId: 'text', mountGeneration: 1, kind: 'text', bindingStatus: 'unresolved', initialValue: 'hello',
    sourceRegion: { kind: 'data', path: ['html'], start: 3, end: 8, encoding: 'html-text' }, localBounds: { width: 20, height: 12, transform: [1, 0, 0, 1, 0, 0] } }
  expect(authorSpotEditCapabilities(p, spot, { assets: {}, components: {} })).toEqual({ content: true, geometry: false })
  p.instances.text.data = { html: '<p>other</p>' }
  expect(authorSpotEditCapabilities(p, spot, { assets: {}, components: {} })).toEqual({ content: false, geometry: false })
})

it('glyph handoff preserves the original background and restores only the source text on exit', () => {
  const host = document.createElement('div'); host.innerHTML = '<div style="background:rgb(10, 20, 30);padding:12px"><span>原文</span></div>'
  const source = host.querySelector('span')!, box = source.parentElement!, before = box.getAttribute('style')
  const release = hideNativeInputGlyphs(host, () => [source])
  expect(source.style.visibility).toBe('hidden'); expect(box.getAttribute('style')).toBe(before); expect(source.textContent).toBe('原文')
  release(); expect(source.style.visibility).toBe(''); expect(box.getAttribute('style')).toBe(before)
})

it('suspends a composing native cell input without committing or losing its draft, and restores the preview glyphs', async () => {
  const project = fixture(), table = createTableData({ rows: 1, columns: 1 })
  table.rows[0].cells[0].text = '原表'
  project.definitions[TABLE_DEFINITION.id] = TABLE_DEFINITION
  project.instances.slide.childIds = ['table']
  project.instances.table = { id: 'table', definitionId: TABLE_DEFINITION.id, data: JSON.parse(JSON.stringify(table)), frame: { width: 200, height: 40, transform: [1, 0, 0, 1, 0, 0] } }
  const target = { documentId: 'doc', epoch: 'epoch', project, editingProject: project, resources: { assets: {}, components: {} }, surfaceId: 'slide', activeStateId: null, instanceId: 'table', instanceIds: ['table'] }
  const owner: { entry?: ReturnType<typeof useSlideNativeTextEditor>; edit?: SlideContentEdit | null; show?(value: boolean): void } = {}
  let commits = 0
  const host = document.createElement('div'); document.body.append(host)
  function Harness() {
    const [edit, setEdit] = useState<SlideContentEdit | null>(null), [shown, show] = useState(true)
    owner.edit = edit; owner.show = show
    const entry = useSlideNativeTextEditor({ project, surfaceId: 'slide', edit, host: () => host,
      begin: () => { const next: SlideContentEdit = { instanceId: 'table', definitionId: TABLE_DEFINITION.id, target, data: structuredClone(project.instances.table.data), originalData: project.instances.table.data, composing: false, source: 'canvas' }; setEdit(next); return next },
      update: (data, composing) => setEdit(previous => previous && ({ ...previous, data: JSON.parse(JSON.stringify(data)), composing: composing ?? previous.composing })),
      setComposing: composing => setEdit(previous => previous && ({ ...previous, composing })),
      commit: async () => { commits++ }, cancel() {}, undo() {}, redo() {}, report() {},
    }, 'doc:epoch:slide')
    owner.entry = entry
    return <><div data-component-instance="table"><svg><g data-table-cell-id={table.rows[0].cells[0].id}><text>原表</text></g></svg></div>{shown && entry.editor}</>
  }
  const ui = render(<Harness />, { container: host })
  try {
    await act(async () => { expect(owner.entry!.begin('table', { x: 10, y: 10 }, { x: 10, y: 10 })).toBe(true) })
    const glyph = host.querySelector('svg text') as SVGElement
    expect(glyph.style.visibility).toBe('hidden')
    fireEvent.compositionStart(ui.getByRole('textbox', { name: /^正文编辑$/ }))
    expect(owner.edit?.composing).toBe(true)
    const data = owner.edit?.data
    await act(async () => owner.show!(false))
    expect(owner.edit?.data).toEqual(data); expect(owner.edit?.composing).toBe(false); expect(commits).toBe(0)
    expect(glyph.style.visibility).toBe('')
    await act(async () => owner.show!(true))
    expect(glyph.style.visibility).toBe('hidden'); expect(commits).toBe(0)
  } finally { ui.unmount(); host.remove() }
})
