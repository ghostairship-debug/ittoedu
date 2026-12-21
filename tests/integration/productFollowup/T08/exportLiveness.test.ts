// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportGlxReader } from '../../../../src/main/workbench/glx/GlxDelivery'
import * as reader from '../../../../src/main/workbench/delivery/GlxReaderCheck'
import { expect, it, vi } from 'vitest'
import { teacherEdit, withProject } from '../glxFixture'

it.each(['cancel', 'teacher edit'] as const)('does not publish a late reader after %s during enhanced self-check', async reason => {
  const directory = await mkdtemp(join(tmpdir(), 'T08-reader-'))
  const target = join(directory, 'reader.html')
  const controller = new AbortController()
  try {
    await withProject({ 'index.html': '<details><summary>继续</summary>课堂</details>' }, async ({ host, initial, inspect }) => {
      const check = vi.spyOn(reader, 'checkGlxReader').mockImplementationOnce(async () => {
        if (reason === 'cancel') controller.abort()
        else await teacherEdit(host, initial, project => { project.files['index.html'] = '<p>教师手改</p>' })
        return { errors: [], interactionsReady: true }
      })
      try {
        const session = host.registry.get(initial.documentId)
        await expect(exportGlxReader(session, initial, target, { profile: 'enhanced', signal: controller.signal })).rejects.toThrow()
        expect(check).toHaveBeenCalledTimes(1)
        expect(await readdir(directory)).toEqual([])
        if (reason === 'teacher edit') expect((await inspect()).files['index.html']).toBe('<p>教师手改</p>')
        expect(await exportGlxReader(session, session.read(), target, { profile: 'safe' })).toMatchObject({ path: target })
      } finally { check.mockRestore() }
    })
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5 }) }
})
