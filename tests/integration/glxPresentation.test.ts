// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { previewNavigation } from '../../src/core/delivery/navigation'
import { parseProject } from '../../src/core/v2/guolingProject'
import { launchTestChromium } from '../helpers/launchTestChromium'

const content = '<button>聚焦网页</button><input value="保留作答"><script>addEventListener("glx.presenter", e => document.body.dataset.command = e.detail.command)</script>'
function fixture() {
  const ids = ['a','b']
  const viewport = { x: 0, y: 0, w: 1024, h: 640 }
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'present', title: '讲解', entry: 'a.html' },
    deck: { pages: ids.map(id => ({ id, path: id+'.html', width: viewport.w, height: viewport.h, title: id })), toc: [{pageIds: ids}] },
    canvas: {
      cameras: ids.map(id => ({ id:'camera-'+id, pageId:id, viewport, name:id })),
      blocks: [{ id:'note', pageId:'a', path:'note.html', frame:{ x:100, y:150, w:350, h:200, z:0 } }],
      states: [{ id:'empty', pageId:'a', name:'不展示批注', visibleBlockIds:[] }], routes: [{ id:'route', name:'图解', stops:[
        {cameraId:'camera-a', revealBlockIds:['note']}, {cameraId:'camera-b'},
      ] }],
    },
    files: { 'a.html':content, 'b.html':content, 'note.html':'<p>批注</p>' }, bindings: { links: [] },
  })
}

it('keeps author routes private by default, then presents the exported stops with simulated keys in actual frames', async () => {
  const p = fixture()
  expect((await compileDelivery(p)).html).not.toContain('图解')
  p.deck.teacher = {corner:'top',theme:'dark',collapsed:false,buttons:['previous','next']}
  const {html} = await compileDelivery(p, { presentation: true })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(2500)
  await page.context().setOffline(true)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.setContent(html)
  expect(errors).toEqual([])
  await page.getByText('讲解路线', {exact:true}).click()
  await page.getByRole('button', {name:'图解'}).click()
  const teacher = page.getByRole('group',{name:'教师控制台'})
  expect(await teacher.getByText('后退').isDisabled()).toBe(true)
  await teacher.getByText('前进').click()
  expect(await page.locator('[data-block=note]').isVisible()).toBe(true)
  await teacher.getByText('后退').click()
  const note = page.locator('[data-block=note]')
  const first = page.frameLocator('[data-page=a] > iframe')
  expect(await note.isHidden()).toBe(true)
  await first.locator('button').click()
  await page.keyboard.press('PageDown')
  expect(await note.isHidden()).toBe(true)
  const settings = page.getByText('翻页笔',{exact:true})
  await settings.click()
  await page.getByLabel('启用翻页笔').check()
  await page.getByRole('button',{name:'前进 · PageDown'}).click()
  await page.keyboard.press('n')
  await settings.click()
  await first.locator('input').fill('另一个答案')
  await page.keyboard.press('n')
  expect(await first.locator('input').inputValue()).toBe('另一个答案n')
  expect(await note.isHidden()).toBe(true)
  await first.locator('button').click()
  await page.keyboard.press('n')
  expect(await note.isVisible()).toBe(true)
  await page.keyboard.press('PageUp')
  expect(await note.isHidden()).toBe(true)
  await page.keyboard.press('PageDown')
  await page.keyboard.press('PageDown')
  await page.frameLocator('[data-page=b] > iframe').locator('button').click()
  await page.keyboard.press('PageUp')
  expect(await note.isVisible()).toBe(true)
  expect(await first.locator('input').inputValue()).toBe('另一个答案n')
  await page.getByRole('button', {name:'重播本页'}).click()
  expect(await note.isHidden()).toBe(true)
  await settings.click()
  await page.getByLabel('翻页笔推进方式').selectOption('command')
  await settings.click()
  await first.locator('button').click()
  await page.keyboard.press('PageDown')
  expect(await first.locator('body').getAttribute('data-command')).toBe('next')
  expect(await note.isHidden()).toBe(true)
  await settings.click()
  await page.getByLabel('翻页笔推进方式').selectOption('page')
  await settings.click()
  await first.locator('button').click()
  await page.keyboard.press('PageDown')
  expect(await page.locator('[data-page=b]').isVisible()).toBe(true)
  await page.getByText('结束讲解').click()
  await page.getByRole('button', {name:'上一页', exact:true}).click()
  expect(await note.isVisible()).toBe(true)
  await page.getByText('讲解路线', {exact:true}).click()
  await page.getByRole('button', {name:'图解'}).click()
  await page.getByRole('button', {name:'下一步', exact:true}).click()
  expect(await note.isVisible()).toBe(true)
  await page.getByText('状态', {exact:true}).click()
  await page.getByRole('button', {name:'不展示批注'}).click()
  expect(await note.isHidden()).toBe(true)
  expect(await page.getByText('结束讲解').isHidden()).toBe(true)
  expect(errors).toEqual([])
}, 18000)

it('forwards only the requested direction from a sandboxed trial, leaving input and authored keys alone', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(2500)
  await page.route('https://trial.test/', route => route.fulfill({ contentType:'text/html', body:'<iframe sandbox="allow-scripts"></iframe>' }))
  await page.goto('https://trial.test/')
  await page.evaluate(source => {
    const frame = document.querySelector('iframe')!
    window.onmessage = event => {
      if (event.data.type === 'glx.remote.turn') document.body.dataset.turns = (document.body.dataset.turns ?? '') + event.data.step
    }
    frame.srcdoc = source
  }, content + '<script>' + previewNavigation(fixture(), 'a') + 'onkeydown=e=>{if(e.key==="PageUp") e.preventDefault()}</script>')
  const frame = page.frameLocator('iframe')
  await frame.locator('button').click()
  await page.keyboard.press('PageDown')
  await page.evaluate(() => document.querySelector('iframe')!.contentWindow!.postMessage({
    type:'glx.remote.settings', settings:{ enabled:true, mode:'step' },
  }, '*'))
  await frame.locator('input').focus()
  await page.keyboard.press('PageDown')
  await frame.locator('button').click()
  await page.keyboard.press('PageUp')
  await page.keyboard.press('PageDown')
  await page.waitForFunction(() => document.body.dataset.turns)
  expect(await page.locator('body').getAttribute('data-turns')).toBe('1')
}, 10000)
