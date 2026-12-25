// @vitest-environment node
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { afterEach, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import { ScopedSkillService } from '../../src/main/workbench/skills/ScopedSkillService'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
const directories: string[] = []
afterEach(async () => { for (const dir of directories.splice(0)) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }) })

it('keeps project editing independent of old production references and subject to a real GLX write grant', async ({ onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-course-method-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))
  const host = new DocumentHostService(path.join(root, 'journals'))
  onTestFinished(() => closeTestDocuments(host))
  const session = await host.createGlx(createGlxModel({ title: '四季' }))
  const project = modelToProjectData(session.model), page = project.deck.pages[0]
  const references = ['creation-plan.md', 'presentation-script.md', 'production.md']
    .map(name => `skills/orchestrate-courseware/references/${name}`)
  const skills = new BundledSkillService({ manifest: { skills: [
    { name: 'orchestrate-courseware', description: '创作', path: 'skills/orchestrate-courseware/SKILL.md', references, version: 'one' },
    { name: 'build-courseware-project', description: '导入', path: 'skills/build-courseware-project/SKILL.md', references: [], version: 'one' },
  ] }, files: { 'skills/orchestrate-courseware/SKILL.md': '创作阶段路由', 'skills/build-courseware-project/SKILL.md': '导入方法',
    ...Object.fromEntries(references.map(name => [name, `明确阶段方法 ${name}`])) } })
  let observations = 0
  host.tools.configureHostServices({ skills, observations: {
    observe: async input => {
      observations++
      expect(input).toMatchObject({ documentId: session.documentId, epoch: session.epoch, revision: session.revision,
        projectId: project.manifest.projectId, locationId: page.id })
      return { source: 'isolated-published', identity: { documentId: input.documentId, epoch: input.epoch,
        revision: input.revision, locationId: input.locationId }, coverage: { width: 1, height: 1 },
        structure: [], diagnostics: [], image: { resourceId: 'page-picture', mimeType: 'image/png', width: 1, height: 1, byteLength: 1 } }
    },
    readResource: async () => ({ mimeType: 'image/png', bytes: new Uint8Array([1]) }),
  } })
  for (const permission of ['workspace', 'read-only'] as const) {
    const runId = `method-${permission}`
    const writable = permission === 'workspace'
    await host.tools.beginRun({ runId, actor: 'agent', documents: [
      { documentId: session.documentId, writable: writable ? [{ kind: 'document' }] : [] },
    ], fileAccess: { permission, workspaceRoot: root } })
    const grant = structuredClone(host.tools.runFileAccess(runId))
    const select = async (reference?: string) => {
      const skill = 'orchestrate-courseware'
      const selector = reference ? skill + '#references/' + reference : skill
      host.tools.setInitialToolProfile(runId, 'general', { capabilityProfile: 'general', skills: [selector] })
      const result = await host.tools.prepareTaskSkills(runId)
      expect(result).toMatchObject([{ skill, result: { kind: 'read', data: {
        path: reference ? 'references/' + reference : 'SKILL.md',
        content: reference ? expect.stringContaining(reference) : '创作阶段路由',
      } } }])
      return (await host.tools.describeRun(runId)).map(tool => tool.name)
    }
    for (const reference of [undefined, 'creation-plan.md', 'presentation-script.md']) {
      expect(await select(reference)).not.toContain('project.edit')
      expect(host.tools.runCapabilitySelection(runId).capabilityProfile).toBe('general')
    }
    expect(await select('production.md')).not.toContain('project.edit')
    await host.tools.loadToolFamilies(runId, [], ['project.edit'])
    const names = (await host.tools.describeRun(runId)).map(tool => tool.name)
    expect(names.includes('project.edit')).toBe(writable)
    for (const name of ['project.list', 'project.read', 'project.apply', 'html.import']) expect(names).not.toContain(name)
    expect(names.some(name => name.startsWith('build.'))).toBe(false)
    expect(host.tools.runFileAccess(runId)).toEqual(grant)
    expect(await host.tools.executeOrdinary(runId, 'list', { name: 'file.list', input: { source: 'project' } }))
      .toMatchObject({ kind: 'read', data: { files: expect.arrayContaining([expect.objectContaining({ path: page.path })]) } })
    expect(await host.tools.executeOrdinary(runId, 'observe', { name: 'view.observe', input: { path: page.path } }))
      .toMatchObject({ kind: 'read', data: { source: 'isolated-published', identity: { locationId: page.id } } })
    expect(await host.tools.executeOrdinary(runId, 'missing-page', { name: 'view.observe', input: { project: session.documentId, path: '不存在.html' } }))
      .toMatchObject({ kind: 'error', code: 'target-not-found' })
    if (!writable) expect(await host.tools.execute(runId, 'write', { name: 'project.edit', input: {
      operationId: 'no-write', expectedRevision: session.revision, operations: [{ op: 'page.update', pageId: page.id, patch: { title: '越权' } }],
    } })).toMatchObject({ kind: 'error', code: 'service-unavailable' })
    await host.tools.stop(runId)
  }
  const after = await host.internalAPI.read(session.documentId)
  expect(after.revision).toBe(session.revision)
  expect(after.model).toEqual(session.model)
  expect(observations).toBe(2)
})
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-scoped-skill-')); directories.push(root)
  const workspace = path.join(root, 'workspace'), skills = path.join(workspace, '.agents', 'skills'), directory = path.join(skills, 'prepare-table')
  await fs.mkdir(path.join(directory, 'references'), { recursive: true }); await fs.mkdir(path.join(directory, 'scripts'))
  await fs.mkdir(path.join(directory, 'assets'))
  await fs.writeFile(path.join(directory, 'SKILL.md'), '---\nname: prepare-table\ndescription: >-\n  整理表格\n  并核对来源\n---\nBODY_NOT_INDEXED\n')
  await fs.writeFile(path.join(directory, 'references', 'new.md'), 'A😀e\u0301B')
  await fs.writeFile(path.join(directory, 'scripts', 'run.py'), 'raise RuntimeError("READ_ONLY_NOT_EXECUTED")\n')
  let authorized = true
  const bundled = new BundledSkillService({ manifest: { skills: [{ name: 'prepare-table', description: 'Built-in', path: 'skills/prepare-table/SKILL.md', references: [], version: 'one' }] }, files: { 'skills/prepare-table/SKILL.md': 'built-in body' } })
  const service = new ScopedSkillService(bundled, async () => authorized ? [{ source: 'workspace', directory: skills, authorizedRoot: workspace }] : [])
  const host = new DocumentHostService(path.join(root, 'journals')); host.tools.configureHostServices({ skills: service })
  await host.tools.beginRun({ runId: 'skills-run', actor: 'agent', documents: [] })
  return { root, workspace, directory, skills, service, host, revoke: () => { authorized = false } }
}

