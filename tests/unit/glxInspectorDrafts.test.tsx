// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { PropertyDraftRecovery } from '../../src/shared/workbench/desktop'
import { afterEach, expect, it, vi } from 'vitest'
import { parseProject } from '../../src/core/v2/guolingProject'
import { GlxInspector, type GlxInspectorHandle, type GlxInspectorProps } from '../../src/renderer/glx/GlxInspector'

afterEach(cleanup)

function open(recovery?: GlxInspectorProps['recovery']) {
  const project = parseProject({
    manifest: { schemaVersion: 2, projectId: 'sample', entry: 'index.html', title: '检查器' },
    deck: { pages: ['one', 'two'].map(id => ({ id, title: id, path: 'index.html', width: 960, height: 540 })),
      toc: [{ pageIds: ['one', 'two'] }] },
    canvas: { cameras: [], states: [], blocks: ['one', 'two'].map(pageId => ({
      pageId, id: pageId + '-block', path: 'card.html', frame: { x: 10, y: 20, w: 255, h: 145, z: 1 },
    })) },
    files: { 'index.html': '<p>页面</p>', 'card.html': '<p>共享原件</p>' },
    bindings: { links: [] },
  })
  const ref = createRef<GlxInspectorHandle>(), dirty = vi.fn(), error = vi.fn(), locate = vi.fn()
  const materials = vi.fn()
  const edit = vi.fn<GlxInspectorProps['onEdit']>(async () => {})
  const view = (pageId: string) => <GlxInspector ref={ref} project={project} pageId={pageId} selected={[pageId + '-block']}
    onSelect={vi.fn()} onEdit={edit} onOpen={vi.fn()} onCamera={vi.fn()} onState={vi.fn()}
    recovery={recovery} onDirtyChange={dirty} onError={error} onLocate={locate} onMaterials={materials} />
  const mounted = render(view('one'))
  return { edit, dirty, error, locate, project, materials, unmount: mounted.unmount, page: (id: string) => mounted.rerender(view(id)),
    width: () => screen.getByLabelText<HTMLInputElement>('对象宽'), flush: () => ref.current!.flush() }
}

it('opens the material library without passing the inspector click as canvas coordinates', () => {
  const h = open()
  fireEvent.click(screen.getByRole('button', { name: '打开素材库' }))
  expect(h.materials).toHaveBeenCalledExactlyOnceWith()
})

it('shares the receipt for blur, page selection, save and close, retaining newer typing', async () => {
  const h = open()
  let accept!: () => void
  h.edit.mockImplementationOnce(() => new Promise<void>(done => { accept = done }))
  const before = h.width().type
  fireEvent.focus(h.width())
  expect(h.width().type).toBe(before)
  fireEvent.change(h.width(), { target: { value: '410' } })
  expect(h.dirty).toHaveBeenLastCalledWith(true)
  fireEvent.blur(h.width())
  const saving = h.flush()
  h.page('two')
  expect(h.width().value).toBe('255')
  fireEvent.change(h.width(), { target: { value: '360' } })
  const closing = h.flush()
  await act(async () => {
    accept()
    expect(await saving).toBe(false)
    expect(await closing).toBe(false)
  })
  expect(h.edit).toHaveBeenCalledExactlyOnceWith([{ op: 'block.resize', blockId: 'one-block', w: 410, h: 145 }])
  expect(h.width().value).toBe('360')
  expect(h.dirty).toHaveBeenLastCalledWith(true)
  await act(async () => { expect(await h.flush()).toBe(true) })
  expect(h.edit).toHaveBeenLastCalledWith([{ op: 'block.resize', blockId: 'two-block', w: 360, h: 145 }])
  expect(h.dirty).toHaveBeenLastCalledWith(false)
})

it('never replays an unconfirmed resize when revisiting its page', async () => {
  const h = open()
  h.edit.mockRejectedValueOnce(new Error('回执中断'))
  fireEvent.change(h.width(), { target: { value: '410' } })
  await act(async () => { expect(await h.flush()).toBe(false) })
  h.page('two')
  h.page('one')
  expect(h.width().value).toBe('410')
  expect(await h.flush()).toBe(false)
  expect(h.edit).toHaveBeenCalledTimes(1)
  h.project.canvas.blocks[0].frame.w = 410
  h.page('one')
  await act(async () => { expect(await h.flush()).toBe(true) })
  expect(h.edit).toHaveBeenCalledTimes(1)
})

it('parks incomplete numbers at their original placement and permits correction after return', async () => {
  const h = open()
  fireEvent.focus(h.width())
  fireEvent.change(h.width(), { target: { value: '-' } })
  fireEvent.blur(h.width())
  h.page('two')
  expect(h.width().value).toBe('255')
  expect(await h.flush()).toBe(false)
  expect(h.error).toHaveBeenCalledWith(expect.stringContaining('数字尚未填完'))
  expect(h.edit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '返回原位置' }))
  expect(h.locate).toHaveBeenCalledWith('one', 'one-block')
  h.page('one')
  expect(h.width().value).toBe('-')
  fireEvent.change(h.width(), { target: { value: '410' } })
  await act(async () => { expect(await h.flush()).toBe(true) })
  expect(h.edit).toHaveBeenCalledExactlyOnceWith([{ op: 'block.resize', blockId: 'one-block', w: 410, h: 145 }])
})

