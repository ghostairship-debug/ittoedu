// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { compileDelivery, safeTransformOptions } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { browserCompatibilityTarget } from '../../src/shared/browser/browserCompatibility'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { legacyHtml } from '../helpers/legacyHtml'

describe('offline browser compatibility', () => {
  it('keeps independent content available in the GLX preview and both readers beside an orphaned hand edit', async () => {
    const original = legacyHtml('<body><h1>Available</h1></body>', {
      orphan: { kind: 'text', binding: { kind: 'dom', baseline: 'Missing',
        path: [{ tag: 'body', index: 1 }, { tag: 'aside', index: 3 }] }, overrides: { text: 'Saved draft' } },
    })
    const project = modelToProjectData(createGlxModel({ title: 'Legacy', files: { 'index.html': Buffer.from(original) } }))
    for (const editing of [true, false]) {
      const preview = await renderGlxSource(project, 'index.html', { editing, renderOffice: async () => '', mediaUrl: path => path })
      expect(preview).toContain('Available')
      expect(preview).not.toContain('Saved draft')
    }
    for (const input of [original, project]) {
      const reader = await compileDelivery(input)
      expect(reader.html).toContain('<h1>Available</h1>')
      expect(reader.html).not.toMatch(/cw-html-authoring-records|Saved draft|window.oldSoftware/)
      expect(reader.diagnostics.join(' ')).toContain('1 处旧手改')
    }
    expect(project.files['index.html']).toBe(original)
  })

  it('executes classic siblings, TS, nested documents and event bodies without changing the original', async () => {
    const native = 'this.textContent = event.type; return false'
    const handler = "'use strict';class Answer { accessor value = 9 };this.textContent=event.type+new Answer().value;return false"
    const html = '<body><script>var count=2;class Counter { accessor value=count };document.body.dataset.result=new Counter().value</script>'
      + '<script>document.body.dataset.next=++count</script><script type="module" src="main.ts"></script>'
      + '<a href="#wrong" onclick="' + handler + '">answer</a><button onclick="' + native + '">go</button>'
      + '<iframe srcdoc="&lt;body>&lt;script>class Child { accessor value=7 };document.body.textContent=new Child().value&lt;/script>"></iframe>'
    const module = 'import type { Score } from "./types";export { type Alias } from "./aliases";'
      + 'import {type Settings, value} from "./values.ts";'
      + 'class Step { accessor value: Score = value };document.body.dataset.ts=String(new Step().value+1)'
    const values = Buffer.from('export const value: number = 41')
    const project = modelToProjectData(createGlxModel({ title: 'Compatibility', files: {
      'index.html': Buffer.from(html), 'main.ts': Buffer.from(module), 'values.ts': values,
    } }))
    const f = await htmlGlxFixture(html)
    const page = await f.offline(project)
    expect(await page.locator('body').evaluate(body => ({ ...body.dataset }))).toMatchObject({ result: '2', next: '3', ts: '42' })
    expect(await page.frameLocator('iframe').locator('body').textContent()).toBe('7')
    expect(await page.locator('button').getAttribute('onclick')).toBe(native)
    await page.locator('button').click()
    expect(await page.locator('button').textContent()).toBe('click')
    const before = page.url()
    await page.locator('a').click()
    expect(await page.locator('a').textContent()).toBe('click9')
    expect(page.url()).toBe(before)
    expect(project.files['index.html']).toBe(html)
    expect(project.files['main.ts']).toBe(module)
    expect(safeTransformOptions.target).toBe(browserCompatibilityTarget)

    const preview = await renderGlxSource(project, 'index.html', { editing: true, renderOffice: async () => '', mediaUrl: path => path })
    await page.goto('about:blank')
    await page.setContent(preview)
    expect(await page.locator('body').evaluate(body => ({ ...body.dataset }))).toMatchObject({ result: '2', next: '3', ts: '42' })
    expect(await page.frameLocator('iframe').locator('body').textContent()).toBe('7')

    const closure = extractHtmlResources({ html, siblingFiles: new Map([['main.ts', Buffer.from(module)], ['values.ts', values]]) })
    expect(closure.localReferences).toEqual(['main.ts', 'values.ts'])
    const standalone = await preparePortableHtml({ filename: 'index.html', text: html, closure })
    await page.goto('about:blank')
    await page.setContent(new TextDecoder().decode(standalone))
    expect(await page.locator('body').getAttribute('data-ts')).toBe('42')
    await page.locator('a').click()
    expect(await page.locator('a').textContent()).toBe('click9')
  })

  it('reports an invalid entry locally while keeping a typed sibling usable', async () => {
    const files = { 'bad.js': 'let broken = (;', 'good.ts': 'class Good { accessor value=3 }; window.good=new Good().value' }
    const result = await compileHtmlModules({ entry: 'bad.js', moduleEntries: Object.keys(files), files })
    if (result.status !== 'ready') throw new Error('Healthy sibling was lost')
    expect(result.artifact.diagnostics).toEqual([expect.objectContaining({ file: 'bad.js', severity: 'error' })])
    expect(result.artifact.modules!['good.ts'].code).not.toContain('accessor value')
    expect(result.artifact.modules!['bad.js'].code).toContain('bad.js')
    const text = '<script src="bad.js" type="module"></script>'
    const closure = extractHtmlResources({ html: text, siblingFiles: new Map([['bad.js', Buffer.from(files['bad.js'])]]) })
    await expect(preparePortableHtml({ filename: 'index.html', text, closure })).rejects.toThrow(/bad\.js/)
    await expect(compileDelivery('<script>' + files['bad.js'] + '</script>')).rejects.toThrow(/Unexpected|Expected/)
  })
})
