// @vitest-environment node
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { applyDirectEdit } from '../../src/shared/html/v2/directEditFacade'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'
import { launchTestChromium } from '../helpers/launchTestChromium'

const ledgerHtml = "<main style=\"position:relative;width:1280px;height:720px;overflow:hidden;box-sizing:border-box;padding:54px 70px;background:linear-gradient(135deg,#0b1726,#11253a);color:#f4f2ea;font-family:'Noto Sans SC','Microsoft YaHei',sans-serif;\">\n  <div style=\"font-size:14px;letter-spacing:.15em;font-weight:800;color:#55d6be;\">02 / 05　·　READ THE LEDGER</div>\n  <h1 style=\"font-size:43px;line-height:1.15;margin:12px 0 8px;font-weight:900;\">先守底线，再谈实验</h1>\n  <p style=\"font-size:19px;color:#c4d2de;margin:0;\">不是“把所有设备都打开”，而是看清每一度电从哪里来、先交给谁。</p>\n  <div style=\"display:grid;grid-template-columns:440px 1fr;gap:22px;margin-top:34px;\">\n    <section style=\"border:1px solid #3a566d;border-radius:18px;background:#102235;padding:24px 26px;\">\n      <div style=\"font-size:14px;color:#aec0cf;letter-spacing:.08em;\">每个模拟时段 = 1小时</div>\n      <div style=\"font-size:18px;color:#aec0cf;margin-top:20px;\">必须先供能</div>\n      <div style=\"font-size:28px;font-weight:850;line-height:1.35;margin-top:7px;\">生命保障 <span style=\"color:#55d6be\">8</span><br>基础通信 <span style=\"color:#55d6be\">2</span></div>\n      <div style=\"height:1px;background:#31485b;margin:17px 0;\"></div>\n      <div style=\"font-size:18px;color:#dce6ed;\">底线合计</div>\n      <div style=\"font-size:44px;font-weight:900;color:#55d6be;\">10 <span style=\"font-size:18px;\">kWh / 时段</span></div>\n      <div style=\"padding:12px 14px;border-radius:11px;background:#1b362f;color:#d4fff5;font-size:15px;line-height:1.5;margin-top:9px;\">底线可行条件：太阳能 + 本时段可放电电量 ≥ 10 kWh</div>\n    </section>\n    <section style=\"display:flex;flex-direction:column;gap:12px;\">\n      <div style=\"display:grid;grid-template-columns:54px 1fr;gap:14px;align-items:center;border:1px solid #31485b;border-radius:16px;padding:17px 20px;background:#112438;\">\n        <div style=\"width:46px;height:46px;border-radius:14px;background:#49391d;color:#ffc857;display:grid;place-items:center;font-size:23px;font-weight:900;\">1</div>\n        <div><div style=\"font-size:21px;font-weight:850;\">太阳能先到</div><div style=\"font-size:15px;color:#b9c8d4;margin-top:4px;\">本时段新增 0–24 kWh；先给生命保障与基础通信。</div></div>\n      </div>\n      <div style=\"display:grid;grid-template-columns:54px 1fr;gap:14px;align-items:center;border:1px solid #31485b;border-radius:16px;padding:17px 20px;background:#112438;\">\n        <div style=\"width:46px;height:46px;border-radius:14px;background:#173d3a;color:#55d6be;display:grid;place-items:center;font-size:23px;font-weight:900;\">2</div>\n        <div><div style=\"font-size:21px;font-weight:850;\">电池是有限缓冲</div><div style=\"font-size:15px;color:#b9c8d4;margin-top:4px;\">初始 12 kWh · 容量 18 kWh · 每小时最多放电 6 kWh。</div></div>\n      </div>\n      <div style=\"display:grid;grid-template-columns:54px 1fr;gap:14px;align-items:center;border:1px solid #31485b;border-radius:16px;padding:17px 20px;background:#112438;\">\n        <div style=\"width:46px;height:46px;border-radius:14px;background:#342c42;color:#c5a5ff;display:grid;place-items:center;font-size:23px;font-weight:900;\">3</div>\n        <div><div style=\"font-size:21px;font-weight:850;\">弹性目标有先后</div><div style=\"font-size:15px;color:#b9c8d4;margin-top:4px;\">追加通信 0–4 → 实验 0–8 → 充电 0–6；充电只吃实验后的剩余太阳能。</div></div>\n      </div>\n    </section>\n  </div>\n  <div style=\"position:absolute;left:70px;right:70px;bottom:47px;padding:13px 18px;border-left:4px solid #ff7a59;border-radius:0 12px 12px 0;background:#2a2025;font-size:15px;color:#f0d6cf;line-height:1.45;\"><b style=\"color:#ff997e;\">安全说明：</b>底线有缺口＝不可执行；底线满足但弹性请求欠供＝只报告实际完成量。模型忽略损耗、热控与其他负载，是解释取舍的虚构简化模拟，不是工程调度建议。</div>\n</main>"
const overlappingHtml = '<!doctype html><html><head><style>html,body{margin:0;font:20px Arial}#positioned{position:relative;width:200px;height:100px;background:rgb(200,30,60)}#inside{height:60px;background:gold}#outside{height:80px;width:200px;margin-top:-60px;background:blue}</style></head><body><div id="positioned"><div id="inside">inside</div></div><div id="outside">outside</div></body></html>'

it.each([['ledger', ledgerHtml], ['cross-paint', overlappingHtml]] as const)(
  'keeps the %s typography, stacking and editable HTML through a real browser delivery', async (name, html) => {
    const browser = await launchTestChromium()
    try {
      const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 720 } })
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()) })
      const measure = async (source: string) => {
        await page.setContent(source)
        return page.evaluate(async () => {
          await document.fonts.ready
          const rect = (node: Element | null) => {
            if (!node) return null
            const { x, y, width, height } = node.getBoundingClientRect()
            return { x, y, width, height }
          }
          const heading = document.querySelector('h1'), top = document.elementFromPoint(50, 80)!
          return { heading: rect(heading), weight: heading && getComputedStyle(heading).fontWeight,
            color: heading && getComputedStyle(heading).color, main: rect(document.querySelector('main')),
            target: top.id, paint: getComputedStyle(top).backgroundColor, frames: document.querySelectorAll('iframe').length }
        })
      }
      const original = await measure(html)
      expect(await measure((await compileDelivery(html)).html)).toEqual(original)
      expect(original.frames).toBe(0)
      if (name === 'ledger') {
        expect(original.weight).toBe('900')
        expect(original.main).toMatchObject({ width: 1280, height: 720 })
        expect(await page.locator('main').innerText()).toContain('必须先供能')
      } else {
        expect(original.target).toBe('positioned')
        expect(original.paint).toBe('rgb(200, 30, 60)')
      }
      const target = name === 'ledger' ? { tag: 'h1', rawText: '先守底线，再谈实验' }
        : { tag: 'div', id: 'inside', rawText: 'inside' }
      const edited = applyDirectEdit(html, { kind: 'text', hit: target }, '核对后的正文')
      expect(edited.status).toBe('applied')
      const reader = (await compileDelivery(edited.source)).html
      expect(replayScriptBytes(reader)).toBe(0)
      const result = await measure(reader)
      expect(await page.locator(name === 'ledger' ? 'h1' : '#inside').textContent()).toBe('核对后的正文')
      expect(result).toEqual(original)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  }, 30_000)

