// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../src/core/tools/modelDeliveryBudget'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { executeSkillRead } from '../../src/core/tools/SkillTools'
import { BundledSkillService, type BundledSkillBundle } from '../../src/main/workbench/skills/BundledSkillService'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import type { SkillReadResult } from '../../src/shared/workbench/toolPorts'

const bundle: BundledSkillBundle = {
  manifest: { skills: [{
    name: 'orchestrate-courseware', description: 'Plan a lesson.', version: 'sha256:one',
    path: 'skills/orchestrate-courseware/SKILL.md',
    references: ['skills/orchestrate-courseware/references/guide.md'],
  }, {
    name: 'build-courseware-project', description: 'Build a project.', version: 'sha256:two',
    path: 'skills/build-courseware-project/SKILL.md', references: [],
  }] },
  files: {
    'skills/orchestrate-courseware/SKILL.md': 'A😀e\u0301B',
    'skills/orchestrate-courseware/references/guide.md': 'direct reference',
    'skills/orchestrate-courseware/references/not-listed.md': 'hidden',
    'skills/build-courseware-project/SKILL.md': 'second skill',
  },
}

describe('BundledSkillService', () => {
  it('returns the actual installed reference root without depending on the workspace', async () => {
    const installed = { ...bundle, files: { ...bundle.files,
      'skills/orchestrate-courseware/SKILL.md': '{{CREATIVE_REFERENCE_ROOT}}/creative-reference/README.md' } }
    const service = new BundledSkillService(installed, { referenceRoot: 'C:\\Installed\\reference-library' })
    expect(await service.read({ skill: 'orchestrate-courseware', path: 'SKILL.md', offset: 0, limit: 1000 }))
      .toMatchObject({ status: 'read', content: 'C:/Installed/reference-library/creative-reference/README.md' })
  })
  it('reads only embedded, registered Skill and direct reference files', async () => {
    const service = new BundledSkillService(bundle)
    expect(await service.catalog()).toEqual([
      { name: 'orchestrate-courseware', description: 'Plan a lesson.' },
      { name: 'build-courseware-project', description: 'Build a project.' },
    ])
    expect(await service.read({ skill: 'orchestrate-courseware', path: 'references/guide.md', offset: 0, limit: 100 }))
      .toEqual({ status: 'read', skill: 'orchestrate-courseware', path: 'references/guide.md', version: `sha256:${createHash('sha256').update('skills/orchestrate-courseware/references/guide.md').update('direct reference').digest('hex')}`, content: 'direct reference', truncated: false })
    for (const path of ['references/not-listed.md', '../missing/SKILL.md', '/etc/passwd', 'C:/secret', 'references\\guide.md', 'references/./guide.md', 'references//guide.md', 'references/../references/guide.md']) {
      expect(await service.read({ skill: 'orchestrate-courseware', path, offset: 0, limit: 1 }))
        .toEqual({ status: 'unknown-path', skill: 'orchestrate-courseware', path })
    }
    expect(await service.read({ skill: 'missing', path: 'SKILL.md', offset: 0, limit: 1 }))
      .toEqual({ status: 'unknown-skill', skill: 'missing' })
  })

  it('resolves the real registered sibling reference and pages its canonical target without OS lookup', async () => {
    const service = new BundledSkillService(bundledSkills)
    const source = { skill: 'orchestrate-courseware', path: '../workbench-usage/references/project-files.md', offset: 0, limit: 30 }
    const linked = await service.read(source)
    expect(linked).toMatchObject({ status: 'read', skill: 'workbench-usage', path: 'references/project-files.md', truncated: true })
    if (linked.status !== 'read') throw new Error('Registered sibling reference must be readable')
    const canonical = { skill: linked.skill, path: linked.path, offset: 0, limit: 30 }
    expect(linked).toEqual(await service.read(canonical))
    expect(await service.read({ ...source, path: source.path + '#共同排版的原生组合', version: linked.version }))
      .toEqual(linked)
    const continuation = { offset: linked.nextOffset!, limit: 30, version: linked.version }
    expect(await service.read({ ...source, ...continuation })).toEqual(await service.read({ ...canonical, ...continuation }))
    await expect(service.read({ ...source, version: 'old-source-version' })).rejects.toMatchObject({ code: 'skill-file-changed' })
  })

  it('keeps sibling resolution within registered Skills/files and preserves literal hash filenames', async () => {
    const fixture: BundledSkillBundle = { manifest: { skills: [...bundle.manifest.skills, {
      name: 'sibling', description: 'Sibling', version: 'one', path: 'skills/sibling/SKILL.md',
      references: ['skills/sibling/references/hash#name.md'],
    }] }, files: { ...bundle.files, 'skills/sibling/SKILL.md': 'Sibling body',
      'skills/sibling/references/hash#name.md': 'Exact hash file', 'skills/sibling/references/not-listed.md': 'Unregistered bytes' } }
    const service = new BundledSkillService(fixture)
    const input = { skill: 'orchestrate-courseware', offset: 0, limit: 100 }
    expect(await service.read({ ...input, path: '../sibling/references/hash#name.md' }))
      .toMatchObject({ status: 'read', skill: 'sibling', path: 'references/hash#name.md', content: 'Exact hash file' })
    for (const path of ['../sibling/references/not-listed.md', '../missing/SKILL.md', '../../sibling/SKILL.md',
      '../sibling/../build-courseware-project/SKILL.md', '../sibling//SKILL.md', '../sibling/C:/secret', '../sibling/references\\hash#name.md'])
      expect(await service.read({ ...input, path })).toEqual({ status: 'unknown-path', skill: input.skill, path })
    expect(await service.read({ ...input, skill: 'missing', path: '../sibling/SKILL.md' }))
      .toEqual({ status: 'unknown-skill', skill: 'missing' })
  })

  it('pages by grapheme without dividing emoji or combining characters', async () => {
    const service = new BundledSkillService(bundle)
    let offset = 0
    const chunks: string[] = []
    for (let page = 0; page < 4; page += 1) {
      const result = await service.read({ skill: 'orchestrate-courseware', path: 'SKILL.md', offset, limit: 1 })
      expect(result.status).toBe('read')
      if (result.status !== 'read') break
      chunks.push(result.content)
      if (result.nextOffset === undefined) {
        expect(result.truncated).toBe(false)
        break
      }
      expect(result.truncated).toBe(true)
      offset = result.nextOffset
    }
    expect(chunks).toEqual(['A', '😀', 'e\u0301', 'B'])
    expect(chunks.join('')).toBe(bundle.files['skills/orchestrate-courseware/SKILL.md'])
  })

  it('returns the next unread grapheme through the model byte ceiling even when the owner returned the full page', async () => {
    const filename = 'skills/orchestrate-courseware/references/guide.md'
    const skill = 'orchestrate-courseware', path = 'references/guide.md'
    const content = '说明👩‍💻e\u0301\n'.repeat(6000) + '末尾'
    const service = new BundledSkillService({ ...bundle, files: { ...bundle.files, [filename]: content } })
    let offset = 0, version: string | undefined, restored = '', pageCount = 0
    do {
      const raw = await executeSkillRead(service, { skill, path, offset, limit: 64_000, version })
      const delivered = modelToolResult('skills.read', raw)
      expect(raw).toMatchObject({ kind: 'read', data: { truncated: false } })
      expect(delivered.kind).toBe('read')
      if (delivered.kind !== 'read') throw new Error('Expected paged text')
      const page = delivered.data as Extract<SkillReadResult, { status: 'read' }>
      expect(modelJsonBytes(delivered)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
      if (version) expect(page.version).toBe(version)
      version = page.version
      restored += page.content; pageCount++
      if (!page.truncated) break
      const count = [...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(page.content)].length
      expect(page.nextOffset).toBe(offset + count)
      expect(page.nextOffset!).toBeGreaterThan(offset)
      offset = page.nextOffset!
    } while (pageCount < 10)
    expect(pageCount).toBeGreaterThan(2)
    expect(restored).toBe(content)
  })

  it('fails closed for malformed generated manifests and invalid page ranges', async () => {
    const missing = { ...bundle, files: {} }
    expect(() => new BundledSkillService(missing)).toThrow('Invalid bundled Skill file key')
    const crossing = { ...bundle, manifest: { skills: [{ ...bundle.manifest.skills[0], references: ['skills/build-courseware-project/SKILL.md'] }] } }
    expect(() => new BundledSkillService(crossing)).toThrow('Bundled Skill key crosses its root')
    const service = new BundledSkillService(bundle)
    await expect(service.read({ skill: 'orchestrate-courseware', path: 'SKILL.md', offset: -1, limit: 1 })).rejects.toThrow(RangeError)
    await expect(service.read({ skill: 'orchestrate-courseware', path: 'SKILL.md', offset: 0, limit: 64_001 })).rejects.toThrow(RangeError)
  })
})
