// @vitest-environment node
import { beforeAll, expect, it } from 'vitest'
import { build } from 'esbuild'
import { compileFunction, constants } from 'node:vm'
import { JSDOM } from 'jsdom'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import type { createSortComponentPackage } from '../../src/core/course/courseRecipeEdits'
import { RECIPE_SUPPORT_ID } from '../../src/core/course/courseRecipeRuntimeSource'
import { prepareComponentLibraryInsertion } from '../../src/core/components/library'
import { exportComponentLibraryArchive, importComponentLibraryArchive } from '../../src/core/components/library/archive'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { componentCompilationInput } from '../../src/core/components/compilation/componentCompilationInput'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { ComponentPlatformRuntime } from '../../src/player/components/ComponentPlatformRuntime'
import type { ComponentRuntimeImplementation, JsonObject } from '../../src/shared/contracts/component-platform'

let factory: typeof createSortComponentPackage
beforeAll(async () => {
  // Exercise the factory after production identifier minification, where
  // Function#toString no longer preserves its original declaration name.
  const bundled = await build({ entryPoints: ['src/core/course/courseRecipeEdits.ts'], bundle: true, write: false,
    platform: 'browser', target: 'es2022', minify: true, format: 'iife', globalName: 'RecipeBuildProbe' })
  factory = (new Function(bundled.outputFiles[0]!.text + ';return RecipeBuildProbe;')() as { createSortComponentPackage: typeof factory }).createSortComponentPackage
})
const load = compileFunction('return import(url)', ['url'], { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })
const importSource = (source: string): Promise<Record<string, unknown>> => load('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
const variable: JsonObject = { mode: 'variable', min: 0, max: 1, step: .1, value: .4, multiplier: 3, resultUnit: 'units', stateKey: 'strength' }

it('exports a self-contained saved parser from the minified product factory and retains field-specific validation', async () => {
  const entry = factory(variable), implementation = entry.definitions[RECIPE_SUPPORT_ID].implementation
  if (implementation.kind !== 'source' || typeof implementation.source !== 'string') throw new Error('Expected editable inline support Source')
  const saved = await importSource(implementation.source)
  const parse = saved.parseRecipeData as (value: unknown, mechanism: string) => unknown
  expect(typeof parse).toBe('function')
  expect(parse(variable, 'variable')).toEqual(variable)
  expect(() => parse({ ...variable, value: 'broken' }, 'variable')).toThrow('data.value 应为有限数值')
  expect(() => factory({ mode: 'choice', options: 'A/B', correct: 0 })).toThrow('data.options 应为数组')
  expect(() => parse({ mode: 'choice', options: 'A/B', correct: 0 }, 'choice')).toThrow('data.options 应为数组')
})

it('cold-opens the saved recipe dependency closure and executes its real state binding without modifying author data', async () => {
  const entry = importComponentLibraryArchive(exportComponentLibraryArchive(factory(variable))).entry
  const project = createBlankCourseProjectV10('Minified recipe closure')
  const insertion = prepareComponentLibraryInsertion(project, entry, { container: { kind: 'surface', surfaceId: project.rootIds[0] }, index: 0 })
  const driver = new CourseV10Driver(), initial = driver.apply({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, insertion.command)
  const reopened = driver.load(driver.serialize(initial))
  if (reopened.kind !== 'course-v10') throw new Error('Expected a saved course')
  const before = structuredClone(reopened), instance = reopened.project.instances[insertion.rootIds[0]]
  expect(instance.stateBindings).toEqual({ value: 'strength' })
  expect(instance.data).not.toHaveProperty('stateKey')
  const dom = new JSDOM('<!doctype html><div id="recipe"></div>'), root = dom.window.document.getElementById('recipe')!
  const compiler = createEsbuildComponentCompiler(), reports: string[] = []
  const world = new ComponentPlatformRuntime('saved-recipe-closure', { report: message => reports.push(message),
    resolveSource: async implementation => {
      const compiled = await compiler.compile(componentCompilationInput(reopened.project, implementation, reopened.resources))
      if (compiled.status !== 'ready') throw new Error(JSON.stringify(compiled.diagnostics))
      const module = await importSource(compiled.artifact.code)
      return { implementation: module.default as ComponentRuntimeImplementation }
    } })
  try {
    world.bind(instance.id, root); await world.sync(reopened.project, reopened.resources)
    expect(root.querySelector('[data-variable-result]')?.textContent).toBe('1.2 units')
    expect(world.getState('strength')).toBe(.4)
    const input = root.querySelector<HTMLInputElement>('input[type="range"]')!
    input.value = '.7'; input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    expect(root.querySelector('[data-variable-result]')?.textContent).toBe('2.1 units')
    expect(world.getState('strength')).toBe(.7)
    world.setState('strength', .2)
    expect(root.querySelector('[data-variable-result]')?.textContent).toBe('0.6 units')
    expect(reopened).toEqual(before)
    expect(world.runtimeDiagnostics()).toEqual([])
    expect(reports).toEqual([])
  } finally { await world.dispose(); dom.window.close() }
})
