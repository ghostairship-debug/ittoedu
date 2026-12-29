// @vitest-environment node
import { expect, it } from 'vitest'
import { htmlPageChanges } from '../../src/main/workbench/execution/htmlPageChanges'
import { legacyHtml } from '../helpers/legacyHtml'
import { refreshHtmlAuthoringConsumer } from '../../src/shared/html/htmlAuthoringRecords'
import { htmlAuthorRead } from '../../src/core/tools/htmlAuthorRead'

it('locates distant edits in current author coordinates, without repeating unrelated lines', () => {
  const before = '<title>🏕甲场</title>\n' + '<!--重复内容-->\n'.repeat(5000) + '<h1>甲场</h1>'
  const after = before.replaceAll('甲场', '乙场集合')
  const { text: notice, incomplete } = htmlPageChanges(before, after)!
  expect(incomplete).toBe(false)
  const excerpts: { excerpt: string; excerptOffset: number }[] = JSON.parse(notice.slice(notice.indexOf('[')))
  expect(excerpts).toHaveLength(2)
  for (const { excerpt, excerptOffset } of excerpts) {
    expect(excerpt).toContain('乙场集合')
    expect(excerpt).not.toContain('重复内容')
    expect(after.slice(excerptOffset, excerptOffset + excerpt.length)).toBe(excerpt)
  }
  expect(notice).not.toContain('甲场')
  expect(htmlPageChanges(after, after)).toMatchObject({ text: expect.stringContaining('相同'), incomplete: false })
})

it('reports when the changed locations would exceed the notice budget', () => {
  const before = ('甲' + '正文'.repeat(125) + '\n').repeat(40)
  expect(htmlPageChanges(before, before.replaceAll('甲', '乙'))).toEqual({
    text: '入口网页源码变动较多，按当前稿查读。', incomplete: true,
  })
})

it('reports changes to hand edits apart from the author source, keeping playback code out', () => {
  const html = '<!doctype html><html><body><h1>原题</h1></body></html>'
  const changed = legacyHtml(html, {
    heading: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'h1', index: 0 }],
      textIndex: 0, baseline: '原题' }, overrides: { text: '手改标题' } },
  })
  expect(htmlAuthorRead(changed).authoring?.edits[0]?.text).toBe('手改标题')
  const notice = htmlPageChanges(html, changed)?.text
  expect(notice).toContain('手改记录有变化')
  expect(notice).not.toContain('cw-html-authoring-records')
  expect(notice).not.toContain('手改标题') // Already carried by the page's author view.
  const native = refreshHtmlAuthoringConsumer(changed)
  expect(htmlPageChanges(html, native)?.text).toContain('手改标题')
  expect(native).not.toContain('cw-html-authoring-')
})
