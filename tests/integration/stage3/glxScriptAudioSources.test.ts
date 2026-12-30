// @vitest-environment node
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { compileHtml, ReaderSources } from '../../../src/core/delivery/html'
import { deliveryFiles } from '../../../src/core/v2/glxDeliveryFiles'
import { insertGlxMaterials } from '../../../src/main/workbench/glx/GlxInsert'
import { createGlxMediaExport } from '../../../src/main/workbench/media/glxMedia'
import { wavFixture } from '../../helpers/glxMediaResources'
import { glxOfficeSession } from '../../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {} }))

it('keeps button, source and conditional audio usable after removing the original site and reopening GLX', async () => {
  const draft = await glxOfficeSession({ 'start.html': '<h1>听音</h1>' })
  const site = join(draft.root, 'site'), entry = join(site, 'index.html')
  await mkdir(site)
  const flac = 'ZkxhQwAAACIAoACgAAAAAAFVAfQA8AAAAAAAAAAAAAAAAAAAAAAAAAAAhAAADgYAAABmZm1wZWcAAAAA//hkCACfNwAAAEEt'
  await writeFile(join(site, 'C#4.flac'), Buffer.from(flac, 'base64'))
  await writeFile(join(site, 'chime&echo.flac'), Buffer.from(flac, 'base64'))
  await writeFile(join(site, 'bell+solo.wav'), wavFixture())
  await writeFile(entry, `
    <button onclick="this.dataset.url=new Audio('C%234%2Eflac#t=0.01').getAttribute('src')">试听</button>
    <audio controls></audio>
    <script>
      const source = document.createElement('source')
      source.setAttribute('src', 'bell%2Bsolo.wav')
      document.querySelector('audio').appendChild(source)
      let calls = 0
      function choose() {
        const a = document.querySelector('audio')
        const note = calls++ % 2 ? 'bell%2Bsolo.wav' : 'C%234.flac'
        a.setAttribute('src', note)
        return [a.getAttribute('src'), note]
      }
      const notes = ['C%234.flac', 'chime%26echo.flac#t=0.005']
      function nextNote() {
        const a = document.querySelector('audio')
        a.setAttribute('src', notes[calls++ % 2])
        return [a.getAttribute('src'), calls]
      }
    </script>`)
  await insertGlxMaterials(draft.owner, [entry], { epoch: draft.epoch, pageId: 'start', baseRevision: draft.session.revision })
  await rename(site, site + '-moved')
  const project = await draft.save(), page = project.canvas.blocks[0].path
  const needed = [...deliveryFiles(project, new Set([page]))]
  expect(needed.map(path => path.split('/').at(-1))).toEqual(expect.arrayContaining(['C#4.flac', 'bell+solo.wav', 'chime&echo.flac']))
  const media = createGlxMediaExport(draft.owner, draft.owner.read())
  const reader = new ReaderSources(project, path => media.media(path).url)
  const html = await compileHtml(project.files[page] as string, page, reader)
  expect(reader.diagnostics).toEqual([])
  const files = await media.write(draft.root)
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  try {
    const button = window.document.querySelector('button')!
    button.click()
    const inline = 'data:audio/flac;base64,' + flac
    expect(button.dataset.url).toBe(inline + '#t=0.01')
    const wav = window.document.querySelector('source')!.getAttribute('src')!
    expect(files).toContain(join(draft.root, decodeURIComponent(wav)))
    expect(window.choose()).toEqual([inline, 'C%234.flac'])
    expect(window.choose()).toEqual([wav, 'bell%2Bsolo.wav'])
    expect(window.nextNote()).toEqual([inline, 3])
    expect(window.nextNote()).toEqual([inline + '#t=0.005', 4])
  } finally { window.close() }
}, 20000)
