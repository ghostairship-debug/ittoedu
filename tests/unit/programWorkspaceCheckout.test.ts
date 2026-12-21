// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxWorkingCopyBridge } from '../../src/main/workbench/external/GlxWorkingCopyBridge'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'

const entry = '地图/路线.html'
const html = '\uFEFF<!doctype html>\r\n<link rel="stylesheet" href="../style.css"><img src="插图/地图.png">'
const css = 'body { color: green }'
const imagePath = '地图/插图/地图.png'


async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'program-checkout-'))
  const copies: GlxWorkingCopyBridge[] = []
  onTestFinished(async () => {
    await Promise.all(copies.map(copy => copy.release()))
    await rm(directory, { recursive: true, force: true })
  })
  const image = await sharp({ create: { width: 3, height: 2, channels: 4, background: '#16a34a' } }).png().toBuffer()
  const model = createGlxModel({ title: '路线', entry, files: {
    [entry]: Buffer.from(html), 'style.css': Buffer.from(css), [imagePath]: image,
  } })
  const session = new ProjectEditSession(modelToProjectData(model))
  async function expand() {
    const copy = await GlxWorkingCopyBridge.materialize(session, directory)
    copies.push(copy)
    return copy
  }
  return { directory, session, expand }
}

it('checks out independent source trees with the authored BOM, relative dependencies and no project metadata', async () => {
  const { directory, session, expand } = await fixture()
  const occupied = join(directory, '路线（源码）')
  await mkdir(occupied)
  await writeFile(join(occupied, 'style.css'), '已有内容')
  const first = await expand()
  const second = await expand()
  expect(first.root).not.toBe(second.root)
  expect(await readFile(join(first.root, entry), 'utf8')).toBe(html)
  expect(await readdir(first.root)).not.toContain('.guoling')
  expect(await sharp(join(first.root, imagePath)).metadata()).toMatchObject({ format: 'png', width: 3, height: 2 })
  await writeFile(join(first.root, 'style.css'), 'body{color:red}')
  expect(await readFile(join(second.root, 'style.css'), 'utf8')).toBe(css)
  expect(await readFile(join(occupied, 'style.css'), 'utf8')).toBe('已有内容')
  expect(session.snapshot().files['style.css']).toBe(css)
  await first.release()
  expect(await readFile(join(second.root, entry), 'utf8')).toBe(html)
})

it('cleans up only the failed checkout and allows retry after a media stream fails', async () => {
  const { directory, session, expand } = await fixture()
  const existing = await expand()
  const before = await readdir(directory)
  await expect(GlxWorkingCopyBridge.materialize(session, directory, {
    'media/movie.mp4': { digest: '', async *stream() { yield Uint8Array.of(1); throw new Error('读取媒体失败') } },
  })).rejects.toThrow('读取媒体失败')
  expect(await readdir(directory)).toEqual(before)
  expect(await readFile(join(existing.root, entry), 'utf8')).toBe(html)
  const next = await expand()
  expect(await readFile(join(next.root, entry), 'utf8')).toBe(html)
})

it('checks out a pending script correction without changing the frozen copy or the saved original', async () => {
  const { session, expand } = await fixture()
  const first = await expand()
  const script = '<script>const proceed=2</script>'
  const tag = '<img src="插图/地图.png">'
  const change = await executeGlxSourceTool(session, { name: 'file.patch', input: {
    source: 'project', path: entry, oldText: tag, newText: tag + script,
  } })
  expect(change).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const next = await expand()
  expect(await readFile(join(first.root, entry), 'utf8')).toBe(html)
  expect(await readFile(join(next.root, entry), 'utf8')).toBe(html + script)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files[entry]).toBe(html)
  expect(await readFile(join(next.root, entry), 'utf8')).toBe(html + script)
})
