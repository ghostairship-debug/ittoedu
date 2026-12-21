// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { prepareGlxReader } from '../../src/main/workbench/glx/GlxDelivery'
import { readGlxTrialFigure } from '../../src/shared/html/trialFigure'
import { inlineProject, registrationTrial } from '../helpers/glxInlineSource'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('keeps a selected Excel trial attachment interactive after a GLX cold open and offline single-page export', async ({ onTestFinished }) => {
  const { root, materials, begin, reopen } = await inlineProject()
  const bytes = process.env.GLX_TEST_TRIAL_ATTACHMENT ? await readFile(process.env.GLX_TEST_TRIAL_ATTACHMENT) : Buffer.from(await registrationTrial())
  const attachment = await materials.receiveBytes({ name: '试算-C3.html', bytes, source: { kind: 'paste' } })
  const create = await begin([{ attachmentId: attachment.id, representationId: 'original-text', delivery: 'source', role: 'reference' }])
  const content = '<!doctype html><html><body><iframe width="720" height="600" src="试算-C3.html"></iframe></body></html>'
  const { session, filename, diagnostics } = await create({ content })
  expect(diagnostics).toBeUndefined()
  const { snapshot, live, project } = await reopen(session.documentId, filename)
  expect(project.files[project.manifest.entry]).toBe(content)
  expect(project.files['试算-C3.html']).toBe(bytes.toString())
  expect(readGlxTrialFigure(project.files['试算-C3.html'] as string, '')).toMatchObject({ input: 'C3', original: 23, value: 23 })
  const reader = await prepareGlxReader(live, snapshot, { profile: 'safe' })
  const file = join(root, 'offline.html')
  await writeFile(file, reader.bytes)
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  const errors: string[] = [], url = pathToFileURL(file).href
  page.on('pageerror', e => errors.push(e.message))
  page.on('request', req => { if (req.url() !== url && /^(file|https?):/.test(req.url())) errors.push(req.url()) })
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  const input = frame.locator('input[type=number]')
  const check = async (number: string, status: string, classRate: string, total: string) => {
    const displayed = await Promise.all([input.inputValue(), frame.locator('figcaption strong').innerText(),
      frame.locator('table tr').last().locator('td').last().innerText(), frame.locator('figcaption output').innerText(),
      frame.locator('[role=meter]').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-valuetext')))])
    expect(displayed).toEqual([number, status, total, expect.stringContaining(total), ['90.0%', classRate, total]])
  }
  await check('23', '暂缓', '57.5%', '68.3%')
  await input.fill('24')
  await check('24', '成行', '60.0%', '70.0%')
  await frame.getByRole('button', { name: '恢复原值' }).click()
  await check('23', '暂缓', '57.5%', '68.3%')
  expect(errors).toEqual([])
}, 30000)
