// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { insertGlxMaterials } from '../../../src/main/workbench/glx/GlxInsert'
import { removeGlxMaterials } from '../../../src/main/workbench/glx/GlxMaterialCleanup'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { wavFixture } from '../../helpers/glxMediaResources'

vi.mock('electron', () => ({ app:{} }))

it('checks live references before one atomic cleanup and keeps the source files and previous media available to undo', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'glx-cleanup-'))
  const host = new DocumentHostService(path.join(root,'host'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await fs.rm(root, { recursive:true, force:true, maxRetries:3 })
  })
  const { documentId,epoch } = await host.createGlx(createGlxModel({
    title:'素材清理',entry:'index.html',files:{
      'index.html':Buffer.from('<link rel="stylesheet" href="style.css">'),
      'style.css':Buffer.from('.hero {background:url("used.svg")}'), 'used.svg':Buffer.from('<svg/>'),
    },
  }))
  const session = host.registry.get(documentId)
  const input = () => ({ epoch,pageId:'start',baseRevision:session.readIdentity().revision })
  const audio = path.join(root,'sound.wav'), text = path.join(root,'notes.txt')
  await fs.writeFile(audio,wavFixture())
  await fs.writeFile(text,'原文')
  const stale = input()
  const added = await insertGlxMaterials(session,[audio,text],{ ...input(),libraryOnly:true })
  const before = modelToProjectData(added.model), media = before.manifest.media![0]
  const free = Object.keys(before.files).find(file => file.endsWith('notes.txt'))!
  await expect(removeGlxMaterials(session,[free],stale)).rejects.toThrow('已改变')
  await expect(removeGlxMaterials(session,[media,'used.svg'],input())).rejects.toThrow('仍有引用')
  expect(session.readIdentity().revision).toBe(added.revision)
  const after = await removeGlxMaterials(session,[free,media],input())
  expect(after.revision).toBe(added.revision + 1)
  expect(after.model.resources.glx?.media[media]).toBeUndefined()
  expect(modelToProjectData(after.model).files[free]).toBeUndefined()
  expect(await fs.readFile(text,'utf8')).toBe('原文')
  await session.execute({ documentId, epoch, actor:'human', operationId:randomUUID(),
    baseRevision:after.revision,mutation:{ type:'undo' } })
  const restored = modelToProjectData(session.read().model)
  expect(restored.manifest.media).toEqual([media])
  expect(restored.files[free]).toBe('原文')
  expect(session.readMediaRef(media)).toBeDefined()
})
