import { test, expect, type ElectronApplication } from '@playwright/test'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DocumentSaveFact } from '../../src/shared/workbench/documentSave'
import { action, filesFixture, saved, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, docState, hit, openLiveCanvas, preview, writeCanvas } from './helpers/glxLiveCanvas'

type Probe = typeof globalThis & { g15SaveFacts: DocumentSaveFact[] }

// Observe Main's real save lifecycle. A clean document is already !dirty before the click.
async function observe(app: ElectronApplication) {
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const { documentHost } = load('./dist-electron/main/workbench/documentHost.js') as typeof import('../../src/main/workbench/documentHost')
    const facts = (globalThis as Probe).g15SaveFacts = [] as DocumentSaveFact[]
    documentHost().subscribeSaves(fact => facts.push(structuredClone(fact)))
  })
  return () => app.evaluate(() => (globalThis as Probe).g15SaveFacts)
}

test('G15 干净 GLX 主动保存等到 saved，热开与冷开答题不重写原件', async ({}, info) => {
  const fixture = filesFixture(info), name = '校园节水行动.glx', file = join(fixture.workspace, name)
  const source = `<!doctype html><meta charset="utf-8">
    <h1>上月用水 9000 吨，本月 7740 吨。节水率是多少？</h1>
    <button style="width:160px;height:75px">14%</button><output></output>
    <script>document.querySelector('button').onclick=()=>{
      const saved=9000-7740
      document.querySelector('output').textContent='按总量计算，9000 - 7740 = '+saved+' 吨，节水 '+(100*saved/9000)+'%。不能直接平均各班比例。'
    }</script>`
  await writeCanvas(file, [{ id: 'quiz', title: '节水率', source }])
  const baseline = () => ({ bytes: readFileSync(file), mtime: statSync(file).mtimeMs })
  let savedFile: ReturnType<typeof baseline> | undefined, pid: number | undefined
  for (const cold of [false, true]) await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    const facts = await observe(app)
    expect(app.process().pid).not.toBe(pid)
    pid = app.process().pid
    await openLiveCanvas(desktop, fixture.workspace, name)
    const initial = await docState(page, file)
    expect(initial).toMatchObject({ dirty: false, saving: false })
    expect(await facts()).toEqual([])
    if (!cold) {
      await action(page, '已保存').click()
      await expect.poll(async () => (await facts()).at(-1)?.status).toBe('saved')
      const events = await facts()
      expect(events).toEqual([
        expect.objectContaining({ status: 'saving', documentId: initial.documentId, revision: initial.revision }),
        expect.objectContaining({ status: 'saved', documentId: initial.documentId, saveId: events[0].saveId,
          savedRevision: initial.revision, currentRevision: initial.revision }),
      ])
      savedFile = baseline()
    }
    const before = await docState(page, file), expectedSaves = await facts()
    expect(before).toEqual(initial)
    expect((await saved(file)).source).toBe(source)
    expect(baseline()).toEqual(savedFile)
    await preview(page)
    const owner = canvasFrame(page), feedback = owner.contentFrame().locator('output')
    await expect(feedback).toBeEmpty()
    await hit(owner, 'button')
    await expect(feedback).toHaveText('按总量计算，9000 - 7740 = 1260 吨，节水 14%。不能直接平均各班比例。')
    expect(await docState(page, file)).toEqual(before)
    await preview(page, false)
    expect(await docState(page, file)).toEqual(before)
    expect(await facts()).toEqual(expectedSaves)
    expect(baseline()).toEqual(savedFile)
  })
  expect(baseline()).toEqual(savedFile)
})
