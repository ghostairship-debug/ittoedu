// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { AI_CAPABILITY_INDEX_RECOMMENDED_BYTES, checkAiCapabilityArtifacts, generateAiCapabilityArtifacts, indexSizeWarning, writeAiCapabilityArtifacts } from '../../scripts/generate-ai-capabilities'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { describeExtensionTools } from '../../src/core/tools/ToolCatalog'
import { createCourseFromHtmlInputSchema, createCourseFromHtmlTool } from '../../src/core/tools/HtmlImportTools'
import { workflowTool } from '../../src/core/tools/WorkflowTools'
import { courseProjectV10Schema } from '../../src/shared/contracts/component-platform/schema'
import { publishedCourseV3Schema } from '../../src/shared/contracts/component-platform/published'
import { builtinComponentSourceKeys } from '../../src/core/components/source/builtinSources'
import { queryCourseAgentCapabilities, type CourseAgentCapabilityData } from '../../src/shared/courseAgentCapabilities'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import { ScopedSkillService } from '../../src/main/workbench/skills/ScopedSkillService'
import { executeSkillList, executeSkillRead } from '../../src/core/tools/SkillTools'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true }))) })
async function directory() {
  const value = await fs.mkdtemp(path.join(tmpdir(), 'guoling-capabilities-v11-')); directories.push(value); return value
}
const nativeRead = (source: string) => source.split(/\r?\n/).map(line => line.length > 2000 ? `${line.slice(0, 2000)}... (line truncated to 2000 chars)` : line).join('\n')

it('publishes the public core and independent extensions with the original schemas and V11/V4/API5 contracts', async () => {
  const generated = await generateAiCapabilityArtifacts()
  const read = (location: string): unknown => JSON.parse(nativeRead(generated.files.get(location)!))
  const core = ordinaryTools.filter(tool => tool.name !== 'ask_user')
  const tools = [
    ...core,
    ...describeExtensionTools().map(({ name, description, schema }) => ({ name, description, inputSchema: schema })),
    { ...createCourseFromHtmlTool, inputSchema: z.toJSONSchema(createCourseFromHtmlInputSchema) },
    workflowTool,
  ]
  const discovery = read('discovery.json') as { tools: { id: string; catalog: string; path: string }[]; protocols: { id: string }[] }
  const ids = (catalog: string) => discovery.tools.filter(entry => entry.catalog === catalog).map(entry => entry.id).sort()
  expect(ids('core')).toEqual(core.map(tool => tool.name).sort())
  expect(ids('service')).toEqual(['delegate.acp', 'delegate.agent', 'delegate.readonly', 'delegate.start', 'image.edit',
    'image.fetch', 'image.generate', 'image.preview', 'image.search', 'mcp.invoke', 'programmatic.execute', 'web.open', 'web.search', 'workflow'])
  expect(ids('extension')).toHaveLength(54)
  expect(discovery.tools.map(tool => tool.id).sort()).toEqual([...new Set(tools.map(tool => tool.name))].sort())
  for (const tool of tools) {
    const entry = discovery.tools.find(item => item.id === tool.name)!
    expect(entry.path).toBe(`tools/${tool.name}.json`)
    expect(read(entry.path)).toMatchObject({ ...tool, catalog: entry.catalog })
  }
  expect(discovery.protocols.map(protocol => protocol.id).sort()).toEqual(['component-api5', 'course-project-v11', 'published-course-v4'])
  expect(read('schemas/course-project-v11.json')).toEqual(z.toJSONSchema(courseProjectV10Schema, { io: 'input' }))
  expect(read('schemas/published-course-v4.json')).toEqual(z.toJSONSchema(publishedCourseV3Schema, { io: 'input' }))
  const runtime = JSON.parse(generated.files.get('protocols/component-api5.json')!) as { apiVersion: number; types: Record<string, string> }
  expect(runtime.apiVersion).toBe(5)
  for (const [source, content] of Object.entries(runtime.types)) expect(content).toBe(await fs.readFile(source, 'utf8'))
  expect(read('component-catalog.snapshot.json')).toMatchObject({ status: 'runtime-discovery', builtinSourceKeys: [...builtinComponentSourceKeys].sort() })
  const index = read('index.json') as { protocols: unknown; surfaces: string[] }
  expect(index.protocols).toMatchObject({ project: { version: 11 }, published: { version: 4 }, component: { version: 5 } })
  expect(index.surfaces).toEqual(['slide', 'flow', 'spatial'])
  const program = queryCourseAgentCapabilities(JSON.parse(generated.capabilityBundle) as CourseAgentCapabilityData,
    { ids: ['project.apply'], surface: 'program', owner: 'instance', detail: 'full' })
  expect(program.total).toBe(1)
  expect(program.entries[0]).toMatchObject({ catalog: 'extension' })
  expect(program.cards![0]!.content?.description).toContain('program.set')
})

