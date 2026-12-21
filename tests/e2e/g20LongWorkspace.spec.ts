import { expect, test } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { chooseM20Workspace, closeM20, m20Tree } from './helpers/g20M20Harness'
import { active, edit, filesFixture, heading, html, launchFiles, projectFile, save, saved } from './helpers/glxDesktopFiles'
import { searchHistory, seedHistory } from './helpers/glxHistory'

test('M14 keeps 10000 facts accessible while switching 10 documents, two courses and four attachment snapshots', async ({}, info) => {
  test.setTimeout(300000)
  const fixture = filesFixture(info), { directory, workspace } = fixture
  const names = Array.from({ length: 8 }, (_, i) => `压力教案${i + 1}.md`).concat(['压力课件1.glx', '压力课件2.glx'])
  const originalSources = names.slice(0, 8).map((_, i) => `# 中文教案 ${i + 1}\n\n` + '保留独立正文与附件引用。\n'.repeat(200))
  for (const [index, name] of names.entries()) {
    if (index < 8) writeFileSync(join(workspace, name), originalSources[index])
    else await projectFile(join(workspace, name), name)
  }
  let { app, page } = await launchFiles(fixture)
  const timings: { round: number; name: string; visibleMs: number }[] = [], editTimings: { name: string; saveMs: number }[] = [], metrics: unknown[] = [], errors: string[] = []
  const expectedSources = names.slice(0, 8).map((name, i) => `${originalSources[i]}\n连续编辑 ${name}：第一轮。`)
  const updated = (name: string) => '连续编辑 ' + name
  const early = '早期唯一可找回记录'
  try {
    page.on('pageerror', error => errors.push(error.message))
    await chooseM20Workspace(app, page, workspace)
    const prepared = await page.evaluate(async ({ workspace, names }) => {
      const api = window.desktopAPI!, execution = api.execution!, documents = api.documents!
      const space = await execution.workspace(workspace), conversation = space.conversations[0] ?? await execution.createConversation(space.workspace.workspaceId)
      const attachments = []
      for (let i = 0; i < 4; i++) { const snapshot = await api.attachments!.receive({ name: `资料${i + 1}.txt`, bytes: new TextEncoder().encode(`资料${i + 1}：原始快照不可变。`.repeat(1000)), source: 'file', mediaType: 'text/plain' }); const rep = snapshot.representations.find(value => value.kind === 'text')!; attachments.push({ attachmentId: snapshot.id, representationId: rep.id }) }
      const drafts = []
      for (const name of names) { const snapshot = await documents.open(`${workspace}/${name}`); drafts.push({ documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, writable: [{ kind: 'document' as const }] }) }
      await execution.draft({ workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId, expectedRevision: conversation.revision, text: '十文档切换压力草稿，保留中文输入。', documents: drafts, attachments })
      return { conversationId: conversation.conversationId, workspaceId: space.workspace.workspaceId, drafts, attachments }
    }, { workspace, names })
    await seedHistory(app, prepared.conversationId, early)
    await page.reload()
    await expect(page.getByLabel('给果铃AI发消息')).toHaveValue('十文档切换压力草稿，保留中文输入。')
    await expect(page.locator('[data-execution-item]')).toHaveCount(100)
    const tree = m20Tree(page)
    for (let round = 0; round < 3; round++) {
      for (const [index, name] of names.entries()) {
        const begin = performance.now(); await tree.getByRole('button', { name, exact: true }).dblclick()
        if (name.endsWith('.md')) await expect(page.getByRole('region', { name: `教学文档 ${name}`, exact: true })).toBeVisible()
        else await expect(heading(page)).toHaveText(round ? updated(name) : name)
        timings.push({ round, name, visibleMs: performance.now() - begin })
        if (round === 0) {
          const saveBegin = performance.now()
          if (index < 8) {
            const editor = page.getByRole('region', { name: `教学文档 ${name}`, exact: true })
            await editor.getByRole('button', { name: '源码', exact: true }).click()
            const source = editor.getByLabel('正文源文编辑')
            await source.click()
            await source.press('Control+A')
            await page.keyboard.insertText(expectedSources[index])
            await editor.getByRole('button', { name: '保存', exact: true }).click()
            await expect.poll(() => readFileSync(join(workspace, name), 'utf8')).toBe(expectedSources[index])
          } else {
            await edit(page, updated(name))
            await save(page)
            expect((await saved(join(workspace, name))).source).toBe(html(updated(name)))
          }
          editTimings.push({ name, saveMs: performance.now() - saveBegin })
        }
        await expect(active(page)).toHaveCount(index < 8 ? 0 : 1)
        await expect(page.getByLabel('给果铃AI发消息')).toHaveValue('十文档切换压力草稿，保留中文输入。')
      }
      metrics.push(await app.evaluate(({ app }) => app.getAppMetrics().map(metric => ({ type: metric.type, memory: metric.memory, cpu: metric.cpu }))))
    }
    await (await searchHistory(page, early)).click()
    await expect(page.getByText(/历史事件 14/)).toBeVisible()
    expect(await page.locator('[data-execution-item]').count()).toBe(100)
    const retained = await page.evaluate(async input => { const api = window.desktopAPI!, conversation = await api.execution!.conversation(input.workspaceId, input.conversationId); return { attachments: conversation?.inputAttachments, documents: await Promise.all(input.drafts.map(ref => api.documents!.read(ref.documentId))), facts: (await api.execution!.timeline(input.conversationId)).cursor } }, prepared)
    expect(retained.attachments).toEqual(prepared.attachments); expect(retained.documents).toHaveLength(10); expect(retained.facts).toBe(10000)
    expect(retained.documents.every(document => !document.dirty)).toBe(true)
    for (let i = 0; i < 8; i++) expect(retained.documents[i]!.model).toMatchObject({ kind: 'markdown', source: expectedSources[i] })
    for (let i = 8; i < 10; i++) {
      expect(retained.documents[i].model.resources.glx).toBeDefined()
      expect((await saved(join(workspace, names[i]))).source).toBe(html(updated(names[i])))
    }
    await closeM20(app)
    const reopenBegin = performance.now()
    ;({ app, page } = await launchFiles(fixture))
    page.on('pageerror', error => errors.push(error.message))
    await chooseM20Workspace(app, page, workspace)
    const reopenedTree = m20Tree(page)
    await reopenedTree.getByRole('button', { name: names[0]!, exact: true }).dblclick()
    const reopenedEditor = page.getByRole('region', { name: `教学文档 ${names[0]}`, exact: true })
    await expect(reopenedEditor).toBeVisible()
    await reopenedEditor.getByRole('button', { name: '源码', exact: true }).click()
    const reopenedSource = reopenedEditor.getByLabel('正文源文编辑')
    const reopenedDocument = await page.evaluate(async file => window.desktopAPI!.documents!.open(file), join(workspace, names[0]!))
    expect(reopenedDocument.model).toMatchObject({ kind: 'markdown', source: expectedSources[0] })
    const continuedSource = `${expectedSources[0]}\n关闭重开后继续编辑。`
    await reopenedSource.click()
    await reopenedSource.press('Control+A')
    await page.keyboard.insertText(continuedSource)
    await reopenedEditor.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => readFileSync(join(workspace, names[0]!), 'utf8')).toBe(continuedSource)
    await reopenedTree.getByRole('button', { name: names[8]!, exact: true }).dblclick()
    await expect(heading(page)).toHaveText(updated(names[8]))
    await (await searchHistory(page, early)).click()
    await expect(page.getByText(/历史事件 14/)).toBeVisible()
    const reopened = await page.evaluate(async input => { const api = window.desktopAPI!, conversation = await api.execution!.conversation(input.workspaceId, input.conversationId); return { attachments: conversation?.inputAttachments, facts: (await api.execution!.timeline(input.conversationId)).cursor } }, prepared)
    expect(reopened).toMatchObject({ attachments: prepared.attachments, facts: 10000 })
    metrics.push(await app.evaluate(({ app }) => app.getAppMetrics().map(metric => ({ type: metric.type, memory: metric.memory, cpu: metric.cpu }))))
    expect(errors).toEqual([])
    const evidence = join(directory, 'evidence.json'); writeFileSync(evidence, JSON.stringify({ machine: { platform: process.platform, arch: process.arch, cpus: os.cpus().length, memory: os.totalmem() }, workload: { events: 10000, documents: 10, courses: 2, attachments: 4, savedEdits: 10 }, timings, editTimings, reopenMs: performance.now() - reopenBegin, metrics, retainedFacts: retained.facts, reopenedFacts: reopened.facts, continuedSource, errors, providerRequests: 0 }, null, 2))
    await info.attach('long-workspace', { path: evidence, contentType: 'application/json' })
  } finally { await closeM20(app) }
})
