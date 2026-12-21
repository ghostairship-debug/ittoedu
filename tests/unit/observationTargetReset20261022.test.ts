// @vitest-environment jsdom
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { mountGlxWorkspace } from '../helpers/mountGlxWorkspace'
import { renderObservationSnapshot, type ObservationWorkerInput, type ObservationWorkerResult } from '../../src/renderer/authoring/generation/observationWorker'

vi.mock('electron', () => ({ app: {}, dialog: {} }))
const read = Reflect.get(window, '__COURSEWARE_OBSERVATION_READ__') as () => Promise<ObservationWorkerResult>
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  onTestFinished(() => { vi.unstubAllGlobals() })
})

function input(locationId: string): ObservationWorkerInput {
  const { project: { manifest, canvas, deck } } = glxObservationFixture('Reset', ['first', 'second'], data => {
    data.canvas.states.push({ id: 'named-state', name: 'Named', pageId: 'second', visibleBlockIds: ['card'] })
    data.canvas.blocks.push({ id: 'card', pageId: 'second', shared: true, path: 'card.html',
      frame: { x: 100, y: 40, w: 200, h: 140, z: 1 } })
    data.files['card.html'] = '<p>side</p>'
  })
  return { manifest, canvas, deck, locationId, frames: [
    ...deck.pages.map(page => ({ pageId: page.id, url: 'courseware-preview://test/' + page.path })),
    { pageId: 'second', blockId: 'card', url: 'courseware-preview://test/card.html' },
  ] }
}

function loadFrames() {
  const frames = Array.from(document.querySelectorAll('iframe'))
  for (const frame of frames) frame.dispatchEvent(new Event('load'))
  return frames
}

it('unmounts the old GLX canvas and loads the actual requested page and state', async () => {
  const first = renderObservationSnapshot(input('first'))
  const [original] = loadFrames()
  expect((await first).locationId).toBe('first')
  const oldRoot = document.getElementById('observation-root')!
  const second = renderObservationSnapshot({ ...input('second'), stateId: 'named-state' })
  const frames = loadFrames()
  await expect(second).resolves.toMatchObject({ locationId: 'second', stateId: 'named-state',
    structure: ['second', 'second.html', 'Named', 'card.html'] })
  expect(oldRoot.isConnected).toBe(false)
  expect(original!.isConnected).toBe(false)
  expect(document.getElementById('observation-root')!.style.width).toBe('640px')
  expect(frames.map(frame => [frame.title, frame.getAttribute('sandbox')])).toEqual([
    ['second.html', 'allow-scripts'], ['card.html', 'allow-scripts'],
  ])
})

it('follows trusted page and state messages while preserving visited frames and ignoring inactive senders', async () => {
  const first = renderObservationSnapshot(input('first'))
  const [one] = loadFrames()
  await first
  const navigate = (source: Window, data: object) => window.dispatchEvent(new MessageEvent('message',
    { source, data: { type: 'glx.navigate', ...data } }))
  navigate(window, { pageId: 'second' })
  expect((await read()).locationId).toBe('first')
  navigate(one!.contentWindow!, { step: 1 })
  const [, two] = loadFrames()
  expect((await read()).locationId).toBe('second')
  navigate(one!.contentWindow!, { pageId: 'first' })
  expect((await read()).locationId).toBe('second')
  navigate(two!.contentWindow!, { stateId: 'named-state' })
  expect((await read()).stateId).toBe('named-state')
  navigate(two!.contentWindow!, { step: -1 })
  expect((await read()).locationId).toBe('first')
  expect(one!.isConnected).toBe(true)
  expect(one!.closest('[hidden]')).toBeNull()
  expect(two!.closest('[hidden]')).not.toBeNull()
  navigate(two!.contentWindow!, { restart: true })
  expect(one!.isConnected).toBe(true)
  navigate(one!.contentWindow!, { restart: true })
  expect(one!.isConnected).toBe(false)
  expect(two!.isConnected).toBe(false)
  expect(loadFrames().map(frame => frame.title)).toEqual(['first.html'])
  expect(await read()).toMatchObject({ locationId: 'first', stateId: null })
})

it('remounts the live preview even when restarting on its entry page and leaves the author document clean', async () => {
  const h = await mountGlxWorkspace()
  fireEvent.click(screen.getByText('预览'))
  const frame = await screen.findByTitle('index.html') as HTMLIFrameElement
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'glx.navigate', restart: true } }))
  })
  expect(frame.isConnected).toBe(false)
  expect((await screen.findByTitle('index.html')).isConnected).toBe(true)
  expect(h.owner.read()).toMatchObject({ dirty: false, undoDepth: 0 })
})
