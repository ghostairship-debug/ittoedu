// @vitest-environment node
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'

const entry = 'slides/01-导入.html'
const targetPage = { id: 'observe', path: 'spaces/旅程.html', title: '观察', width: 800, height: 600 }
function project(html: string) {
  return new ProjectEditSession(modelToProjectData(createGlxModel({ title: '链接', entry, files: {
    [entry]: Buffer.from(html), [targetPage.path]: Buffer.from('<h1>观察</h1>'),
  } })))
}

const preview = async (session: ProjectEditSession) => {
  const html = await renderGlxSource(session.snapshot(), entry, {
    pageId: 'start', mediaUrl: () => { throw new Error('Unexpected media') },
    renderOffice: async () => { throw new Error('Unexpected Office source') },
  })
  return new JSDOM(html, { runScripts: 'dangerously' }).window
}

describe('GLX authored HTML navigation in the live preview', () => {
  it('resolves relative, encoded and same-file links without changing external links or author source', async () => {
    const source = '<a href="../spaces/%E6%97%85%E7%A8%8B.html">跨目录</a><a href="../spaces/旅程.html">原文</a>' +
      '<a href="01-导入.html#answer">同页</a><a href="#answer">锚点</a><a href="https://example.org/">外链</a><div id="answer">答案</div>'
    const session = project(source)
    session.edit({ operationId: 'add', expectedRevision: 0, operations: [{ op: 'page.add', page: targetPage }] })
    const window = await preview(session)
    try {
      const links = [...window.document.links]
      expect(links.map(link => [link.getAttribute('href'), link.dataset.jump])).toEqual([
        ['#', 'observe'], ['#', 'observe'], ['#answer', undefined], ['#answer', undefined], ['https://example.org/', undefined],
      ])
      expect(session.snapshot().files[entry]).toBe(source)
    } finally { window.close() }
  })

  it('leaves an unresolved forward link intact until the matching page is present and reverts on undo', async () => {
    const session = project('<a href="../spaces/旅程.html">继续</a><button aria-controls="missing">原生按钮</button>')
    const read = async () => {
      const window = await preview(session)
      try {
        const [link] = window.document.links
        expect(window.document.querySelector('button')!.getAttribute('aria-controls')).toBe('missing')
        return [link.getAttribute('href'), link.dataset.jump]
      } finally { window.close() }
    }
    expect(await read()).toEqual(['../spaces/旅程.html', undefined])
    session.edit({ operationId: 'add', expectedRevision: 0, operations: [{ op: 'page.add', page: targetPage }] })
    expect(await read()).toEqual(['#', 'observe'])
    session.undo()
    expect(await read()).toEqual(['../spaces/旅程.html', undefined])
  })

  it('sends the stable destination for a nested link click and only the selected state for a reveal', async () => {
    const session = project('<a href="../spaces/旅程.html"><span>继续</span></a><button data-state="answer">显示</button>')
    session.edit({ operationId: 'setup', expectedRevision: 0, operations: [
      { op: 'page.add', page: targetPage },
      { op: 'state.add', state: { id: 'answer', name: '答案', pageId: 'start' } },
    ] })
    const window = await preview(session)
    const click = (selector: string) => new Promise<unknown>(resolve => {
      window.addEventListener('message', event => resolve(event.data), { once: true })
      window.document.querySelector<HTMLElement>(selector)!.click()
    })
    try {
      expect(await click('span')).toEqual({ type: 'glx.navigate', pageId: 'observe' })
      expect(await click('button')).toEqual({ type: 'glx.navigate', stateId: 'answer' })
    } finally { window.close() }
  }, 4000)
})
