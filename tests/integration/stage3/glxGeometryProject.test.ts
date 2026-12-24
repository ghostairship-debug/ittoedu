// @vitest-environment node
import { expect, it } from 'vitest'
import type { Locator } from 'playwright'
import { readGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { createGlxProjectSession } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { glxWorkspaceBrowser } from '../../helpers/glxWorkspaceBrowser'

async function laboratory() {
  const app = await glxWorkspaceBrowser([await readGlxModel('creative-reference/samples/纸桥实验室.glx')])
  const { active, page, host } = app
  let id = app.ids[0]
  let current = createGlxProjectSession(host.registry.get(id), { actor:'human' })
  const surface = active.locator('.glx-page-session:not([hidden]) .glx-surface')
  const viewport = surface.locator('.glx-surface-viewport')
  const selection = surface.locator('.glx-surface-selection')
  const selected = () => surface.locator('.glx-surface-block[data-selected=true]').evaluateAll(
    items => items.map(n => n.getAttribute('data-block-id')!).sort())
  const block = (id:string) => current.snapshot().canvas.blocks.find(b => b.id === id)!
  const layer = (id:string) => active.locator('[data-layer-id="'+id+'"]')
  const pick = async (...ids:string[]) => {
    for (const [i,id] of ids.entries()) await layer(id).locator('button').first().click({ modifiers:i ? ['Shift'] : [] })
  }
  const button = (name:string) => active.getByRole('button',{name,exact:true})
  const label = (name:string) => active.getByLabel(name,{exact:true})
  const edit = async (perform:()=>Promise<unknown>) => {
    const revision = current.revision
    await perform()
    await expect.poll(() => current.revision).toBeGreaterThan(revision)
    await expect.poll(() => active.getAttribute('data-revision')).toBe(String(current.revision))
  }
  async function drag(target:Locator, dx:number,dy:number, shift=false) {
    const box = (await target.boundingBox())!
    const edge = await target.getAttribute('data-move-selection')
    const x = box.x+box.width/(edge ? 3 : 2), y = box.y+box.height/2
    await page.mouse.move(x,y)
    if (shift) await page.keyboard.down('Shift')
    await page.mouse.down()
    await page.mouse.move(x+dx,y+dy,{steps:5})
    await page.mouse.up()
    if (shift) await page.keyboard.up('Shift')
  }
  async function reopen() {
    const fresh = await app.reopen(id)
    id = fresh.documentId
    current = createGlxProjectSession(host.registry.get(id),{actor:'human'})
    await viewport.waitFor()
  }
  await viewport.waitFor()
  return { ...app, current:()=>current.snapshot(), block, layer, pick, selected, edit, surface, viewport, selection, label, button, drag, reopen }
}

const flat = 'guess-flat', wave = 'guess-wave', chick = 'guess-chick'
it('distributes editable placements around a locked selection and copies the selection bounds', async () => {
  const { pick, button, block, edit, layer, label, current, selected, reopen, errors } = await laboratory()
  const items = [chick,flat,wave]
  await pick(wave)
  await label('对象Y').fill('590')
  await edit(() => button('应用位置和尺寸').click())
  await pick(...items)
  await button('更多选区操作').click()
  await edit(() => button('复制选区').click())
  const originals = new Set(items)
  const copies = current().canvas.blocks.filter(b => b.pageId==='guess' && !originals.has(b.id))
  expect(copies).toHaveLength(3)
  const locked = copies[0]
  await edit(() => layer(locked.id).getByTitle(/^锁定图层/).click())
  await pick(...items,locked.id)
  await expect.poll(selected).toEqual(items)
  await edit(() => button('水平等距').click())
  await edit(() => button('垂直等距').click())
  const [a,b,c] = items.map(id => block(id).frame)
  expect(b.x-a.x-a.w).toBeCloseTo(c.x-b.x-b.w)
  expect(b.y-a.y-a.h).toBeCloseTo(c.y-b.y-b.h)
  const edges = label('选区边界')
  expect(await edges.locator('small').allTextContents()).toEqual(['左 45','上 36','右 1504','下 899'])
  await label('选区X').fill('31.75')
  await label('选区Y').fill('17.25')
  await edit(() => button('应用选区位置与尺寸').click())
  expect(await edges.locator('small').allTextContents()).toEqual(['左 31.75','上 17.25','右 1490.75','下 880.25'])
  await reopen()
  expect(block(locked.id).frame).toEqual(locked.frame)
  expect(block(chick).frame).toMatchObject({x:31.75,y:17.25})
  expect(current().canvas.blocks.filter(b => b.pageId==='guess')).toHaveLength(6)
  expect(errors).toEqual([])
},30000)

it('redirects nested copies to their own anchor, scales the linked members and detaches in place', async () => {
  const { pick, button, block, edit, current, label, viewport, page, reopen, errors } = await laboratory()
  await pick(chick,wave)
  await edit(() => label('跟随框').selectOption('id:'+flat))
  await pick(chick,flat)
  await edit(() => button('组合').click())
  await pick(chick,flat,wave)
  await edit(() => button('组合').click())
  await viewport.focus()
  await edit(() => page.keyboard.press('Control+d'))
  const original = [flat,chick,wave]
  const clone = (id:string) => current().canvas.blocks.find(b => b.pageId==='guess' &&
    !original.includes(b.id) && b.path===block(id).path)!.id
  const [parent,child,other] = original.map(clone)
  expect(block(child).anchorId).toBe(parent)
  expect(block(other).anchorId).toBe(parent)
  expect(block(child).groupId).toBe(block(other).groupId)
  expect(block(child).subgroups).toHaveLength(1)
  expect(block(child).subgroups).not.toEqual(block(chick).subgroups)
  await pick(parent)
  await label('对象宽').fill('326')
  await edit(() => button('应用位置和尺寸').click())
  const position = block(child).frame
  expect(position.w).toBe(37)
  expect(block(other).frame.w).toBe(326)
  await pick(child)
  await edit(() => label('跟随框').selectOption('id:'))
  expect(block(child).frame).toEqual(position)
  const before = block(other).frame.x
  await pick(parent)
  await label('对象X').fill(String(block(parent).frame.x+40))
  await edit(() => button('应用位置和尺寸').click())
  await reopen()
  expect(block(child).anchorId).toBeUndefined()
  expect(block(child).frame).toEqual(position)
  expect(block(other).frame.x).toBeCloseTo(before+40)
  expect(block(other).anchorId).toBe(parent)
  expect(block(chick).frame).toMatchObject({x:45,y:36,w:74,h:73})
  expect(block(chick).anchorId).toBe(flat)
  expect(errors).toEqual([])
},30000)

it('rotates a nested selection by pointer and Shift, then hits the precisely edited bridge after reopening', async () => {
  const { active, pick, button, block, edit, selection, surface, label, page, reopen, errors } = await laboratory()
  await pick(flat)
  await edit(async () => {
    await button('互动').click()
    await active.locator('select[aria-label$=放置跳转到]').selectOption('trial')
  })
  await button('关闭放置互动').click()
  await pick(flat,wave)
  await edit(() => button('组合').click())
  await pick(chick,wave,flat)
  await edit(() => button('组合').click())
  const rotate = async (degrees:number,shift=false) => {
    const rect = (await selection.boundingBox())!, handle = (await selection.locator('[data-rotate]').boundingBox())!
    const x = handle.x+handle.width/2, y = handle.y+handle.height/2
    const cx = rect.x+rect.width/2, cy = rect.y+rect.height/2
    const angle = degrees*Math.PI/180, c = Math.cos(angle), s = Math.sin(angle)
    await page.mouse.move(x,y)
    if (shift) await page.keyboard.down('Shift')
    await page.mouse.down()
    await page.mouse.move(cx+(x-cx)*c-(y-cy)*s,cy+(x-cx)*s+(y-cy)*c,{steps:6})
    await page.mouse.up()
    if (shift) await page.keyboard.up('Shift')
  }
  await edit(() => rotate(8))
  const angle = block(flat).rotation!
  expect(angle).toBeCloseTo(8,0)
  expect(block(chick).rotation).toBe(angle)
  expect(block(wave).rotation).toBe(angle)
  expect(block(flat).frame.y).not.toBe(276)
  await edit(() => rotate(-18,true))
  expect(block(wave).rotation).toBeCloseTo(angle-15,2)
  await pick(flat)
  await label('旋转角度').fill('21.5')
  await label('不透明度').fill('53')
  await edit(() => button('应用旋转与不透明度').click())
  await reopen()
  expect(block(flat)).toMatchObject({rotation:21.5,opacity:.53,onClick:{pageId:'trial'}})
  expect(block(chick).rotation).toBeCloseTo(angle-15,2)
  await button('试运行').click()
  const bridge = surface.locator('[data-block-id="'+flat+'"]')
  await expect.poll(() => bridge.evaluate(el => getComputedStyle(el).opacity)).toBe('0.53')
  await bridge.click()
  await expect.poll(() => active.getAttribute('data-active-page')).toBe('trial')
  expect(errors).toEqual([])
},30000)

it('pans and revisits the author viewport, resizes a real HTML control by layout or visual scale', async () => {
  const { active, surface, viewport, page, block, pick, edit, selection, drag, label, reopen, errors } = await laboratory()
  const visit = async (key:string) => {
    await active.locator('.glx-rail-page[data-page-id="'+key+'"]').click()
    await surface.locator('.glx-surface-page[data-page-id="'+key+'"]').waitFor()
  }
  const world = surface.locator('.glx-surface-world')
  const position = async () => world.evaluate(el => {
    const {a,e,f} = new DOMMatrix(getComputedStyle(el).transform)
    return { zoom:a, x:e, y:f }
  })
  const start = await position()
  await viewport.focus()
  await page.keyboard.down('Space')
  await drag(viewport,35,22)
  await page.keyboard.up('Space')
  await expect.poll(async () => (await position()).x-start.x).toBeCloseTo(35)
  await expect.poll(async () => (await position()).y-start.y).toBeCloseTo(22)
  const r = (await viewport.boundingBox())!
  await page.mouse.move(r.x+8,r.y+8)
  await page.mouse.wheel(17,25)
  await expect.poll(async () => (await position()).x-start.x).toBeCloseTo(18)
  await expect.poll(async () => (await position()).y-start.y).toBeCloseTo(-3)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0,-85)
  await page.keyboard.up('Control')
  await expect.poll(async () => (await position()).zoom).toBeGreaterThan(start.zoom)
  const zoomed = await position()
  await visit('trial')
  const control = 'trial-free-controls'
  const original = surface.locator('[data-block-id="'+control+'"] > .glx-surface-original')
  const layoutWidth = () => original.evaluate(el => el.clientWidth)
  await pick(control)
  expect(await layoutWidth()).toBe(1600)
  await edit(() => drag(selection.locator('[data-resize=e]'),-40,0))
  const width = block(control).frame.w
  expect(width).toBeLessThan(1600)
  await expect.poll(layoutWidth).toBe(Math.round(width))
  await edit(() => drag(selection.locator('[data-resize=se]'),-54,-15,true))
  expect(block(control)).toMatchObject({ fit:'scale', sourceWidth:width,sourceHeight:324 })
  expect(block(control).frame.w).toBeLessThan(width)
  expect(await layoutWidth()).toBe(Math.round(width))
  await edit(() => label('网页缩放').selectOption('reflow'))
  expect(await layoutWidth()).toBe(Math.round(block(control).frame.w))
  await edit(() => label('网页缩放').selectOption('scale'))
  const fixed = block(control).sourceWidth
  await edit(() => drag(selection.locator('[data-resize=e]'),-30,0))
  await visit('guess')
  await expect.poll(position).toEqual(zoomed)
  await reopen()
  await visit('trial')
  expect(block(control).fit).toBe('scale')
  expect(block(control).frame.w).toBeLessThan(fixed!)
  expect(await layoutWidth()).toBe(Math.round(fixed!))
  expect(errors).toEqual([])
},30000)