it('filters workspace professional metadata by explicit catalog declarations while retaining direct authorized reads and independent Skill choices', async () => {
  const h = await fixture()
  for (const [name, metadata] of [
    ['orchestrate-courseware', 'name: local-method\ndescription: Installed method'],
    ['custom-canvas', 'name: custom-canvas\ndescription: Local professional method\ncapabilityProfile: glx'],
  ] as const) {
    const directory = path.join(h.skills, name)
    await fs.mkdir(directory)
    await fs.writeFile(path.join(directory, 'SKILL.md'), `---\n${metadata}\n---\nLocal body kept out of metadata\n`)
  }
  const general = await h.service.list('skills-run', true, { capabilityProfile: 'general' })
  // An unclassified local copy stays discoverable like any other user method.
  expect(general.entries.map(entry => entry.name).sort()).toEqual(['prepare-table', 'workspace/orchestrate-courseware', 'workspace/prepare-table'])
  const professional = await h.service.list('skills-run', false, { capabilityProfile: 'glx' })
  expect(professional.entries.map(entry => entry.name)).toEqual(expect.arrayContaining(['workspace/orchestrate-courseware', 'workspace/custom-canvas']))
  const explicit = await h.service.list('skills-run', false, { capabilityProfile: 'general', skills: ['workspace/custom-canvas'] })
  expect(explicit.entries.map(entry => entry.name)).toContain('workspace/custom-canvas')
  expect(explicit.entries.map(entry => entry.name)).toContain('workspace/orchestrate-courseware')
  expect(JSON.stringify(professional)).not.toContain('Local body')
  expect(await h.service.read({ skill: 'workspace/orchestrate-courseware', path: 'SKILL.md', offset: 0, limit: 1000 }, 'skills-run'))
    .toMatchObject({ status: 'read', content: expect.stringContaining('Local body') })
  expect(await h.host.internalAPI.list()).toEqual([])
})

