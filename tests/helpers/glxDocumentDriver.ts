import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { onTestFinished } from 'vitest'
import { GlxV2Driver } from '../../src/core/drivers/GlxV2Driver'
import { GlxWorkspace } from '../../src/core/glx/workspace'
import { createGlxKey } from '../../src/core/glx/container'

export async function glxDocumentDriver() {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'glx-driver-'))
  const driver = new GlxV2Driver(await createGlxKey(), new GlxWorkspace(root))
  onTestFinished(async () => {
    await driver.close()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  return driver
}
