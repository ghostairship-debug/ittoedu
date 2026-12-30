// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'
import { portablePrograms } from '../../src/shared/html/modules/portablePrograms'
import { moduleImportReferences } from '../../src/shared/runtime/moduleImportReferences'

async function reader(html: string, files: Record<string, string>) {
  const siblingFiles = new Map(Object.entries(files).map(([name, source]) => [name, Buffer.from(source)]))
  const page = extractHtmlResources({ html, siblingFiles, portableData: true })
  expect(page.diagnostics).toEqual([])
  return portablePrograms(page.html, page.modules, compileHtmlModules, undefined, undefined, page.moduleOverrides, page.classicImports)
}

// Follow the emitted handlers through their actual maps, then load the
// standalone data modules without a browser or the original source files.
function buttons(html: string) {
  const { window } = new JSDOM(html)
  try {
    const imports = new Map<string, string>()
    for (const map of window.document.querySelectorAll('script[type="importmap"]')) {
      for (const [name, url] of Object.entries<string>(JSON.parse(map.textContent!).imports))
        if (!imports.has(name)) imports.set(name, url)
    }
    return [...window.document.querySelectorAll('button')].map(button => {
      const name = moduleImportReferences(button.getAttribute('onclick')!)[0]!.reference!
      const url = imports.get(name)!
      expect(url).toMatch(/^data:text\/javascript/)
      return { name, url, html: button.outerHTML }
    })
  } finally { window.close() }
}

it('preserves query and fragment identities when two buttons use aliases of one local module', async () => {
  const source = '<script type="importmap">{"imports":{"first":"./lesson.js?class=1#a","second":"./lesson.js?class=2#b"}}</script>'
    + '<button onclick="import(\'first\').then(m=>document.title=m.label)">一班</button>'
    + '<button onclick="import(\'second\').then(m=>document.title=m.label)">二班</button>'
  const html = await reader(source, { 'lesson.js': 'const u=new URL(import.meta.url); export const label=u.searchParams.get("class")+u.hash' })
  const labels = await Promise.all(buttons(html).map(async ({ url }) => (await import(/* @vite-ignore */ url)).label))
  expect(labels).toEqual(['1#a', '2#b'])
})

it('reopens a copied button before its map and shares one JSON module across equivalent URL spellings', async () => {
  const button = (query: string) => `<button onclick="import('./grade.json?class=${query}',{with:{type:'json'}}).then(m=>document.title=m.default.label)">读数</button>`
  const first = await reader(button('一班'), { 'grade.json': '{"label":"旧稿"}' })
  const old = buttons(first)[0]!
  const second = await reader(old.html + first + button('二班') + button(encodeURIComponent('二班')),
    { 'grade.json': '{"label":"新稿"}' })
  const urls = buttons(second).map(button => button.url)
  expect(urls).toEqual([old.url, old.url, urls[2], urls[2]])
  expect((await import(/* @vite-ignore */ urls[2]!)).default.label).toBe('新稿')
  // A parser-executed script still cannot use a later import map.
  const early = extractHtmlResources({ html: '<script>import("' + old.name + '")</script>' + first, portableData: true })
  expect(early.diagnostics).toContainEqual(expect.objectContaining({ code: 'unresolved-module-reference', reference: old.name }))
})
