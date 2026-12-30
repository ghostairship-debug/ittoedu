// @vitest-environment node
import { expect, it } from 'vitest'
import { compileHtml, ReaderSources } from '../../src/core/delivery/html'
import { projectDelivery } from '../../src/core/v2/glxDeliveryScope'
import { parseProject } from '../../src/core/v2/guolingProject'

const east = 'web/port/east/index.html', west = 'web/port/west/index.html'
function site(files: Record<string, string | Uint8Array>) {
  const pages = [east, west].map((path, i) => ({ path, id: i ? 'west' : 'east', title: i ? '西岸' : '东岸', width: 960, height: 720 }))
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'ports', title: '港口调查', entry: east },
    deck: { pages, toc: [{ pageIds: ['east', 'west'] }], navigation: 'authored', showControls: false, showToc: false },
    files: { [west]: '<p>教师资料</p>', ...files },
    canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
  })
}

it('retains the selected site root and the spelling of nested imports, without publishing unrelated originals', () => {
  const needed = {
    [east]: '<link rel="stylesheet" href="/style.css?v=1"><script type="module" src="/scripts/main.js"></script><iframe src="/frame/info.html"></iframe>',
    'web/port/style.css': 'body{background:url("/banner.svg")}',
    'web/port/banner.svg': '<svg/>',
    'web/port/scripts/main.js': 'import "./map.js"; import "/init"; fetch("/data/shore.json")',
    'web/port/scripts/Map.js': 'export const label = "东岸"',
    'web/port/init.ts': 'export const active = true',
    'web/port/data/shore.json': '{}',
    'web/port/frame/info.html': '<script type="importmap">{"imports":{"local":"./label.js","root":"/label.js"}}</script><script type="module">import "local";import "root"</script>',
    'web/port/frame/label.js': 'export const name = "图例"',
    'web/port/label.js': 'export const name = "港口"',
  }
  const p = site({ ...needed, 'web/other/data/shore.json': '{}', 'web/other/style.css': '', 'style.css': '', 'label.js': '' })
  for (const scope of [{ pageIds: ['east'] }, { programPath: east }]) {
    expect(projectDelivery(p, scope).files).toEqual(needed)
  }
})

it('keeps quoted image-set candidates in scoped GLX styles and resolves each image once for offline reading', async () => {
  const html = `<div style='background-image:image-set("card.svg" 1x, url("large.svg") 2x)'></div>
    <style>.badge{background-image:image-set("badge.svg" 1x)}</style>
    <link rel="stylesheet" href="./style.css">`
  const images = ['card.svg', 'large.svg', 'badge.svg', 'nested/mark.svg'].map(name => 'web/port/east/' + name)
  const files = {
    [east]: html,
    'web/port/east/style.css': '@import "./nested/theme.css";',
    'web/port/east/nested/theme.css': '.label{background-image:image-set("mark.svg" type("image/svg+xml") 1x)}',
    ...Object.fromEntries(images.map((path, index) => [path, '<svg width="' + (index + 1) + '"/>'])),
  }
  const scoped = projectDelivery(site({ ...files, 'web/port/west/card.svg': '<svg/>' }), { pageIds: ['east'] })
  expect(scoped.files).toEqual(files)
  const sources = new ReaderSources(scoped)
  const output = decodeURIComponent(await compileHtml(html, east, sources))
  for (const path of images) expect(output.split(sources.asset(path))).toHaveLength(2)
  expect(output).toContain('type("image/svg+xml")')
  expect(output).not.toContain('url(url(')
})

it('uses an embedded CSV reader without publishing a neighbouring file named like its alias', () => {
  const html = '<script type="importmap">{"imports":{"./stars.csv?raw":"data:text/javascript,export%20default%201"}}</script>'
    + '<script type="module">import value from "./stars.csv?raw"; document.title=value</script>'
  const p = site({ [east]: html, 'web/port/east/stars.csv': 'private' })
  expect(projectDelivery(p, { pageIds: ['east'] }).files).toEqual({ [east]: html })
})

it('resolves fetch relative to each document and module assets relative to the shared module', () => {
  const entry = '<script type="module" src="/js/shared.js"></script>'
  const needed = {
    [east]: entry + '<script>fetch("./workbook.json")</script>',
    [west]: entry + '<script>fetch("./workbook.json")</script>',
    'web/port/js/shared.js': 'fetch("./notes.json"); fetch(new URL("./model.bin", import.meta.url))',
    'web/port/js/model.bin': Uint8Array.of(1),
    'web/port/east/notes.json': '{"side":"east"}',
    'web/port/west/notes.json': '{"side":"west"}',
    'web/port/west/workbook.json': '{}',
    'scores.xlsx': Uint8Array.of(2),
  }
  const p = site({ ...needed, 'web/port/js/notes.json': '{}', 'web/port/east/workbook.json': '{}', 'web/port/west/model.bin': Uint8Array.of(3) })
  p.bindings.publicCells = [{ path: 'scores.xlsx', sheet: '数据', cells: ['A1'], pages: [east] }]
  expect(projectDelivery(p, { pageIds: ['east', 'west'] }).files).toEqual(needed)
})

it('ignores inert text, shadowed fetch, unsupported file types and requests already supplied by a snapshot', () => {
  const html = '<script type="application/json">fetch("/private.txt")</script>'
    + '<script data-guoling-workbook-snapshot="workbook.json"></script>'
    + '<script>fetch("./workbook.json");fetch("/private.xlsx")</script>'
    + '<script>function mock(fetch) { fetch("/private.txt") }</script>'
    + '<script>const example = "fetch(\'/private.txt\')"</script>'
  const p = site({ [east]: html, 'web/port/east/workbook.json': '{}', 'web/port/private.txt': 'private', 'web/port/private.xlsx': Uint8Array.of(5) })
  expect(Object.keys(projectDelivery(p, { pageIds: ['east'] }).files)).toEqual([east])
})

it('includes script-created images, limiting a dynamic filename to immediate images of its declared directory', () => {
  const needed = {
    [east]: '<script>function show(file){const map=new Image();map.src="/map.svg";const icon=new Image();icon.src="gallery/"+file}</script>',
    'web/port/map.svg': '<svg/>',
    'web/port/east/gallery/icon.svg': '<svg/>',
  }
  const p = site({ ...needed, 'web/port/east/gallery/notes.json': '{}', 'web/port/east/gallery/other/secret.svg': '<svg/>',
    'web/port/west/gallery/icon.svg': '<svg/>', 'web/other/map.svg': '<svg/>' })
  expect(projectDelivery(p, { pageIds: ['east'] }).files).toEqual(needed)
})
