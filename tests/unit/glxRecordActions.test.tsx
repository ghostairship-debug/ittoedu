// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { parseProject } from '../../src/core/v2/guolingProject'
import { prepareProjectEdit } from '../../src/core/v2/projectEdit'
import { inspectProgramRoutes } from '../../src/shared/html/programRoutes'
import { pickListItem } from '../../src/shared/html/v2/listItemBinding'
import { GlxRecordActions } from '../../src/renderer/glx/GlxRecordActions'
import { GlxPageThumbnail } from '../../src/renderer/glx/GlxPageThumbnail'
import { representative, stepThumbnail, type Thumbnail } from '../../src/renderer/glx/glxRepresentative'

afterEach(cleanup)
const source = '<ul id="rows"></ul><script>const data=[{id:1,name:"原名"},{id:2,name:"新名"}];' +
  'document.getElementById("rows").innerHTML=data.map(item=>`<li data-id="${item.id}">${item.name}</li>`).join("")</script>'
const list = { host: 'rows', tag: 'li', attribute: 'id', key: '2', textIndex: 0 }
const hit = { type: 'glx.edit.hit' as const, request: 4, display: '', translate: '', path: [], box: [],
  inverse: [1, 0, 0, 1] as [number, number, number, number], rect: { x: 0, y: 0, width: 80, height: 12 },
  list, text: '临时输入' }

it('copies the selected literal with an independent numeric key, compares it and restores one field', async () => {
  const commit = vi.fn(async (_next: string) => true)
  const choose = vi.fn(async (_target: Thumbnail | null) => {})
  const actions = (value: string) => <GlxRecordActions html source={value} hit={value === source ? hit : undefined}
    blocked={false} page={0} locate={vi.fn()} issue={vi.fn()} onStep={vi.fn()} commit={commit} onThumbnail={choose} />
  const view = render(actions(source))
  fireEvent.click(view.getByText('复制记录'))
  for (const value of ['1', '01', '3']) {
    fireEvent.change(view.getByLabelText('新记录键'), { target: { value } })
    fireEvent.click(view.getByText('确认复制'))
  }
  await waitFor(() => expect(commit).toHaveBeenCalledTimes(1))
  const copy = commit.mock.calls[0][0]
  expect(copy).toContain('{id:2,name:"新名"}, {id:3,name:"新名"}')
  view.rerender(actions(copy))
  fireEvent.click(view.getByText('用提要作缩略图'))
  const target = choose.mock.calls[0][0]!
  expect(target).toMatchObject({ kind: 'record', id: '3' })
  expect(representative(copy, target)?.summary).toBe('新名')
  expect(representative(source, target)).toBeUndefined()
  fireEvent.change(view.getByLabelText('选择对照项'), { target: { value: '1' } })
  fireEvent.click(view.getByText('按对照恢复'))
  await waitFor(() => expect(commit).toHaveBeenCalledTimes(2))
  expect(commit.mock.calls[1][0]).toContain('{id:2,name:"新名"}, {id:3,name:"原名"}')
  const dynamic = pickListItem(source.replace('id:2', 'id:2,extra:track()'), list)
  expect(dynamic).toBeDefined()
  expect(dynamic?.duplicate).toBeUndefined()
})

it('persists only an authored section ID on one placement, keeping a shared original inert and unchanged', () => {
  const html = '<section id="first" class="active">初始</section><section id="other">另页</section><script>' +
    'const rows = document.querySelectorAll("section"); let at=0;' +
    'function show(i){rows[at].classList.remove("active"); at=i; rows[at].classList.add("active")}</script>'
  const target = stepThumbnail(html, inspectProgramRoutes(html)!, 1)
  expect(target).toEqual({ kind: 'element', id: 'other' })
  const data = parseProject({
    manifest: { schemaVersion: 2, projectId: 'test', title: '共享原件', entry: 'a.html' },
    deck: { navigation: 'authored', pages: ['a', 'b'].map(id => ({ id, path: 'a.html', title: id, width: 960, height: 720 })),
      toc: [{ pageIds: ['a', 'b'] }] },
    canvas: { blocks: [], states: [], cameras: [] }, bindings: { links: [] }, files: { 'a.html': html },
  })
  const { next } = prepareProjectEdit(data, 0, { operationId: 'preview', expectedRevision: 0,
    operations: [{ op: 'page.update', pageId: 'a', patch: { thumbnail: target } }] })
  expect(next.files).toEqual(data.files)
  expect(next.deck.pages[1].thumbnail).toBeUndefined()
  const view = render(<>{next.deck.pages.map(page => <GlxPageThumbnail key={page.id} page={page} project={next} />)}</>)
  const images = [...view.container.querySelectorAll('img')].map(img => decodeURIComponent(img.src))
  expect(images[0]).toContain('id="other" class="active"')
  expect(images[1]).toContain('id="first" class="active"')
  expect(images.join('')).not.toContain('function show')
})
