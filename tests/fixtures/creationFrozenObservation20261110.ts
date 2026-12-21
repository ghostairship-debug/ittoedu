import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, webContents } from 'electron'
import sharp from 'sharp'
import { editorEntryUrl, registerPrivilegedSchemes } from '../../src/main/protocols'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { ViewObservationDesktopService } from '../../src/main/workbench/observation/ViewObservationDesktopService'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { glxObservationTarget } from '../../src/shared/workbench/viewObservation'
import { glxObservationFixture } from '../helpers/glxObservationFixture'

registerPrivilegedSchemes()
// Keep CSS color measurements independent of the desktop monitor's ICC profile.
app.commandLine.appendSwitch('force-color-profile', 'srgb')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})

async function main() {
  await app.whenReady()
  const directory = process.argv[2]!
  const page = (color: string) => `<!doctype html><body style="margin:0;height:100vh;background:${color}"></body>`
  const { snapshot: frozen } = glxObservationFixture('冻结候选图像', ['first', 'second'], project => {
    project.manifest.projectId = 'frozen-project'
    for (const item of project.deck.pages) Object.assign(item, { width: 640, height: 360 })
    project.files['first.html'] = page('#c81e1e')
    project.files['second.html'] = page('#1ec83c')
  })
  frozen.revision = 3
  const current = structuredClone(frozen)
  current.revision = 9
  current.model.resources.assets['second.html'] = Buffer.from(page('#233fe0'))
  const desktop = new ViewObservationDesktopService({ rendererEntryUrl: editorEntryUrl(), snapshot: async () => current })
  const images = new ObservationImageStore(directory)
  let forbiddenReads = 0
  const service = new ViewObservationService({ snapshot: async () => { forbiddenReads++; throw new Error('Frozen capture must not read current head') },
    currentIdentity: async () => { forbiddenReads++; throw new Error('Frozen capture must not use global current revision') },
    captureLive: async () => { forbiddenReads++; throw new Error('Must not take a live frame') },
    observeInteractive: async () => { forbiddenReads++; throw new Error('Must not select active preview') },
    captureIsolated: input => desktop.captureIsolated(input), images })
  try {
    const interactive = await desktop.contextForTarget({ runId: 'active-user-preview', snapshot: current,
      identity: glxObservationTarget(current, { pageId: 'second' })! })
    const before = await desktop.readState(interactive), windowCount = BrowserWindow.getAllWindows().length
    const observations = await Promise.all(['first', 'second'].map(locationId => service.observeFrozen({ runId: 'checker-owner',
      requestId: `capture:${locationId}`, snapshot: frozen, locationId })))
    const channels: number[][] = []
    for (let index = 0; index < observations.length; index++) {
      const observation = observations[index]!
      assert.equal(observation.source, 'isolated-published'); assert.equal(observation.identity.revision, 3)
      assert.equal(observation.identity.locationId, ['first', 'second'][index])
      assert.equal(observation.elements, undefined)
      const { bytes } = await service.readResource({ runId: 'checker-owner', resourceId: observation.image.resourceId })
      await fs.writeFile(path.join(directory, `${observation.identity.locationId}.png`), bytes)
      const mean = (await sharp(bytes).stats()).channels.slice(0, 3).map(channel => channel.mean)
      channels.push(mean)
    }
    assert.ok(channels[0]![0]! > 180 && channels[0]![1]! < 60 && channels[0]![2]! < 60, JSON.stringify(channels))
    assert.ok(channels[1]![1]! > 180 && channels[1]![0]! < 60 && channels[1]![2]! < 90, JSON.stringify(channels))
    assert.deepEqual(await desktop.currentContext(interactive), interactive)
    assert.equal((await desktop.readState(interactive)).locationId, before.locationId)
    const active = webContents.fromId(interactive.webContentsId)!
    const activePng = (await active.capturePage()).toPNG()
    const activeChannels = (await sharp(activePng).stats()).channels.slice(0, 3).map(channel => channel.mean)
    assert.ok(activeChannels[2]! > 200 && activeChannels[0]! < 60 && activeChannels[1]! < 90, JSON.stringify(activeChannels))
    await fs.writeFile(path.join(directory, 'active.png'), activePng)
    assert.equal(BrowserWindow.getAllWindows().length, windowCount)
    assert.equal(forbiddenReads, 0)
    const cancelled = new AbortController(); cancelled.abort()
    await assert.rejects(service.observeFrozen({ runId: 'checker-owner', requestId: 'cancelled', snapshot: frozen, locationId: 'first', signal: cancelled.signal }), /取消/)
    await service.stopRun('checker-owner')
    await assert.rejects(service.readResource({ runId: 'checker-owner', resourceId: observations[0]!.image.resourceId }))
    assert.equal(BrowserWindow.getAllWindows().length, windowCount)
    await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify({ status: 'FROZEN_OBSERVATION_OK',
      channels, activeChannels, frozenRevision: frozen.revision, currentRevision: current.revision, forbiddenReads, activePreviewUnchanged: true, windowsBefore: windowCount,
      windowsAfter: BrowserWindow.getAllWindows().length, requests: 0 }))
  } finally {
    desktop.dispose(); await service.stopRun('checker-owner')
  }
}
main().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