it('previews the same scoped metadata without a fake run or file execution authority', async () => {
  const h = await fixture()
  const menu = await h.service.catalogForRoots([{ source: 'workspace', directory: h.skills, authorizedRoot: h.workspace }])
  expect(menu.entries).toEqual(expect.arrayContaining([
    { name: 'prepare-table', description: 'Built-in' },
    { name: 'workspace/prepare-table', description: '整理表格 并核对来源', source: 'workspace' },
  ]))
  expect(menu.warnings).toEqual([])
  expect(JSON.stringify(menu)).not.toContain('BODY_NOT_INDEXED')
  expect(await h.service.read({ skill: 'workspace/prepare-table', path: 'SKILL.md', offset: 0, limit: 100 })).toEqual({ status: 'unknown-skill', skill: 'workspace/prepare-table' })
  await h.host.tools.stop('skills-run')
})


it('M27 discovers only metadata without overriding bundled names and reads root resources through the actual Gateway', async () => {
  const h = await fixture()
  expect(h.host.tools.ordinaryTools().map(tool => tool.name)).toEqual(expect.arrayContaining(['file.list', 'file.read']))
  const index = await h.host.tools.executeOrdinary('skills-run', 'catalog', { name: 'file.list', input: { source: 'skill' } })
  expect(index).toMatchObject({ kind: 'read', data: { warnings: [], entries: [
    { name: 'prepare-table', description: 'Built-in' }, { name: 'workspace/prepare-table', description: '整理表格 并核对来源' },
  ] } })
  expect(JSON.stringify(index)).not.toContain('BODY_NOT_INDEXED')
  const input = { skill: 'workspace/prepare-table', path: 'references/new.md', offset: 0, limit: 2 }
  const first = await h.service.read(input, 'skills-run')
  expect(first).toMatchObject({ status: 'read', content: 'A😀', nextOffset: 2, truncated: true })
  if (first.status !== 'read') throw new Error('read failed')
  expect(await h.service.read({ ...input, offset: 2, version: first.version }, 'skills-run')).toMatchObject({ content: 'e\u0301B', truncated: false })
  expect(await h.host.tools.executeOrdinary('skills-run', 'script-read', { name: 'file.read',
    input: { source: 'skill', sourceId: input.skill, path: 'scripts/run.py' } }))
    .toMatchObject({ kind: 'read', data: { content: 'raise RuntimeError("READ_ONLY_NOT_EXECUTED")\n' } })
  expect(await h.host.internalAPI.list()).toEqual([])
  await h.host.tools.stop('skills-run')
  expect(await h.host.tools.executeOrdinary('skills-run', 'after-stop', { name: 'file.list', input: { source: 'skill' } }))
    .toMatchObject({ code: 'run-stopped' })
})


it('M27 refuses changed Skill pages, revoked roots, binary-as-text and symlink escapes without losing original files', async () => {
  const h = await fixture(), input = { skill: 'workspace/prepare-table', path: 'references/new.md', offset: 0, limit: 2 }
  const first = await h.service.read(input, 'skills-run')
  if (first.status !== 'read') throw new Error('read failed')
  await fs.writeFile(path.join(h.directory, input.path), 'changed reference')
  await expect(h.service.read({ ...input, offset: 2, version: first.version }, 'skills-run')).rejects.toMatchObject({ code: 'skill-file-changed' })
  await fs.writeFile(path.join(h.directory, 'assets', 'binary.dat'), Buffer.from([1, 0, 2]))
  await expect(h.service.read({ ...input, path: 'assets/binary.dat' }, 'skills-run')).rejects.toMatchObject({ code: 'skill-binary-resource' })
  const outside = path.join(h.root, 'outside'); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'private.txt'), 'outside test sentinel')
  await fs.symlink(outside, path.join(h.directory, 'references', 'external'), process.platform === 'win32' ? 'junction' : 'dir')
  await expect(h.service.read({ ...input, path: 'references/external/private.txt' }, 'skills-run')).rejects.toMatchObject({ code: 'skill-path-outside-root' })
  expect(await fs.readFile(path.join(outside, 'private.txt'), 'utf8')).toBe('outside test sentinel')
  const bodyPage = await h.service.read({ ...input, path: 'SKILL.md' }, 'skills-run')
  if (bodyPage.status !== 'read') throw new Error('Skill body read failed')
  await fs.appendFile(path.join(h.directory, 'SKILL.md'), '\nChanged instructions\n')
  await expect(h.service.read({ ...input, path: 'SKILL.md', version: bodyPage.version }, 'skills-run')).rejects.toMatchObject({ code: 'skill-file-changed' })
  await h.service.list('skills-run', true)
  expect(await h.service.read({ ...input, path: 'SKILL.md', limit: 8000 }, 'skills-run')).toMatchObject({ status: 'read', content: expect.stringContaining('Changed instructions') })
  h.revoke()
  await expect(h.service.read(input, 'skills-run')).rejects.toMatchObject({ code: 'skill-authority-revoked' })
})

