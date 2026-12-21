// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { readSourceClosure } from '../../src/main/workbench/projectFiles/sourceClosure'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'
import { portablePrograms } from '../../src/shared/html/modules/portablePrograms'
import { launchTestChromium } from '../helpers/launchTestChromium'

const encode = (text: string) => new TextEncoder().encode(text)

it.each(['progress100%.js', 'foo%20.js'])('keeps the physical entry filename %s literal while compiling', async entry => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-ni04-literal-entry-'))
  try {
    const source = 'export default 42;'
    await fs.writeFile(path.join(root, entry), source)
    const closure = await readSourceClosure({ filename: path.join(root, entry), rootDir: root, text: source, bytes: encode(source) })
    expect(closure.entry).toBe(entry)
    expect([...closure.files.keys()]).toEqual([entry])
    const result = await compileHtmlModules({ entry: closure.entry, files: { [entry]: source } })
    expect(result).toMatchObject({ status: 'ready', artifact: { diagnostics: [] } })
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('captures and compiles an import whose physical filename has a literal percent sign', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-ni04-literal-import-'))
  try {
    const source = `import value from './progress100%.js'; export default value;`
    await fs.writeFile(path.join(root, 'main.js'), source)
    await fs.writeFile(path.join(root, 'progress100%.js'), 'export default 42;')
    const closure = await readSourceClosure({ filename: path.join(root, 'main.js'), rootDir: root, text: source, bytes: encode(source) })
    expect([...closure.files.keys()]).toEqual(['main.js', 'progress100%.js'])
    const result = await compileHtmlModules({ entry: closure.entry,
      files: Object.fromEntries([...closure.files].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)])) })
    expect(result).toMatchObject({ status: 'ready', artifact: { diagnostics: [] } })
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('captures URL pathnames from the current source owner and executes distinct query/fragment module identities', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-ni04-source-'))
  try {
    const source = `import { value, token as plain } from './helper.js';
      import { token as version } from './helper.js?v=1';
      import { token as sameVersion } from './helper.js?v=1';
      import { token as fragment } from './helper.js#section';
      import { extra } from './encoded%20helper.js?cache=ready#part';
      document.body.textContent = String(value + extra);
      document.body.dataset.distinct = String(plain !== version && version !== fragment);
      document.body.dataset.same = String(version === sameVersion);`
    await fs.writeFile(path.join(root, 'main.js'), source)
    await fs.writeFile(path.join(root, 'helper.js'), 'export const value=1; export const token={};')
    await fs.writeFile(path.join(root, 'encoded helper.js'), 'export const extra=2;')
    const closure = await readSourceClosure({ filename: path.join(root, 'main.js'), rootDir: root,
      text: source, bytes: encode(source), currentSource: async filename => filename === await fs.realpath(path.join(root, 'helper.js'))
        ? 'export const value=40; export const token={};' : undefined })
    expect([...closure.files.keys()].sort()).toEqual(['encoded helper.js', 'helper.js', 'main.js'])
    expect(new TextDecoder().decode(closure.files.get('helper.js'))).toContain('value=40')
    const files = Object.fromEntries([...closure.files].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]))
    const result = await compileHtmlModules({ entry: closure.entry, files })
    expect(result).toMatchObject({ status: 'ready', artifact: { diagnostics: [] } })
    const artifact = path.join(root, 'offline.html')
    await fs.writeFile(artifact, await portablePrograms('<script type="module" src="main.js"></script>', files, compileHtmlModules))
    const browser = await launchTestChromium()
    try {
      const page = await browser.newPage()
      await page.context().setOffline(true)
      await page.goto(pathToFileURL(artifact).href)
      expect(await page.evaluate(() => ({ ...document.body.dataset, text: document.body.textContent })))
        .toEqual({ distinct: 'true', same: 'true', text: '42' })
    } finally { await browser.close() }
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it.each(['raw', 'url', 'worker', 'sharedworker', 'inline'])('retains source and reports project-specific ?%s loading during source capture', async flag => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-ni04-loader-'))
  try {
    const source = `import value from './helper.js?${flag}'; export default value;`
    await fs.writeFile(path.join(root, 'main.js'), source)
    await fs.writeFile(path.join(root, 'helper.js'), 'export default 42;')
    const closure = await readSourceClosure({ filename: path.join(root, 'main.js'), rootDir: root, text: source, bytes: encode(source) })
    expect([...closure.files.keys()]).toEqual(['main.js', 'helper.js'])
    expect(closure.diagnostics).toContainEqual(expect.objectContaining({
      level: 'warning', code: 'source-loader', reference: './helper.js?' + flag, message: expect.stringContaining('?' + flag),
    }))
    expect(new TextDecoder().decode(closure.files.get('main.js'))).toBe(source)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('keeps realpath confinement for an encoded URL traversal and a junction outside the authorized root', async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-ni04-root-'))
  const root = path.join(workspace, 'allowed'), outside = path.join(workspace, 'outside')
  try {
    await fs.mkdir(root); await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'helper.js'), 'export const secret=42;')
    await fs.symlink(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    const source = `import './escape/helper.js?v=1'; import './%2e%2e/outside/helper.js#secret'; export default {};`
    await fs.writeFile(path.join(root, 'main.js'), source)
    const currentReads: string[] = []
    const closure = await readSourceClosure({ filename: path.join(root, 'main.js'), rootDir: root, text: source, bytes: encode(source),
      currentSource: async filename => { currentReads.push(filename); return undefined } })
    expect([...closure.files.keys()]).toEqual(['main.js'])
    expect(currentReads).toEqual([])
    const result = await compileHtmlModules({ entry: 'main.js', files: { 'main.js': source } })
    if (result.status !== 'ready') throw new Error('Missing module diagnostics')
    expect(result.artifact.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ severity: 'error', message: expect.stringContaining('本地模块缺失') }),
    ]))
    expect(closure.diagnostics).toHaveLength(2)
  } finally { await fs.rm(workspace, { recursive: true, force: true }) }
})
