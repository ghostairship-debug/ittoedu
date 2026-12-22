// @vitest-environment node
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { expect, it } from 'vitest'
import { compileDelivery, safeTransformOptions } from '../../../src/core/delivery'
import { parseProjectDocuments, serializeProjectDocuments } from '../../../src/core/v2/guolingProject'
import { blueDescent, byOrder, canvas, evidence, lab, movie, movieSource, originalChoices, originalLab, pages, scenes } from '../../fixtures/glx-v2/blueDescent'
import design from '../../fixtures/glx-v2/blueVisualRevision.json'
import { GlxWorkingCopyBridge } from '../../../src/main/workbench/external/GlxWorkingCopyBridge'

it('深蓝之下 · 20 幕中新增、复制、删除和单步撤销均同步目录和实验块', () => {
  const draft = blueDescent()
  expect(draft.snapshot().deck.pages).toHaveLength(20)
  draft.edit({ operationId: 'add-and-copy', expectedRevision: 0, operations: [
    { op: 'page.add', page: { id: 'extra', title: '过渡', path: 'extra.html', ...canvas } },
    { op: 'page.duplicate', pageId: 'pressure', newPageId: 'copy', path: 'pages/copy.html' },
  ] })
  const expanded = draft.snapshot()
  expect(expanded.deck.pages).toHaveLength(22)
  expect(expanded.deck.pages[8]).toMatchObject({ id: 'copy', nextPageId: 'evidence' })
  expect(expanded.canvas.blocks[1]).toMatchObject({ pageId: 'copy', path: lab })
  expect(expanded.files['pages/copy.html']).toBe(expanded.files[pages[7].path])
  draft.edit({ operationId: 'remove', expectedRevision: 1, operations: [
    { op: 'page.remove', pageId: 'copy' }, { op: 'page.remove', pageId: 'extra' },
  ] })
  expect(draft.snapshot().deck.toc.flatMap(c => c.pageIds)).toEqual(scenes.map(s => s.key))
  expect(draft.snapshot().canvas.blocks).toHaveLength(1)
  expect(draft.undo()).toBe(true)
  expect(draft.snapshot()).toEqual(expanded)
}, 30_000)

async function redesignedProject() {
  const draft = blueDescent()
  const edited = draft.snapshot()
  edited.files[lab] = originalLab.replace('环境总压 · 近似', '总压读数 · 近似')
  edited.files[evidence] = originalChoices.replace('镜头拍到了什么？', '镜头拍到哪些证据？')
  draft.commit(edited, 0)

  // Reapply the recorded model response to its actual checkout, while the
  // teacher edits the live page order, title, cameras and named states.
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(movieSource)) hash.update(chunk)
  const copy = await GlxWorkingCopyBridge.materialize(draft, tmpdir(), {
    [movie]: { digest: hash.digest('hex'), stream: () => createReadStream(movieSource) },
  })
  try {
    const pageId = 'pressure'
    draft.edit({ operationId: 'human', expectedRevision: 1, operations: [
      { op: 'page.move', pageId, index: 4, chapterPath: ['下潜探究', '随堂实验'] },
      { op: 'page.update', pageId, patch: { title: '水压实验 · 保留手改' } },
      { op: 'camera.add', camera: { pageId, id: 'meter', name: '压力仪表', blockId: 'lab' } },
      { op: 'camera.add', camera: { pageId, id: 'notes', name: '实验提示', viewport: { x: 50, y: 130, w: 570, h: 650 } } },
      { op: 'state.add', state: { pageId, id: 'experiment', name: '实验', visibleBlockIds: ['lab'], initial: true } },
      { op: 'state.add', state: { pageId, id: 'predict', name: '先预测', visibleBlockIds: [] } },
    ] })
    const human = draft.snapshot()
    expect(human.deck.pages.map(p => p.id)).toEqual(byOrder)
    expect(human.deck.toc).toContainEqual({
      chapter: '下潜探究', pageIds: [], children: [{ chapter: '随堂实验', pageIds: ['pressure'] }],
    })
    for (const path of [lab, evidence]) {
      const html = edited.files[path] as string
      const css = path === lab ? design.lab : design.evidence
      await writeFile(join(copy.root, path), html.replace('</style>', css + '</style>'))
    }
    expect(await copy.merge()).toMatchObject({ status: 'applied', revision: 3 })
    const after = draft.snapshot()
    expect(after.deck).toEqual(human.deck)
    expect(after.canvas).toEqual(human.canvas)
    for (const path of [lab, evidence]) {
      const script = (source: string) => source.match(/<script>([\s\S]+?)<\/script>/)![1]
      expect(after.files[path]).toContain(path === lab ? design.lab : design.evidence)
      expect(script(after.files[path] as string)).toBe(script(edited.files[path] as string))
    }
    expect(draft.undo()).toBe(true)
    expect(draft.snapshot()).toEqual(human)
    const relations = serializeProjectDocuments(after)
    expect(Object.values(relations).join('')).not.toMatch(/<script>|<button|总压读数|镜头拍到哪些证据|domTextOverrides/)
    return parseProjectDocuments(relations, after.files)
  } finally {
    await copy.release()
  }
}