it('keeps typing on the same field across its own receipt but refuses a competing resize', async () => {
  const h = open(), first = h.project.canvas.blocks[0]
  let accept!: () => void
  h.edit.mockImplementationOnce(() => new Promise<void>(done => { accept = done }))
  fireEvent.change(h.width(), { target: { value: '410' } })
  const saved = h.flush()
  fireEvent.change(h.width(), { target: { value: '412' } })
  await act(async () => {
    first.frame = { ...first.frame, w: 410 }
    accept()
    expect(await saved).toBe(false)
  })
  expect(h.width().value).toBe('412')
  await act(async () => { expect(await h.flush()).toBe(true) })
  expect(h.edit).toHaveBeenLastCalledWith([{ op: 'block.resize', blockId: 'one-block', w: 412, h: 145 }])
  fireEvent.change(h.width(), { target: { value: '420' } })
  first.frame = { ...first.frame, w: 470 }
  h.page('one')
  expect(await h.flush()).toBe(false)
  expect(h.edit).toHaveBeenCalledTimes(2)
  expect(h.width().value).toBe('420')
  fireEvent.click(screen.getByLabelText('放弃位置与尺寸输入'))
  expect(h.width().value).toBe('470')
})

it('blocks save during composition and commits only the completed camera name', async () => {
  const h = open()
  fireEvent.click(screen.getByRole('button', { name: '新增镜头' }))
  const label = screen.getByLabelText('镜头名称')
  fireEvent.compositionStart(label)
  fireEvent.change(label, { target: { value: 'jing' } })
  expect(await h.flush()).toBe(false)
  expect(h.edit).not.toHaveBeenCalled()
  expect(h.dirty).toHaveBeenLastCalledWith(true)
  fireEvent.change(label, { target: { value: '镜头细节' } })
  fireEvent.compositionEnd(label)
  await act(async () => { expect(await h.flush()).toBe(true) })
  expect(h.edit).toHaveBeenCalledExactlyOnceWith([{ op: 'camera.add',
    camera: { id: expect.any(String), name: '镜头细节', pageId: 'one', blockId: 'one-block', seconds: .4, easing: 'ease-in-out' } }])
})

it('restores only touched values in their placement after interruption and never auto-applies them', async () => {
  type Owner = NonNullable<GlxInspectorProps['recovery']>
  const unrelated: PropertyDraftRecovery = { bindingKey: 'another', label: '其他插件', raw: 'x', composing: false, kind: 'text' }
  let stored: PropertyDraftRecovery[] = []
  const claim = vi.fn(async () => {})
  const write = vi.fn<Owner['api']['writeAuthoringDrafts']>(async (_, value) => { stored = value.properties! })
  const owner: Owner = { documentId: 'first', epoch: 'e1', api: {
    async readAuthoringDrafts() {
      const properties = [...stored, unrelated]
      return { advanced: [], properties, recoveryRecords: properties.map((value, i) => ({
        kind: 'properties', ownerDocumentId: 'first', id: 'r' + i, digest: 'd' + i, value,
      })) }
    },
    writeAuthoringDrafts: write, claimAuthoringDrafts: claim,
  } }
  const before = open(owner)
  fireEvent.change(before.width(), { target: { value: '-' } })
  await waitFor(() => expect(stored).toHaveLength(1))
  expect(JSON.parse(stored[0].raw)).toEqual([['w', '-']])
  before.unmount()
  const after = open({ ...owner, documentId: 'reopened', epoch: 'e2' })
  await screen.findByText(/已恢复上次位置与尺寸/)
  expect(after.width().value).toBe('-')
  expect(claim).toHaveBeenCalledWith('reopened', 'e2', [{ id: 'r0', digest: 'd0' }])
  after.page('two')
  expect(after.width().value).toBe('255')
  await act(async () => { fireEvent.change(screen.getByLabelText('读者初始显示'), { target: { value: 'hide' } }) })
  expect(after.edit).toHaveBeenCalledExactlyOnceWith([{ op: 'block.update', blockId: 'two-block', patch: { initiallyHidden: true } }])
  expect(after.error).not.toHaveBeenCalled()
  expect(await after.flush()).toBe(false)
  expect(JSON.parse(stored[0].bindingKey).slice(0, 2)).toEqual(['reopened', 'e2'])
  fireEvent.change(after.width(), { target: { value: '315' } })
  await act(async () => { fireEvent.click(screen.getByLabelText('应用位置和尺寸')) })
  expect(after.edit).toHaveBeenLastCalledWith([{ op: 'block.resize', blockId: 'two-block', w: 315, h: 145 }])
  after.project.canvas.blocks[0].frame.h = 156
  after.page('one')
  expect(after.width().value).toBe('-')
  fireEvent.change(after.width(), { target: { value: '410' } })
  await act(async () => { expect(await after.flush()).toBe(true) })
  expect(after.edit).toHaveBeenLastCalledWith([{ op: 'block.resize', blockId: 'one-block', w: 410, h: 156 }])
  expect(write).toHaveBeenLastCalledWith('reopened', { properties: [], retainedRecords: [{ id: 'r1', digest: 'd1' }] }, 'e2')
})
