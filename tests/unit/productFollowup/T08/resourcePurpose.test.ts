// @vitest-environment node
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { collectHtmlPreviewResourceSources } from '../../../../src/main/workbench/htmlPreview/htmlPreviewResources'
import { htmlPreviewResponse } from '../../../../src/main/workbench/htmlPreview/htmlPreviewResponse'

it('collects typed HTML and linked CSS sources for the preview without granting remote script access', async ({ onTestFinished }) => {
  const html = '<link rel="stylesheet" href="https://styles.example/lesson.css"><link rel="stylesheet" href="./local.css">'
    + '<img src="https://images.example/a.png"><video src="https://media.example/a.mp4"></video>'
    + '<script src="https://scripts.example/a.js"></script><img src="https://styles.example/shared">'
    + '<link rel="stylesheet" href="https://styles.example/shared">'
  const root = await mkdtemp(join(tmpdir(), 'preview-resources-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'local.css'), '@font-face{font-family:lesson;src:url(https://fonts.example/lesson.woff2)}')
  const resourceSources = await collectHtmlPreviewResourceSources(html, await realpath(root))
  expect(resourceSources).toHaveLength(6)
  expect(resourceSources).toEqual(expect.arrayContaining([
    { url: 'https://styles.example/lesson.css', usage: 'stylesheet' },
    { url: 'https://images.example/a.png', usage: 'image' },
    { url: 'https://media.example/a.mp4', usage: 'media' },
    { url: 'https://fonts.example/lesson.woff2', usage: 'font' },
    { url: 'https://styles.example/shared', usage: 'image' },
    { url: 'https://styles.example/shared', usage: 'stylesheet' },
  ]))
  const response = htmlPreviewResponse(html, { contentType: 'text/html', resourceSources })
  const directives = new Map(response.headers.get('Content-Security-Policy')!.split(';').map(value => {
    const [name, ...tokens] = value.trim().split(/\s+/); return [name, tokens]
  }))
  const remote = (name: string) => directives.get(name)?.filter(value => /^https?:/.test(value)).sort()
  // Stylesheets may load same-origin images and fonts, including dependencies not visible in the local CSS.
  expect(remote('img-src')).toEqual(['https://images.example', 'https://styles.example'])
  expect(remote('media-src')).toEqual(['https://media.example'])
  expect(remote('style-src')).toEqual(['https://styles.example'])
  expect(remote('font-src')).toEqual(['https://fonts.example', 'https://styles.example'])
  for (const family of ['script-src', 'connect-src', 'worker-src']) {
    expect(remote(family)).toEqual([])
  }
})
