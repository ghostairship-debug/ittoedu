// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createGlxModel, isGlxV2Model } from '../../../src/core/drivers/GlxV2Driver'
import { compileDelivery } from '../../../src/core/delivery'
import { withProjectEditTool } from '../../../src/core/tools/ProjectFileTools'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { applyProjectEditToSession, modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'

function findChrome(): string {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ]
  for (const candidate of candidates) {
    try {
      if (require('node:fs').existsSync(candidate)) return candidate
    } catch { /* ignore */ }
  }
  throw new Error('未找到本机 Chrome 或 Edge')
}

let browser: Browser | undefined
beforeAll(async () => {
  browser = await chromium.launch({ headless: true, executablePath: findChrome() })
})
afterAll(async () => { await browser?.close() })

describe('Stage 1 end-to-end host wiring (1A + 1B + real Headless Chrome)', () => {
  it('mounts project.edit strictly once for writable GLX v2 and never for plain HTML', () => {
    const core = Array.from({ length: 12 }, (_, i) => ({
      name: `tool.${i}`, description: 'core', inputSchema: { type: 'object' as const },
    }))
    expect(withProjectEditTool(core, false)).toHaveLength(12)
    const mounted = withProjectEditTool(core, true)
    expect(mounted).toHaveLength(13)
    expect(mounted.filter(t => t.name === 'project.edit')).toHaveLength(1)
    expect(withProjectEditTool(mounted, true)).toHaveLength(13)
  })

  it('round-trips encrypted GLX v2 -> project.edit on DocumentSession -> undo -> cold reopen -> delivery -> real Chrome', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-stage1-wiring-'))
    const file = path.join(dir, 'demo.glx')
    const host = new DocumentHostService(path.join(dir, 'host'))
    try {
      const initialModel = createGlxModel({
        title: 'Stage 1 联调',
        entry: 'index.html',
        files: {
          'index.html': Buffer.from(
            '<!doctype html><html><body><h1>联调主页</h1><button id="calc">计算</button><div id="out">待点击</div>'
            + '<script>document.getElementById("calc").addEventListener("click",()=>{document.getElementById("out").textContent="12,800 元"})</script></body></html>',
          ),
          'detail.html': Buffer.from('<!doctype html><html><body><h2>明细页</h2></body></html>'),
          'card.html': Buffer.from('<!doctype html><html><body><span id="shared">共享组件</span></body></html>'),
        },
      })
      expect(isGlxV2Model(initialModel)).toBe(true)

      const created = await host.createGlx(initialModel)
      const session = host.registry.get(created.documentId)
      const receipt = await applyProjectEditToSession(session, {
        operationId: 'wiring-op-1',
        expectedRevision: created.revision,
        operations: [
          { op: 'page.add', page: { id: 'p2', title: '明细', path: 'detail.html', width: 1280, height: 720 } },
          { op: 'block.place', block: { id: 'b1', pageId: 'start', path: 'card.html', shared: true, frame: { x: 640, y: 260, w: 320, h: 180, z: 1 } } },
          { op: 'camera.add', camera: { id: 'cam1', pageId: 'start', blockId: 'b1', name: '聚焦卡片' } },
        ],
      })
      expect(receipt.operationId).toBe('wiring-op-1')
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
      await host.registry.close(created.documentId)

      const rawBytes = await fs.readFile(file)
      expect(rawBytes.includes(Buffer.from('source-guoling.'))).toBe(false)
      expect(rawBytes.includes(Buffer.from('domTextOverrides'))).toBe(false)

      // Cold reopen from a fresh DocumentHostService instance.
      const coldHost = new DocumentHostService(path.join(dir, 'cold-host'))
      const reopened = await coldHost.open(file)
      const data = modelToProjectData(reopened.model)
      expect(data.deck.pages.map(p => p.id)).toEqual(['start', 'p2'])
      expect(data.canvas.blocks).toHaveLength(1)
      expect(data.canvas.cameras).toHaveLength(1)
      await coldHost.registry.close(reopened.documentId)

      // Delivery compile + real Headless Chrome self-check (safe + enhanced).
      const safe = await compileDelivery(data, { profile: 'safe' })
      expect(safe.profile).toBe('safe')
      expect(/domTextOverrides|source-guoling\.|\.guoling[\\/]/i.test(safe.html)).toBe(false)

      const verifyInChrome = async (html: string) => {
        const context = await browser!.newContext({ offline: true })
        const page = await context.newPage()
        const errors: string[] = []
        page.on('pageerror', e => errors.push(String(e)))
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
        await page.setContent(html, { waitUntil: 'load' })
        const frame = page.frameLocator('section[data-page="start"] iframe[data-view="0"]')
        await frame.locator('#calc').click()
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
        return { errors, interactionsReady: out === '12,800 元' && shared === '共享组件', copyPrevented, watermark }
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
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }, 20_000)
})
