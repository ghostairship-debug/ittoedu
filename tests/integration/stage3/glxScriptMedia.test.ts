// @vitest-environment node
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { deliveryFiles } from '../../../src/core/v2/glxDeliveryFiles'
import { insertGlxMaterials } from '../../../src/main/workbench/glx/GlxInsert'
import { createGlxMediaExport } from '../../../src/main/workbench/media/glxMedia'
import { wavFixture } from '../../helpers/glxMediaResources'
import { glxOfficeSession } from '../../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {} }))

it('网页原件移走后，按钮声音与标签音频都从冷开工程交付，用户自己的 Audio 不改写', async () => {
  const draft = await glxOfficeSession({ 'start.html': '<h1>试听</h1>' })
  const site = join(draft.root, 'site')
  await mkdir(join(site, 'js'), { recursive: true })
  const entry = join(site, 'index.html')
  await writeFile(entry, '<audio controls src="intro.wav"></audio><button>试听</button><script src="js/button.js"></script>')
  await writeFile(join(site, 'js/button.js'), `
    const sound = new Audio('touch.wav')
    const next = document.createElement('audio')
    next.src = 'next.wav'
    sound.onended = () => next.play()
    document.querySelector('button').onclick = () => sound.play()
    function custom(Audio) { return new Audio('keep.wav') }
  `)
  for (const name of ['intro.wav', 'touch.wav', 'next.wav']) await writeFile(join(site, name), wavFixture())
  await insertGlxMaterials(draft.owner, [entry], { epoch: draft.epoch, pageId: 'start', baseRevision: draft.session.revision })
  await rename(site, site + '-moved')
  const project = await draft.save()
  const needed = deliveryFiles(project, new Set([project.canvas.blocks[0].path]))
  const exporter = createGlxMediaExport(draft.owner, draft.owner.read())
  const urls = new Map<string, string>()
  const { html, diagnostics } = await compileDelivery(project, { media: path => {
    const media = exporter.media(path)
    urls.set(path, media.url)
    return media
  } })
  const written = await exporter.write(draft.root)
  expect(diagnostics).toEqual([])
  const script = decodeURIComponent(html.match(/data:text\/javascript;charset=utf-8,([^"\\]+)/)![1])
  expect(script).toContain('keep.wav')
  expect(project.manifest.media).toHaveLength(3)
  for (const path of project.manifest.media!) {
    expect(needed.has(path)).toBe(true)
    const url = urls.get(path)!
    expect(path.endsWith('/intro.wav') ? html : script).toContain(url)
    expect(written).toContain(join(draft.root, url))
  }
}, 20000)
