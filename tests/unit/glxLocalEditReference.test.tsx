// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { glxInlinePoint, useGlxAiCard } from '../../src/renderer/glx/useGlxAiCard'
import type { GlxInlineHit } from '../../src/renderer/glx/glxInlineTarget'
import { editorHit } from '../../src/renderer/glx/glxSourceEditing'
import { glxFieldReference } from '../../src/renderer/workbench/regions/glxRegionTargets'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { selectionReference, workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { namedSelectionFiles, sceneTarget } from '../helpers/g20NamedSelectionFixture'

const script = `const items=[{id:'a',title:'东门'},{id:'b',title:'东门'}]
  const item=items.find(it=>it.id==='b')
  document.getElementById('title').textContent=item.title`
const markup = '<!doctype html><body><p id="title">东门</p><script src="main.js"></script>'
const path = ['html', 'body', 'p'].map((name, i) => ({ name, index: i === 1 ? 1 : 0, id: name === 'p' ? 'title' : '', className: '' }))
const hit = editorHit.parse({ type: 'glx.edit.hit', request: 1, path, box: path, text: '东门', display: 'block', translate: 'none',
  inverse: [1, 0, 0, 1], rect: { x: 12, y: 0, width: 110, height: 40 }, programWrite: { file: 0, writer: 0, row: 1 } })

it('identifies only the observed writer and drops unproven or program-internal field addresses', () => {
  const files = { 'first.html': markup, 'main.js': script }
  const ref = glxFieldReference(files, 'first.html', hit)
  expect(ref).toMatchObject({ sourcePath: 'main.js', key: 'title', record: expect.stringContaining('b') })
  expect(script.slice(ref!.from, ref!.to)).toContain('东门')
  expect(ref!.from).toBeGreaterThan(script.indexOf('东门'))
  expect(glxFieldReference(files, 'first.html', { ...hit, programWrite: undefined })).toBeUndefined()
  expect(glxFieldReference(files, 'first.html', { ...hit, programWrite: { ...hit.programWrite!, invalid: true } })).toBeUndefined()
  expect(glxFieldReference(files, 'first.html', { ...hit, box: [{ ...path[2]!, name: 'canvas' }] })).toBeUndefined()
})

it('the card and bottom composer cite the same confirmed field without broadening a lock or retaining a stale address', async () => {
  const documentId = 'local-edit', root = createRef<HTMLDivElement>()
  const model = createGlxModel({ title: '潮间带', files: { ...namedSelectionFiles(),
    'first.html': Buffer.from(markup), 'main.js': Buffer.from(script) } })
  const project = modelToProjectData(model)
  const picked: GlxInlineHit = { path: 'first.html', blockId: 'first', revision: 7, hit }
  const register = vi.spyOn(elementCards, 'registerCapture')
  let revision = 7
  const release = workbenchSelection.register(documentId, async () => ({ documentId, epoch: 'e', revision, model }) as
    Awaited<ReturnType<typeof workbenchSelection.prepare>>)
  onTestFinished(() => {
    cleanup(); release(); act(() => elementCards.forgetDocument(documentId)); vi.restoreAllMocks()
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 200, 180))
  function View() {
    const ask = useGlxAiCard({ documentId, project, root, active: true, onPage: vi.fn(), select: vi.fn() })
    return <div ref={root}>
      <div className="glx-surface-page" data-page-id="start">
        <div className="glx-surface-block" data-block-id="first"><div className="glx-inline-outline" /></div>
      </div>
      <button onClick={() => ask(['first'], '东门', undefined, { picked, stateId: 'a' })}>局改</button>
    </div>
  }
  render(<View />)
  fireEvent.click(screen.getByText('局改'))
  const capture = register.mock.calls.at(-1)![1]!
  const reference = await capture()
  const point = glxInlinePoint(root.current, picked, project)!
  expect(point.rendered).toMatch(/东门\nmain\.js.*记录.*b.*字段 title.*UTF-16/)
  const prompt = glxInlinePoint(root.current, { ...picked, hint: '画面文字，未确认来源' }, project)
  expect(prompt?.rendered).toBe('画面文字，未确认来源')
  const selected = glxInlinePoint(root.current, { ...picked, hit: { ...hit, programWrite: undefined }, hint: '明选乙站',
    confirmedField: { path: 'main.js', from: script.lastIndexOf('东门'), to: script.lastIndexOf('东门') + 2,
      record: 'b', key: 'title' } }, project)
  expect(selected?.rendered).toMatch(/明选乙站\nmain\.js.*记录 b.*字段 title/)
  expect(reference.visibleContext).toContain(point.rendered)
  expect(reference.visibleContext).not.toContain('document.getElementById')
  expect(selectionReference(reference, true, true).writable).toEqual([sceneTarget('first')])
  expect(selectionReference(reference, false).writable).toEqual([])
  revision++
  const stale = await capture()
  expect(stale.visibleContext).toContain('原定位已过期')
  expect(stale.visibleContext).not.toContain('UTF-16')
})
