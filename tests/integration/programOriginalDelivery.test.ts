// @vitest-environment node
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { exportGlxOriginal, exportGlxReader } from '../../src/main/workbench/glx/GlxDelivery'
import { readWorkspaceProgramSource } from '../../src/main/workbench/workspaceLinks'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('captures the common directory of a workspace page, then extracts current originals after cold open without leaking unused files to readers', async () => {
  const f = await htmlGlxFixture('<p>Unrelated page</p>')
  const entry = '草案/地图/路线.html', module = '草案/票数.js'
  const html = '\uFEFF<!doctype html>\r\n<p id="votes">投票</p><script src="../票数.js"></script>'
  const js = 'document.querySelector("#votes").textContent = "满三票胜出"'
  await mkdir(f.file('草案/地图'), { recursive: true })
  await writeFile(f.file(entry), html)
  await writeFile(f.file(module), js)
  await writeFile(f.file('草案/未采用.txt'), '不要收入')
  const { workspaceId } = await f.host.files.registerRoot(f.workspace)
  const { original } = await readWorkspaceProgramSource(f.host.files, workspaceId,
    { action: 'program', path: entry, includeOriginal: true })
  if (!original) throw new Error('Expected original files')
  expect(original.entry).toBe('地图/路线.html')
  expect(original.files.map(file => file.path).sort()).toEqual(['地图/路线.html', '票数.js'])
  const imported = await f.host.createGlx(createGlxModel({
    title: '路线', entry: original.entry, files: Object.fromEntries(original.files.map(file => [file.path, file.bytes])),
  }))
  await writeFile(f.file(module), '未采用的新版')
  await unlink(f.file(entry))
  const reader = await f.offline(modelToProjectData(imported.model))
  expect(await reader.locator('#votes').textContent()).toBe('满三票胜出')
  const edit = await f.edit(imported.documentId)
  const replacement = '<h1>后来在工程中修改</h1>'
  expect(await edit('file.patch', { path: original.entry, oldText: html.slice(1), newText: replacement }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const archive = join(f.root, '路线.glx')
  await f.host.saveGlx(imported.documentId, archive)
  await f.host.operate({ type: 'close', documentId: imported.documentId })
  const cold = await f.host.open(archive)
  const session = f.host.registry.get(cold.documentId)
  for (const [path, expected] of [[original.entry, '\uFEFF' + replacement], ['票数.js', js]]) {
    const output = join(f.root, path.replace('/', '-'))
    await exportGlxOriginal(session, cold, path, output)
    expect(await readFile(output, 'utf8')).toBe(expected)
  }
  const output = join(f.root, '读者网页.html')
  await exportGlxReader(session, cold, output, {})
  const published = await readFile(output, 'utf8')
  expect(published).toContain(replacement)
  expect(published).not.toMatch(/票数\.js|满三票胜出|未采用的新版|不要收入/)
  await expect(exportGlxOriginal(session, cold, '未采用.txt', join(f.root, '缺失.txt'))).rejects.toThrow(/不存在/)
})
