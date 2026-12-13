// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { strFromU8, unzipSync } from 'fflate'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { buildComponentWebPackage } from '../../src/renderer/export/componentPlatform/buildHtml'
import type { PublishedCourseV4 } from '../../src/shared/contracts/component-platform/published'

const svg = '<svg xmlns="http://www.w3.org/2000/svg"><view id="left" viewBox="0 0 10 10"/><view id="right" viewBox="10 0 10 10"/><rect width="20" height="10" fill="#ef1234"/></svg>'
vi.mock('../../src/core/publish/componentPlatform/compileCoursePlayback', () => ({
  compileCoursePlayback: async (course: PublishedCourseV4) => {
    const data = 'data:image/svg+xml,' + encodeURIComponent(svg)
    const encoded = 'data:image/svg+xml;base64,' + btoa(svg)
    return { course, title: course.title, staticViews: {}, webPrograms: {}, diagnostics: [],
      html: '<img src="' + data + '#left"><img src="' + encoded + '#right">',
      sourceStyles: { shapes: '.icon{background:url("' + data + '#right")}' } }
  },
}))
vi.mock('../../src/renderer/export/loadCompiledPlayerBundle', () => ({
  loadCompiledPlayerBundle: () => 'var CoursewareCompiledPlayer={async mountCompiledCourse(course,root,options){return {course,assets:options.preparedAssetBytes||await options.prepareAssetBytes()}}};',
}))

it('keeps SVG view fragments on HTML and CSS references with usable file and HTTP package assets', async () => {
  const dom = new JSDOM()
  vi.stubGlobal('document', dom.window.document)
  const project = createBlankCourseProjectV10()
  const files = await buildComponentWebPackage({
    documentId: 'svg', epoch: 'epoch', revision: 0, model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'SVG' }, dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
  }, async () => { throw new Error('Unexpected compilation') })
    .then(result => unzipSync(result.bytes)).finally(() => { vi.unstubAllGlobals(); dom.window.close() })
  expect(Object.keys(files).filter(path => path.endsWith('.svg'))).toHaveLength(1)
  for (const url of ['file:///offline/index.html', 'http://course.test/index.html']) {
    const requests: string[] = []
    const page = new JSDOM(strFromU8(files['index.html']!), { url, runScripts: 'dangerously', beforeParse(window) {
      window.fetch = async input => {
        requests.push(String(input))
        const bytes = files[new URL(String(input)).pathname.slice(1)]!
        return { ok: true, arrayBuffer: async () => bytes.slice().buffer } as Response
      }
      const append = window.HTMLHeadElement.prototype.appendChild
      window.HTMLHeadElement.prototype.appendChild = function<T extends Node>(node: T): T {
        const script = node as unknown as HTMLScriptElement
        if (script.tagName !== 'SCRIPT') return append.call(this, node) as T
        requests.push(script.src)
        window.eval(strFromU8(files[new URL(script.src).pathname.split('/').at(-1)!]!))
        queueMicrotask(() => node.dispatchEvent(new window.Event('load')))
        return node
      }
    } })
    try {
      const { course, assets } = await (page.window as any).coursePlayerReady
      const refs = [...course.html.matchAll(/src="cw-delivery:([^"#]+)#([^"]+)"/g)]
      expect(refs.map(ref => ref[2])).toEqual(['left', 'right'])
      expect(course.sourceStyles.shapes).toContain('cw-delivery:' + refs[0]![1] + '#right')
      expect(requests).toEqual([new URL(url.startsWith('file:') ? 'course-assets.js' : course.course.assets[refs[0]![1]].url, url).href])
      for (const [, id, view] of refs) {
        const image = new page.window.DOMParser().parseFromString(strFromU8(assets[id]), 'image/svg+xml')
        expect(image.getElementById(view)?.localName).toBe('view')
        expect(image.querySelector('rect')?.getAttribute('fill')).toBe('#ef1234')
      }
    } finally { page.window.close() }
  }
})
