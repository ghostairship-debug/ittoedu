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
import { describeExtensionTools, describeInput } from '../../src/core/tools/ToolCatalog'
import { loadToolsDefinition } from '../../src/core/tools/ToolRegistration'
import { workflowTool } from '../../src/core/tools/WorkflowTools'
import { projectDocumentSchemas } from '../../src/core/v2/guolingProject'
import { projectEditInputSchema } from '../../src/core/v2/projectEdit'
import { queryCourseAgentCapabilities, type CourseAgentCapabilityData } from '../../src/shared/courseAgentCapabilities'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import { ScopedSkillService } from '../../src/main/workbench/skills/ScopedSkillService'
import { executeSkillList, executeSkillRead } from '../../src/core/tools/SkillTools'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true }))) })
async function directory() {
  const value = await fs.mkdtemp(path.join(tmpdir(), 'guoling-capabilities-glx-')); directories.push(value); return value
}
const nativeRead = (source: string) => source.split(/\r?\n/).map(line => line.length > 2000 ? `${line.slice(0, 2000)}... (line truncated to 2000 chars)` : line).join('\n')

it('publishes all 12 ordinary tools, active extensions and the four GLX documents with their actual schemas', async () => {
  const generated = await generateAiCapabilityArtifacts()
  const read = (location: string): unknown => JSON.parse(nativeRead(generated.files.get(location)!))
  const tools = [
    ...ordinaryTools,
    ...describeExtensionTools().map(({ name, description, schema }) => ({ name, description, inputSchema: schema })),
    loadToolsDefinition, workflowTool,
  ]
  const discovery = read('discovery.json') as { tools: { id: string; catalog: string; path: string }[]; protocols: { id: string }[] }
  const desktop = read('protocols/desktop-nodes.json') as { nodes: Record<string, object> }
  expect(Object.keys(desktop.nodes.author).sort()).toEqual(['image', 'patch', 'read', 'sound', 'speak', 'write'])
  expect(Object.keys(desktop.nodes.author_check).sort()).toEqual(['patch', 'write'])
  expect(Object.keys(desktop.nodes.author_repeat)).toEqual(['observe'])
  expect(Object.keys(desktop.nodes.visual_review).sort()).toEqual(['observe', 'read'])
  expect(desktop.nodes.main_session).toHaveProperty('review_visual')
  expect(desktop.nodes.main_session).not.toHaveProperty('write')
  expect(desktop.nodes.final_reply).toEqual({})
  const ids = (catalog: string) => discovery.tools.filter(entry => entry.catalog === catalog).map(entry => entry.id).sort()
  expect(ids('core')).toHaveLength(12)
  expect(ids('core')).toEqual(ordinaryTools.map(tool => tool.name).sort())
  expect(ids('service')).toEqual(['delegate.acp', 'delegate.agent', 'delegate.readonly', 'delegate.start', 'image.edit',
    'image.fetch', 'image.generate', 'image.preview', 'image.search', 'mcp.invoke', 'media.discover', 'media.start',
    'programmatic.execute', 'tools.load', 'web.open', 'web.search', 'workflow'])
  expect(ids('extension')).toContain('project.edit')
  expect(ids('extension')).toContain('office.importPptx')
  expect(discovery.tools.map(tool => tool.id).sort()).toEqual([...new Set(tools.map(tool => tool.name))].sort())
  for (const tool of tools) {
    const entry = discovery.tools.find(item => item.id === tool.name)!
    expect(entry.path).toBe(`tools/${tool.name}.json`)
    expect(read(entry.path)).toMatchObject({ ...tool, catalog: entry.catalog })
  }
  expect(read('tools/project.edit.json')).toMatchObject({ inputSchema: describeInput(projectEditInputSchema) })
  expect(read('tools/ask_user.json')).toMatchObject({ invocation: expect.stringContaining('内置会话') })
  expect(read('tools/workflow.json')).toMatchObject({ invocation: expect.stringContaining('软件并行生成独立文件') })
  expect(discovery.protocols.map(protocol => protocol.id).sort()).toEqual(['glx-v2-bindings', 'glx-v2-canvas', 'glx-v2-deck', 'glx-v2-manifest'])
  for (const [name, schema] of Object.entries(projectDocumentSchemas)) {
    expect(read(`schemas/glx-v2-${name}.json`)).toEqual(z.toJSONSchema(schema, { io: 'input', reused: 'ref' }))
  }
  const index = read('index.json') as { protocols: { project: { version: number; schemas: Record<string, string> } } }
  expect(index.protocols.project.version).toBe(2)
  expect(Object.values(index.protocols.project.schemas).sort()).toEqual(discovery.protocols.map(({ id }) => `schemas/${id}.json`).sort())
  for (const location of ['tools/project.apply.json', 'tools/course.createFromHtml.json', 'tools/object.update.json',
    'tools/asset.search.json', 'protocols/component-api5.json', 'component-catalog.snapshot.json']) expect(generated.files.has(location)).toBe(false)
})

