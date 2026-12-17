// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'

it('keeps layered design originals across GLX revisions while only the rendered art reaches the reader', async () => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { createV10StoreHost } from './tests/helpers/courseV10StoreHost'
      import { createBlankCourseProjectV10 } from './src/core/course/createCourseProjectV10'
      import { buildPublishedCourseV4 } from './src/core/publish/componentPlatform/buildPublishedCourseV3'
      import { newDesign, newLayer } from './src/renderer/workbench/studio/designBoard'
      import { packDesign, unpackDesign } from './src/renderer/workbench/studio/designArchive'
      import { insertEmbeddedDesign, readEmbeddedDesign, commitEmbeddedDesign, extractEmbeddedDesign, changeDesignLink } from './src/renderer/composition/embeddedDesign'
      import { resourceContentSha256Async } from './src/shared/resourceContent'
      import { SourceLinkConflict } from './src/core/course/embeddedSourceLink'

      window.checkDesign = async () => {
        const h = await createV10StoreHost(createBlankCourseProjectV10())
        const { kernel, bridge, first } = h
        const canvas = document.createElement('canvas')
        canvas.width = 80; canvas.height = 48
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#227766'; ctx.fillRect(0, 0, 80, 48)
        const image = await new Promise(resolve => canvas.toBlob(resolve))
        const board = { ...newDesign(), name: '海报', width: 80, height: 48, layers: [
          newLayer('image', { image, group: 'g', width: 80, height: 48 }),
          newLayer('rectangle', { group: 'g', x: 0, y: 0, width: 20, height: 48, color: '#ef9933', blend: 'source-over' }),
          newLayer('text', { hidden: true, locked: true, text: '私有注释' }),
        ] }
        const bytes = await packDesign(board)
        const a = await insertEmbeddedDesign(kernel, kernel.captureTarget(), { bytes })
        const original = await readEmbeddedDesign(kernel, a)
        const assetId = h.model().project.instances[a].authoring.designView.assetId
        const b = await insertEmbeddedDesign(kernel, kernel.captureTarget(), { assetId })
        const c = await insertEmbeddedDesign(kernel, kernel.captureTarget(), { copyOf: assetId })
        const copy = await readEmbeddedDesign(kernel, c)
        const pixel = async (id, host = h) => {
          const doc = new DOMParser().parseFromString(host.model().project.instances[id].data.html, 'text/html')
          const img = new Image()
          img.src = doc.images[0].src
          await img.decode(); ctx.drawImage(img, 0, 0)
          return Array.from(ctx.getImageData(8, 8, 1, 1).data).slice(0,3)
        }
        const depth = first.read().undoDepth
        let current = original
        for (const x of [25, 48]) {
          const layers = current.board.layers.map((item, idx) => idx === 1 ? { ...item, x, flipY: true } : item)
          current = await commitEmbeddedDesign(kernel, a, current.version, { ...current.board, layers }, undefined, 'drag')
        }
        const afterDepth = first.read().undoDepth
        const colors = await Promise.all([a,b,c].map(id => pixel(id)))
        let stale = false
        try { await commitEmbeddedDesign(kernel, b, original.version, original.board) }
        catch (error) { stale = error.message.includes('已改变') }
        await bridge.undo()
        const restored = await pixel(b)
        await bridge.redo()
        const saved = h.driver.load(h.driver.serialize(h.model()))
        const fresh = await createV10StoreHost(saved.project, saved.resources)
        const reopened = await readEmbeddedDesign(fresh.kernel, b)
        const revision = fresh.first.read().revision
        await commitEmbeddedDesign(fresh.kernel, b, reopened.version, reopened.board)
        let extracted
        window.desktopAPI = { exportBinary: async ({ bytes }) => { extracted = await unpackDesign(new Blob([bytes]), { preserveIds: true }); return { path: '海报.design.json' } } }
        await extractEmbeddedDesign(fresh.kernel, b)
        const { payload } = await buildPublishedCourseV4({ project: saved.project, assetBytes: saved.resources.assets })
        const ids = design => [design.id, ...design.layers.map(l => l.id), design.layers[0].group]
        const result = {
          colors, restored, stale, undoSteps: afterDepth - depth, noOp: fresh.first.read().revision === revision,
          imported: ids(board), adopted: ids(original.board), cloned: ids(copy.board), reopened: ids(reopened.board),
          extracted: ids(extracted), moved: extracted.layers[1].x, image: extracted.layers[0].image.type,
          hiddenText: extracted.layers[2].text, locked: extracted.layers[2].locked,
          exposed: /私有注释|designVersion|designView|guoling\\.design/.test(JSON.stringify(payload)),
          visible: JSON.stringify(payload).includes('data:image/png;base64,')
        }
        // The external archive is deliberately formatted differently from a GLX edit.
        const path = '图稿/原件.design.json'
        const external = new TextEncoder().encode(JSON.stringify(JSON.parse(new TextDecoder().decode(bytes)), null, 2))
        const version = await resourceContentSha256Async(external)
        const link = { action: 'link', mode: 'live', path, bytes: external, version }
        await changeDesignLink(kernel, kernel.captureTarget(), a, link, () => true)
        const linked = h.driver.load(h.driver.serialize(h.model()))
        const session = await createV10StoreHost(linked.project, linked.resources)
        const edit = session.kernel
        const asset = () => session.model().project.assets[assetId]
        const change = (input, applicable = true) => changeDesignLink(edit, edit.captureTarget(), b, input, () => applicable)
        const read = () => readEmbeddedDesign(edit, a)
        const loaded = await read()
        const baseline = session.first.read().revision
        const unchanged = await commitEmbeddedDesign(edit, b, loaded.version, loaded.board)
        result.linked = {
          ids: ids(loaded.board), path: asset().workspaceLink.path, mode: asset().workspaceLink.mode,
          noOp: unchanged.version === version && asset().designVersion === version &&
            asset().workspaceLink.version === version && session.first.read().revision === baseline,
        }
        const updated = await packDesign({ ...board, layers: board.layers.map((l, i) => i === 1 ? { ...l, color: '#375fff' } : l) })
        const refresh = { action: 'refresh', bytes: updated }
        const rejected = async (job, check) => {
          try { await job; return false } catch (error) { return check(error) }
        }
        result.obsolete = await rejected(change(refresh, false), e => e.message.includes('已切换'))
        result.mismatch = await rejected(change({ ...refresh, version }), e => e.message.includes('已改变'))
        result.invalid = await rejected(change({ ...refresh, bytes: new Uint8Array([1]) }), e => e.message.includes('果铃设计'))
        await change(refresh)
        result.linkedColors = await Promise.all([a,b,c].map(id => pixel(id, session)))
        result.linkDepth = session.first.read().undoDepth
        await session.bridge.undo()
        result.undoColor = await pixel(b, session)
        await session.bridge.redo()
        await change({ action: 'mode', mode: 'manual' })
        result.paused = asset().workspaceLink.mode
        const latest = await read()
        await commitEmbeddedDesign(edit, a, latest.version, { ...latest.board, name: '手改稿' })
        result.conflict = await rejected(change({ action: 'refresh', bytes: external }), e => e instanceof SourceLinkConflict)
        result.kept = (await read()).board.name
        const commit = 'f'.repeat(40)
        await change({ action: 'link', path, mode: 'pinned', commit, bytes: external, overwrite: true })
        result.pinned = asset().workspaceLink.commit === commit && await rejected(change(refresh), e => e.message.includes('已固定'))
        await change({ action: 'unlink' })
        const detached = await read(), detachedRevision = session.first.read().revision
        await commitEmbeddedDesign(edit, b, detached.version, detached.board)
        result.detached = !asset().workspaceLink && (await read()).version === version &&
          session.first.read().revision === detachedRevision
        session.bridge.dispose(); fresh.bridge.dispose(); bridge.dispose()
        return result
      }
    ` }, bundle: true, write: false, outfile: 'embedded-design.js', platform: 'browser', format: 'iife',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' },
  })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/design', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
    await page.goto('http://localhost/design')
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    const value = await page.evaluate(() => (window as any).checkDesign())
    expect(value).toMatchObject({ colors: [[34,119,102], [34,119,102], [239,153,51]], restored: [239,153,51],
      stale: true, undoSteps: 1, noOp: true, moved: 48, hiddenText: '私有注释', locked: true, image: 'image/png',
      exposed: false, visible: true, reopened: value.adopted, extracted: value.adopted })
    for (const id of value.adopted) expect([...value.imported, ...value.cloned]).not.toContain(id)
    expect(value).toMatchObject({
      linked: { ids: value.imported, path: '图稿/原件.design.json', mode: 'live', noOp: true },
      obsolete: true, mismatch: true, invalid: true, linkDepth: 1,
      linkedColors: [[55,95,255], [55,95,255], [239,153,51]], undoColor: [239,153,51],
      paused: 'manual', conflict: true, kept: '手改稿', pinned: true, detached: true,
    })
  } finally { await browser.close() }
}, 30000)
