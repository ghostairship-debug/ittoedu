// @vitest-environment node
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { ComputeJobService } from '../../src/main/workbench/compute/ComputeJobService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { captureHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { remoteReferenceDiagnostic } from '../../src/main/workbench/htmlImport/remoteHtmlReferences'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { programSession } from '../helpers/glxProgramSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

const vote = (n: number) => 'const finish = ' + n + '; document.querySelector("output").textContent = finish + " 票胜出"'
const entry = '入口.html', script = '规则/vote.js'
const html = '<output></output><script src="规则/vote.js"></script>'
const files = { [entry]: html, [script]: vote(3) }

it('keeps dynamic HTML diagnostic detail and reports remote dependencies after member replacement', async () => {
  const h = await programSession(files)
  const body = patchHtmlAuthoringRecords(html + '<script>document.body.innerHTML = markup; document.querySelector("img").src = window.imageUrl</script>', {})
  for (const [level, code, reference] of [
    ['warning', 'remote-media-preserved', 'https://example.test/logo.png'],
    ['error', 'remote-https-required', 'http://example.test/logo.png'],
  ]) {
    const { version } = await h.file('read', { path: entry })
    const content = body + '<img src="' + reference + '">'
    await h.file('write', { path: entry, mode: 'replace', content, expectedVersion: version })
    const current = await h.file('read', { path: entry })
    const { diagnostics, remoteReferences } = await captureHtmlClosure({ html: current.content, siblingFiles: new Map([[script, Buffer.from(vote(3))]]) })
    expect(diagnostics).toContainEqual(expect.objectContaining({ level: 'warning', code: 'unsupported-dynamic-url-sink' }))
    expect(diagnostics.filter(d => d.code === 'dynamic-html-preserved')).toHaveLength(1)
    expect(remoteReferences.map(remoteReferenceDiagnostic)).toContainEqual(expect.objectContaining({ level, code, reference }))
    const delivery = await compileDelivery(h.snapshot())
    expect(delivery.diagnostics.join(' ')).toContain('example.test')
    expect(delivery.html).toContain('innerHTML')
  }
})

it.each(['patch', 'write'])('applies a %s only to its nested script, keeps the title and rejects a later overlapping change', async verb => {
  const h = await programSession(files)
  const { version } = await h.file('read', { path: script })
  await h.author(entry, '<output>', '<h1>教师新标题</h1><output>')
  const edit = verb === 'patch'
    ? { path: script, oldText: 'finish = 3', newText: 'finish = 7' }
    : { path: script, mode: 'replace', expectedVersion: version, content: vote(7) }
  await h.file(verb, edit)
  expect(h.snapshot().files[script]).toBe(vote(7))
  expect((await h.history('undo')).files[script]).toBe(vote(3))
  await h.history('redo')
  await h.author(script, 'finish = 7', 'finish = 8')
  expect(await h.raw(verb, edit)).toMatchObject({ kind: 'error', code: verb === 'patch' ? 'patch-conflict' : 'version-conflict' })
  const restored = await h.save()
  expect(restored.files[entry]).toBe('<h1>教师新标题</h1>' + html)
  expect(restored.files[script]).toBe(vote(8))
})

it('resolves a nested module in the saved reader and reflects disjoint updates from two authors', async () => {
  const h = await programSession({ [entry]: html.replace('<script ', '<script type="module" '),
    [script]: 'import {finish} from "./result.js";' + vote(3).split(';')[1], '规则/result.js': 'export const finish=3' })
  const { tool } = await h.gateway()
  await h.file('read', { path: script })
  expect(await tool('file.patch', { source: 'project', path: script, oldText: '票胜出', newText: '票当选' }))
    .toMatchObject({ kind: 'read' })
  await h.file('patch', { path: script, oldText: 'finish +', newText: '(finish + 4) +' })
  const reader = await compileDelivery(await h.save())
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(reader.html)
    await page.getByText('7 票当选').waitFor({ timeout: 3500 })
    expect(await page.locator('output').textContent()).toBe('7 票当选')
  } finally { await browser.close() }
}, 15000)

it('feeds the selected current member to a compute job, applies only its chosen text and rejects a stale target', async () => {
  const h = await glxOfficeSession(files)
  const received: { name: string; content: string }[] = []
  const compute = new ComputeJobService({ directory: join(h.root, 'compute'), backend: {
    kind: 'pyodide', availability: async () => ({ available: true }),
    start: async request => {
      for (const input of request.inputs ?? []) received.push({ name: input.name, content: new TextDecoder().decode(input.bytes) })
      return { cancel: async () => true, done: Promise.resolve({
        exitCode: 0, stdout: '', stderr: '', truncated: false, cancelled: false,
        outputs: [{ name: 'next.js', bytes: Buffer.from(vote(7)) },
          { name: entry, bytes: Buffer.from('unrelated') }, { name: 'bad.bin', bytes: new Uint8Array([0xff]) }],
      }) }
    },
  } })
  const images = new ImageGenerationService({ directory: join(h.root, 'images'), provider: { generate: async () => { throw Error('unused') } } })
  h.host.tools.configureHostServices({ compute, jobs: new HostJobService({ compute, images }) })
  const { tool } = await h.gateway()
  const call = async (name: string, input: object) => {
    const response = await tool(name, input)
    if (response.kind !== 'read') throw Error(JSON.stringify(response))
    return response.data as { job: string; version: string; text: string; status: string;
      snapshot: { artifacts: { name: string; source: string }[] } }
  }
  const { version } = await call('file.read', { source: 'project', path: script })
  const { job } = await call('compute.run', { code: 'controlled', projectSources: [script] })
  const { snapshot } = await call('file.read', { source: 'jobs', job, waitMs: 30000 })
  expect(received).toEqual([{ name: script, content: vote(3) }])
  const artifact = (name: string) => call('file.read', { source: 'artifact', sourceId: snapshot.artifacts.find(a => a.name === name)!.source })
  expect(await artifact('bad.bin')).toMatchObject({ status: 'binary' })
  const { text } = await artifact('next.js')
  expect(text).toBe(vote(7))
  const title = '<h1>新标题</h1>'
  await call('file.patch', { source: 'project', path: entry, oldText: '<output>', newText: title + '<output>' })
  const change = { source: 'project', path: script, mode: 'replace', content: text, expectedVersion: version }
  await call('file.write', change)
  expect(h.snapshot().files).toEqual({ [entry]: title + html, [script]: vote(7) })
  await call('file.patch', { source: 'project', path: script, oldText: 'finish = 7', newText: 'finish = 8' })
  expect(await tool('file.write', change)).toMatchObject({ kind: 'error', code: 'version-conflict' })
  expect(h.snapshot().files[script]).toBe(vote(8))
}, 35000)
