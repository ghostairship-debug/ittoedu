// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { componentCompilationInput } from '../../src/core/components/compilation/componentCompilationInput'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { testContainerInstance } from '../helpers/glxWorkFixture'

it('keeps explicit HTML readers and omits unused drafts only for the built-in Web renderer', async () => {
  const project = createBlankCourseProjectV10('Reader copy')
  const web = await loadBuiltinComponentSource('guoling.html-program')
  if (!web?.source) throw new Error('Expected a bundled Web source')
  project.definitions.web = { id: 'web', role: 'content', professionalBuiltinKey: 'guoling.html-program',
    implementation: { ...web, resourceBindings: { 'readme': 'help' } } }
  project.instances.web = { id: 'web', definitionId: 'web',
    data: { html: '<iframe src="cw-resource:sheet"></iframe>', resourceBindings: { 'cw-resource:sheet': 'current' } } }
  testContainerInstance(project, 0).childIds = ['web']
  const assetBytes: Record<string, Uint8Array> = {}
  for (const id of ['draft', 'current', 'help']) {
    project.assets[id] = { id, path: 'assets/' + id + '.html', mimeType: 'text/html' }
    assetBytes[id] = Buffer.from('<body>' + id + '</body>')
  }
  const compilation = new InMemoryComponentCompilation(createEsbuildComponentCompiler())
  const publish = async () => (await buildPublishedCourseV4({ project, assetBytes }, { compilation })).payload.assets
  expect(Object.keys(await publish())).toEqual(['current', 'help'])
  expect(project.assets.draft).toBeDefined()

  // A professional identity does not constrain custom renderer behavior.
  project.instances.web.implementationOverride = { kind: 'source', language: 'javascript',
    source: 'export default {mount(ctx){ctx.root.textContent=ctx.resources.url(ctx.instance.data.name)}}' }
  project.instances.web.data = { name: 'draft' }
  expect((await publish()).draft.url).toMatch(/^data:text\/html/)
})

it('delivers executable dependency closures without editor maps and preserves the author cache and snapshot', async () => {
  const project = createBlankCourseProjectV10('Source delivery')
  project.definitions.logic = { id: 'logic', role: 'mixed', implementation: { kind: 'source', language: 'javascript',
    source: 'export const calculate = value => value * 7;' } }
  const source = { kind: 'source' as const, language: 'javascript' as const,
    source: "import {calculate} from './logic'; export default {mount(context){context.root.textContent=String(calculate(context.instance.data.value)); return {update(next){context.root.textContent=String(calculate(next.data.value))},dispose(){}}}}",
    moduleBindings: { './logic': 'logic' } }
  project.definitions.view = { id: 'view', role: 'content', implementation: source }
  project.instances.one = { id: 'one', definitionId: 'view', data: { value: 6 } }
  project.instances.two = { id: 'two', definitionId: 'view', data: { value: 9 } }
  testContainerInstance(project, 0).childIds = ['one', 'two']
  const before = structuredClone(project), compiler = new InMemoryComponentCompilation(createEsbuildComponentCompiler())
  const input = componentCompilationInput(project, source, { assets: {}, components: {} })
  const editor = await compiler.compile(input)
  expect(editor.status).toBe('ready')
  if (editor.status !== 'ready') throw new Error('Author compiler unavailable')
  expect(editor.artifact.code).toContain('sourceMappingURL=')
  const result = await buildPublishedCourseV4({ project, assetBytes: {} }, { compilation: compiler })
  expect(result.diagnostics).toEqual([])
  const delivered = result.payload.definitions.view.implementation
  if (delivered.kind !== 'source' || !delivered.compiled) throw new Error('Missing delivery Source')
  expect(delivered.compiled.code).not.toContain('sourceMappingURL=')
  expect(delivered.compiled.code.length).toBeLessThan(editor.artifact.code.length)
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(delivered.compiled.code).toString('base64')}`)
  const first = { textContent: '' }, second = { textContent: '' }
  const mounted = runtime.default.mount({ root: first, instance: project.instances.one })
  runtime.default.mount({ root: second, instance: project.instances.two })
  expect([first.textContent, second.textContent]).toEqual(['42', '63'])
  mounted.update({ data: { value: 8 } })
  expect([first.textContent, second.textContent]).toEqual(['56', '63'])
  expect(project).toEqual(before)
  const editorAgain = await compiler.compile(input)
  expect(editorAgain.cacheHit).toBe(true)
  expect(editorAgain.status === 'ready' && editorAgain.artifact.code).toBe(editor.artifact.code)
})