it('深蓝之下 · 第 8 幕移到第 5 幕，人工决策和两处交互经 AI 改版、关系重读及安全档离线编译后仍生效', async () => {
  const started = Date.now()
  const timing: Record<string, number> = {}
  const mark = (phase: string) => { timing[phase] = Date.now() - started }
  const { html, profile, diagnostics } = await compileDelivery(await redesignedProject(), {
    media(path) {
      expect(path).toBe(movie)
      return { url: 'crossota.mp4', mime: 'video/mp4' }
    },
  })
  expect(profile).toBe('safe')
  expect(diagnostics).toEqual([])
  expect(safeTransformOptions).not.toHaveProperty('mangleProps')
  expect(html).not.toMatch(/临时过渡页|domTextOverrides|source-guoling\.|\.guoling[\\/]|src[\\/]player[\\/]|coursePlayer|(?:src|href)="https?:/i)

  const directory = await mkdtemp(join(tmpdir(), 'blue-reader-'))
  mark('compiled')
  // The Linux job provides Xvfb. Exercise the desktop compositor there, including
  // the nested film and 20 animated canvas frames.
  const desktop = process.platform === 'linux' && !!process.env.CI && !!process.env.DISPLAY
  const browser = await launchTestChromium({ h264: true, headless: !desktop })
  const errors: string[] = []
  mark('launched')
  let frames = 0
  const diagnostic = setTimeout(() => {
    console.error('Blue Descent incomplete', { timing, desktop, frames, browser: browser.version(), errors: errors.slice(0, 3) })
  }, 90_000)
  try {
    const page = await browser.newPage({ offline: true, viewport: canvas })
    page.setDefaultTimeout(3000)
    page.on('framenavigated', () => { frames++ })
    page.on('crash', () => errors.push('Reader crashed'))
    page.on('pageerror', err => errors.push(err.message))
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
    await copyFile(movieSource, join(directory, 'crossota.mp4'))
    const reader = join(directory, 'reader.html')
    await writeFile(reader, html)
    page.on('request', request => {
      if (/^https?:/i.test(request.url())) errors.push('Unexpected network request: ' + request.url().slice(0, 100))
    })
    // A hidden film can defer the top-level load event. Check every scene and
    // image directly here, then require actual decoding and playback on entry.
    await page.goto(pathToFileURL(reader).href, { waitUntil: 'domcontentloaded', timeout: 30_000 })
    mark('parsed')
    await expect.poll(() => page.locator('section[data-page]').evaluateAll((sections, count) => {
      if (sections.length !== count) return ['pages: ' + sections.length]
      return sections.flatMap(section => {
        const doc = section.querySelector('iframe')?.contentDocument
        return doc?.querySelector('main') && doc.readyState !== 'loading' && [...doc.images].every(image => image.complete)
          ? [] : [section.getAttribute('data-page')]
      })
    }, scenes.length), { timeout: 30_000 }).toEqual([])
    mark('scenes')
    const active = page.locator('section[data-page]:not([hidden])')
    // Check the placed HTML objects, including the three feedback states,
    // independently of the conversion code. The experiment has its own frame.
    const layouts = await page.locator('section[data-page]').evaluateAll(sections => sections.map(section => {
      const doc = section.querySelector('iframe')!.contentDocument!
      const objects = [...doc.querySelectorAll<HTMLElement>('main :is(i,p,img,button,iframe)[style]')]
      const positions = objects.map(({ tagName, style }) => [tagName, ...[style.left, style.top, style.width, style.height].map(parseFloat)])
      for (const block of section.querySelectorAll<HTMLElement>('[data-block]')) {
        const { left, top, width, height } = block.style
        positions.push(['IFRAME', ...[left, top, width, height].map(parseFloat)])
      }
      return { id: section.getAttribute('data-page'), positions: positions.sort(),
        missing: [...doc.images].filter(image => !image.naturalWidth).length }
    }))
    let common = 0, feedback = 0
    for (const scene of scenes) {
      const states = scene.states?.flatMap(state => state.objects) ?? []
      common += scene.objects.length
      feedback += states.length
      const positions = [...scene.objects, ...states].map(o => [
        o.type === 'text' ? (o.to ? 'BUTTON' : 'P') : o.type === 'shape' ? 'I' : o.type === 'program' ? 'IFRAME' : 'IMG',
        o.x, o.y, o.width, o.height,
      ]).sort()
      expect(layouts.find(item => item.id === scene.key)).toMatchObject({ positions, missing: 0 })
    }
    expect({ common, feedback }).toEqual({ common: 187, feedback: 9 })
    mark('layout')
    const click = async (selector: string) => {
      await page.locator(selector).click()
      return active.getAttribute('data-page')
    }
    const choose = async (menu: string, selector: string) => {
      await click(menu + ' summary')
      return click(menu + ' button' + selector)
    }
    expect(await active.getAttribute('data-page')).toBe('opening')
    expect(await page.locator('#jump').textContent()).toContain('水压实验 · 保留手改')
    const fixed = await click('#jump')
    expect(fixed).toBe('pressure')

    const camera = () => active.evaluate(node => ({ id: node.dataset.camera, transform: node.style.transform }))
    const overview = await camera()
    await choose('#cameras', '[data-camera="meter"]')
    const cameras = [await camera()]
    for (const selector of ['#nextCamera', '#previousCamera']) {
      await click(selector)
      cameras.push(await camera())
    }
    expect(cameras.map(c => c.id)).toEqual(['meter', 'notes', 'meter'])
    expect(new Set([overview.transform, ...cameras.map(c => c.transform)]).size).toBe(3)
    expect(cameras[0]).toEqual(cameras[2])

    const block = active.locator('[data-block="lab"]')
    const state = async () => [await active.getAttribute('data-state'), await block.isVisible()]
    const states = [await state()]
    for (const id of ['predict', 'experiment']) {
      await choose('#states', `[data-state="${id}"]`)
      states.push(await state())
    }
    expect(states).toEqual([['experiment', true], ['predict', false], ['experiment', true]])
    const labFrame = block.frameLocator('iframe')
    expect(await labFrame.locator('.meter').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('repeating-radial-gradient')
    expect(await labFrame.locator('.small').textContent()).toBe('总压读数 · 近似')
    const readings = []
    for (const depth of [0, 1000, 4000]) {
      await labFrame.locator(`button[data-depth="${depth}"]`).click()
      readings.push(await Promise.all(['depth', 'mpa', 'atm'].map(id => labFrame.locator('#' + id).textContent())))
    }
    expect(readings).toEqual([['0', '0.10', '1'], ['1,000', '10.2', '100'], ['4,000', '40.3', '398']])

    mark('pressure')
    const turns = []
    for (const id of ['#back', '#next', '#next', '#back', '#jump']) turns.push(await click(id))
    expect(turns).toEqual(['twilight', 'pressure', 'colour', 'pressure', 'evidence'])
    const quiz = active.frameLocator('iframe')
    expect(await quiz.locator('main > button').first().evaluate(el => getComputedStyle(el).backgroundImage)).toContain('repeating-linear-gradient')
    expect(await quiz.locator('main').textContent()).toContain('镜头拍到哪些证据？')
    const answers = []
    for (const id of ['interpretation', 'question', 'observation']) {
      await quiz.locator(`button[data-answer="${id}"]`).click()
      answers.push(await quiz.locator('aside p:first-child:visible').textContent())
    }
    expect(answers).toEqual(['“一定”超出了现有证据。', '这是可继续调查的问题。', '这是可以记录的观察。'])

    expect(await page.locator('#toc [data-jump]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-jump'))))
      .toEqual(byOrder)
    const film = page.locator('section[data-page="crossota"]').frameLocator('iframe').frameLocator('main iframe').locator('video')
    const before = await film.evaluate((v: HTMLVideoElement) => ({ paused: v.paused, ended: v.ended, time: v.currentTime }))
    expect(before).toMatchObject({ paused: true, ended: false })
    mark('quiz')
    const tour = [await choose('#toc', '[data-jump="opening"]')]
    for (let i = 1; i < byOrder.length; i++) {
      tour.push(await click('#next'))
      if (byOrder[i] === 'crossota') {
        await expect.poll(() => film.evaluate((v: HTMLVideoElement) => {
          if (v.error) throw new Error('Crossota playback ' + v.error.code + ': ' + v.error.message)
          return v.paused || v.videoWidth === 0 ? 0 : v.currentTime
        }), { timeout: 10_000 }).toBeGreaterThan(before.time)
        mark('video')
      }
    }
    expect(tour).toEqual(byOrder)
    expect(await film.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)

    await choose('#toc', '[data-jump="crossota"]')
    await active.frameLocator('iframe').locator('footer button[data-jump="route"]').click()
    await expect.poll(() => active.getAttribute('data-page')).toBe('route')
    const route = active.frameLocator('iframe')
    const ocean = route.frameLocator('iframe[aria-hidden]').locator('canvas')
    await expect.poll(() => ocean.evaluate((c: HTMLCanvasElement) =>
      [c.width, c.height, c.getContext('2d')!.getImageData(0, 0, 1, 1).data[3]]))
      .toEqual([canvas.width, canvas.height, 255])
    expect(await active.evaluate(section => section.getBoundingClientRect().bottom <=
      document.querySelector('nav')!.getBoundingClientRect().top + 1)).toBe(true)
    await route.frameLocator('main iframe').locator('button[data-scene="pressure"]').click()
    await expect.poll(() => active.getAttribute('data-page')).toBe('pressure')
    mark('navigation')
    expect(errors).toEqual([])
    console.log('Blue Descent', JSON.stringify({
      timing, desktop, frames,
      chrome: browser.version(), bytes: Buffer.byteLength(html), pages: tour.length,
      fixed, turns, cameras, states, readings, answers,
    }))
  } finally {
    mark('closing')
    await browser.close()
    clearTimeout(diagnostic)
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)
