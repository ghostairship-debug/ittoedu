import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { GlxMediaClip } from '../../src/renderer/glx/GlxMediaClip'
import { useClipHistory } from '../../src/renderer/workbench/studio/ClipActions'
import { ClipRange } from '../../src/renderer/workbench/studio/StudioClip'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
function open(end: number) {
  const preview = vi.fn()
  function Clip() {
    const steps = useClipHistory<{ start: number; end: number }>()
    const range = steps.draft ?? { start: 0, end }
    return <div onBlur={steps.endField}>
      <ClipRange {...range} update={(start, stop) => steps.record({ start, end: stop ?? end }, 'range')}
        cancel={() => steps.cancelField('range')} preview={() => preview(range)}/>
    </div>
  }
  render(<Clip/>)
  return { start: screen.getByLabelText('入点（秒）'), stop: screen.getByLabelText('出点（秒）'),
    play: screen.getByRole('button', { name: '预览片段' }), preview }
}
const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } })

it('keeps either point clear while replacing it and previews the entered range', () => {
  const { start, stop, preview, play } = open(8)
  start.focus()
  type(start, '')
  expect(start).toHaveValue(null)
  type(start, '2.4')
  stop.focus()
  type(stop, '')
  expect(stop).toHaveValue(null)
  type(stop, '3.6')
  fireEvent.click(play)
  expect(preview).toHaveBeenCalledWith({ start: 2.4, end: 3.6 })
  type(stop, '')
  expect(stop).toHaveValue(null)
  fireEvent.keyDown(stop, { key: 'Escape', isComposing: true })
  expect(stop).toHaveValue(null)
  fireEvent.keyDown(stop, { key: 'Escape' })
  expect(stop).toHaveValue(8)
  stop.blur()
  stop.focus()
  type(stop, '3.6')
  fireEvent.keyDown(stop, { key: 'Enter' })
  expect(stop).not.toHaveFocus()
  stop.focus()
  type(stop, '')
  fireEvent.keyDown(stop, { key: 'Escape' })
  expect(stop).toHaveValue(3.6)
  type(stop, '')
  fireEvent.blur(stop)
  expect(stop).toHaveValue(8)
})

it('restores the GLX draft and redo on Escape, and cannot cancel an accepted keyboard save', async () => {
  const block = { id: 'v', path: 'clip.webm', pageId: 'p', shared: true, frame: { x: 0, y: 0, w: 320, h: 180, z: 1 } }
  const project: ProjectData = {
    manifest: { schemaVersion: 2, projectId: 'clip', title: '课堂', entry: 'index.html', exportPolicy: 'safe' },
    deck: { pages: [{ id: 'p', path: 'index.html', title: '课堂', width: 900, height: 600 }], toc: [], navigation: 'authored' },
    canvas: { blocks: [block], cameras: [], states: [] }, bindings: { links: [] },
    files: { 'index.html': '', 'clip.webm': new Uint8Array() },
  }
  const ref = createRef<{ flush(): Promise<boolean> }>()
  const dirty = vi.fn(), write = vi.fn(async () => {})
  vi.stubGlobal('desktopAPI', { glx: async () => 'about:blank' })
  const renderClip = () => <GlxMediaClip ref={ref} project={project} blockId="v" pageId="p" active
    scope={{ documentId: 'doc', epoch: 'e', baseRevision: 1 }} onWrite={write} onDirtyChange={dirty}
    onClose={vi.fn()} onSave={() => ref.current!.flush()} canRedo={false} canUndo={false} onUndo={vi.fn()} onRedo={vi.fn()}/>
  const clip = render(renderClip())
  const frame = await screen.findByTitle<HTMLIFrameElement>('片段原片')
  fireEvent(window, new MessageEvent('message', { source: frame.contentWindow,
    data: { type: 'glx.media.metadata', duration: 8, currentTime: 0, playing: false } }))
  const stop = screen.getByLabelText('出点（秒）')
  const editor = screen.getByRole('region', { name: '视频片段编辑' })
  const redo = screen.getByLabelText('重做')
  stop.focus()
  type(stop, '3.6')
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true })
  expect(stop).toHaveValue(null)
  fireEvent.keyDown(stop, { key: 'Escape' })
  expect(redo).toBeEnabled()
  type(stop, '2.4')
  fireEvent.keyDown(stop, { key: 'Escape' })
  expect(dirty).toHaveBeenLastCalledWith(false)
  expect(redo).toBeEnabled()
  fireEvent.click(redo)
  expect(stop).toHaveValue(3.6)
  type(stop, '')
  fireEvent.keyDown(stop, { key: 'Escape' })
  expect(stop).toHaveValue(3.6)
  expect(dirty).toHaveBeenLastCalledWith(true)
  stop.focus()
  type(stop, '1.2')
  await act(async () => { fireEvent.keyDown(stop, { key: 's', ctrlKey: true }) })
  expect(write).toHaveBeenCalledWith([], 1, [{ op: 'block.trim', blockId: 'v', clip: { start: 0, end: 1.2 } }])
  project.canvas.blocks[0] = { ...block, clip: { start: 0, end: 1.2 } }
  clip.rerender(renderClip())
  fireEvent.keyDown(stop, { key: 'Escape' })
  expect(stop).toHaveValue(1.2)
  expect(dirty).toHaveBeenLastCalledWith(false)
  expect(screen.getByText('应用到工程')).toBeDisabled()
})
