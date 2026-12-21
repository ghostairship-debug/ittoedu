// @vitest-environment node
import { expect, it } from 'vitest'
import { boundedToolResult, MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../src/core/tools/modelDeliveryBudget'
import { glxProjectGateway, page } from '../helpers/glxProjectGateway'

it.each([80, 500])('pages complete project directory records through the public byte boundary (limit %s)', async limit => {
  const names = Array.from({ length: 140 }, (_, i) => `正文/${String(i).padStart(3, '0')}-${'完整标题'.repeat(25)}.html`)
  const h = await glxProjectGateway(Object.fromEntries(names.map(name => [name, '仅在读原件时显示'])))
  await h.change([{ op: 'page.add', page: page('end', '末页', names.at(-1)!) }])
  const paths: string[] = []
  let offset = 0, firstVersion = ''
  for (;;) {
    const raw = await h.tool('file.list', { source: 'project', path: '正文', limit, offset })
    const delivered = boundedToolResult('file.list', raw)
    expect(delivered).toBe(raw)
    expect(modelJsonBytes(delivered)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
    if (delivered.kind !== 'read') throw Error(JSON.stringify(delivered))
    const part = delivered.data as { files: { path: string; type: string }[]; offset: number; total: number;
      nextOffset?: number; revision: number; version: string; hasMore: boolean }
    expect(part).toMatchObject({ offset, total: names.length, revision: h.session.revision,
      documentId: h.documentId, epoch: h.epoch })
    expect(part.files.length).toBeGreaterThan(0)
    expect(part.files.length).toBeLessThanOrEqual(limit)
    expect(part.files).toEqual(names.slice(offset, offset + part.files.length).map(path => ({ path, type: 'text' })))
    expect(JSON.stringify(part)).not.toContain('仅在读原件时显示')
    paths.push(...part.files.map(item => item.path))
    if (!offset) {
      expect(part.files.length).toBeLessThan(Math.min(limit, names.length))
      expect(part.nextOffset).toBe(part.files.length)
      firstVersion = part.version
      // The GLX list enumerates real paths. Reordering changes the deck and its
      // revision, never which source a directory entry addresses.
      await h.human([{ op: 'page.move', pageId: 'end', index: 0 }])
      expect((await h.section('deck')).pages[0].path).toBe(names.at(-1))
      expect(await h.tool('file.read', { source: 'project', path: names[0], version: firstVersion }))
        .toMatchObject({ kind: 'error', code: 'version-conflict' })
    } else expect(part.version).not.toBe(firstVersion)
    if (!part.hasMore) { expect(part.nextOffset).toBeUndefined(); break }
    expect(part.nextOffset).toBe(offset + part.files.length)
    expect(part.nextOffset).toBeGreaterThan(offset)
    expect(part.nextOffset).toBeLessThan(names.length)
    offset = part.nextOffset!
  }
  expect(paths).toEqual(names)
  expect(new Set(paths).size).toBe(names.length)
  expect(h.owner.read()).toMatchObject({ revision: 2, undoDepth: 2 })
})
