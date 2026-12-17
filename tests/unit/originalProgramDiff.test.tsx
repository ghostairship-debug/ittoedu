import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { OriginalProgramDiff } from '../../src/renderer/lessonWorkspace/view/OriginalProgramDiff'
import type { ProgramComparison } from '../../src/renderer/lessonWorkspace/view/programComparison'

afterEach(cleanup)
const bytes = (s: string) => new TextEncoder().encode(s)

function sample(): ProgramComparison {
  const html = '<h1 id="title">春游</h1><script src="vote.js"></script>'
  return {
    format: 'html', version: '2', path: '活动/入口.html',
    current: {
      id: 'vote', definitionId: 'guoling.web',
      data: { html: '<h1 id="title">春游</h1><script>const finish=4</script>', modules: { 'app.js': 'export const a=8' } },
      authoring: {
        records: { title: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'h1', index: 0, attributes: { id: 'title' } }],
          baseline: '春游' }, overrides: { text: '班级手改' } } },
        programOriginal: { entry: '入口.html', version: '1', files: [
          { path: '入口.html', assetId: 'source' }, { path: 'vote.js', assetId: 'script' },
          { path: '图/春.svg', assetId: 'picture' }, { path: 'style.css', assetId: 'css' },
        ] },
      },
    },
    assets: { source: bytes(html), script: bytes('const finish=3'), picture: bytes('<svg/>'), css: bytes('h1{color:red}') },
    incoming: {
      version: '2', paths: [], notices: [], original: { entry: '活动/入口.html', files: [
        { path: '活动/入口.html', bytes: bytes(html) }, { path: '活动/vote.js', bytes: bytes('const finish=5') },
        { path: '活动/图/春.svg', bytes: bytes('<svg/>') }, { path: '活动/style.css', bytes: bytes('h1{color:blue}') },
        { path: '公共/春.svg', bytes: bytes('<svg><script>throw Error()</script></svg>') },
      ] },
    },
  }
}

it('keeps canvas edits separate from the adopted originals and compares files relative to each entry', async () => {
  const c = sample()
  const html = '<h1 id="title">新标题</h1><script src="vote.js"></script><script type="module" src="app.js"></script>'
  const siblingFiles = new Map([['vote.js', bytes('const finish=5')], ['app.js', bytes('export const a=9')]])
  Object.assign(c.incoming, await prepareWorkspaceProgram({ instance: c.current, html, siblingFiles, assetVersions: {}, overwrite: true }))
  render(<OriginalProgramDiff comparison={c} />)
  const canvas = within(screen.getByRole('region', { name: '工程内的网页' }))
  expect(canvas.getByRole('table', { name: '画布手改文字' })).toHaveTextContent('班级手改新标题')
  fireEvent.click(canvas.getByRole('button', { name: /HTML/ }))
  const code = () => canvas.getByRole('table', { name: '源码变化' })
  expect(code()).toHaveTextContent('finish=4')
  expect(code()).toHaveTextContent('finish=5')
  fireEvent.click(canvas.getByRole('button', { name: /app.js/ }))
  expect([...code().querySelectorAll('mark')].map(item => item.textContent)).toEqual(['8', '9'])

  const raw = within(screen.getByRole('region', { name: '网页原稿' }))
  expect(raw.getByText(/3 个文件有差异，2 个相同/)).toBeVisible()
  expect(raw.queryByText('图/春.svg')).toBeNull()
  fireEvent.click(raw.getByRole('button', { name: /vote.js/ }))
  expect([...raw.getByRole('table').querySelectorAll('mark')].map(item => item.textContent)).toEqual(['3', '5'])
  fireEvent.click(raw.getByRole('button', { name: /style.css/ }))
  expect(raw.getByRole('table')).toHaveTextContent('blue')
  fireEvent.click(raw.getByRole('button', { name: /公共/ }))
  expect(raw.getByRole('img')).toHaveAttribute('src', expect.stringMatching(/^data:image\/svg\+xml;base64,/))
  expect(raw.getByRole('table')).toHaveTextContent('<script>throw Error()</script>')
  expect(document.body.querySelector('script,iframe,svg')).toBeNull()
  expect(c.current.authoring?.records?.title.overrides.text).toBe('班级手改')
})

it('shows a retained local override and does not count remounting identical bytes as a change', () => {
  const c = sample()
  delete c.current.authoring!.programOriginal
  c.current.data = { html: '<img src="cw-resource:image">', resourceBindings: { 'cw-resource:image': 'picture' } }
  c.incoming.data = { html: '<img src="cw-resource:renamed">', resourceBindings: { 'cw-resource:renamed': 'other' } }
  c.incoming.edits = [{ type: 'asset.add', asset: { id: 'other', path: 'other.svg' }, bytes: bytes('<svg/>') }]
  const { rerender } = render(<OriginalProgramDiff comparison={c} />)
  expect(screen.getByText('保留手改')).toBeVisible()
  expect(screen.getByText(/未保留采用时的原稿/)).toBeVisible()
  expect(screen.queryByText(/项资源内容变化/)).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  rerender(<OriginalProgramDiff comparison={{ ...c, incoming: { ...c.incoming,
    data: { html: '<img src="cw-resource:image">', resourceBindings: { 'cw-resource:image': 'other' } },
    edits: [{ type: 'asset.add', asset: { id: 'other', path: 'other.svg' }, bytes: bytes('<svg width="200"/>') }],
  } }} />)
  expect(screen.getByText(/1 项资源内容变化/)).toBeVisible()
})
