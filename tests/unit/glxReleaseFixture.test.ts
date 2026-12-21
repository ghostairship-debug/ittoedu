// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { zipSync } from 'fflate'
import { it, expect } from 'vitest'
import { createGlxFixture, glxOutputPaths, verifyGlxFixture, verifyGlxOutputs } from '../../scripts/glxReleaseFixture'
import { compileDelivery } from '../../src/core/delivery'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { lab, movieSource } from '../fixtures/glx-v2/blueDescent'

it('发布样件可脱离暂存目录重开，网页和压缩包引用随附的完整视频', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'release-glx-'))
  try {
    const files = glxOutputPaths(directory)
    await createGlxFixture(files.project)
    expect((await verifyGlxFixture(files.project, false)).pages).toBe(20)
    await expect(verifyGlxFixture(files.project, true)).rejects.toThrow('工程页序不符')
    const model = await readGlxModel(files.project)
    const url = 'media-test/1.mp4'
    const result = await compileDelivery(modelToProjectData(model), { media: () => ({ mime: 'video/mp4', url }) })
    await fs.writeFile(files.html, result.html)
    await fs.writeFile(files.original, model.resources.assets[lab])
    const sidecar = path.join(directory, url)
    await fs.mkdir(path.dirname(sidecar))
    await fs.copyFile(movieSource, sidecar)
    await fs.writeFile(files.zip, zipSync({ 'index.html': Buffer.from(result.html), [url]: await fs.readFile(sidecar) }, { level: 0 }))
    expect((await verifyGlxOutputs(files)).sidecar).toBe(url)
    await fs.truncate(sidecar, 50)
    await expect(verifyGlxOutputs(files)).rejects.toThrow('配套视频不完整')
  } finally { await fs.rm(directory, { recursive: true, force: true }) }
}, 30_000)