it('serves complete scoped cards from the generated offline CLI and rejects stale discovery while keeping actual method resources', async () => {
  const generated = await generateAiCapabilityArtifacts(), root = await directory()
  await writeAiCapabilityArtifacts(root, generated)
  const data = JSON.parse(generated.capabilityBundle) as CourseAgentCapabilityData
  const run = promisify(execFile)
  const actual = await run(process.execPath, [path.join(root, 'query.mjs'), '--id', 'object.update', '--surface', 'slide', '--owner', 'instance'])
  expect(JSON.parse(actual.stdout)).toEqual(queryCourseAgentCapabilities(data, { ids: ['object.update'], surface: 'slide', owner: 'instance', detail: 'full' }).cards![0])
  await expect(run(process.execPath, [path.join(root, 'query.mjs'), '--semanticVersion', 'stale'])).rejects.toThrow()
  const manifest = JSON.parse(generated.files.get('skills/manifest.json')!) as { skills: { name: string; path: string; references: string[] }[] }
  expect(manifest.skills.length).toBeGreaterThan(0)
  for (const skill of manifest.skills) for (const location of [skill.path, ...skill.references]) {
    const relative = location.slice(`skills/${skill.name}/`.length)
    expect(generated.files.get(location)).toBe(await fs.readFile(path.join('.agents', 'skills', skill.name, relative), 'utf8'))
  }
  expect(indexSizeWarning({ authoredContent: 'x'.repeat(AI_CAPABILITY_INDEX_RECOMMENDED_BYTES) })).toContain('完整能力仍正常生成')
})

it('detects missing, stale and extra persisted capabilities without altering them, and deterministically repairs generated outputs', async () => {
  const generated = await generateAiCapabilityArtifacts(), second = await generateAiCapabilityArtifacts(), root = await directory()
  expect(Object.fromEntries(second.files)).toEqual(Object.fromEntries(generated.files))
  expect(second.capabilityBundle).toBe(generated.capabilityBundle)
  await writeAiCapabilityArtifacts(root, generated)
  await expect(checkAiCapabilityArtifacts(root, generated)).resolves.toBeUndefined()
  await fs.unlink(path.join(root, 'index.json'))
  await fs.writeFile(path.join(root, 'tools/object.update.json'), '{"stale":true}\n')
  await fs.writeFile(path.join(root, 'tools/skills.read.json'), '{}\n')
  await expect(checkAiCapabilityArtifacts(root, generated)).rejects.toThrow(/缺失 index.json[\s\S]*能力生成物过期 tools\/object.update.json[\s\S]*多余 tools\/skills.read.json/)
  expect(await fs.readFile(path.join(root, 'tools/object.update.json'), 'utf8')).toBe('{"stale":true}\n')
  expect(await fs.readFile(path.join(root, 'tools/skills.read.json'), 'utf8')).toBe('{}\n')
  await writeAiCapabilityArtifacts(root, generated)
  await expect(checkAiCapabilityArtifacts(root, generated)).resolves.toBeUndefined()
  await expect(fs.stat(path.join(root, 'tools/skills.read.json'))).rejects.toThrow()
})

// These are the shipped consumer inputs, not a second generated copy in a temporary directory.
it('keeps persisted discovery and bundled GUI/Agent Skill consumers aligned with the current sources', async () => {
  const generated = await generateAiCapabilityArtifacts()
  await checkAiCapabilityArtifacts(path.resolve('artifacts/ai-capabilities'), generated)
  const capabilitySource = await fs.readFile('src/shared/generated/courseAgentCapabilities.json', 'utf8')
  const skillSource = await fs.readFile('src/shared/generated/bundledSkills.json', 'utf8')
  expect(capabilitySource).toBe(generated.capabilityBundle)
  expect(skillSource).toBe(generated.bundledSkillBundle)

  const bundle = JSON.parse(skillSource)
  const service = new ScopedSkillService(new BundledSkillService(bundle), async () => [])
  const catalog = bundle.manifest.skills.map(({ name, description }: { name: string; description: string }) => ({ name, description }))
  // The desktop menu asks this same service for roots, without creating a model run.
  expect(await service.catalogForRoots([])).toEqual({ entries: catalog, warnings: [] })
  expect(await executeSkillList(service, 's1-consumer-check', {})).toMatchObject({ kind: 'read', data: { entries: catalog, warnings: [] } })
  for (const resource of ['SKILL.md', 'references/creation-method.md']) {
    expect(await executeSkillRead(service, { skill: 'orchestrate-courseware', path: resource, limit: 64_000 }, 's1-consumer-check'))
      .toMatchObject({ kind: 'read', data: { status: 'read', content: await fs.readFile(`.agents/skills/orchestrate-courseware/${resource}`, 'utf8'), truncated: false } })
  }
  const persisted = JSON.parse(capabilitySource) as CourseAgentCapabilityData
  const card = (id: string) => queryCourseAgentCapabilities(persisted, { ids: [id], detail: 'full' }).cards![0]!.content
  expect(() => card('skills.read')).toThrow('未知能力 ID')
  expect(card('file.read')).toMatchObject({ ...ordinaryTools.find(tool => tool.name === 'file.read'), catalog: 'core' })
  const definition = card('course.createFromHtml')
  expect(definition).toMatchObject({ catalog: 'extension', description: createCourseFromHtmlTool.description,
    inputSchema: z.toJSONSchema(createCourseFromHtmlInputSchema) })
  expect(definition.inputSchema).toMatchObject({ properties: { path: { description: expect.stringContaining('输出目录') } } })
  const source = await fs.readFile('.agents/skills/build-courseware-project/SKILL.md', 'utf8')
  const example = JSON.parse(/```json\r?\n([^`]+)```/.exec(source)![1]!)
  expect(example.path).toBe('D:/课例')
  expect(example.name).toBe('斜抛运动')
})
