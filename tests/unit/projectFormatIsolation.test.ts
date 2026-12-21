// @vitest-environment node
import { expect, describe, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { REBUILD_USER_DATA_DIRECTORY_NAME } from '../../src/main/applicationIdentity'
import { createBlankGlxBytes } from '../../src/core/drivers/GlxV2Driver'
import { projectionRecoveryFixture } from '../helpers/projectionRecoveryFixture'

describe('projectFormatIsolation', () => {
  it('rebuild AppData 目录名与共享产品隔离', () => {
    expect(REBUILD_USER_DATA_DIRECTORY_NAME).toBe('ittoedu-courseware-editor-v8-rebuild')
    expect(REBUILD_USER_DATA_DIRECTORY_NAME).not.toBe('ittoedu-courseware-editor')
  })

  it.each([8, 999])('旧版或未知格式的 ZIP 不会作为 GLX v2 打开，原件和现有稿件保持可用（%i）', async schemaVersion => {
    const { host, root, snapshot } = await projectionRecoveryFixture()
    const filename = path.join(root, 'other.glx')
    const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify({ schemaVersion, title: '保留此原件' })) })
    await fs.writeFile(filename, zip)
    await expect(host.open(filename)).rejects.toThrow('GLX v2')
    expect(await fs.readFile(filename)).toEqual(Buffer.from(zip))
    expect(host.registry.list()).toEqual([snapshot])
    await fs.writeFile(filename, await createBlankGlxBytes('本地稿件'))
    const opened = await host.open(filename)
    expect(JSON.parse(opened.model.source)).toMatchObject({ schemaVersion: 2, title: '本地稿件' })
  })
})
