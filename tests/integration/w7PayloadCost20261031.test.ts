// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { writeW7ZeroModelCosts } from '../e2e/w7ZeroModelCosts20261031.node'
import { payloadCostProjectFixture } from '../helpers/w7PayloadCost'

it('measures GLX source tools, image transport and repeated facts without changing the supplied archive', async () => {
  const root = await mkdtemp(join(tmpdir(), 'w7-cost-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
  const archive = join(root, 'author.glx'), out = join(root, 'costs.json')
  const draft = payloadCostProjectFixture()
  draft.resources.assets['other.bin'] = Buffer.from([0, 255])
  await writeFile(archive, await createGlxBytes(draft))
  const report = await writeW7ZeroModelCosts({ archive, out, modulePath: 'scenes/scene-2.js',
    oldText: 'note_1 =', newText: 'author_note_1 =' })
  expect(modelToProjectData(await readGlxModel(archive))).toEqual(modelToProjectData(draft))
  const saved = await readFile(out, 'utf8')
  expect(saved).not.toContain('author_note_1')
  expect(JSON.parse(saved)).toEqual(report)
  expect(report.providerCalls).toBe(0)
  expect(report.module).toMatchObject({ sameCanonicalResult: true, sourceUntouched: true })
  expect(report.module.legs).toMatchObject([
    { filesRead: 9, writeTool: 'file.write', listPages: 1 },
    { filesRead: 1, writeTool: 'file.write', listPages: 0 },
    { filesRead: 1, writeTool: 'file.patch', listPages: 0 },
  ])
  for (const leg of report.module.legs) expect(leg.readPages).toBeGreaterThan(leg.filesRead)
  expect(report.module.legs[1]!.readSourceBytes).toBe(report.module.legs[2]!.readSourceBytes)
  expect(report.module.contentReduction.saved).toBeGreaterThan(0)
  expect(report.module.patchReduction.saved).toBeGreaterThan(report.module.contentReduction.saved)
  expect(report.image).toMatchObject({ originalRetainedExactly: true, derivativeApplied: true })
  expect(report.image.providerBody.saved).toBeGreaterThan(0)
  expect(report.hostFacts).toMatchObject({ beforeAppendedFragments: 21, afterAppendedFragments: 2,
    statusChangeRetained: true, distinctUnknownReceiptsRetained: true })
}, 30_000)
