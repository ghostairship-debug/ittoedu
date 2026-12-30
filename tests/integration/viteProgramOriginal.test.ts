// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as processes from '../../src/main/workbench/localProjectProcess'
import { readVersionProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import { buildProgramProjection } from '../../src/main/workbench/htmlImport/viteProgram'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'

const confirmBuild = vi.hoisted(() => vi.fn(async () => ({ response: 1 })))
vi.mock('electron', () => ({ dialog: { showMessageBox: confirmBuild } }))

it.runIf(process.platform === 'win32')('captures one Vite original and version for both Windows entry spellings', async () => {
  const files = new Map(Object.entries({
    'App/INDEX.HTML': '<link rel="canonical" href="./index.html"><script type="module" src="/src/main.ts"></script>',
    'App/package.json': '{"scripts":{"build":"vite build"}}',
    'App/src/main.ts': 'export {}',
    'App/src/unused.ts': 'export const draft = 1',
    'App/vite.config.ts': 'export default {}',
  }))
  const revision = { paths: [...files.keys()], read: async (name: string) => Buffer.from(files.get(name)!) }
  const capture = async () => {
    const upper = await readVersionProgramFiles(revision, 'App/INDEX.HTML')
    const lower = await readVersionProgramFiles(revision, 'App/index.html')
    expect(upper.vite).toBe(true)
    expect(upper.paths).toEqual([...files.keys()].slice(1).sort())
    expect(lower.siblingFiles).toEqual(upper.siblingFiles)
    expect(lower.version).toBe(upper.version)
    return upper.version
  }
  const first = await capture()
  files.set('App/vite.config.ts', 'export default { base: "./" }')
  expect(await capture()).not.toBe(first)
})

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

it('captures Vite module URL assets and worker dependencies from the selected revision', async () => {
  const files = new Map(Object.entries({
    'site/index.html': '<script type="module" src="/app/main.ts"></script>',
    'site/package.json': '{"scripts":{"build":"vite build"}}',
    'site/app/main.ts': `const logo = new URL("../art/blue%20logo.svg#icon", import.meta.url)
      new Worker(new URL("./draw.ts", import.meta.url), { type: "module" })
      new SharedWorker(new URL("./shared.ts", import.meta.url), { type: "module" })
      const download = new URL("./download.ts", import.meta.url)
      function preview(Worker) { return new Worker(new URL("./example.ts", import.meta.url)) }
      function local(URL) { return new URL("../art/other.svg", import.meta.url) }`,
    'site/app/draw.ts': 'import "./palette"',
    'site/app/palette.ts': 'import { Color } from "three"; export const color = new Color("blue")',
    'site/app/shared.ts': 'import "@kit/messaging/client"',
    'site/app/download.ts': 'import "download-only"',
    'site/app/example.ts': 'import "example-only"',
    'site/src/unused.ts': 'new Worker(new URL("./old.ts", import.meta.url))',
    'site/src/old.ts': 'import "unused-only"',
    'site/art/blue logo.svg': '<svg/>',
  }))
  const paths = [...files.keys(), 'site/art/other.svg', 'site/app/unused.ts']
  const capture = () => readVersionProgramFiles({ paths, read: async name => Buffer.from(files.get(name)!) }, 'site/index.html')
  const first = await capture()
  expect(first.paths).toEqual([...files.keys()].slice(1).sort())
  expect(first.imports?.sort()).toEqual(['@kit/messaging', 'three'])
  files.set('site/art/blue logo.svg', '<svg><circle/></svg>')
  expect((await capture()).version).not.toBe(first.version)
})

it('retains responsive and inline image dependencies without taking ordinary hyperlinks', async () => {
  const files = new Map(Object.entries({
    'site/index.html': `<script type="module">export {}</script>
      <picture><source srcset="./art/mobile.webp 1x, ./art/large.webp 2x"><img srcset="/art/default.png 1x"></picture>
      <div style="background:url('./art/tile.png')"></div>
      <style>body { background-image: image-set("./art/wide.webp" 2x) }</style>
      <svg><image href="./art/flag.svg#icon"/></svg><a href="./art/notes.html">Notes</a>`,
    'site/package.json': '{"scripts":{"build":"vite build"}}',
    'site/art/mobile.webp': 'mobile', 'site/art/large.webp': 'large', 'site/art/default.png': 'default',
    'site/art/tile.png': 'tile', 'site/art/wide.webp': 'wide', 'site/art/flag.svg': '<svg/>',
  }))
  const paths = [...files.keys(), 'site/art/notes.html']
  const result = await readVersionProgramFiles({ paths, read: async name => Buffer.from(files.get(name)!) }, 'site/index.html')
  expect(result.paths).toEqual([...files.keys()].slice(1).sort())
})

it('collects real Vite glob imports and configured author files in the selected revision only', async () => {
  const files = new Map(Object.entries({
    'site/index.html': '<script type="module" src="/app/main.ts"></script>',
    'site/package.json': '{"scripts":{"build":"vite build"}}',
    'site/tsconfig.json': `{
      // Unused author modules are part of this project.
      "include": ["app/**/*.ts"], "exclude": ["app/archive"], "files": ["extra/manual.ts"],
    }`,
    'site/app/main.ts': `const payloads = import.meta.glob('./payloads/*.json', { eager:true, import:'default' })
      const modules = import.meta.glob<string>(['/routes/**/*.ts', '!/routes/old/**'])
      const hint = "import.meta.glob('/other/*.ts')"
      // import.meta.glob('./*.md')
    `,
    'site/app/payloads/current.json': '{"count":5}',
    'site/app/unused/backup.ts': 'export const later = 1',
    'site/extra/manual.ts': 'export {}',
    'site/routes/start.ts': 'import "../local/bytes.dat?url"',
    'site/local/bytes.dat': 'raw',
  }))
  const paths = [...files.keys(), 'site/app/archive/obsolete.ts', 'site/app/notes.md', 'site/other/hint.ts',
    'site/app/payloads/notes.txt', 'site/app/payloads/credentials.json', 'site/extra/unrelated.ts',
    'site/routes/old/unused.ts', 'site/routes/.hidden.ts', 'site/routes/private/user.ts', 'routes/foreign.ts']
  const capture = () => readVersionProgramFiles({ paths, read: async name => Buffer.from(files.get(name)!) }, 'site/index.html')
  const first = await capture()
  expect(first.paths).toEqual([...files.keys()].slice(1).sort())
  files.set('site/app/payloads/current.json', '{"count":6}')
  expect((await capture()).version).not.toBe(first.version)
})

it('keeps directory includes to configured source types and reports references outside the Vite project', async () => {
  const files = new Map(Object.entries({
    'site/index.html': '<script type="module">import.meta.glob("../shared/*.ts")</script>',
    'site/package.json': '{"scripts":{"build":"vite build"}}',
    'site/tsconfig.json': '{"include":["ui"],"files":["../shared/next.ts"],"compilerOptions":{"allowJs":true}}',
    'site/ui/next.tsx': 'export {}',
    'site/ui/legacy/view.js': 'export {}',
  }))
  const paths = [...files.keys(), 'site/ui/people.csv', 'site/ui/notes.json', 'shared/next.ts']
  const capture = await readVersionProgramFiles({ paths, read: async name => Buffer.from(files.get(name)!) }, 'site/index.html')
  expect(capture.paths).toEqual([...files.keys()].slice(1).sort())
  expect(capture.notices).toEqual(expect.arrayContaining([expect.stringContaining('../shared/*.ts'), expect.stringContaining('../shared/next.ts')]))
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

it('offers one offline locked build for an imported missing package and keeps the existing Vite command available', async () => {
  const local = await mkdtemp(join(tmpdir(), 'vite-partial-'))
  const manifest = { scripts: { build: 'vite build' }, devDependencies: { vite: '8.1.5' }, dependencies: { '@kit/ui': '1.0.0' } }
  const files: Record<string, string> = {
    'index.html': '<script type="module" src="/src/main.ts"></script>',
    'package.json': JSON.stringify(manifest),
    'package-lock.json': JSON.stringify({ packages: {
      'node_modules/vite': { version: '8.1.5' }, 'node_modules/@kit/ui': { version: '1.0.0' },
    } }),
    'src/main.ts': 'import "./panel"',
    'src/panel.tsx': 'import "@kit/ui/button"',
  }
  const run = async (response: number) => {
    confirmBuild.mockClear().mockResolvedValueOnce({ response })
    const input = await readVersionProgramFiles({ paths: Object.keys(files), read: async name => Buffer.from(files[name]) }, 'index.html')
    return buildProgramProjection(input, 'app', local)
  }
  const launch = vi.spyOn(processes, 'startProjectProcess').mockImplementation(() => { throw new Error('stop before launch') })
  try {
    const bin = join(local, 'node_modules/vite/bin')
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, 'vite.js'), '')
    await expect(run(1)).rejects.toThrow('已取消构建')
    expect(launch).not.toHaveBeenCalled()
    expect(confirmBuild).toHaveBeenCalledWith(expect.objectContaining({
      detail: expect.stringContaining('缺少 @kit/ui'), defaultId: 1, cancelId: 1,
      buttons: ['离线构建并采用', '取消', '使用已安装的依赖构建'],
    }))
    await expect(run(0)).rejects.toThrow('stop before launch')
    expect(confirmBuild).toHaveBeenCalledTimes(1)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(launch).toHaveBeenCalledWith(expect.not.stringContaining(local), 'npm',
      ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'])
    await expect(run(2)).rejects.toThrow('stop before launch')
    expect(launch).toHaveBeenCalledTimes(2)
    expect(launch.mock.calls[1][2].slice(0, 3)).toEqual(['run', 'build', '--'])

    const unchanged = async () => {
      await expect(run(1)).rejects.toThrow('已取消构建')
      expect(confirmBuild).toHaveBeenCalledWith(expect.objectContaining({ buttons: ['构建并采用', '取消'] }))
    }
    files['src/main.ts'] = 'import type { Button } from "@kit/ui"'
    await unchanged() // The unused panel is still captured but is not part of this build.
    files['src/main.ts'] = 'new Worker(new URL("./draw.ts", import.meta.url), { type: "module" })'
    files['src/draw.ts'] = 'import "./panel"'
    await expect(run(1)).rejects.toThrow('已取消构建')
    expect(confirmBuild).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining('缺少 @kit/ui') }))
    files['src/main.ts'] = 'import "./panel"'
    files['package.json'] = JSON.stringify({ ...manifest, packageManager: 'pnpm@10' })
    await unchanged()
    files['package.json'] = JSON.stringify(manifest)
    await mkdir(join(local, 'node_modules/@kit/ui'), { recursive: true })
    await unchanged()
  } finally {
    launch.mockRestore()
    await rm(local, { recursive: true, force: true })
  }
})
