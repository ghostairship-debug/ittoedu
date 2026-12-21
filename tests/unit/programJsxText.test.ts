// @vitest-environment node
import { transform } from 'esbuild'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { locateJsxText, rememberJsxMap, type ViteJsxMaps } from '../../src/shared/html/modules/viteJsxText'
import { mapJsxTextEdit } from '../../src/shared/html/v2/directEditFacade'
import { replaceJsxText } from '../../src/renderer/documentFiles/html/HtmlJsxTextEditor'

async function serve(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'glx-jsx-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const maps: ViteJsxMaps = new Map(), scripts = new Map<string, string>()
  const url = (name: string) => 'courseware-preview://guide/' + name
  for (const [name, source] of Object.entries(files)) {
    const file = join(root, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, source)
    const { code } = await transform(source, { sourcefile: name, sourceRoot: '/', sourcemap: 'inline',
      loader: name.endsWith('.json') ? 'json' : 'tsx', jsxFactory: 'render' })
    rememberJsxMap(maps, url(name), url(name), '/', Buffer.from(code))
    scripts.set(name, code)
  }
  return (name: string, tag: string, value: string, occurrence = 0, child = 0, count = 1) => {
    const code = scripts.get(name)!
    const at = [...code.matchAll(/render\("(\w+)"/g)].filter(match => match[1] === tag)[occurrence]?.index
    if (at === undefined) throw new Error('Missing JSX call for ' + tag)
    const lines = code.slice(0, at).split('\n')
    const call = { url: url(name), line: lines.length, column: lines.at(-1)!.length + 1, child, count }
    return locateJsxText(root, maps, { call, tag, value })
  }
}

it('edits only the rendered JSX child, including conditions and named constants with the same visible value', async () => {
  const source = [
    'const title = "到场须知"',
    'const view = <><p>到场须知</p><button title="到场须知">到场须知</button>',
    '<button>{open ? "收起" : "到场须知"}</button><button>{title}</button></>',
  ].join('\r\n')
  const locate = await serve({ 'Guide.tsx': source })
  const hits = await Promise.all([0, 1, 2].map(index => locate('Guide.tsx', 'button', '到场须知', index)))
  expect(hits.map(hit => [hit?.line, source.slice(hit!.from, hit!.to)])).toEqual([
    [2, '到场须知'], [3, '"到场须知"'], [1, '"到场须知"'],
  ])
  expect(replaceJsxText(hits[1]!, '进校指引')).toBe(source.replace(': "到场须知"', ': "进校指引"'))
  expect(replaceJsxText(hits[0]!, '{东门}')).toBe(source.replace('>到场须知</button>', '>{"{东门}"}</button>'))
  expect(replaceJsxText(hits[2]!, '学校')).toBe(source.replace('title = "到场须知"', 'title = "学校"'))
  expect(mapJsxTextEdit(' ' + source, hits[1])).toMatchObject({ status: 'rejected' })
})

it('traces equal imported fields to their actual module and child through the rendered call', async () => {
  const data = 'export const numbers = {\r\n  sea: "12", bay: "12"\r\n}'
  const path = 'parts/Shift.tsx'
  const locate = await serve({
    'other.ts': data, 'data/site.ts': data,
    [path]: 'import { numbers as n } from "../data/site.ts"; export const Shift = () => <p>外 {n.sea} 内 {n.bay} 件</p>',
  })
  const bay = await locate(path, 'p', '12', 0, 3, 5)
  expect(bay).toMatchObject({ name: 'data/site.ts', from: data.lastIndexOf('"12"') })
  expect(replaceJsxText(bay!, '10')).toBe(data.replace('bay: "12"', 'bay: "10"'))
  expect(await locate(path, 'p', '12', 0, 1, 5)).toMatchObject({ from: data.indexOf('"12"') })
  expect(await locate(path, 'p', '10', 0, 3, 5)).toBeNull()
})

it('edits a named numeric JSON field through its exact GLX source when JSX has no text location for that data file', async () => {
  const json = '{\r\n  "sea": 12, "bay": 12\r\n}'
  const name = 'parts/Shift.tsx', path = 'data/site.json'
  const files = {
    'other.json': '{"bay":12}', [path]: json,
    [name]: 'import n from "../data/site.json"; export const Shift = () => <p>外 {n.sea} 内 {n.bay} 件</p>',
  }
  const locate = await serve(files)
  expect(await locate(name, 'p', '12', 0, 3, 5)).toBeNull()
  const session = new ProjectEditSession(modelToProjectData(createGlxModel({ title: '数量', files: {
    'index.html': Buffer.from('<script type="module" src="parts/Shift.tsx"></script>'),
    ...Object.fromEntries(Object.entries(files).map(([key, source]) => [key, Buffer.from(source)])),
  } })))
  const patch = (oldText: string, newText: string) =>
    executeGlxSourceTool(session, { name: 'file.patch', input: { source: 'project', path, oldText, newText } })
  expect(await patch('12', '10')).toMatchObject({ code: 'patch-conflict' })
  expect(await patch('"bay": 12', '"bay": 10')).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(session.snapshot().files).toMatchObject({ ...files, [path]: '{\r\n  "sea": 12, "bay": 10\r\n}' })
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files).toMatchObject(files)
})

it('offers a named constant but never follows a shadow, calculated value or duplicate key', async () => {
  const data = 'export const names = { label: "A" } as const'
  const from = async (source: string, declaration = data) => {
    const locate = await serve({ 'data.ts': declaration, 'Card.jsx': 'import {names as n} from "./data.ts";' + source })
    return locate('Card.jsx', 'span', 'A')
  }
  const hit = await from('export const Card = () => <span>{n.label}</span>')
  expect(hit?.name).toBe('data.ts')
  expect(replaceJsxText(hit!, 'C')).toBe(data.replace('"A"', '"C"'))
  expect(await from('function Card(n){return <span>{n.label}</span>}')).toBeNull()
  expect(await from('let label = <span>{n.label.trim()}</span>')).toBeNull()
  expect(await from('let label = <span>{n.label}</span>', 'export const names = { label: "A", label: "A" }')).toBeNull()
})