it('retains member/parent selection and canvas motion after nesting real artwork', async () => {
  const { active, layer, pick, button, block, edit, selected, selection, surface, page, drag, reopen, errors } = await laboratory()
  await pick(flat,wave)
  await edit(() => button('组合').click())
  const inner = block(flat).groupId!
  await pick(flat,wave,chick)
  await edit(() => button('组合').click())
  expect(block(flat).subgroups).toEqual([inner])
  // Directly drag a member while the entire parent is selected. Only dragging
  // the outline should translate the whole group.
  await edit(() => drag(surface.locator('[data-block-id="'+flat+'"]'),31,21))
  await expect.poll(selected).toEqual([flat])
  const single = block(flat).frame.x
  expect(single).toBeGreaterThan(96)
  await edit(() => page.keyboard.press('ArrowRight'))
  expect(block(flat).frame.x).toBeCloseTo(single+1)
  expect(block(wave).frame.x).toBe(852)
  await page.keyboard.press('Escape')
  await expect.poll(selected).toEqual([flat,wave])
  await edit(() => drag(selection.locator('[data-move-selection=s]'),27,12))
  const moved = block(flat).frame.x
  expect(moved).toBeGreaterThan(single+1)
  expect(block(wave).frame.x-852).toBeCloseTo(moved-single-1)
  expect(block(chick).frame.x).toBe(45)
  await page.keyboard.press('Escape')
  await expect.poll(selected).toEqual([chick,flat,wave])
  await reopen()
  expect(block(flat).frame.x).toBe(moved)
  expect(block(flat).subgroups).toEqual([inner])
  const folders = active.locator('.glx-layer-folder')
  const positions = () => [flat,wave,chick].map(id => block(id).frame)
  const before = positions()
  await pick(chick)
  await edit(() => layer(chick).dragTo(folders.nth(1)))
  expect(block(chick).subgroups).toEqual([inner])
  await edit(() => layer(chick).dragTo(folders.first()))
  expect(block(chick).subgroups).toBeUndefined()
  await edit(() => layer(chick).dragTo(folders.nth(1)))
  await edit(() => button('所选成员移出组').click())
  expect(block(chick).subgroups).toBeUndefined()
  expect(block(chick).groupId).toBe(block(flat).groupId)
  const outer = block(flat).groupId
  await edit(() => folders.nth(1).dragTo(active.locator('.glx-layer-tree > div > small').filter({hasText:'本页对象'})))
  expect(block(flat).groupId).toBe(inner)
  expect(block(wave).groupId).toBe(inner)
  expect(block(chick).groupId).toBe(outer)
  await edit(() => folders.first().dragTo(folders.nth(1)))
  expect(block(flat).subgroups).toEqual([inner])
  await edit(() => folders.first().getByTitle(/^解散/).click())
  expect(block(flat).groupId).toBe(inner)
  expect(block(chick).groupId).toBeUndefined()
  await reopen()
  expect(block(flat).groupId).toBe(inner)
  expect(block(wave).groupId).toBe(inner)
  expect(block(chick).groupId).toBeUndefined()
  expect(positions()).toEqual(before)
  expect(errors).toEqual([])
},30000)

