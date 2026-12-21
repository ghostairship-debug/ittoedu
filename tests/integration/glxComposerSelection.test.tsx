// @vitest-environment jsdom
import { createRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { GlxWorkspace } from '../../src/renderer/glx/GlxWorkspace'
import type { LessonDocumentEditorHandle } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('publishes the current GLX selection and page to a mounted composer without draining the editor on focus', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('desktopAPI', { glx: async () => 'about:blank' })
  const model = createGlxModel({ title: '画展', files: {
    'index.html': Buffer.from('<h1>出发</h1>'), 'next.html': Buffer.from('<h1>入场</h1>'),
    'card.html': Buffer.from('<button>选票</button>'),
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages: [
      { id: 'start', title: '首页', path: 'index.html', width: 800, height: 600 },
      { id: 'next', title: '次页', path: 'next.html', width: 800, height: 600 },
    ], toc: [{ pageIds: ['start', 'next'] }] })),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ cameras: [], states: [],
      blocks: [{ id: 'card', pageId: 'start', path: 'card.html', frame: { x: 10, y: 20, w: 100, h: 50, z: 1 } }] })),
  } })
  const snapshot: DocumentSnapshot = { documentId: 'doc', epoch: 'one', revision: 1, model,
    binding: { kind: 'untitled', suggestedName: '画展.glx' }, dirty: true, saving: false,
    recoverable: true, undoDepth: 0, redoDepth: 0 }
  const read = vi.fn(async () => snapshot)
  const api = { read, subscribe: () => () => {} } as unknown as DocumentHostAPI
  const ref = createRef<LessonDocumentEditorHandle>()
  const changes = vi.fn(() => ref.current?.glxSelection?.())
  const off = workbenchSelection.subscribe(changes)
  try {
    render(<GlxWorkspace ref={ref} active documentId="doc" api={api} onDirtyChange={() => {}} />)
    const viewport = await screen.findByRole('region', { name: '自由画布' })
    expect(changes.mock.results.at(-1)?.value).toEqual({ pageId: 'start', blockIds: [] })
    fireEvent.keyDown(viewport, { key: 'a', ctrlKey: true })
    expect(changes.mock.results.at(-1)?.value).toEqual({ pageId: 'start', blockIds: ['card'] })
    fireEvent.click(screen.getByTitle('次页'))
    expect(changes.mock.results.at(-1)?.value).toEqual({ pageId: 'next', blockIds: [] })
    fireEvent.click(screen.getByTitle('首页'))
    expect(changes.mock.results.at(-1)?.value).toEqual({ pageId: 'start', blockIds: [] })
    expect(read).toHaveBeenCalledTimes(1)
  } finally { off() }
})
