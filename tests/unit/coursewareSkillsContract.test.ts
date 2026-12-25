// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { courseAgentMethodSkills, courseAgentBundledSkills } from '@/shared/courseAgentSkills'
import { BundledSkillService } from '@/main/workbench/skills/BundledSkillService'
import { ScopedSkillService } from '@/main/workbench/skills/ScopedSkillService'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import { inlineProgramStart } from '@/core/tools/WorkflowTools'
import { compileDelivery } from '@/core/delivery'
import { launchTestChromium } from '../helpers/launchTestChromium'
const repoRoot = process.cwd()
const read = (name: string) => readFile(path.join(repoRoot, name), 'utf8')
const authoringReferences = [
  'references/creation-method.md',
  'references/teacher-controller.md',
  'references/material-assembly.md',
] as const

describe('courseware skill contracts: optional authoring references and external import', () => {
  it('distributes the HTML import method without requiring a local editor checkout or retired tool', async () => {
    const { files } = JSON.parse(await read('src/shared/generated/bundledSkills.json')) as { files: Record<string, string> }
    const resources = Object.entries(files).filter(([location]) => location.startsWith('skills/build-courseware-project/'))
    expect(resources.length).toBeGreaterThan(1)
    expect(files['skills/build-courseware-project/scripts/resolve-editor-root.mjs']).toBeUndefined()
    for (const [, text] of resources) expect(text).not.toMatch(/resolve-editor-root|COURSEWARE_EDITOR_ROOT|course\.createFromHtml|project\.apply/)
  })
  it('keeps the default task entry short and makes opt-in engineering references readable from the installed bundle', async () => {
    const entry = await read('.agents/skills/build-courseware-project/SKILL.md')
    const method = await read('.agents/skills/build-courseware-project/references/build-method.md')
    expect(entry).toContain('[build-method.md](references/build-method.md)')
    expect(entry).toContain('workflow')
    expect(method).toContain('program.from')
    const example = (text: string) => {
      const body = /```json\r?\n([^`]+)```/.exec(text)?.[1]
      if (!body) throw new Error('Missing HTML import example')
      return inlineProgramStart.parse(JSON.parse(body)).program
    }
    expect(example(entry)).toEqual({ from: '课例/lesson.html', create: '斜抛运动.glx', finish: true })
    expect(example(await read('.agents/skills/build-courseware-project/references/external-case-build.md')))
      .toMatchObject({ from: '展示/dist/index.html', create: '展示.glx', offline: '展示-读者.html' })
    const bundle = JSON.parse(await read('src/shared/generated/bundledSkills.json'))
    const service = new BundledSkillService(bundle)
    for (const reference of ['references/build-method.md', 'references/external-case-build.md', 'references/page-design.md']) {
      const result = await service.read({ skill: 'build-courseware-project', path: reference, offset: 0, limit: 64_000 })
      expect(result).toMatchObject({ status: 'read', content: await read(`.agents/skills/build-courseware-project/${reference}`), truncated: false })
    }
  })
  it('keeps one bundled method source, includes the short HTML contract and matches editable skill files', async () => {
    const brief = await read('.agents/skills/build-courseware-project/references/representation-capabilities.md')
    const bundled = JSON.parse(await read('src/shared/generated/bundledSkills.json'))
    const resources = JSON.parse(await read('artifacts/ai-capabilities/discovery-data.json')).resourcePaths as string[]
    expect(brief.length).toBeLessThanOrEqual(1500)
    expect(bundled.manifest.skills.map((skill: { name: string }) => skill.name)).toEqual(courseAgentBundledSkills.map(skill => skill.name))
    expect(bundled.manifest.skills.map((skill: { name: string }) => skill.name)).toContain('edit-content')
    expect(resources).toContain('skills/build-courseware-project/references/html-draft-contract.md')
    for (const { name } of courseAgentMethodSkills)
      expect(await read(`artifacts/ai-capabilities/skills/${name}/SKILL.md`)).toBe(await read(`.agents/skills/${name}/SKILL.md`))
    const assemblyPath = 'skills/orchestrate-workflow/scripts/assemble-html.mjs'
    expect(resources).toContain(assemblyPath)
    const service = new BundledSkillService(bundled)
    expect(await service.read({ skill: 'orchestrate-workflow', path: 'scripts/assemble-html.mjs', offset: 0, limit: 64_000 }))
      .toMatchObject({ status: 'read', content: await read('.agents/skills/orchestrate-workflow/scripts/assemble-html.mjs'), truncated: false })
    expect(await service.read({ skill: 'office-content', path: 'SKILL.md', offset: 0, limit: 64_000 }))
      .toMatchObject({ status: 'read', content: await read('.agents/skills/office-content/SKILL.md'), truncated: false })
    for (const old of ['orchestrate-courseware', 'courseware-session', 'course-design', 'course-build', 'qa-repair', 'style-remix', 'pro-editing', 'visual-craft', 'interaction-craft']) expect(resources).not.toContain(`skills/${old}/SKILL.md`)
  })
  it('keeps selected authoring references independently readable without the old courseware workflow', async () => {
    const bundle = JSON.parse(await read('src/shared/generated/bundledSkills.json'))
    const resources = JSON.parse(await read('artifacts/ai-capabilities/discovery-data.json')).resourcePaths as string[]
    const service = new BundledSkillService(bundle)
    expect(await service.read({ skill: 'orchestrate-courseware', path: 'references/production.md', offset: 0, limit: 100 }))
      .toEqual({ status: 'unknown-skill', skill: 'orchestrate-courseware' })
    for (const reference of authoringReferences) {
      const resourcePath = `skills/orchestrate-workflow/${reference}`
      const source = await read(`.agents/${resourcePath}`)
      expect(resources).toContain(resourcePath)
      expect(await read(`artifacts/ai-capabilities/${resourcePath}`)).toBe(source)
      expect(await service.read({ skill: 'orchestrate-workflow', path: reference, offset: 0, limit: 64_000 }))
        .toMatchObject({ status: 'read', content: source, truncated: false })
    }
  })
  it('discovers a shared guide and resolves registered method links inside the bundle', async () => {
    const bundle = JSON.parse(await read('src/shared/generated/bundledSkills.json'))
    const service = new BundledSkillService(bundle, { referenceRoot: repoRoot })
    expect((await service.catalog()).map(skill => skill.name)).toContain('workbench-usage')
    for (const { name } of courseAgentMethodSkills) {
      const entry = await service.read({ skill: name, path: 'SKILL.md', offset: 0, limit: 64_000 })
      expect(entry.status).toBe('read')
      if (entry.status !== 'read') throw new Error(`Unreadable method: ${name}`)
      const links = [...entry.content.matchAll(/\]\(([^)]+\.md)\)/g)].map(match => match[1]!)
      expect(links.length).toBeGreaterThan(0)
      for (const link of links) {
        if (path.isAbsolute(link)) {
          const relative = path.relative(repoRoot, link).replaceAll('\\', '/')
          expect(relative).toMatch(/^creative-reference\//)
          expect(await read(relative)).not.toHaveLength(0)
          continue
        }
        const resolved = path.posix.normalize(`skills/${name}/${link}`)
        const [, skill, ...parts] = resolved.split('/')
        const resourcePath = parts.join('/')
        const result = await service.read({ skill: skill!, path: resourcePath, offset: 0, limit: 64_000 })
        expect(result).toMatchObject({ status: 'read', content: (await read(`.agents/${resolved}`)).replaceAll('{{CREATIVE_REFERENCE_ROOT}}', repoRoot.replaceAll('\\', '/')), truncated: false })
      }
    }
    const edit = await service.read({ skill: 'edit-content', path: 'SKILL.md', offset: 0, limit: 64_000 })
    if (edit.status !== 'read') throw new Error('Unreadable editing method')
    expect(edit.content).not.toContain('../orchestrate-courseware/')
    expect(await service.read({ skill: 'edit-content', path: '../workbench-usage/SKILL.md', offset: 0, limit: 100 }))
      .toMatchObject({ status: 'read', skill: 'workbench-usage', path: 'SKILL.md' })
    expect(await service.read({ skill: 'edit-content', path: '../workbench-usage/../../package.json', offset: 0, limit: 100 }))
      .toMatchObject({ status: 'unknown-path' })
  })
  it.skipIf(process.platform !== 'win32')('installs actual sources into an isolated destination and discovers the same shared files through scoped reads', async () => {
    const destination = await mkdtemp(path.join(os.tmpdir(), 'ni06-skills-install-'))
    try {
      await promisify(execFile)('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(repoRoot, 'scripts/install-courseware-skills.ps1'), '-SourceRoot', path.join(repoRoot, '.agents/skills'),
        '-DestinationRoot', destination], { windowsHide: true })
      const service = new ScopedSkillService(new BundledSkillService({ manifest: { skills: [] }, files: {} }),
        async () => [{ source: 'user', directory: destination, authorizedRoot: destination }])
      expect((await service.list('isolated-install')).entries.map(skill => skill.name))
        .toEqual(expect.arrayContaining(courseAgentBundledSkills.map(skill => `user/${skill.name}`)))
      for (const resource of ['SKILL.md', 'references/selection-and-editing.md', 'references/project-files.md',
        'references/resources-and-artifacts.md', 'references/sources-and-continuation.md', 'references/files-and-delivery.md']) {
        expect(await service.read({ skill: 'user/workbench-usage', path: resource, offset: 0, limit: 64_000 }, 'isolated-install'))
          .toMatchObject({ status: 'read', content: await read(`.agents/skills/workbench-usage/${resource}`), truncated: false })
      }
      for (const resource of ['SKILL.md', ...authoringReferences]) {
        expect(await service.read({ skill: 'user/orchestrate-workflow', path: resource, offset: 0, limit: 64_000 }, 'isolated-install'))
          .toMatchObject({ status: 'read', content: await read(`.agents/skills/orchestrate-workflow/${resource}`), truncated: false })
      }
    } finally { await rm(destination, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }) }
  })
  it('runs the documented state-gated jump on actual GLX pages and allows a stateless destination', async () => {
    const bundle = JSON.parse(await read('src/shared/generated/bundledSkills.json'))
    const guide: string = bundle.files['skills/orchestrate-workflow/references/teacher-controller.md']
    const state = guide.match(/<button data-state="detail">[^<]+<\/button>/)?.[0]
    const jump = guide.match(/<button data-jump="repair" data-state="bench">[^<]+<\/button>/)?.[0]
    const when = guide.match(/data-jump-when='\["detail"\]'/)?.[0]
    if (!state || !jump || !when) throw new Error('Missing state and navigation examples in installed guide')
    const pages = ['hall', 'repair', 'summary'].map(id => ({ id, title: id, path: id + '.html', width: 800, height: 600 }))
    const { html } = await compileDelivery({
      manifest: { schemaVersion: 2, projectId: 'skills', title: '检修', entry: 'hall.html' },
      deck: { pages, toc: [{ pageIds: pages.map(page => page.id) }] },
      canvas: { blocks: [], cameras: [], states: [
        { id: 'start', name: '起点', pageId: 'hall', initial: true }, { id: 'detail', name: '磨损', pageId: 'hall' },
        { id: 'bench', name: '检查台', pageId: 'repair' },
      ] },
      bindings: { links: [] },
      files: { 'hall.html': state + jump.replace('<button ', `<button ${when} `),
        'repair.html': '<button data-jump="summary">总结</button>', 'summary.html': '<p>完成</p>' },
    })
    const browser = await launchTestChromium()
    try {
      const page = await browser.newPage({ offline: true })
      page.setDefaultTimeout(3000)
      await page.setContent(html)
      const hall = page.frameLocator('[data-page="hall"] iframe')
      const current = page.locator('section:not([hidden])')
      await hall.locator('[data-jump]').click()
      expect(await current.getAttribute('data-state')).toBe('start')
      await hall.locator('[data-state="detail"]').click()
      expect(await current.getAttribute('data-state')).toBe('detail')
      await hall.locator('[data-jump]').click()
      expect(await current.getAttribute('data-state')).toBe('bench')
      await page.frameLocator('[data-page="repair"] iframe').getByText('总结').click()
      expect(await current.getAttribute('data-page')).toBe('summary')
    } finally { await browser.close() }
  }, 30_000)
})
