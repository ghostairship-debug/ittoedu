// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'

it('moves one image in the shared draft history, rejects stale or failed batches, and preserves original parts through undo/redo/save/cold', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'word-image-move-owner-'))
  try {
    const filename = path.join(directory, 'move.docx'), owner = path.join(directory, 'owner')
    const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Before' }, { type: 'paragraph', text: 'After' }] })
    const original = (await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertImage', after: 0, name: 'move.png', mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cLZsAAAAASUVORK5CYII=', width: 40, height: 20 }] })).bytes
    await fs.writeFile(filename, original)
    const office = new OfficeFileService(new DocumentHostService(owner)), binding = await office.bindWorking(filename, true)
    const moved = await office.edit(binding, { format: 'docx', operation: 'edit', edits: [{ type: 'moveImage', image: 0, direction: 'down' }] }, { actor: 'human' })
    const bytes = await office.readWorking(moved.binding), history = await office.history(moved.binding)
    expect(history.undoDepth).toBe(1); expect(history.entries.map(entry => entry.actor)).toEqual(['human']); expect(await fs.readFile(filename)).toEqual(Buffer.from(original))
    const inspection = inspectOfficeContent(bytes, 'docx'); if (inspection.format !== 'docx') throw new Error('Expected Word')
    expect(inspection.paragraphs.map(paragraph => paragraph.text)).toEqual(['Before', 'After', '']); expect(inspection.paragraphs[2].images?.[0]).toMatchObject({ index: 0, name: 'move.png', width: 40, height: 20 })
    await expect(office.edit(binding, { format: 'docx', operation: 'edit', edits: [{ type: 'moveImage', image: 0, direction: 'up' }] }, { actor: 'human' })).rejects.toThrow('同一组节点的顺序被分别调整')
    await expect(office.edit(moved.binding, { format: 'docx', operation: 'edit', edits: [{ type: 'moveImage', image: 0, direction: 'up' }, { type: 'moveImage', image: 999, direction: 'up' }] }, { actor: 'human' })).rejects.toThrow('图片定位已失效')
    expect(await office.readWorking(moved.binding)).toEqual(bytes); expect(await office.history(moved.binding)).toEqual(history); expect(await fs.readFile(filename)).toEqual(Buffer.from(original))
    const undone = await office.moveHistory(moved.binding, 'undo'); expect(await office.readWorking(undone.binding)).toEqual(original)
    const redone = await office.moveHistory(undone.binding, 'redo'); expect(await office.readWorking(redone.binding)).toEqual(bytes); expect((await office.history(redone.binding)).undoDepth).toBe(1)
    const saved = await office.saveWorking(redone.binding), cold = new OfficeFileService(new DocumentHostService(owner)), reopened = await cold.bindWorking(saved.path, true)
    expect(inspectOfficeContent(await cold.readWorking(reopened), 'docx')).toEqual(inspection); expect((await cold.history(reopened)).undoDepth).toBe(1)
    const before = new OfficePackage(original), after = new OfficePackage(await fs.readFile(filename))
    expect(Object.keys(after.parts)).toEqual(Object.keys(before.parts))
    for (const part of Object.keys(before.parts).filter(part => part !== before.main())) expect(after.parts[part], part).toEqual(before.parts[part])
  } finally { await fs.rm(directory, { recursive: true, force: true }) }
}, 30000)
