/** Isolated real-App acceptance. Edits use the existing formal project tool owner. */
import { expect, test, type ElectronApplication } from '@playwright/test'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { action, active, filesFixture, frame, openFile, save, snapshot, withFiles, type Desktop } from './helpers/glxDesktopFiles'

type Change = { path: string; before: string; after: string }
type Config = { sourcePath: string; sourceSha256?: string; content: Change; parameter: Change }
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

async function sample(directory: string): Promise<Config> {
  const sourcePath = path.join(directory, '月相.glx')
  const html = `<!doctype html><meta charset="utf-8"><h1>月相观察</h1>
<label>角度<input type="range" min="0" max="180" value="45" id="angle"></label>
<output id="angleOut"></output><output id="fraction"></output>
<script>
const slider=document.querySelector('#angle')
function update(){
  const angle=Number(slider.value)
  document.querySelector('#angleOut').textContent=angle+'°'
  document.querySelector('#fraction').textContent=Math.round((1-Math.cos(angle*Math.PI/180))*50)+'%'
}
slider.addEventListener('input',update)
update()
</script>`
  await fs.writeFile(sourcePath, await createGlxBytes(createGlxModel({ title: '月相', files: { 'index.html': Buffer.from(html) } })))
  return { sourcePath, content: { path: 'index.html', before: '月相观察', after: '月相互动实验' },
    parameter: { path: 'index.html', before: 'value="45"', after: 'value="90"' } }
}

test('reference copy supports content, structure and business changes through formal tools, save and cold reopen', async ({}, info) => {
  test.setTimeout(180_000)
  const fixture = filesFixture(info), { directory, workspace } = fixture
  const configPath = process.env.REFERENCE_FREEDOM_CONFIG
  const config: Config = configPath ? JSON.parse(await fs.readFile(configPath, 'utf8')) : await sample(directory)
  for (const change of [config.content, config.parameter]) {
    if (!change?.path || !change.before || !change.after || change.before === change.after) throw new Error('Each distinct content/parameter change needs a path, before and after.')
  }
  const source = path.resolve(config.sourcePath), original = await fs.readFile(source), sourceHash = hash(original)
  if (config.sourceSha256) expect(sourceHash).toBe(config.sourceSha256)
  const filename = path.join(workspace, path.basename(source))
  await fs.writeFile(filename, original, { flag: 'wx' })
  // These are the application's existing in-process document tools with a scoped
  // write run, not a filesystem rewrite or an emulated authoring model.
  const begin = async (app: ElectronApplication, id: string, runId: string) => app.evaluate(async ({ app }, input) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
    await host.tools.beginRun({ runId: input.runId, actor: 'agent', documents: [{ documentId: input.id, writable: [{ kind: 'document' }] }],
      fileAccess: { permission: 'workspace', workspaceRoot: input.workspace } })
  }, { id, runId, workspace })
  const call = async (app: ElectronApplication, runId: string, name: string, input: Record<string, unknown>) => app.evaluate(async ({ app }, args) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
    return host.tools.execute(args.runId, args.callId, { name: args.name, input: args.input })
  }, { runId, callId: randomUUID(), name, input })
  const stop = async (app: ElectronApplication, runId: string) => app.evaluate(async ({ app }, id) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    await load('./dist-electron/main/workbench/documentHost.js').documentHost().tools.stop(id)
  }, runId)
  const exercise = async (desktop: Desktop, cold: boolean) => {
    const { app, page } = desktop
    await openFile(desktop, filename)
    const initial = await snapshot(page, filename)
    const id = initial.documentId, run = randomUUID()
    await begin(app, id, run)
    const tool = async (name: string, input: Record<string, unknown>) => {
      const result = await call(app, run, name, input)
      if (result.kind !== 'read') throw new Error(name + ' ' + JSON.stringify(result))
      return result.data
    }
    const sourceText = async (path: string) => {
      let content = '', offset = 0
      for (;;) {
        const chunk = await tool('file.read', { source: 'project', path, offset })
        if (typeof chunk.content !== 'string') throw new Error('未读到源码 ' + path)
        content += chunk.content
        if (chunk.nextOffset == null) return content
        if (chunk.nextOffset <= offset) throw new Error('读取偏移未前进 ' + path)
        offset = chunk.nextOffset
      }
    }
    try {
      await tool('file.list', { source: 'project' })
      for (const change of [config.content, config.parameter]) {
        const before = await sourceText(change.path)
        if (!cold) {
          expect(before.split(change.before)).toHaveLength(2)
          await tool('file.patch', { source: 'project', path: change.path, oldText: change.before, newText: change.after })
          expect(await sourceText(change.path)).toBe(before.replace(change.before, () => change.after))
        } else expect(before).toContain(change.after)
      }
      if (!cold) {
        const target = 'practice-' + randomUUID() + '.html'
        await tool('file.write', { source: 'project', path: target, mode: 'create', content: '<h1>延伸练习</h1>' })
        await tool('project.edit', { operationId: randomUUID(), expectedRevision: (await snapshot(page, filename)).revision,
          operations: [{ op: 'page.add', page: { id: randomUUID(), path: target, title: '参考改造：延伸练习', width: 1280, height: 720 } }] })
      }
      expect(JSON.stringify(await tool('file.read', { source: 'project', section: 'deck' }))).toContain('参考改造：延伸练习')
    } finally { await stop(app, run) }
    return initial
  }
  let firstPid: number | undefined, saved: unknown
  await withFiles(fixture, async desktop => {
    firstPid = desktop.app.process().pid
    await exercise(desktop, false)
    expect((await snapshot(desktop.page, filename)).dirty).toBe(true)
    await save(desktop.page)
    saved = (await snapshot(desktop.page, filename)).model
  })
  await withFiles(fixture, async desktop => {
    const { page, app } = desktop
    expect(app.process().pid).not.toBe(firstPid)
    const current = await exercise(desktop, true)
    expect(current.model).toEqual(saved)
    expect(current.dirty).toBe(false)
    await action(page, '预览').click()
    const view = frame(page)
    await expect(view.locator('#angleOut')).toHaveText('90°')
    await expect(view.locator('#fraction')).toHaveText('50%')
    await expect(view.getByText(config.content.after, { exact: true })).toBeVisible()
    await view.locator('#angle').press('Home')
    await expect(view.locator('#angleOut')).toHaveText('0°')
    await expect(view.locator('#fraction')).toHaveText('0%')
    if (!configPath) {
      await action(page, '下一页').click()
      await expect(view.locator('h1')).toHaveText('延伸练习')
    }
    await action(page, '返回编辑').click()
    await expect(active(page).locator('.glx-page-rail')).toContainText('参考改造：延伸练习')
  })
  expect(hash(await fs.readFile(source))).toBe(sourceHash)
})
