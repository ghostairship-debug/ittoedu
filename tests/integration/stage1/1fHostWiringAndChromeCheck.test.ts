// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { describe, expect, it } from 'vitest'
import { createGlxModel, isGlxV2Model } from '../../../src/core/drivers/GlxV2Driver'
import { compileDelivery } from '../../../src/core/delivery'
import { withProjectEditTool } from '../../../src/core/tools/ProjectFileTools'
import { committedFact } from '../../../src/core/tools/modelToolResult'
import { ordinaryTools } from '../../../src/core/tools/ordinaryTools'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'

describe('Stage 1 host gateway, document history and reader compiler', () => {
  it('keeps protection outside templates and lets readers select and copy their own input', async () => {
    const browser = await launchTestChromium()
    const page = await browser.newPage({ offline: true })
    try {
      for (const nested of ['<template><body>示例</body></template>',
        '<svg><foreignObject><body><p>示例</p></body></foreignObject></svg>']) {
        const source = '<!doctype html><body>' + nested +
          '<p id="question">问题</p><input id="brief" value="短答"><textarea>长答</textarea>' +
          '<div contenteditable><b>笔记</b></div><input readonly id="answer" value="答案"></body>'
        const probe = await compileDelivery(source, { profile: 'enhanced', protection: { visibleWatermark: '标记' },
          selfCheck: async html => {
            await page.setContent(html)
            return { errors: [], interactionsReady: await page.locator('input').count() === 2 }
          } })
        expect(probe.profile).toBe('enhanced')
        const actual = await page.evaluate(() => {
          const host = document.body.appendChild(document.createElement('div'))
          const field = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('input'))
          field.id = 'nested'
          field.value = '内嵌'
          const events = (selector: string | Element) => ['selectstart', 'copy'].map(type =>
            (typeof selector === 'string' ? document.querySelector(selector)! : selector)
              .dispatchEvent(new Event(type, { bubbles: true, cancelable: true, composed: true })))
          return {
            mark: document.querySelector('body > div[aria-hidden=true]')?.textContent,
            protected: ['#question', '#answer'].map(events),
            writable: ['input', 'textarea', 'b', field].map(events),
          }
        })
        expect(actual).toEqual({ mark: '标记', protected: [[false, false], [false, false]],
          writable: [[true, true], [true, true], [true, true], [true, true]] })
        for (const selector of ['#brief', 'textarea', '#nested']) {
          const field = page.locator(selector)
          await field.dblclick({ position: { x: 10, y: 9 } })
          expect(await field.evaluate(input => {
            const control = input as HTMLInputElement | HTMLTextAreaElement
            return control.selectionEnd! - control.selectionStart!
          })).toBeGreaterThan(0)
        }
        const note = page.locator('b')
        await note.dblclick()
        expect(await page.evaluate(() => getSelection()?.toString())).toBe('笔记')
      }
    } finally { await browser.close() }
  })

  it('adds exactly one project.edit to the ordinary tools when granted', () => {
    const core = [...ordinaryTools]
    expect(withProjectEditTool(core, false)).toHaveLength(12)
    const mounted = withProjectEditTool(core, true)
    expect(mounted).toHaveLength(13)
    expect(mounted.filter(t => t.name === 'project.edit')).toHaveLength(1)
    expect(withProjectEditTool(mounted, true)).toHaveLength(13)
  })

  it('edits via the gateway, undoes and redoes, then opens the compiled reader offline after cold reopen', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-stage1-wiring-'))
    const file = path.join(dir, 'demo.glx')
    const host = new DocumentHostService(path.join(dir, 'host'))
    const coldHost = new DocumentHostService(path.join(dir, 'cold-host'))
    try {
      const initialModel = createGlxModel({
        title: 'Stage 1 联调',
        entry: 'index.html',
        files: {
          'index.html': Buffer.from(
            '<!doctype html><html><body><h1>联调主页</h1><button id="count">计数</button><output id="out">0</output>'
            + '<script>let clicks=0;document.getElementById("count").addEventListener("click",()=>{document.getElementById("out").textContent=String(++clicks)})</script></body></html>',
          ),
          'detail.html': Buffer.from('<!doctype html><html><body><h2>明细页</h2></body></html>'),
          'card.html': Buffer.from('<!doctype html><html><body><span id="shared">共享组件</span></body></html>'),
        },
      })
      expect(isGlxV2Model(initialModel)).toBe(true)

      const created = await host.createGlx(initialModel)
      const session = host.registry.get(created.documentId)
      const runId = 'glx-wiring'
      const input = {
        operationId: 'wiring-op-1',
        expectedRevision: created.revision,
        operations: [
          { op: 'page.add', page: { id: 'p2', title: '明细', path: 'detail.html', width: 1280, height: 720 } },
          { op: 'block.place', block: { id: 'b1', pageId: 'start', path: 'card.html', shared: true, frame: { x: 640, y: 260, w: 320, h: 180, z: 1 } } },
          { op: 'camera.add', camera: { id: 'cam1', pageId: 'start', blockId: 'b1', name: '聚焦卡片' } },
        ],
      }
      const readOnly = 'glx-read-only'
      await host.tools.beginRun({ runId: readOnly, actor: 'agent', documents: [{ documentId: created.documentId, writable: [] }] })
      try {
        expect(await host.tools.execute(readOnly, 'denied', { name: 'project.edit', input })).toMatchObject({ kind: 'error' })
        expect(session.read()).toMatchObject({ revision: created.revision, undoDepth: 0 })
      } finally { await host.tools.stop(readOnly) }
      await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: created.documentId, writable: [{ kind: 'document' }] }] })
      try {
        const result = await host.tools.execute(runId, 'call-1', { name: 'project.edit', input })
        expect(result).toMatchObject({ kind: 'read', data: { operationId: input.operationId, revision: created.revision + 1 } })
        expect(committedFact('project.edit', result)).toMatchObject({
          status: 'applied', documentId: created.documentId, operationId: input.operationId,
          beforeRevision: created.revision, revision: created.revision + 1, persistence: 'recoverable',
        })
        expect(session.read()).toMatchObject({ revision: created.revision + 1, undoDepth: 1 })
      } finally { await host.tools.stop(runId) }
      expect(modelToProjectData(session.read().model).deck.pages.map(p => p.id)).toEqual(['start', 'p2'])

      // Single undo restores the original single-page GLX v2 state.
      const beforeUndo = session.read()
      await session.execute({
        documentId: beforeUndo.documentId, epoch: beforeUndo.epoch, baseRevision: beforeUndo.revision,
        actor: 'human', operationId: 'wiring-undo-1', mutation: { type: 'undo' },
      })
      expect(modelToProjectData(session.read().model).deck.pages.map(p => p.id)).toEqual(['start'])
      const beforeRedo = session.read()
      await session.execute({
        documentId: beforeRedo.documentId, epoch: beforeRedo.epoch, baseRevision: beforeRedo.revision,
        actor: 'human', operationId: 'wiring-redo-1', mutation: { type: 'redo' },
      })
      expect(modelToProjectData(session.read().model).deck.pages.map(p => p.id)).toEqual(['start', 'p2'])

      await host.saveGlx(created.documentId, file)
      await closeTestDocuments(host)

      const rawBytes = await fs.readFile(file)
      expect(rawBytes.includes(Buffer.from('source-guoling.'))).toBe(false)
      expect(rawBytes.includes(Buffer.from('domTextOverrides'))).toBe(false)

      // Cold reopen from a fresh DocumentHostService instance.
      const reopened = await coldHost.open(file)
      const data = modelToProjectData(reopened.model)
      expect(data.deck.pages.map(p => p.id)).toEqual(['start', 'p2'])
      expect(data.canvas.blocks).toHaveLength(1)
      expect(data.canvas.cameras).toHaveLength(1)

      // Delivery compile + real Headless Chrome self-check (safe + enhanced).
      const safe = await compileDelivery(data, { profile: 'safe' })
      expect(safe.profile).toBe('safe')
      expect(/domTextOverrides|source-guoling\.|\.guoling[\\/]/i.test(safe.html)).toBe(false)

      const browser = await launchTestChromium()
      try {
        const reader = path.join(dir, 'reader.html')
        const verifyInChrome = async (html: string) => {
          await fs.writeFile(reader, html)
          const context = await browser.newContext({ offline: true })
          const page = await context.newPage()
          page.setDefaultTimeout(5000)
          const errors: string[] = []
          page.on('pageerror', e => errors.push(String(e)))
          page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
          await page.goto(pathToFileURL(reader).href)
          const frame = page.frameLocator('section[data-page="start"] iframe[data-view="0"]')
          await frame.locator('#count').click({ clickCount: 2 })
          const out = await frame.locator('#out').textContent()
          const shared = await page.frameLocator('div[data-block="b1"] iframe').locator('#shared').textContent()
          const copyPrevented = await page.evaluate(() => {
            const ev = new Event('copy', { bubbles: true, cancelable: true })
            document.body.dispatchEvent(ev)
            return ev.defaultPrevented
          })
          const wm = page.locator('div[aria-hidden="true"]')
          const watermark = (await wm.count()) > 0 ? await wm.textContent() : null
          await context.close()
          return { errors, interactionsReady: out === '2' && shared === '共享组件', copyPrevented, watermark }
        }

        const safeProbe = await verifyInChrome(safe.html)
        expect(safeProbe.errors).toEqual([])
        expect(safeProbe.interactionsReady).toBe(true)

        let enhancedProbe: Awaited<ReturnType<typeof verifyInChrome>> | undefined
        const enhanced = await compileDelivery(data, {
          profile: 'enhanced',
          protection: { preventCopy: true, visibleWatermark: 'Stage 1 验收' },
          selfCheck: async html => {
            enhancedProbe = await verifyInChrome(html)
            return { errors: enhancedProbe.errors, interactionsReady: enhancedProbe.interactionsReady }
          },
        })
        expect(enhanced.profile).toBe('enhanced')
        expect(enhancedProbe?.copyPrevented).toBe(true)
        expect(enhancedProbe?.watermark).toBe('Stage 1 验收')
      } finally { await browser.close() }
    } finally {
      await closeTestDocuments(coldHost)
      await closeTestDocuments(host)
      await fs.rm(dir, { recursive: true, force: true })
    }
  }, 20_000)
})
