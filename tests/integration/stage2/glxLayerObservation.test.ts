// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { renderObservationSnapshot, type ObservationWorkerResult } from '../../../src/renderer/authoring/generation/observationWorker'
import { glxObservationFixture } from '../../helpers/glxObservationFixture'

afterEach(() => vi.unstubAllGlobals())

it('观察窗口在非归属页仍显示全局放置、背景和真实视口，隐藏项不进入观察清单', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('Image', class { decode() { return Promise.resolve() } })
  const { project: { manifest, canvas, deck } } = glxObservationFixture('观察', ['first', 'other'], data => {
    data.files['wall.svg'] = '<svg xmlns="http://www.w3.org/2000/svg"/>'
    data.deck.background = { image: 'wall.svg' }
    data.files['shared.html'] = '<button>回到首页</button>'
    data.files['hidden.html'] = '隐藏'
    const frame = { x: 10, y: 10, w: 100, h: 50, z: 1 }
    data.canvas.blocks = [
      { id: 'global', pageId: 'first', path: 'shared.html', frame, global: { layer: 'front', mode: 'all' }, shared: true,
        hidden: true, fit: 'scale', sourceWidth: 200, sourceHeight: 100, outlets: [{ id: '返回', pageId: 'first' }] },
      { id: 'local', pageId: 'other', path: 'hidden.html', frame, initiallyHidden: true, shared: true },
    ]
  })
  const background = 'courseware-editor://app/_observation/example/image/one'
  const pending = renderObservationSnapshot({ manifest, canvas, deck, locationId: 'other',
    backgroundUrls: { 'wall.svg': background }, frames: [
      { pageId: 'first', url: 'courseware-preview://test/first.html' },
      { pageId: 'first', blockId: 'global', url: 'courseware-preview://test/first/global.html' },
      { pageId: 'other', url: 'courseware-preview://test/other.html' },
      { pageId: 'other', blockId: 'global', url: 'courseware-preview://test/other/global.html' },
      { pageId: 'other', blockId: 'local', url: 'courseware-preview://test/other/local.html' },
    ] })
  const ready = (page: string) => document.querySelectorAll(`[data-observation-page="${page}"] iframe`)
    .forEach(frame => frame.dispatchEvent(new Event('load')))
  ready('other')
  expect((await pending).structure).toEqual(['other', 'other.html', 'shared.html'])
  const source = document.querySelector<HTMLIFrameElement>('iframe[title="shared.html"]')!
  expect(source.closest('[hidden]')).toBeNull()
  expect(source.parentElement!.style.width).toBe('200px')
  expect(source.closest<HTMLElement>('.glx-surface-page')!.style.backgroundImage).toContain(background)
  window.dispatchEvent(new MessageEvent('message', {
    source: source.contentWindow, data: { type: 'glx.navigate', outlet: '返回' },
  }))
  ready('first')
  const read = Reflect.get(window, '__COURSEWARE_OBSERVATION_READ__') as () => Promise<ObservationWorkerResult>
  expect((await read()).locationId).toBe('first')
})
