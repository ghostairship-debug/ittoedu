// @vitest-environment node
import { expect, it } from 'vitest'
import { ReaderSources } from '../../src/core/delivery/html'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { glxImportMapBindings } from '../../src/core/v2/glxSitePath'

it('bundles sibling GLX JSON imports with runtime options, retaining the static instance and rejection behavior', async () => {
  const owner = 'web/coast/index.html', path = 'web/coast/assets/app.js'
  const code = `import original from './data.json' with { type: 'json' }
    const options = { get with() { ++reads; return { get type() { ++reads; return 'json' } } } }
    let reads = 0
    consumer.count = async () => {
      const { default: current } = await import('./data.json', options)
      const stopped = await import('./data.json', { get with() { throw new Error('cancelled') } }).catch(e => e.message)
      const invalid = { with: { type: 'other' } }
      const rejected = await import('./data.json', invalid).catch(() => true)
      return [current.species, current.count + 2, original === current, reads, stopped, rejected]
    }`
  const project = modelToProjectData(createGlxModel({ title: '候鸟记录', entry: owner, files: {
    [owner]: Buffer.from('<script type="module" src="./assets/app.js"></script>'),
    [path]: Buffer.from(code),
    'web/coast/assets/data.json': Buffer.from('{"species":"白鹭","count":21}'),
    'web/lake/assets/data.json': Buffer.from('{"species":"灰鹤","count":43}'),
  } }))
  const reader = await new ReaderSources(project).scripts(new Map([[0, { path, loader: 'js' }]]), undefined, { owner, workbookResponse: false })
  const consumer = {} as { count(): Promise<unknown> }
  new Function('consumer', reader.code.get(0)!)(consumer)
  await expect(consumer.count()).resolves.toEqual(['白鹭', 23, true, 2, 'cancelled', true])
  expect(project.files[path]).toBe(code)
})

it.each(['birds', 'birds.json'])('loads GLX JSON through the HTML import map alias %s in a nested script', async alias => {
  const owner = 'web/coast/index.html', path = 'web/coast/scripts/app.js'
  const html = `<script type="importmap">{"imports":{"${alias}":"./assets/data.json"}}</script>
    <script type="module" src="./scripts/app.js"></script>`
  const code = `import known from '${alias}' with { type: 'json' }
    const options = { with: { type: 'json' } }
    consumer.label = known.species
    consumer.count = async () => (await import('${alias}', options)).default.count`
  const project = modelToProjectData(createGlxModel({ title: '候鸟记录', entry: owner, files: {
    [owner]: Buffer.from(html), [path]: Buffer.from(code),
    'web/coast/assets/data.json': Buffer.from('{"species":"白鹭","count":21}'),
  } }))
  const reader = await new ReaderSources(project).scripts(new Map([[0, { path, loader: 'js' }]]),
    { document: owner, bindings: glxImportMapBindings(html) }, { owner, workbookResponse: false })
  const consumer = {} as { label: string; count(): Promise<number> }
  new Function('consumer', reader.code.get(0)!)(consumer)
  expect(consumer.label).toBe('白鹭')
  await expect(consumer.count()).resolves.toBe(21)
})
