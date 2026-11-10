import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { app, BrowserWindow } from 'electron'
import sharp from 'sharp'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { registerPrivilegedSchemes } from '../../src/main/protocols'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { ViewObservationDesktopService } from '../../src/main/workbench/observation/ViewObservationDesktopService'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import type { ViewObservationSnapshot } from '../../src/shared/workbench/viewObservation'
import { setRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

registerPrivilegedSchemes()
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})

async function main() {
  await app.whenReady()
  const directory = process.argv[2]!, root = path.join(process.cwd(), 'dist-renderer')
  const server = createServer(async (request, response) => {
    try {
      const filename = path.resolve(root, '.' + decodeURIComponent(new URL(request.url ?? '/', 'http://fixture').pathname))
      if (!filename.startsWith(root + path.sep)) { response.writeHead(403).end(); return }
      const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' }
      response.setHeader('Content-Type', mime[path.extname(filename)] ?? 'application/octet-stream')
      response.end(await fs.readFile(filename))
    } catch { response.writeHead(404).end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const project = createBlankCourseProjectV10('冻结候选图像')
  project.id = 'frozen-project'; project.global.underlay = []; project.global.overlay = []
  project.instances = {}; project.definitions = {}
  setRootContainers(project, [
    { id: 'first', kind: 'slide', title: 'Frozen red', childIds: [], designSize: { width: 640, height: 360 }, background: { mode: 'own', color: '#c81e1e' } },
    { id: 'second', kind: 'slide', title: 'Frozen green', childIds: [], designSize: { width: 640, height: 360 }, background: { mode: 'own', color: '#1ec83c' } },
  ])
  const frozen: ViewObservationSnapshot = { documentId: 'document', epoch: 'epoch', revision: 3,
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'frozen.glx' }, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const current = structuredClone(frozen); current.revision = 9
  testContainerInstance(current.model.project, 'second').container.background = { mode: 'own', color: '#233fe0' }
  const desktop = new ViewObservationDesktopService({ rendererEntryUrl: `http://127.0.0.1:${port}/index.html`, snapshot: async () => current })
  const images = new ObservationImageStore(directory)
  let forbiddenReads = 0
  const service = new ViewObservationService({ snapshot: async () => { forbiddenReads++; throw new Error('Frozen capture must not read current head') },
    currentIdentity: async () => { forbiddenReads++; throw new Error('Frozen capture must not use global current revision') },
    captureLive: async () => { forbiddenReads++; throw new Error('Must not take a live frame') },
    observeInteractive: async () => { forbiddenReads++; throw new Error('Must not select active preview') },
    captureIsolated: input => desktop.captureIsolated(input), images })
  try {
    const interactive = await desktop.contextForTarget({ runId: 'active-user-preview', snapshot: current,
      identity: { documentId: current.documentId, epoch: current.epoch, revision: current.revision,
        projectId: current.model.project.id, locationId: 'second' } })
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
    assert.equal(BrowserWindow.getAllWindows().length, windowCount)
    assert.equal(forbiddenReads, 0)
    const cancelled = new AbortController(); cancelled.abort()
    await assert.rejects(service.observeFrozen({ runId: 'checker-owner', requestId: 'cancelled', snapshot: frozen, locationId: 'first', signal: cancelled.signal }), /取消/)
    await service.stopRun('checker-owner')
    await assert.rejects(service.readResource({ runId: 'checker-owner', resourceId: observations[0]!.image.resourceId }))
    assert.equal(BrowserWindow.getAllWindows().length, windowCount)
    await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify({ status: 'FROZEN_OBSERVATION_OK',
      channels, frozenRevision: 3, currentRevision: 9, forbiddenReads, activePreviewUnchanged: true, windowsBefore: windowCount,
      windowsAfter: BrowserWindow.getAllWindows().length, requests: 0 }))
  } finally {
    desktop.dispose(); await service.stopRun('checker-owner')
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}
main().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
