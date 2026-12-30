// @vitest-environment node
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { HtmlActionDesktopPort } from '../../src/main/workbench/observation/HtmlActionDesktopPort'

const current = vi.hoisted(() => ({ contents: undefined as unknown }))
vi.mock('electron', () => ({ webContents: { fromId: () => current.contents } }))

it('follows a same-entry reload after the click ACK without treating an anchor change as a reload', async () => {
  const url = 'courseware-preview://preview.app/file/lesson.html'
  const parent = { processId: 1, frameToken: 'shell', framesInSubtree: [] as unknown[],
    executeJavaScript: async () => ({ x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true,
      clip: { x: 0, y: 0, width: 600, height: 400 } }) }
  const events = new EventEmitter()
  let reload = false
  let clicks = 0
  const frame = { parent, processId: 1, frameTreeNodeId: 2, frameToken: 'old', url,
    isDestroyed: () => false, async executeJavaScript() {
      if (clicks === 2) return new Promise(() => {}) // The outgoing document never answers.
      return { applied: true, rect: { x: 10, y: 10, width: 60, height: 30 } }
    } }
  parent.framesInSubtree.push(frame)
  current.contents = Object.assign(events, { mainFrame: parent, isDestroyed: () => false, isLoading: () => false,
    debugger: { isAttached: () => true, async sendCommand(_method: string, input: { type: string }) {
      if (input.type !== 'mouseReleased') return
      clicks++
      frame.url = url + '#' + clicks
      events.emit('did-start-navigation', { frame, url: frame.url, isSameDocument: true })
      if (reload) setImmediate(() => {
        events.emit('did-start-navigation', { frame, url: frame.url, isSameDocument: false })
        frame.frameToken = 'new'
      })
    } } })
  const port = new HtmlActionDesktopPort(500)
  const click = () => port.act({ source: 'isolated', webContentsId: 7, tabId: 'tab', bindingPath: 'lesson.html',
    lease: { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 2, bindingVersion: 1, loadId: 'load', url } },
  'old', { type: 'click', path: [0], fingerprint: 'next' })
  expect((await click()).reloadedFrame).toBeUndefined()
  reload = true
  const result = await click()
  expect(await result.reloadedFrame?.(new AbortController().signal)).toBe('new')
  expect(clicks).toBe(2)
  expect(events.listenerCount('did-start-navigation')).toBe(0)
})