it('M27 invalidates an active Skill when only the body bytes change at the same size and timestamp', async () => {
  const h = await fixture()
  const filename = path.join(h.directory, 'SKILL.md')
  const original = await fs.readFile(filename, 'utf8'), stat = await fs.stat(filename)
  const changed = original.replace('BODY_NOT_INDEXED', 'BODY_HAS_CHANGED')
  expect(Buffer.byteLength(changed)).toBe(Buffer.byteLength(original))
  const first = await h.service.read({ skill: 'workspace/prepare-table', path: 'SKILL.md', offset: 0, limit: 100 }, 'skills-run')
  if (first.status !== 'read') throw new Error('Skill body read failed')
  await fs.writeFile(filename, changed)
  await fs.utimes(filename, stat.atime, stat.mtime)
  await expect(h.service.read({ skill: 'workspace/prepare-table', path: 'SKILL.md', offset: 100, limit: 100, version: first.version }, 'skills-run'))
    .rejects.toMatchObject({ code: 'skill-file-changed' })
})

it('Chinese folder metadata need not equal its path and unchanged reference pages survive an unrelated Skill body edit', async () => {
  const h = await fixture(), folder = path.join(h.skills, '整理图表')
  await fs.mkdir(path.join(folder, 'references'), { recursive: true })
  await fs.writeFile(path.join(folder, 'SKILL.md'), '---\nname: chart-method\ndescription: 中文目录方法\n---\nFirst instructions')
  await fs.writeFile(path.join(folder, 'references', 'source.md'), '第一页第二页')
  const listed = await h.service.list('skills-run', true)
  expect(listed.entries).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'workspace/整理图表', description: '中文目录方法' })]))
  const input = { skill: 'workspace/整理图表', path: 'references/source.md', offset: 0, limit: 3 }
  const first = await h.service.read(input, 'skills-run')
  expect(first).toMatchObject({ status: 'read', content: '第一页', nextOffset: 3 })
  if (first.status !== 'read') throw new Error('Reference read failed')
  await fs.writeFile(path.join(folder, 'SKILL.md'), '---\nname: another-metadata-name\ndescription: 更新说明\n---\nChanged instructions')
  expect(await h.service.read({ ...input, offset: 3, version: first.version }, 'skills-run')).toMatchObject({ status: 'read', content: '第二页', truncated: false })
  await fs.writeFile(path.join(folder, 'references', 'source.md'), '第一页变更页')
  await expect(h.service.read({ ...input, offset: 3, version: first.version }, 'skills-run')).rejects.toMatchObject({ code: 'skill-file-changed' })
})

it('discovers all enabled Skill metadata beyond one hundred and reads a long reference in one bounded page', async () => {
  const h = await fixture()
  for (let i = 0; i < 101; i++) {
    const folder = path.join(h.skills, `skill-${i}`)
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, 'SKILL.md'), `---\nname: skill-${i}\ndescription: fixture\n---\nnot preloaded\n`)
  }
  const listed = await h.service.list('skills-run', true)
  expect(listed.entries.filter(entry => entry.name.startsWith('workspace/'))).toHaveLength(102)
  expect(listed.warnings).toEqual([])
  const content = 'a'.repeat(9000)
  await fs.writeFile(path.join(h.directory, 'references/long.md'), content)
  expect(await h.service.read({ skill: 'workspace/prepare-table', path: 'references/long.md', offset: 0, limit: 16_000 }, 'skills-run'))
    .toMatchObject({ status: 'read', content, truncated: false })
})