it('edits nested layer order and same-name objects, locks and hides separately for author and reader', async () => {
  const { active, pick, button, block, edit, layer, surface, label, reopen, errors } = await laboratory()
  await pick(flat,wave)
  await edit(() => button('组合').click())
  await pick(flat,wave,chick)
  await edit(() => button('组合').click())
  await pick(flat)
  await edit(() => layer(flat).dragTo(layer(wave),{targetPosition:{x:20,y:4}}))
  expect(block(flat).frame.z).toBeGreaterThan(block(wave).frame.z)
  const tools = active.locator('.glx-layer-tools')
  await edit(() => tools.getByTitle('下移一层').click())
  expect(block(flat).frame.z).toBeLessThan(block(wave).frame.z)
  await edit(() => tools.getByTitle('上移一层').click())
  for (const id of [flat,wave]) {
    await layer(id).getByTitle(/^重命名图层/).click()
    const field = label('图层名称')
    await field.fill('样桥')
    await edit(() => field.press('Enter'))
  }
  await pick(flat,wave)
  await edit(() => tools.getByText('锁定',{exact:true}).click())
  expect([flat,wave].map(id => block(id).locked)).toEqual([true,true])
  expect(await active.locator('.glx-layer-folder').last().getByTitle(/^解散/).isDisabled()).toBe(true)
  await edit(() => tools.getByText('解锁',{exact:true}).click())
  await edit(() => tools.getByText('隐藏',{exact:true}).click())
  await label('筛选图层').selectOption('hidden')
  expect(await active.locator('[data-layer-id]').count()).toBe(2)
  await pick(flat,wave)
  await edit(() => tools.getByText('显示',{exact:true}).click())
  await label('筛选图层').selectOption('')
  await pick(chick)
  await edit(() => label('读者初始显示').selectOption('hide'))
  await edit(() => layer(wave).getByTitle(/^仅编辑时隐藏/).click())
  await edit(() => layer(flat).getByTitle(/^锁定图层/).click())
  await reopen()
  expect(block(flat)).toMatchObject({name:'样桥',locked:true})
  expect(block(wave)).toMatchObject({name:'样桥',hidden:true})
  const object = (key:string) => surface.locator('[data-block-id="'+key+'"]')
  await object(chick).waitFor()
  expect(await object(wave).isVisible()).toBe(false)
  await button('试运行').click()
  await object(wave).waitFor()
  expect(await object(chick).isVisible()).toBe(false)
  const z = (key:string) => object(key).evaluate(el => Number(getComputedStyle(el).zIndex))
  expect(await z(flat)).toBeGreaterThan(await z(wave))
  expect(errors).toEqual([])
},30000)
