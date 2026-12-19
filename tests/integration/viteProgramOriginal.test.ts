// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { readVersionProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import { buildProgramProjection } from '../../src/main/workbench/htmlImport/viteProgram'
import { extractHtmlResources } from '../../src/main/workbench/htmlImport/extractHtmlResources'

const confirmBuild = vi.hoisted(() => vi.fn(async () => ({ response: 1 })))
vi.mock('electron', () => ({ dialog: { showMessageBox: confirmBuild } }))

it('follows Vite entry modules, transitive imports and CSS beyond conventional roots without taking neighbouring files', async () => {
  const files = new Map(Object.entries({
    'site/index.html': '<script src="/app/main.ts?v=1" type="module"></script><link href="./theme/screen.css" rel="stylesheet">',
    'site/package.json': '{"scripts":{"dev":"vite"}}',
    'site/app/main.ts': 'import { value } from "../lib/settings"; import("./more"); import "./local.css"',
    'site/app/local.css': '@import "../theme/type.css";',
    'site/app/more/index.ts': 'export default 2',
    'site/lib/settings.ts': 'import part from "../parts/a.dat?url"; export const value = part',
    'site/parts/a.dat': 'data',
    'site/theme/type.css': 'body { color: blue }',
    'site/theme/screen.css': 'main { background: url("../art/map%20one.svg") }',
    'site/art/map one.svg': '<svg/>',
    'site/public/readings/data.bin': 'binary',
    'site/src/spare.ts': 'export {}',
  }))
  const paths = [...files.keys(), 'site/app/unrelated.ts', 'site/lib/settings.json', 'site/public/.env', 'site/public/private/key.txt', 'other/app/main.ts']
  const capture = () => readVersionProgramFiles({ paths, read: async name => Buffer.from(files.get(name)!) }, 'site/index.html')
  const first = await capture()
  expect(first.paths).toEqual([...files.keys()].filter(name => !name.endsWith('/index.html')).sort())
  files.set('site/public/readings/data.bin', 'new')
  expect((await capture()).version).not.toBe(first.version)
})

it('embeds a Vite public binary response and leaves unknown API endpoints alone', () => {
  const data = Uint8Array.of(0, 255, 73)
  const result = extractHtmlResources({
    html: '<script type="module">fetch("/data.bin").then(r => r.arrayBuffer());fetch("/api/today")</script>',
    siblingFiles: new Map([['data.bin', data], ['api/today', data]]), portableData: true,
  })
  expect(result.localReferences).toEqual(['data.bin'])
  expect(result.resources).toMatchObject([{ mediaType: 'application/octet-stream', bytes: data }])
  expect(result.html).toContain('cw-resource:')
  expect(result.html).toContain('/api/today')
})

it('captures a nested Vite source revision without running the build or collecting neighbouring files', async () => {
  const files: Record<string, string> = {
    'app/index.html': '<script type="module" src="/src/main.tsx"></script>',
    'app/package.json': '{"scripts":{"build":"vite build"}}',
    'app/package-lock.json': '{}',
    'app/vite.config.ts': 'export default {}',
    'app/src/main.tsx': 'import { step } from "./settings"',
    'app/src/settings.ts': 'export const step = 3',
    'app/src/later/Card.vue': '<template>unused</template>',
    'app/public/logo.svg': '<svg/>',
  }
  const paths = [...Object.keys(files), 'app/.env', 'app/.npmrc', 'app/node_modules/test/index.js',
    'app/src/credentials.json', 'app/src/.cache/b.js', 'app/dist/app.js', 'app/admin/config.js', 'src/a.js']
  const read = async (name: string) => {
    if (!(name in files)) throw new Error('unexpected read: ' + name)
    return Buffer.from(files[name])
  }
  const capture = () => readVersionProgramFiles({ paths, read }, 'app/index.html')
  const first = await capture()
  expect(first.paths).toEqual(Object.keys(files).slice(1).sort())
  files['app/src/settings.ts'] = 'export const step = 1'
  const changed = await capture()
  expect(changed.version).not.toBe(first.version)
  expect(confirmBuild).not.toHaveBeenCalled()
  await expect(buildProgramProjection(changed, 'app')).rejects.toThrow('已取消构建')
  expect(confirmBuild).toHaveBeenCalledTimes(1)
})

it('keeps a plain module page with a non-Vite package on the browser closure path', async () => {
  const files: Record<string, string> = {
    'index.html': '<script type="module" src="./page.js"></script>',
    'package.json': '{"scripts":{"build":"tsc"},"devDependencies":{"vite":"8.1.5"}}',
    'page.js': 'document.title = "ordinary"',
    'src/unused.ts': 'export {}',
  }
  const page = await readVersionProgramFiles({ paths: Object.keys(files), read: async name => Buffer.from(files[name]) }, 'index.html')
  expect(page.vite).toBe(false)
  expect(page.paths).toEqual(['page.js'])
})

it('offers offline resolution for an unlocked npm app and respects a different package manager', async () => {
  const files: Record<string, string> = {
    'index.html': '<script type="module" src="/src/main.ts"></script>',
    'package.json': '{"scripts":{"build":"vite build"},"devDependencies":{"vite":"8.1.5"}}',
    'src/main.ts': 'document.title = "ready"',
  }
  const capture = () => readVersionProgramFiles({ paths: Object.keys(files), read: async name => Buffer.from(files[name]) }, 'index.html')
  confirmBuild.mockClear()
  await expect(buildProgramProjection(await capture(), 'app')).rejects.toThrow('已取消构建')
  expect(confirmBuild).toHaveBeenCalledWith(expect.objectContaining({
    detail: expect.stringContaining('npm install --package-lock=true --offline --ignore-scripts'),
  }))
  files['pnpm-lock.yaml'] = 'lockfileVersion: 9'
  await expect(buildProgramProjection(await capture(), 'app')).rejects.toThrow('pnpm-lock.yaml')
  expect(confirmBuild).toHaveBeenCalledTimes(1)
})

it('keeps ci for a script-only change and offers to relock when the embedded dependencies change', async () => {
  const manifest = { scripts: { build: 'vite build' }, dependencies: { react: '19.2.7' } }
  const files: Record<string, string> = {
    'index.html': '<script type="module" src="/src/main.tsx"></script>',
    'package.json': JSON.stringify(manifest), 'package-lock.json': '{}', 'src/main.tsx': 'export {}',
  }
  const app = await readVersionProgramFiles({ paths: Object.keys(files), read: async name => Buffer.from(files[name]) }, 'index.html')
  const cancelled = (prior: object) => expect(buildProgramProjection(app, 'app', undefined,
    Buffer.from(JSON.stringify(prior)))).rejects.toThrow('已取消构建')
  await cancelled({ ...manifest, scripts: { build: 'vite build --mode staging' } })
  expect(confirmBuild).toHaveBeenLastCalledWith(expect.objectContaining({ detail: expect.stringContaining('npm ci --offline ') }))
  await cancelled({ scripts: manifest.scripts })
  expect(confirmBuild).toHaveBeenLastCalledWith(expect.objectContaining({
    detail: expect.stringContaining('npm install --package-lock=true --offline '),
    buttons: ['离线构建并采用', '取消', '允许联网安装并构建'], cancelId: 1, defaultId: 1,
  }))
})
