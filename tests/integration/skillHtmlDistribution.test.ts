// @vitest-environment node
import { expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { generateBundledSkillArtifacts } from '../../scripts/generate-ai-capabilities'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import { ScopedSkillService } from '../../src/main/workbench/skills/ScopedSkillService'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
const examples = [
  ['references/web-composition-examples.md', 'examples/text-evidence.html'],
  ['references/examples/text-evidence.html', '吾十有五而志于学'],
  ['references/examples/variable-relation.html', '记录当前数据'],
] as const
const authoringMethods = [
  'SKILL.md',
  'references/creation-method.md',
  'references/native-scene-interaction.md',
  'references/teacher-controller.md',
  'references/material-assembly.md',
] as const
it('packages current method and runnable HTML examples and reads them through ordinary file.read', async () => {
  const generated = await generateBundledSkillArtifacts(path.resolve(__dirname, '../..'))
  const bundle = JSON.parse(generated.bundle)
  const entry = generated.manifest.skills.find(skill => skill.name === 'orchestrate-workflow')!
  expect(entry.references).toContain('skills/orchestrate-workflow/references/examples/text-evidence.html')
  expect(entry.references).toContain('skills/orchestrate-workflow/references/examples/variable-relation.html')
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-html-gateway-'))
  const host = new DocumentHostService(path.join(directory, 'journals'))
  const service = new ScopedSkillService(new BundledSkillService(bundle), async () => [])
  host.tools.configureHostServices({ skills: service })
  await host.tools.beginRun({ runId: 'bundled-html', actor: 'agent', documents: [] })
  try {
    for (const [resource, marker] of examples) {
      const result = await host.tools.executeOrdinary('bundled-html', resource, { name: 'file.read', input: { source: 'skill', sourceId: 'orchestrate-workflow', path: resource, limit: 64000 } })
      expect(result).toMatchObject({ kind: 'read', data: { status: 'read', path: resource, content: expect.stringContaining(marker), truncated: false } })
    }
    for (const resource of authoringMethods) {
      const result = await host.tools.executeOrdinary('bundled-html', resource, { name: 'file.read', input: { source: 'skill', sourceId: 'orchestrate-workflow', path: resource, limit: 64000 } })
      expect(result).toMatchObject({ kind: 'read', data: {
        status: 'read', path: resource,
        content: await fs.readFile(path.resolve(__dirname, '../../.agents/skills/orchestrate-workflow', resource), 'utf8'),
        truncated: false,
      } })
    }
  } finally { await host.tools.stop('bundled-html'); await fs.rm(directory, { recursive: true, force: true }) }
})