it('serves complete scoped cards from the generated offline CLI and rejects stale discovery while keeping actual method resources', async () => {
  const generated = await generateAiCapabilityArtifacts(), root = await directory()
  await writeAiCapabilityArtifacts(root, generated)
  const data = JSON.parse(generated.capabilityBundle) as CourseAgentCapabilityData
  const run = promisify(execFile)
  const actual = await run(process.execPath, [path.join(root, 'query.mjs'), '--id', 'project.edit', '--operation', 'page.update',
    '--surface', 'page', '--owner', 'project', '--carrier', 'glx-v2'])
  const card = JSON.parse(actual.stdout)
  expect(card).toEqual(queryCourseAgentCapabilities(data, { ids: ['project.edit'], operation: 'page.update',
    surface: 'page', owner: 'project', carrier: 'glx-v2', detail: 'full' }).cards![0])
  expect(card.content.inputSchema.properties.operations.items.oneOf).toMatchObject([{ properties: { op: { const: 'page.update' } } }])
  expect(JSON.stringify(card.content.inputSchema)).not.toContain('page.remove')
  const byOperation = await run(process.execPath, [path.join(root, 'query.mjs'), '--operation', 'page.update', '--summary'])
  expect(JSON.parse(byOperation.stdout)).toMatchObject({ total: 1, entries: [{ id: 'project.edit' }] })
  const missing = { ...data, files: { ...data.files } }
  delete missing.files['tools/project.edit.json']
  expect(() => queryCourseAgentCapabilities(missing, { ids: ['project.edit'], operation: 'page.update' })).toThrow('能力资源缺失')
  expect(queryCourseAgentCapabilities(data, { ids: ['project.edit'], surface: 'slide', owner: 'instance', carrier: 'component' }).total).toBe(1)
  expect(queryCourseAgentCapabilities(data, { ids: ['project.edit'], carrier: 'office' }).total).toBe(0)
  await expect(run(process.execPath, [path.join(root, 'query.mjs'), '--id', 'project.edit', '--operation', 'program.set'])).rejects.toThrow()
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
  await fs.writeFile(path.join(root, 'tools/project.edit.json'), '{"stale":true}\n')
  await fs.writeFile(path.join(root, 'tools/skills.read.json'), '{}\n')
  await expect(checkAiCapabilityArtifacts(root, generated)).rejects.toThrow(/缺失 index.json[\s\S]*能力生成物过期 tools\/project.edit.json[\s\S]*多余 tools\/skills.read.json/)
  expect(await fs.readFile(path.join(root, 'tools/project.edit.json'), 'utf8')).toBe('{"stale":true}\n')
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
    expect(await executeSkillRead(service, { skill: 'orchestrate-workflow', path: resource, limit: 64_000 }, 's1-consumer-check'))
      .toMatchObject({ kind: 'read', data: { status: 'read', content: await fs.readFile(`.agents/skills/orchestrate-workflow/${resource}`, 'utf8'), truncated: false } })
  }
  const persisted = JSON.parse(capabilitySource) as CourseAgentCapabilityData
  const card = (id: string) => queryCourseAgentCapabilities(persisted, { ids: [id], detail: 'full' }).cards![0]!.content
  expect(() => card('skills.read')).toThrow('未知能力 ID')
  expect(card('file.read')).toMatchObject({ ...ordinaryTools.find(tool => tool.name === 'file.read'), catalog: 'core' })
  expect(() => card('course.createFromHtml')).toThrow('未知能力 ID')
  expect(card('project.edit')).toMatchObject({ catalog: 'extension', inputSchema: describeInput(projectEditInputSchema) })
  const pptx = describeExtensionTools().find(tool => tool.name === 'office.importPptx')!
  expect(card(pptx.name)).toMatchObject({ catalog: 'extension', description: pptx.description, inputSchema: pptx.schema })
})
