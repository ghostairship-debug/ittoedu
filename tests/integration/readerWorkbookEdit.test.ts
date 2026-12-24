// @vitest-environment node
import { expect, it } from 'vitest'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { workbookScript } from '../../src/core/delivery/workbook'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { inlineField } from '../../src/renderer/glx/glxInlineTarget'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { readerWorkbookField } from '../../src/shared/html/readerWorkbook'
import { htmlPreviewTargetReportSchema } from '../../src/shared/html/preview/contracts'
import { openAuditPreview } from '../helpers/nativePreviewAudit'
import { launchTestChromium } from '../helpers/launchTestChromium'

const sheet = { name: '库存', cells: { C8: '地点', D8: '余量', C9: '东站', D9: 65 } }
const runtime = workbookScript(new Map([['原件.xlsx', [{ ...sheet, placement: sheet }]]]))
const reader = (replace: boolean) => `<!doctype html><body>
<section data-page="entry"><div data-block="table"><table class="workbook"><caption>库存</caption>
<thead><tr><th></th><th>C</th><th>D</th></tr></thead>
<tbody><tr><th>8</th><td title="C8">地点</td><td title="D8">余量</td></tr>
<tr><th>9</th><td title="C9">东站</td><td title="D9">65</td></tr></tbody>
</table></div></section><p>东站</p><script>${runtime}</script>
${replace ? `<iframe srcdoc="<script>
const cells = parent.workbook.sheet('库存'), root = parent.document;
const table = root.createElement('table');
for(const n of [8, 9]) {
  const row = table.createTBody().insertRow();
  for(const key of ['C','D']) row.appendChild(root.createElement(key==='C'?'th':'td')).textContent = cells.cell(key+n)
}
root.querySelector('table').replaceWith(table)
</script>"></iframe>` : ''}`

it.each([false, true])('writes a published cell through HTML and GLX, including a table rebuilt from a nested frame (%s)', async replace => {
  const html = reader(replace), value = '南站 & <候车厅>'
  const browser = await launchTestChromium()
  const driver = new TextDriver()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model: driver.load(new TextEncoder().encode(html)),
    binding: { kind: 'file', path: 'sample.html', version: null, bindingVersion: 1 } }, driver,
    { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(3500)
    const { events, setEditing } = await openAuditPreview(page, html)
    await setEditing(true)
    const target = page.locator(replace ? 'tbody:last-child th' : 'td[title=C9]')
    await target.click()
    const selection = () => events.find(event => event.intent === 'select')?.targets?.[0]
    await expect.poll(selection).toBeDefined()
    const report = htmlPreviewTargetReportSchema.parse(selection())
    expect(report.rawText).toBe('东站')
    const service = new HtmlSourceEditService({ async readDocument() { return session.read() },
      execute: op => session.execute(op), withFileAccess: task => task() })
    const lease = { leaseId: 'edit', documentId: 'doc', epoch: 'epoch', revision: 0, bindingVersion: 1, loadId: 'edit', url: 'about:blank' }
    const context = { lease, tabId: 'tab', entryRealPath: 'sample.html', rootRealPath: '.', bindingPath: 'sample.html', snapshot: session.read() }
    const proof = await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'edit', loadId: 'edit', revision: 0,
      targets: [report] }, context)
    expect(proof.targets[0]).toMatchObject({ status: 'editable', locator: { liveText: 'source' } })
    const action = await service.edit({ type: 'html-preview.edit', leaseId: 'edit', loadId: 'edit', documentId: 'doc',
      epoch: 'epoch', baseRevision: 0, bindingVersion: 1, operationId: 'change', target: report.handle,
      change: { kind: 'text', value } }, context)
    expect(action.status).toBe('applied')
    const model = session.read().model
    if (model.kind !== 'text') throw new Error('缺少网页')
    const field = inlineField(html, { text: report.rawText, path: report.domPath, live: report.live, staticRun: !replace } as EditorHit)
    expect(field?.program?.key).toBe('库存!C9')
    expect(field?.replace(value)).toBe(model.source)
    expect(model.source).toContain('<p>东站</p>')
    expect(model.source).toContain('title="C9">南站 &amp; &lt;候车厅&gt;</td>')
    expect(model.source).not.toContain('gl-live-reader')
    if (replace) {
      const moved = structuredClone(report.live!)
      moved.workbookCell!.grid!.rows.reverse()
      expect(readerWorkbookField(html, moved)).toBeUndefined()
    }
    await page.setContent(model.source)
    expect(await target.textContent()).toBe(value)
    expect(await page.evaluate(() => Reflect.get(window, 'workbook').sheet('库存').cell('C9'))).toBe(value)
    const numeric = { ...report.live!, text: '65', tag: 'td', workbookCell: structuredClone(report.live!.workbookCell!) }
    if (numeric.workbookCell.grid) numeric.workbookCell.grid.column = 1
    else numeric.workbookCell.address = 'D9'
    const count = inlineField(html, { text: '65', live: numeric, staticRun: !replace } as EditorHit)!
    expect(count.program?.key).toBe('库存!D9')
    expect(() => count.replace('一百')).toThrow('请输入数字')
    const changed = count.replace('71')
    expect(changed).toContain('title="D9">71</td>')
    await page.setContent(changed)
    expect(await page.locator(replace ? 'tbody:last-child td' : 'td[title=D9]').textContent()).toBe('71')
    expect(await page.evaluate(() => Reflect.get(window, 'workbook').sheet('库存').cell('D9') + 1)).toBe(72)
  } finally { await session.close({ discardDirty: true }); await browser.close() }
}, 20_000)
