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

it('网页原件移走后，按钮声音、DOM 赋值与内嵌 FLAC 都从冷开工程交付，用户自己的对象不改写', async () => {
  const draft = await glxOfficeSession({ 'start.html': '<h1>试听</h1>' })
  const site = join(draft.root, 'site')
  await mkdir(join(site, 'js'), { recursive: true })
  const entry = join(site, 'index.html')
  await writeFile(entry, `
    <audio controls src="intro.wav"></audio><button>试听</button>
    <audio controls id="bell"></audio><audio controls id="chime"></audio><audio controls id="tone"></audio><script>
      const bell = document.getElementById('bell')
      bell.src = 'bell.wav'
      const chime = document.querySelector('#chime')
      chime.setAttribute('src', 'chime.flac')
      document.getElementById('tone').src = 'tone%2Eflac#t=0.01'
      function customLookup(document) {
        document.querySelector('#bell').src = 'keep-dom.wav'
        document.getElementById('tone').setAttribute('src', 'keep-attribute.flac')
      }
    </script><script src="js/button.js"></script>
  `)
  await writeFile(join(site, 'js/button.js'), `
    const sound = new Audio('touch.wav')
    const next = document.createElement('audio')
    next.src = 'next.wav'
    sound.onended = () => next.play()
    next.onended = () => new Audio('end.flac').play()
    document.querySelector('button').onclick = () => sound.play()
    function custom(Audio) { return new Audio('keep.wav') }
  `)
  for (const name of ['intro.wav', 'touch.wav', 'next.wav', 'bell.wav']) await writeFile(join(site, name), wavFixture())
  // 20 ms of silent mono FLAC at 8 kHz, stored as an original rather than a streaming handle.
  const flac = 'ZkxhQwAAACIAoACgAAAAAAFVAfQA8AAAAAAAAAAAAAAAAAAAAAAAAAAAhAAADgYAAABmZm1wZWcAAAAA//hkCACfNwAAAEEt'
  for (const name of ['end.flac', 'chime.flac', 'tone.flac']) await writeFile(join(site, name), Buffer.from(flac, 'base64'))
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
  expect(html).toContain('keep-dom.wav')
  expect(html).toContain('keep-attribute.flac')
  for (const name of ['end.flac', 'chime.flac', 'tone.flac'])
    expect([...needed].some(path => path.endsWith('/' + name)), name).toBe(true)
  expect(html).not.toContain('chime.flac')
  expect(html).not.toContain('tone%2Eflac')
  expect(html.match(/data:audio\/flac;base64,/g)).toHaveLength(2)
  expect(html).toContain('data:audio/flac;base64,' + flac + '#t=0.01')
  expect(script).toContain('data:audio/flac;base64,' + flac)
  expect(project.manifest.media).toHaveLength(4)
  for (const path of project.manifest.media!) {
    expect(needed.has(path)).toBe(true)
    const url = urls.get(path)!
    expect(/\/(intro|bell)\.wav$/.test(path) ? html : script).toContain(url)
    expect(written).toContain(join(draft.root, url))
  }
}, 20000)
