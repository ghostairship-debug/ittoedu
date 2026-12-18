// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { readVersionProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import { buildProgramProjection } from '../../src/main/workbench/htmlImport/viteProgram'

const confirmBuild = vi.hoisted(() => vi.fn(async () => ({ response: 1 })))
vi.mock('electron', () => ({ dialog: { showMessageBox: confirmBuild } }))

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
