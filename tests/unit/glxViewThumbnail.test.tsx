// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { buildToc, parseProject, type ProjectData } from '../../src/core/v2/guolingProject'
import { sharedPageImport } from '../../src/core/v2/sharedPageImport'
import { GlxPageThumbnail } from '../../src/renderer/glx/GlxPageThumbnail'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const base = { id: 'main', title: '演示', path: 'index.html', width: 960, height: 540 }
function project(source: string, pages: ProjectData['deck']['pages']) {
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'demo', title: '演示', entry: base.path },
    deck: { navigation: 'authored', pages, toc: buildToc(pages) },
    canvas: { blocks: [], states: [], cameras: [] }, bindings: { links: [] }, files: { [base.path]: source },
  })
}

it('projects the authored section and style at the source index after mixing pages without executing a script', () => {
  const source = '<style>.slide{display:none}.slide.active{display:flex;color:teal}</style>' +
    '<main><section class="slide active"><h1>北桥</h1></section>' +
    '<section class="slide" hidden><h1>南岸</h1></section></main><script>throw Error("do not run")</script>'
  const pages = sharedPageImport(base, source, i => 'part' + i)!
  const data = project(source, [pages[1], pages[0]])
  const { container } = render(<>{data.deck.pages.map(page =>
    <GlxPageThumbnail key={page.id} project={data} page={page} />)}</>)
  const images = Array.from(container.querySelectorAll('img'), image => decodeURIComponent(image.src))
  expect(images).toHaveLength(2)
  expect(images[0]).toContain('南岸')
  expect(images[0]).not.toContain('北桥')
  expect(images[1]).toContain('北桥')
  expect(images[1]).not.toContain('南岸')
  expect(images[0]).toContain('display:flex;color:teal')
  expect(images.join('')).not.toContain('do not run')
  expect(container.querySelector('iframe')).toBeNull()
  expect(data.files[base.path]).toBe(source)
})

it('ignores a late picture from another visit and leaves an unvisited page on its author summary', () => {
  vi.useFakeTimers()
  const replies: { close(): void; onmessage?: (event: { data: string }) => void }[] = []
  vi.stubGlobal('MessageChannel', class {
    port1 = { close() {} }
    port2 = {}
    constructor() { replies.push(this.port1) }
  })
  const data = project('<div id="app"></div>', [0,1].map(index => ({ ...base, id: 'p' + index,
    title: '章节' + index, view: { group: 'p0', kind: 'program', index } })))
  const { container } = render(<div className="glx-workspace" data-active="true" data-active-page="p0">
    <div className="glx-page-rail">{data.deck.pages.map(page =>
      <GlxPageThumbnail key={page.id} page={page} project={data}/>)}</div>
    <div className="glx-page-session"><iframe /></div>
  </div>)
  const frame = container.querySelector('iframe')!
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  const host = container.querySelector<HTMLElement>('.glx-workspace')!
  const images = container.querySelectorAll('img')
  const visit = (id: string) => {
    host.dataset.activePage = frame.dataset.viewPageId = id
    frame.dispatchEvent(new Event('glx-view-ready', { bubbles: true }))
    vi.advanceTimersByTime(300)
  }
  expect(post).not.toHaveBeenCalled()
  visit('p0')
  visit('p1')
  expect(post.mock.calls.map(call => call[0].index)).toEqual([0, 1])
  act(() => {
    replies[0].onmessage!({ data: 'data:image/png;base64,AAAA' })
    replies[1].onmessage!({ data: 'data:image/png;base64,BBBB' })
  })
  expect(decodeURIComponent(images[0].src)).toContain('章节0')
  expect(container.querySelectorAll('img')[1].src).toBe('data:image/png;base64,BBBB')
})
