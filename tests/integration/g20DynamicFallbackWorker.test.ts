// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { renderObservationSnapshot, type ObservationWorkerResult } from '../../src/renderer/authoring/generation/observationWorker'

afterEach(() => vi.unstubAllGlobals())

it('renders the actual candidate block in its named state and respects conditional jumps and frame ownership', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const { project: { manifest, canvas, deck } } = glxObservationFixture('State', ['page', 'end'], data => {
    data.files['card.html'] = '<button>Preview</button>'
    data.canvas.blocks.push({ id: 'card', pageId: 'page', path: 'card.html', shared: true,
      frame: { x: 40, y: 50, w: 180, h: 72, z: 1 } })
    data.canvas.states.push({ id: 'start', name: 'Start', pageId: 'page', initial: true, visibleBlockIds: [] },
      { id: 'ready', name: 'Ready', pageId: 'page', visibleBlockIds: ['card'] },
      { id: 'done', name: 'Done', pageId: 'end' })
  })
  const pending = renderObservationSnapshot({ manifest, canvas, deck, locationId: 'page', frames: [
    { pageId: 'page', url: 'courseware-preview://test/page.html' },
    { pageId: 'page', blockId: 'card', url: 'courseware-preview://test/card.html' },
    { pageId: 'end', url: 'courseware-preview://test/end.html' },
  ] })
  const read = Reflect.get(window, '__COURSEWARE_OBSERVATION_READ__') as () => Promise<ObservationWorkerResult>
  const page = document.querySelector<HTMLIFrameElement>('iframe[title="page.html"]')!
  const card = document.querySelector<HTMLIFrameElement>('iframe[title="card.html"]')!
  for (const frame of [page, card]) frame.dispatchEvent(new Event('load'))
  await expect(pending).resolves.toMatchObject({ stateId: 'start', structure: ['page', 'page.html', 'Start'] })
  expect(card.closest('[hidden]')).not.toBeNull()
  const go = (source: HTMLIFrameElement, command: object) => window.dispatchEvent(new MessageEvent('message',
    { source: source.contentWindow, data: { type: 'glx.navigate', ...command } }))
  go(card, { stateId: 'ready' })
  go(page, { stateId: 'done', when: ['ready'] })
  expect((await read()).stateId).toBe('start')
  go(page, { stateId: 'ready' })
  expect((await read()).structure).toContain('card.html')
  expect(card.closest('[hidden]')).toBeNull()
  expect(card.src).toBe('courseware-preview://test/card.html')
  expect(card.parentElement!.parentElement!.style).toMatchObject({ left: '40px', top: '50px', width: '180px', height: '72px' })
  go(card, { stateId: 'done', when: ['ready'] })
  document.querySelector('iframe[title="end.html"]')!.dispatchEvent(new Event('load'))
  expect(await read()).toMatchObject({ locationId: 'end', stateId: 'done' })
})
