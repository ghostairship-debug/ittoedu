// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { MaterialRepository } from '../../src/main/materialRepository'
import { createWorkspaceIdentity } from '../../src/main/workspaceIdentity'
import { workspaceIdentityV1Schema } from '../../src/shared/workspaceIdentity'
import { materialCitationText } from '../../src/shared/materialContract'

describe('local material repository workspace isolation and deletion', () => {
  it('normalizes Windows paths and rejects relative or extended identities', () => {
    const identity = createWorkspaceIdentity('course-a', 'C:\\Lessons\\Draft\\..\\Example.glx', 'win32')
    expect(identity.normalizedPath).toBe('c:/lessons/example.glx')
    expect(createWorkspaceIdentity('course-a', 'c:/lessons/example.glx', 'win32')).toEqual(identity)
    expect(createWorkspaceIdentity('course-a', '\\\\Server\\Share\\Example.glx', 'win32').normalizedPath).toBe('//server/share/example.glx')
    expect(() => createWorkspaceIdentity('course-a', 'example.glx', 'win32')).toThrow()
    expect(workspaceIdentityV1Schema.safeParse({ ...identity, materialId: 'private-field' }).success).toBe(false)
  })

  it('survives restart, searches sources, isolates Save As, and retains portable citations after deletion', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'course-materials-'))
    try {
      const repository = new MaterialRepository(directory)
      const first = createWorkspaceIdentity('same-id', path.join(directory, 'first.glx'))
      const second = createWorkspaceIdentity('same-id', path.join(directory, 'second.glx'))
      const third = createWorkspaceIdentity('other-id', path.join(directory, 'first.glx'))
      const input = { title: '分数', text: '分母表示平均分的份数。', source: { kind: 'text' as const, locator: '教材第 12 页' } }
      const record = await repository.import(first, input)
      await repository.import(second, { ...input, title: '另存为的独立材料' })
      await repository.import(third, { ...input, title: '另一工程' })
      const restarted = new MaterialRepository(directory)
      expect((await restarted.search(first, '12 页')).map((entry) => entry.id)).toEqual([record.id])
      expect(await restarted.read(second, record.id)).toBeNull()
      const citation = materialCitationText((await restarted.read(first, record.id))!)
      await restarted.delete(first, record.id)
      expect(await restarted.search(first)).toEqual([])
      expect(citation).toContain('分母表示平均分的份数。')
      expect(citation).toContain('教材第 12 页')
      await restarted.import(first, input)
      await restarted.delete(first)
      expect(await restarted.search(first)).toEqual([])
      expect(await restarted.search(second)).toHaveLength(1)
      expect(await restarted.search(third)).toHaveLength(1)
      await expect(restarted.delete(first, '../second')).rejects.toThrow()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
