// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxPageRail } from '../../src/renderer/glx/GlxPageRail'
import { GlxSourceEditor } from '../../src/renderer/glx/GlxSourceEditor'
import { inspectProgramRoutes } from '../../src/shared/html/programRoutes'

afterEach(cleanup)

const story = `<main>回信</main><script>
  const items=[{id:'a',title:'值班窗',line:'撑开伞'},{id:'b',title:'屋檐下',line:'撑开伞'},{id:'c',title:'值班窗',line:'末班车七点到'}]
  let at=0
  const current=()=>items[at], next=()=>{at=(at+1)%items.length}
</script>`

function project() {
  return new ProjectEditSession(modelToProjectData(createGlxModel({ title: '回信', files: {
    'story.html': Buffer.from(story), 'notes.html': Buffer.from('<p>插图</p>'),
  } })))
}

it('distinguishes program routes with repeated titles and reorders them without inventing project pages', async () => {
  const session = project()
  function Editor() {
    const [revision, update] = useState(session.revision)
    return <GlxSourceEditor source={session.snapshot().files['story.html'] as string} path="story.html" revision={revision}
      onClose={() => {}} onDirtyChange={() => {}} onCommit={async (next, expected) => {
        const data = session.snapshot()
        data.files['story.html'] = next
        update(session.commit(data, expected))
      }} />
  }
  render(<Editor />)
  const select = screen.getByLabelText('选择程序内页')
  expect(within(select).getAllByRole('option').map(el => el.textContent)).toEqual(['1 · 值班窗', '2 · 屋檐下', '3 · 值班窗'])
  fireEvent.change(select, { target: { value: '2' } })
  expect(session.undoDepth).toBe(0)
  fireEvent.click(screen.getByRole('button', { name: '上移内页' }))
  await waitFor(() => expect(session.undoDepth).toBe(1))
  const after = session.snapshot()
  expect(after.deck.pages).toHaveLength(1)
  const source = after.files['story.html'] as string
  expect(inspectProgramRoutes(source)?.pages.map(page => page.id)).toEqual(['a', 'c', 'b'])
  const script = source.split('<script>')[1].split('</script>')[0]
  expect(Function(script + ';next();return current().line')()).toBe('末班车七点到')
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files['story.html']).toBe(story)
})

it('duplicates a whole program with its child, visibility state and camera in one undoable page action', async () => {
  const session = project()
  session.edit({ operationId: 'setup', expectedRevision: 0, operations: [
    { op: 'block.place', block: { id: 'notes', pageId: 'start', path: 'notes.html', shared: false, frame: { x: 40, y: 50, w: 100, h: 90, z: 1 } } },
    { op: 'camera.add', camera: { id: 'zoom', blockId: 'notes', pageId: 'start', name: '放大' } },
    { op: 'state.add', state: { id: 'show', pageId: 'start', name: '显示', visibleBlockIds: ['notes'] } },
  ] })
  const original = session.snapshot()
  const onPage = vi.fn(), onError = vi.fn()
  render(<GlxPageRail project={original} pageId="start" onPage={onPage} onError={onError} onAdd={async () => {}}
    onEdit={async operations => { session.edit({ operationId: 'copy', expectedRevision: 1, operations }) }} />)
  fireEvent.click(screen.getByRole('button', { name: '复制页面' }))
  await waitFor(() => expect(onPage).toHaveBeenCalledOnce())
  expect(onError).not.toHaveBeenCalled()
  expect(session.undoDepth).toBe(2)
  const { deck, canvas, files } = session.snapshot()
  const copy = deck.pages[1]
  expect(copy.title).toBe('回信 副本')
  expect(onPage).toHaveBeenCalledWith(copy.id)
  expect(files[copy.path]).toBe(story)
  const child = canvas.blocks.find(b => b.pageId === copy.id)!
  expect(child.id).not.toBe('notes')
  expect(child.path).not.toBe('notes.html')
  expect(files[child.path]).toBe(files['notes.html'])
  expect(canvas.cameras.find(c => c.pageId === copy.id)?.blockId).toBe(child.id)
  expect(canvas.states.find(s => s.pageId === copy.id)?.visibleBlockIds).toEqual([child.id])
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(original)
})
